/**
 * The store and the email on Lambda. The AWS SDK comes with the Lambda runtime, so nothing is added to
 * the zip.
 *
 * DynamoDB table BOOKINGS_TABLE (partition key pk, sort key sk, TTL on expiresAt):
 *   pk "ref#SUM…",      sk "booking"            a checkout's details until it is paid (30 days)
 *   pk "hold#2026-12",  sk "2026-12-14T09:30"    one half hour held for a reference until heldUntil
 * SES sends Rise's email from NOTIFY_FROM to NOTIFY_TO.
 *
 * No table, no store (and no calendar booking); no NOTIFY_FROM or NOTIFY_TO, no email.
 */
import { toEpoch as unitEpoch } from './slots.js';

const KEEP_S = 30 * 86_400;
const UNIT_MS = 30 * 60_000;

/**
 * @param {Record<string, string>} s the settings (lambda.js)
 * @returns {Promise<Partial<Pick<import('./index.js').Deps, 'store' | 'sendEmail'>>>}
 */
export async function awsDeps(s) {
  if (!s.BOOKINGS_TABLE) return {};
  // Named through variables so the type checker doesn't look for packages only the Lambda runtime has.
  const dynamoPkg = '@aws-sdk/client-dynamodb';
  const sesPkg = '@aws-sdk/client-sesv2';
  const D = await import(dynamoPkg);
  const db = new D.DynamoDBClient({});
  /** @type {Record<string, any>} */
  const C = { ...D };
  /** @type {(cmd: any) => Promise<any>} */
  let sesSend = async () => {
    throw new Error('no email');
  };
  if (s.NOTIFY_FROM && s.NOTIFY_TO) {
    const S = await import(sesPkg);
    const ses = new S.SESv2Client({});
    C.SendEmailCommand = S.SendEmailCommand;
    sesSend = (cmd) => ses.send(cmd);
  }
  const deps = makeDeps(s, (cmd) => db.send(cmd), sesSend, C);
  return s.NOTIFY_FROM && s.NOTIFY_TO ? deps : { store: deps.store };
}

/**
 * The same, with the AWS calls passed in, so the tests can check what is sent.
 * @param {Record<string, string>} s
 * @param {(cmd: any) => Promise<any>} dbSend
 * @param {(cmd: any) => Promise<any>} sesSend
 * @param {Record<string, any>} C the command classes
 * @param {() => number} [now]
 */
export function makeDeps(s, dbSend, sesSend, C, now = () => Date.now()) {
  const TableName = s.BOOKINGS_TABLE;
  const refKey = (/** @type {string} */ ref) => ({ pk: { S: `ref#${ref}` }, sk: { S: 'booking' } });
  const unitKey = (/** @type {string} */ unit) => ({ pk: { S: `hold#${unit.slice(0, 7)}` }, sk: { S: unit } });
  const nowS = () => Math.floor(now() / 1000);
  const conditionFailed = (/** @type {unknown} */ e) => e instanceof Error && e.name === 'ConditionalCheckFailedException';
  const fromItem = (/** @type {any} */ item) => {
    if (!item?.booking?.S) return null;
    const out = JSON.parse(item.booking.S);
    if (item.placed?.S) out.placed = item.placed.S;
    if (item.emailedAt?.N) out.emailedAt = Number(item.emailedAt.N);
    if (item.placing?.N) out.placing = Number(item.placing.N);
    return out;
  };
  /** Only the fields the code sets, so a field name never comes from outside. */
  const FIELDS = new Set(['emailedAt', 'placing']);

  /** @type {import('./index.js').Store} */
  const store = {
    async save(ref, booking) {
      await dbSend(new C.PutItemCommand({
        TableName,
        Item: { ...refKey(ref), booking: { S: JSON.stringify(booking) }, expiresAt: { N: String(nowS() + KEEP_S) } },
        ConditionExpression: 'attribute_not_exists(pk)',
      }));
    },
    async get(ref) {
      const r = await dbSend(new C.GetItemCommand({ TableName, Key: refKey(ref), ConsistentRead: true }));
      return fromItem(r?.Item);
    },
    async claim(ref, field) {
      if (!FIELDS.has(field)) throw new RangeError(field);
      try {
        const r = await dbSend(new C.UpdateItemCommand({
          TableName,
          Key: refKey(ref),
          UpdateExpression: 'SET #f = :t',
          ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(#f)',
          ExpressionAttributeNames: { '#f': field },
          ExpressionAttributeValues: { ':t': { N: String(nowS()) } },
          ReturnValues: 'ALL_NEW',
        }));
        return fromItem(r?.Attributes);
      } catch (e) {
        if (conditionFailed(e)) return null;
        throw e;
      }
    },
    async release(ref, field) {
      if (!FIELDS.has(field)) throw new RangeError(field);
      await dbSend(new C.UpdateItemCommand({ TableName, Key: refKey(ref), UpdateExpression: 'REMOVE #f', ExpressionAttributeNames: { '#f': field } }));
    },
    async setPlaced(ref, placed) {
      await dbSend(new C.UpdateItemCommand({
        TableName,
        Key: refKey(ref),
        UpdateExpression: 'SET placed = :p',
        ExpressionAttributeValues: { ':p': { S: placed } },
      }));
    },
    async hold(ref, unitKeys, until) {
      if (!unitKeys.length) return false;
      try {
        await dbSend(new C.TransactWriteItemsCommand({
          TransactItems: unitKeys.map((u) => ({
            Put: {
              TableName,
              Item: {
                ...unitKey(u),
                ref: { S: ref },
                heldUntil: { N: String(Math.ceil(until / 1000)) },
                expiresAt: { N: String(Math.ceil(until / 1000) + KEEP_S) },
              },
              // Free, ours already, or someone else's that has run out.
              ConditionExpression: 'attribute_not_exists(pk) OR #ref = :ref OR heldUntil < :now',
              ExpressionAttributeNames: { '#ref': 'ref' },
              ExpressionAttributeValues: { ':ref': { S: ref }, ':now': { N: String(nowS()) } },
            },
          })),
        }));
        return true;
      } catch (e) {
        if (e instanceof Error && (e.name === 'TransactionCanceledException' || conditionFailed(e))) return false;
        throw e;
      }
    },
    async releaseHold(ref, unitKeys) {
      for (const u of unitKeys) {
        try {
          await dbSend(new C.UpdateItemCommand({
            TableName,
            Key: unitKey(u),
            UpdateExpression: 'SET heldUntil = :zero',
            ConditionExpression: '#ref = :ref',
            ExpressionAttributeNames: { '#ref': 'ref' },
            ExpressionAttributeValues: { ':ref': { S: ref }, ':zero': { N: '0' } },
          }));
        } catch (e) {
          if (!conditionFailed(e)) throw e;
        }
      }
    },
    async held(date) {
      const r = await dbSend(new C.QueryCommand({
        TableName,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :day)',
        ExpressionAttributeValues: { ':pk': { S: `hold#${date.slice(0, 7)}` }, ':day': { S: `${date}T` } },
        ConsistentRead: true,
      }));
      const nowSec = nowS();
      return (r?.Items ?? [])
        .filter((/** @type {any} */ i) => Number(i.heldUntil?.N ?? 0) > nowSec)
        .map((/** @type {any} */ i) => {
          const [d, t] = String(i.sk.S).split('T');
          const start = unitEpoch(d, t);
          return { start, end: start + UNIT_MS };
        });
    },
  };

  return {
    store,
    /** @param {string} subject @param {string} text */
    async sendEmail(subject, text) {
      await sesSend(new C.SendEmailCommand({
        FromEmailAddress: s.NOTIFY_FROM,
        Destination: { ToAddresses: [s.NOTIFY_TO] },
        Content: { Simple: { Subject: { Data: subject, Charset: 'UTF-8' }, Body: { Text: { Data: text, Charset: 'UTF-8' } } } },
      }));
    },
  };
}

