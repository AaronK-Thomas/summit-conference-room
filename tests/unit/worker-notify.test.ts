// The email to Rise when a deposit is paid (without booking on the site): once per payment, only after
// iPOSpays says paid, never with renter details in the log. worker/src/index.js with stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDeps } from '../../worker/src/aws.js';
import { hppRequest, paidEmail } from '../../worker/src/pay.js';
import { HOST, noPii, renter, setup, SITE, dayAhead } from './fakes.ts';

const date = dayAhead(7);
const BODY = JSON.stringify({ package: 'hour-2', bookingDate: date, ...renter });

async function checkout(s: ReturnType<typeof setup>) {
  return (await (await s.call('POST', '/checkout', BODY)).json()).ref as string;
}

test('no store: no notify address for iPOSpays, and /notify is not served', async () => {
  const s = setup({ store: false });
  await checkout(s);
  assert.equal(s.ipos.seen.hpp.notificationOption.notifyByPOST, undefined);
  assert.equal(s.ipos.seen.hpp.notificationOption.postAPI, undefined);
  assert.equal((await s.call('POST', '/notify?ref=SUM20261214ABCDEFGH2', '{}', '')).status, 404);
});

test("checkout keeps the booking and gives iPOSpays this endpoint's /notify for that reference", async () => {
  const s = setup();
  const ref = await checkout(s);
  assert.deepEqual(s.store.rows.get(ref), { package: 'hour-2', bookingDate: date, name: 'Pat Renter', email: 'pat@example.com', phone: '+14055550123', amountCents: 800 });
  assert.equal(s.ipos.seen.hpp.notificationOption.notifyByPOST, true);
  assert.equal(s.ipos.seen.hpp.notificationOption.postAPI, `${HOST}/notify?ref=${ref}`);
  assert.equal(s.ipos.seen.hpp.notificationOption.returnUrl, `${SITE}/payment/complete/?ref=${ref}`, 'the return pages are unchanged');
});

test("paid: the renter's /status emails Rise once, and iPOSpays' notice after it sends nothing more", async () => {
  const s = setup();
  const ref = await checkout(s);
  s.ipos.setPaid(true);
  const st = await (await s.call('GET', `/status?ref=${ref}`)).json();
  assert.equal(st.status, 'paid');
  assert.equal(st.booking, undefined, 'no time was picked on the site');
  await s.call('GET', `/status?ref=${ref}`); // a refresh
  const n = await s.call('POST', `/notify?ref=${ref}`, '{"anything":"iPOSpays sends"}', '');
  assert.equal(n.status, 200);
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0].subject, /^Deposit paid: 2 hours, \w{3} \w{3} \d{1,2}, \d{4} \(Pat Renter\)$/);
  assert.match(s.sent[0].text, new RegExp(`Reference:  ${ref}`));
  assert.match(s.sent[0].text, /Paid:       \$8\.00 \(deposit on \$80\.00\)/);
  assert.match(s.sent[0].text, /Card:       VISA ending 1111/);
  assert.match(s.sent[0].text, /Match it to their booking on the summit@riseconcepts\.com calendar/);
  noPii(s.logs);
});

test("paid: iPOSpays' notice alone emails Rise, even if the renter never comes back", async () => {
  const s = setup();
  const ref = await checkout(s);
  s.ipos.setPaid(true);
  await s.call('POST', `/notify?ref=${ref}`, '', '');
  assert.equal(s.sent.length, 1);
  assert.equal(s.ipos.seen.queries, 1, 'it asked iPOSpays itself');
});

test('not paid yet: no email; it goes out once the payment is paid', async () => {
  const s = setup();
  const ref = await checkout(s);
  await s.call('POST', `/notify?ref=${ref}`, '', '');
  await s.call('GET', `/status?ref=${ref}`);
  assert.equal(s.sent.length, 0);
  s.ipos.setPaid(true);
  await s.call('GET', `/status?ref=${ref}`);
  assert.equal(s.sent.length, 1);
});

test('a reference we never made: /notify answers the same and never asks iPOSpays', async () => {
  const s = setup();
  const res = await s.call('POST', '/notify?ref=SUM20261214ABCDEFGH2', '', '');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { received: true });
  assert.equal(s.ipos.seen.queries, 0);
  assert.equal((await s.call('POST', '/notify?ref=nope', '', '')).status, 400);
});

test('if the email fails it is tried again on the next paid check, and the log keeps only the error name', async () => {
  const s = setup({ failSend: 1 });
  const ref = await checkout(s);
  s.ipos.setPaid(true);
  await s.call('GET', `/status?ref=${ref}`);
  assert.equal(s.sent.length, 0);
  assert.match(s.logs.join('\n'), new RegExp(`paid email ${ref}: not sent: MessageRejected`));
  await s.call('POST', `/notify?ref=${ref}`, '', '');
  assert.equal(s.sent.length, 1);
  noPii(s.logs);
});

test("if the booking can't be saved, the renter can still pay (just no email), and nothing personal is logged", async () => {
  const s = setup({ failSave: true });
  const ref = await checkout(s);
  assert.match(ref, /^SUM/);
  assert.equal(s.ipos.seen.hpp.notificationOption.postAPI, undefined);
  assert.match(s.logs.join('\n'), /booking not saved: AccessDeniedException/);
  noPii(s.logs);
});

test('the email text keeps every value on its own line', () => {
  const e = paidEmail('SUM20261214ABCDEFGH2', { package: 'full-day', bookingDate: '2026-12-14', name: 'Pat\r\nBcc: x@evil.example', email: 'p@x.co', phone: '1', amountCents: 2750 }, { amountCents: null, cardBrand: null, last4: null });
  assert.doesNotMatch(e.subject, /[\r\n]/);
  assert.match(e.subject, /^Deposit paid: Full day, Mon Dec 14, 2026 \(Pat Bcc: x@evil\.example\)$/);
  assert.match(e.text, /Paid:       \$27\.50 \(deposit on \$275\.00\)/, 'falls back to the amount at checkout');
  assert.match(e.text, /Card:       not given/);
  assert.equal(e.text.split('\n').filter((l) => l.startsWith('Name:')).length, 1);
});

test('the iPOSpays request is unchanged when there is no notify address', () => {
  const v = { package: 'hour-1', bookingDate: date, name: 'A', email: 'a@b.co', phone: '1', street: '1 A St', zip: '73118' };
  const without = hppRequest(v, 'SUM20261214ABCDEFGH2', 400, { tpn: '1', siteUrl: SITE, depositPercent: 10 });
  assert.deepEqual(Object.keys(without.notificationOption), ['notifyByRedirect', 'returnUrl', 'failureUrl', 'cancelUrl']);
});

test('DynamoDB and SES: what is sent, rows expire, a claim works once, holds use conditional writes', async () => {
  class Cmd {
    input: any;
    constructor(input: any) {
      this.input = input;
    }
  }
  const C = {
    PutItemCommand: class extends Cmd {},
    GetItemCommand: class extends Cmd {},
    UpdateItemCommand: class extends Cmd {},
    QueryCommand: class extends Cmd {},
    TransactWriteItemsCommand: class extends Cmd {},
    SendEmailCommand: class extends Cmd {},
  };
  const db: any[] = [];
  const ses: any[] = [];
  let claimed = false;
  let transactFails = false;
  const dbSend = async (cmd: any) => {
    db.push(cmd);
    if (cmd instanceof C.UpdateItemCommand && cmd.input.ConditionExpression?.includes('attribute_not_exists(#f)')) {
      if (claimed) throw Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' });
      claimed = true;
      return { Attributes: { booking: { S: JSON.stringify({ name: 'Pat' }) } } };
    }
    if (cmd instanceof C.TransactWriteItemsCommand && transactFails) throw Object.assign(new Error('cancelled'), { name: 'TransactionCanceledException' });
    if (cmd instanceof C.QueryCommand) {
      return { Items: [{ sk: { S: '2026-12-14T09:00' }, heldUntil: { N: String(2_000_000_000) } }, { sk: { S: '2026-12-14T09:30' }, heldUntil: { N: '0' } }] };
    }
    return {};
  };
  const d = makeDeps({ BOOKINGS_TABLE: 'summit-pay-bookings', NOTIFY_FROM: 'summit@riseconcepts.com', NOTIFY_TO: 'to@riseconcepts.com' }, dbSend, async (c) => ses.push(c), C, () => 1_000_000_000_000);
  await d.store.save('SUM1', { name: 'Pat' } as any);
  assert.equal(db[0].input.TableName, 'summit-pay-bookings');
  assert.deepEqual(db[0].input.Item.pk, { S: 'ref#SUM1' });
  assert.equal(db[0].input.Item.expiresAt.N, String(1_000_000_000 + 30 * 86_400));
  assert.equal(db[0].input.ConditionExpression, 'attribute_not_exists(pk)', 'never overwrites a booking');
  assert.deepEqual(await d.store.claim('SUM1', 'emailedAt'), { name: 'Pat' });
  assert.equal(await d.store.claim('SUM1', 'emailedAt'), null);
  await assert.rejects(d.store.claim('SUM1', 'booking'), RangeError, 'only known fields');

  assert.equal(await d.store.hold('SUM1', ['2026-12-14T09:00', '2026-12-14T09:30'], 1_000_001_800_000), true);
  const tx = db.at(-1).input.TransactItems;
  assert.equal(tx.length, 2);
  assert.deepEqual(tx[0].Put.Item.pk, { S: 'hold#2026-12' });
  assert.equal(tx[0].Put.ConditionExpression, 'attribute_not_exists(pk) OR #ref = :ref OR heldUntil < :now');
  transactFails = true;
  assert.equal(await d.store.hold('SUM2', ['2026-12-14T09:00'], 1_000_001_800_000), false, 'someone else holds it');

  const held = await d.store.held('2026-12-14');
  assert.equal(held.length, 1, 'a released (0) unit is free');
  assert.equal(held[0].end - held[0].start, 30 * 60_000);

  await d.sendEmail('Subject', 'Body');
  assert.equal(ses[0].input.FromEmailAddress, 'summit@riseconcepts.com');
  assert.deepEqual(ses[0].input.Destination, { ToAddresses: ['to@riseconcepts.com'] });
});
