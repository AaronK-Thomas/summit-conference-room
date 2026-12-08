/**
 * The paid email on Lambda: booking details wait in DynamoDB (table BOOKINGS_TABLE) until the deposit is
 * paid, and the email goes out through SES from NOTIFY_FROM to NOTIFY_TO. The AWS SDK comes with the
 * Lambda runtime, so nothing is added to the zip.
 *
 * Off (returns {}) unless all three settings are there. Rows expire 30 days after checkout (the table's
 * TTL on expiresAt).
 */

const KEEP_S = 30 * 86_400;

/**
 * @param {Record<string, string>} s the settings (lambda.js)
 * @returns {Promise<Partial<Pick<import('./index.js').Deps, 'bookings' | 'sendEmail'>>>}
 */
export async function awsDeps(s) {
  if (!s.BOOKINGS_TABLE || !s.NOTIFY_FROM || !s.NOTIFY_TO) return {};
  // Named through variables so the type checker doesn't look for packages only the Lambda runtime has.
  const dynamoPkg = '@aws-sdk/client-dynamodb';
  const sesPkg = '@aws-sdk/client-sesv2';
  const { DynamoDBClient, PutItemCommand, GetItemCommand, UpdateItemCommand } = await import(dynamoPkg);
  const { SESv2Client, SendEmailCommand } = await import(sesPkg);
  const db = new DynamoDBClient({});
  const ses = new SESv2Client({});
  return makeDeps(s, (/** @type {any} */ cmd) => db.send(cmd), (/** @type {any} */ cmd) => ses.send(cmd), {
    PutItemCommand, GetItemCommand, UpdateItemCommand, SendEmailCommand,
  });
}

/**
 * The same, with the AWS calls passed in, so the tests can check what is sent.
 * @param {Record<string, string>} s
 * @param {(cmd: any) => Promise<any>} dbSend
 * @param {(cmd: any) => Promise<any>} sesSend
 * @param {Record<string, new (input: any) => any>} C the command classes
 * @param {() => number} [now]
 */
export function makeDeps(s, dbSend, sesSend, C, now = () => Date.now()) {
  const TableName = s.BOOKINGS_TABLE;
  const Key = (/** @type {string} */ ref) => ({ ref: { S: ref } });
  const names = { '#r': 'ref' };
  return {
    bookings: {
      /** @param {string} ref @param {import('./index.js').Booking} booking */
      async save(ref, booking) {
        await dbSend(new C.PutItemCommand({
          TableName,
          Item: { ...Key(ref), booking: { S: JSON.stringify(booking) }, expiresAt: { N: String(Math.floor(now() / 1000) + KEEP_S) } },
          ConditionExpression: 'attribute_not_exists(#r)',
          ExpressionAttributeNames: names,
        }));
      },
      /** @param {string} ref */
      async isWaiting(ref) {
        const r = await dbSend(new C.GetItemCommand({ TableName, Key: Key(ref), ConsistentRead: true, ProjectionExpression: '#r, emailedAt', ExpressionAttributeNames: names }));
        return Boolean(r?.Item && !r.Item.emailedAt);
      },
      /** @param {string} ref */
      async claim(ref) {
        try {
          const r = await dbSend(new C.UpdateItemCommand({
            TableName,
            Key: Key(ref),
            UpdateExpression: 'SET emailedAt = :t',
            ConditionExpression: 'attribute_exists(#r) AND attribute_not_exists(emailedAt)',
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: { ':t': { N: String(Math.floor(now() / 1000)) } },
            ReturnValues: 'ALL_NEW',
          }));
          return JSON.parse(r.Attributes.booking.S);
        } catch (e) {
          if (e instanceof Error && e.name === 'ConditionalCheckFailedException') return null;
          throw e;
        }
      },
      /** @param {string} ref */
      async release(ref) {
        await dbSend(new C.UpdateItemCommand({ TableName, Key: Key(ref), UpdateExpression: 'REMOVE emailedAt' }));
      },
    },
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
