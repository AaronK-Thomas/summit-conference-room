// The email to Rise when a deposit is paid: once per payment, only after iPOSpays says paid, never with
// renter details in the log. worker/src/index.js with stand-ins for iPOSpays, DynamoDB and SES.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handle } from '../../worker/src/index.js';
import { makeDeps } from '../../worker/src/aws.js';
import { hppRequest, paidEmail } from '../../worker/src/pay.js';

const toml = await readFile(new URL('../../worker/wrangler.toml', import.meta.url), 'utf8');
const vars: Record<string, string> = Object.fromEntries(
  [...toml.slice(toml.indexOf('[vars]')).matchAll(/^([A-Z_]+) = "([^"]*)"$/gm)].map((m) => [m[1], m[2]]),
);
const KEYS = { IPOSPAYS_TPN: '000000000000', IPOSPAYS_API_KEY: 'test-key', IPOSPAYS_SECRET_KEY: 'test-secret', IPOSPAYS_ECOM_TOKEN: 'test-ecom' };
const SITE = 'https://summit4312.com';
const HOST = 'https://abc.lambda-url.us-east-2.on.aws';
const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(Date.now() + 7 * 86_400_000));
const BODY = JSON.stringify({ package: 'hour-2', bookingDate: date, name: 'Pat Renter', email: 'pat@example.com', phone: '405-555-0123', street: '123 Main St', zip: '73118' });

/** An in-memory table with DynamoDB's rules: save once, claim once. */
function fakeBookings(opts: { failSave?: boolean } = {}) {
  const rows = new Map<string, { booking: any; emailed: boolean }>();
  return {
    rows,
    save: async (ref: string, booking: any) => {
      if (opts.failSave) throw Object.assign(new Error('pat@example.com denied'), { name: 'AccessDeniedException' });
      if (rows.has(ref)) throw new Error('exists');
      rows.set(ref, { booking, emailed: false });
    },
    isWaiting: async (ref: string) => rows.has(ref) && !rows.get(ref)!.emailed,
    claim: async (ref: string) => {
      const r = rows.get(ref);
      if (!r || r.emailed) return null;
      r.emailed = true;
      return r.booking;
    },
    release: async (ref: string) => {
      const r = rows.get(ref);
      if (r) r.emailed = false;
    },
  };
}

function setup(o: { emails?: boolean; paid?: boolean; failSend?: number; failSave?: boolean } = {}) {
  const env: Record<string, any> = { ...vars, ...KEYS };
  const seen = { hpp: null as any, queries: 0 };
  let paid = o.paid ?? true;
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fetch = async (url: string, init: RequestInit) => {
    if (url === env.IPOSPAYS_AUTH_URL) return reply(200, { responseCode: '00', token: 'jwt' });
    if (url === env.IPOSPAYS_PAYMENT_URL) {
      seen.hpp = JSON.parse(String(init.body));
      return reply(200, { information: 'https://pay.ipospays.com/externalPay?t=x' });
    }
    if (url.startsWith(`${env.IPOSPAYS_QUERY_URL}?`)) {
      seen.queries++;
      return paid
        ? reply(200, { iposHPResponse: { responseCode: '200', responseMessage: 'Approved', totalAmount: '800', cardType: 'VISA', cardLast4Digit: '1111' } })
        : reply(200, { status: 'Pending', data: {} });
    }
    return reply(404, {});
  };
  const bookings = fakeBookings({ failSave: o.failSave });
  const sent: { subject: string; text: string }[] = [];
  let failSend = o.failSend ?? 0;
  const sendEmail = async (subject: string, text: string) => {
    if (failSend > 0) {
      failSend--;
      throw Object.assign(new Error('Email address is not verified: pat@example.com'), { name: 'MessageRejected' });
    }
    sent.push({ subject, text });
  };
  const logs: string[] = [];
  const deps: Record<string, any> = { fetch, cache: {}, now: () => Date.now(), log: (l: string) => logs.push(l) };
  if (o.emails !== false) Object.assign(deps, { bookings, sendEmail });
  const call = (method: string, path: string, body?: string, origin = SITE) =>
    handle(new Request(`${HOST}${path}`, { method, headers: origin ? { Origin: origin, 'Content-Type': 'application/json' } : {}, body }), env, deps as any);
  const checkout = async () => (await (await call('POST', '/checkout', BODY)).json()).ref as string;
  return { call, checkout, seen, bookings, sent, logs, setPaid: (p: boolean) => (paid = p) };
}

const noPii = (logs: string[]) => assert.doesNotMatch(logs.join('\n'), /pat@|pat renter|405|main st|73118/i);

test('off (no table or email set up): no notify address for iPOSpays, and /notify is not served', async () => {
  const { call, checkout, seen } = setup({ emails: false });
  await checkout();
  assert.equal(seen.hpp.notificationOption.notifyByPOST, undefined);
  assert.equal(seen.hpp.notificationOption.postAPI, undefined);
  assert.equal((await call('POST', '/notify?ref=SUM20261214ABCDEFGH2', '{}', '')).status, 404);
});

test('checkout keeps the booking and gives iPOSpays this endpoint\'s /notify for that reference', async () => {
  const { checkout, seen, bookings } = setup();
  const ref = await checkout();
  assert.deepEqual(bookings.rows.get(ref)!.booking, { package: 'hour-2', bookingDate: date, name: 'Pat Renter', email: 'pat@example.com', phone: '+14055550123', amountCents: 800 });
  assert.equal(seen.hpp.notificationOption.notifyByPOST, true);
  assert.equal(seen.hpp.notificationOption.postAPI, `${HOST}/notify?ref=${ref}`);
  assert.equal(seen.hpp.notificationOption.returnUrl, `${SITE}/payment/complete/?ref=${ref}`, 'the return pages are unchanged');
});

test('paid: the renter\'s /status emails Rise once, and iPOSpays\' notice after it sends nothing more', async () => {
  const { call, checkout, sent, logs } = setup();
  const ref = await checkout();
  assert.equal((await (await call('GET', `/status?ref=${ref}`)).json()).status, 'paid');
  await call('GET', `/status?ref=${ref}`); // a refresh
  const n = await call('POST', `/notify?ref=${ref}`, '{"anything":"iPOSpays sends"}', '');
  assert.equal(n.status, 200);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /^Deposit paid: 2 hours, \w{3} \w{3} \d{1,2}, \d{4} \(Pat Renter\)$/);
  assert.match(sent[0].text, new RegExp(`Reference:  ${ref}`));
  assert.match(sent[0].text, /Paid:       \$8\.00 \(deposit on \$80\.00\)/);
  assert.match(sent[0].text, /Card:       VISA ending 1111/);
  assert.match(sent[0].text, /Email:      pat@example\.com/);
  assert.match(logs.join('\n'), new RegExp(`paid email ${ref}: sent`));
  noPii(logs);
});

test('paid: iPOSpays\' notice alone emails Rise, even if the renter never comes back', async () => {
  const { call, checkout, sent, seen } = setup();
  const ref = await checkout();
  await call('POST', `/notify?ref=${ref}`, '', '');
  assert.equal(sent.length, 1);
  assert.equal(seen.queries, 1, 'it asked iPOSpays itself');
});

test('not paid yet: no email; it goes out once the payment is paid', async () => {
  const { call, checkout, sent, setPaid } = setup({ paid: false });
  const ref = await checkout();
  await call('POST', `/notify?ref=${ref}`, '', '');
  await call('GET', `/status?ref=${ref}`);
  assert.equal(sent.length, 0);
  setPaid(true);
  await call('GET', `/status?ref=${ref}`);
  assert.equal(sent.length, 1);
});

test('a reference we never made: /notify answers the same and never asks iPOSpays', async () => {
  const { call, seen, sent } = setup();
  const res = await call('POST', '/notify?ref=SUM20261214ABCDEFGH2', '', '');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { received: true });
  assert.equal(seen.queries, 0);
  assert.equal(sent.length, 0);
  assert.equal((await call('POST', '/notify?ref=nope', '', '')).status, 400);
});

test('if the email fails it is tried again on the next paid check, and the log keeps only the error name', async () => {
  const { call, checkout, sent, logs } = setup({ failSend: 1 });
  const ref = await checkout();
  await call('GET', `/status?ref=${ref}`);
  assert.equal(sent.length, 0);
  assert.match(logs.join('\n'), new RegExp(`paid email ${ref}: not sent: MessageRejected`));
  await call('POST', `/notify?ref=${ref}`, '', '');
  assert.equal(sent.length, 1);
  noPii(logs);
});

test('if the booking can\'t be saved, the renter can still pay (just no email), and nothing personal is logged', async () => {
  const { checkout, seen, logs } = setup({ failSave: true });
  const ref = await checkout();
  assert.match(ref, /^SUM/);
  assert.equal(seen.hpp.notificationOption.postAPI, undefined);
  assert.match(logs.join('\n'), /booking not saved, no paid email for it: AccessDeniedException/);
  noPii(logs);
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

test('DynamoDB and SES: what is sent, a row expires after 30 days, and a second claim gets nothing', async () => {
  class Cmd {
    input: any;
    constructor(input: any) {
      this.input = input;
    }
  }
  const C = { PutItemCommand: class extends Cmd {}, GetItemCommand: class extends Cmd {}, UpdateItemCommand: class extends Cmd {}, SendEmailCommand: class extends Cmd {} };
  const db: any[] = [];
  const ses: any[] = [];
  let claimed = false;
  const dbSend = async (cmd: any) => {
    db.push(cmd);
    if (cmd instanceof C.UpdateItemCommand && cmd.input.ConditionExpression) {
      if (claimed) throw Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' });
      claimed = true;
      return { Attributes: { booking: { S: JSON.stringify({ name: 'Pat' }) } } };
    }
    return {};
  };
  const d = makeDeps({ BOOKINGS_TABLE: 'summit-pay-bookings', NOTIFY_FROM: 'summit@riseconcepts.com', NOTIFY_TO: 'to@riseconcepts.com' }, dbSend, async (c) => ses.push(c), C, () => 1_000_000_000_000);
  await d.bookings.save('SUM1', { name: 'Pat' } as any);
  assert.equal(db[0].input.TableName, 'summit-pay-bookings');
  assert.equal(db[0].input.Item.expiresAt.N, String(1_000_000_000 + 30 * 86_400));
  assert.equal(db[0].input.ConditionExpression, 'attribute_not_exists(#r)', 'never overwrites a booking');
  assert.deepEqual(await d.bookings.claim('SUM1'), { name: 'Pat' });
  assert.equal(await d.bookings.claim('SUM1'), null);
  await d.sendEmail('Subject', 'Body');
  assert.equal(ses[0].input.FromEmailAddress, 'summit@riseconcepts.com');
  assert.deepEqual(ses[0].input.Destination, { ToAddresses: ['to@riseconcepts.com'] });
});
