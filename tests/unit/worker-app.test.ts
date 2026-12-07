// The whole Worker (worker/src/index.js) against a stand-in for iPOSpays. Reads the vars from
// worker/wrangler.toml, so these run with the settings that deploy, plus test keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handle, SECRETS } from '../../worker/src/index.js';

const toml = await readFile(new URL('../../worker/wrangler.toml', import.meta.url), 'utf8');
const vars = Object.fromEntries(
  [...toml.slice(toml.indexOf('[vars]')).matchAll(/^([A-Z_]+) = "([^"]*)"$/gm)].map((m) => [m[1], m[2]]),
);
const KEYS = { IPOSPAYS_TPN: '000000000000', IPOSPAYS_API_KEY: 'test-key', IPOSPAYS_SECRET_KEY: 'test-secret', IPOSPAYS_ECOM_TOKEN: 'test-ecom' };
const PAGE = 'https://payment.ipospays.com/hpp?t=abc123';

/** A stand-in for iPOSpays: checks the headers each call needs and answers the way the real service does. */
function fakeIpos(env: Record<string, string>) {
  const seen = { authCalls: 0, hpp: null as any, statusUrl: '' };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = async (url: string, init: RequestInit) => {
    const h = new Headers(init.headers);
    if (url === env.IPOSPAYS_AUTH_URL) {
      seen.authCalls++;
      return h.get('apiKey') === 'test-key' && h.get('secretKey') === 'test-secret'
        ? reply(200, { responseCode: '00', responseMessage: 'Success', token: 'jwt-123' })
        : reply(401, { errorCode: 'AUTH_ERR_004', errorMessage: 'Invalid credentials' });
    }
    if (url === env.IPOSPAYS_PAYMENT_URL) {
      if (h.get('token') !== 'jwt-123') return reply(401, { errors: [{ message: 'bad token' }] });
      seen.hpp = JSON.parse(String(init.body));
      return reply(200, { message: 'Url generated Successful', information: PAGE });
    }
    if (url.startsWith(`${env.IPOSPAYS_QUERY_URL}?`)) {
      seen.statusUrl = url;
      if (h.get('Authorization') !== 'test-ecom') return reply(401, {});
      const ref = new URL(url).searchParams.get('transactionReferenceId');
      return reply(200, { status: 'Success', data: { responseCode: '200', responseMessage: 'Successful', transactionReferenceId: ref, totalAmount: '800', cardType: 'VISA', cardLast4Digit: '1111' } });
    }
    return reply(404, {});
  };
  return { seen, fetch };
}

function setup(overrides: Record<string, unknown> = {}) {
  const env: Record<string, any> = { ...vars, ...KEYS, ...overrides };
  const ipos = fakeIpos(env);
  const logs: string[] = [];
  const deps = { fetch: ipos.fetch, cache: {}, now: () => Date.now(), log: (l: string) => logs.push(l) };
  const call = (method: string, path: string, origin = '', type = '', body = '', extra: Record<string, string> = {}) => {
    const headers: Record<string, string> = { ...extra };
    if (origin) headers.Origin = origin;
    if (type) headers['Content-Type'] = type;
    return handle(new Request(`https://summit-pay.example.workers.dev${path}`, { method, headers, body: body || undefined }), env, deps);
  };
  return { env, call, seen: ipos.seen, logs };
}

const dateAhead = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(Date.now() + days * 86_400_000));
const DATE = dateAhead(7);
const BODY = JSON.stringify({ package: 'hour-2', bookingDate: DATE, name: 'Pat Renter', email: 'pat@example.com', phone: '405-555-0123', street: '123 Main St', zip: '73118', amount: '1' });
const SITE = 'https://summit4312.com';
const JSON_TYPE = 'application/json';
const FORM_TYPE = 'application/x-www-form-urlencoded';

test('wrangler.toml holds the settings, and none of the secrets', () => {
  assert.equal(vars.DEPOSIT_PERCENT, '10');
  assert.equal(vars.ALLOWED_ORIGINS, 'https://summit4312.com,https://www.summit4312.com');
  assert.equal(vars.DEBUG, 'false', 'DEBUG is off in the repo');
  for (const key of SECRETS) assert.ok(!toml.match(new RegExp(`^${key}\\s*=`, 'm')), `${key} is not in wrangler.toml`);
});

test('checkout from our site returns the payment page, for the deposit the Worker works out', async () => {
  const { call, seen } = setup();
  const res = await call('POST', '/checkout', SITE, JSON_TYPE, BODY);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.url, PAGE);
  assert.equal(body.amountCents, 800);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), SITE, 'and echoes our site for CORS');
  assert.equal(seen.hpp.transactionRequest.amount, '800', 'the 10% deposit of 2 hours, not what the browser sent');
  assert.equal(seen.hpp.merchantAuthentication.merchantId, '000000000000', 'the TPN comes from the secrets');
  assert.equal(seen.hpp.merchantAuthentication.transactionReferenceId, body.ref);

  await call('POST', '/checkout', 'https://www.summit4312.com', JSON_TYPE, BODY);
  assert.equal(seen.authCalls, 1, 'the sign-in token is reused, not fetched each time');
});

test('only our two sites may call', async () => {
  const { call } = setup();
  let res = await call('POST', '/checkout', 'https://evil.example', JSON_TYPE, BODY);
  assert.equal(res.status, 403, 'another site is refused');
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null, 'and gets no CORS header');
  res = await call('POST', '/checkout', '', JSON_TYPE, BODY);
  assert.equal(res.status, 403, 'no origin is refused');
  res = await call('OPTIONS', '/checkout', 'https://www.summit4312.com');
  assert.equal(res.status, 204, 'the preflight from www is allowed');
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://www.summit4312.com');
  res = await call('OPTIONS', '/checkout', 'https://evil.example');
  assert.equal(res.status, 403, 'a preflight from another site is refused');
});

test('bad requests', async () => {
  const { call } = setup();
  let res = await call('POST', '/checkout', SITE, JSON_TYPE, '{"package":"hour-2"}');
  assert.equal(res.status, 422, 'missing fields get 422');
  assert.ok((await res.json()).fields.email, 'and are named');
  res = await call('POST', '/checkout', SITE, JSON_TYPE, 'not json');
  assert.equal(res.status, 400, 'a body that is not JSON gets 400');
  res = await call('POST', '/checkout', SITE, JSON_TYPE, JSON.stringify({ ...JSON.parse(BODY), name: 'x'.repeat(5000) }));
  assert.equal(res.status, 400, 'an oversized body gets 400');
});

test('a plain form post (no script) is answered with redirects', async () => {
  const { call, seen } = setup();
  const form = `package=full-day&bookingDate=${DATE}&name=Pat+Renter&email=pat%40example.com&phone=4055550123&street=123+Main+St&zip=73118`;
  let res = await call('POST', '/checkout', SITE, FORM_TYPE, form);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), PAGE, 'sent on to the payment page');
  assert.equal(seen.hpp.transactionRequest.amount, '2750', 'for the full day deposit');
  res = await call('POST', '/checkout', SITE, FORM_TYPE, 'package=x');
  assert.equal(res.headers.get('Location'), 'https://summit4312.com/book/?pay=check#pay', 'a bad form post goes back to the Pay step');
});

test('status', async () => {
  const { call, seen } = setup();
  const ref = (await (await call('POST', '/checkout', SITE, JSON_TYPE, BODY)).json()).ref;
  let res = await call('GET', `/status?ref=${ref}`, SITE);
  assert.deepEqual(await res.json(), { ref, status: 'paid', amountCents: 800, cardBrand: 'VISA', last4: '1111' }, 'reads paid, with the amount and card');
  assert.equal(new URL(seen.statusUrl).searchParams.get('tpn'), '000000000000', 'asks about our TPN');
  res = await call('GET', '/status?ref=../../etc', SITE);
  assert.equal(res.status, 400, 'a malformed reference is refused');
  res = await call('GET', '/status');
  assert.equal(res.status, 400, 'no reference is refused');
});

test('nothing else is served', async () => {
  const { call } = setup();
  for (const path of ['/', '/wrangler.toml', '/src/index.js', '/.dev.vars']) {
    assert.equal((await call('GET', path)).status, 404, path);
  }
  assert.equal((await call('GET', '/checkout', SITE)).status, 404, 'GET /checkout');
});

test('the log holds references and amounts, no personal data', async () => {
  const { call, logs } = setup();
  await call('POST', '/checkout', SITE, JSON_TYPE, BODY);
  assert.match(logs.join('\n'), /checkout SUM\w{17} hour-2 800c: payment page created/);
  assert.doesNotMatch(logs.join('\n'), /pat@|pat renter|405|main st|73118/i);
});

test('with wrong keys, checkout fails with 502, and DEBUG shows the exact iPOSpays error', async () => {
  let { call } = setup({ IPOSPAYS_SECRET_KEY: 'wrong' });
  let res = await call('POST', '/checkout', SITE, JSON_TYPE, BODY);
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: 'payment_page' }, 'no detail while DEBUG is off');

  ({ call } = setup({ IPOSPAYS_SECRET_KEY: 'wrong', DEBUG: 'true' }));
  res = await call('POST', '/checkout', SITE, JSON_TYPE, BODY);
  assert.equal(res.status, 502);
  assert.match((await res.json()).detail, /Sign in \(authenticate-token\) failed: HTTP 401 .*AUTH_ERR_004/);
});

test('a missing secret is named (never its value) instead of calling iPOSpays', async () => {
  const { call, seen } = setup({ IPOSPAYS_ECOM_TOKEN: '', DEBUG: 'true' });
  const res = await call('POST', '/checkout', SITE, JSON_TYPE, BODY);
  assert.equal(res.status, 502);
  assert.match((await res.json()).detail, /IPOSPAYS_ECOM_TOKEN/);
  assert.equal(seen.authCalls, 0);
});

/** A stand-in for Cloudflare's rate limiter: allows `limit` calls per key. */
const limiter = (limit: number) => {
  const counts = new Map<string, number>();
  return { limit: async ({ key }: { key: string }) => {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { success: (counts.get(key) ?? 0) <= limit };
  } };
};

test('wrangler.toml sets the rate limits', () => {
  assert.match(toml, /name = "CHECKOUT_LIMIT"\nnamespace_id = "\d+"\nsimple = \{ limit = 5, period = 60 \}/);
  assert.match(toml, /name = "STATUS_LIMIT"\nnamespace_id = "\d+"\nsimple = \{ limit = 30, period = 60 \}/);
});

test('one visitor making too many checkouts is slowed down, by IP address', async () => {
  const { call, seen, logs } = setup({ CHECKOUT_LIMIT: limiter(2) });
  const ip = (a: string) => ({ 'CF-Connecting-IP': a });
  assert.equal((await call('POST', '/checkout', SITE, JSON_TYPE, BODY, ip('1.1.1.1'))).status, 200);
  assert.equal((await call('POST', '/checkout', SITE, JSON_TYPE, BODY, ip('1.1.1.1'))).status, 200);
  const res = await call('POST', '/checkout', SITE, JSON_TYPE, BODY, ip('1.1.1.1'));
  assert.equal(res.status, 429, 'the third in a minute is refused');
  assert.deepEqual(await res.json(), { error: 'too_many' });
  assert.equal(seen.authCalls, 1, 'and never reaches iPOSpays');
  assert.equal((await call('POST', '/checkout', SITE, JSON_TYPE, BODY, ip('2.2.2.2'))).status, 200, 'another visitor is not affected');
  assert.match(logs.join('\n'), /rate limited/);
  assert.doesNotMatch(logs.join('\n'), /1\.1\.1\.1/, 'the IP address is not logged');

  const form = await call('POST', '/checkout', SITE, FORM_TYPE, 'package=x', ip('1.1.1.1'));
  assert.equal(form.headers.get('Location'), 'https://summit4312.com/book/?pay=error#pay', 'a plain form post goes back to the Pay step');
});

test('status checks are limited too', async () => {
  const { call } = setup({ STATUS_LIMIT: limiter(1) });
  assert.equal((await call('GET', '/status?ref=SUM20261203ABCDEFGHJ', SITE)).status, 200);
  assert.equal((await call('GET', '/status?ref=SUM20261203ABCDEFGHJ', SITE)).status, 429);
});

test('a body that says it is too big is refused before it is read', async () => {
  const { call } = setup();
  const res = await call('POST', '/checkout', SITE, JSON_TYPE, BODY, { 'Content-Length': '999999' });
  assert.equal(res.status, 400);
});

test('an iPOSpays error that repeats the renter\'s details is logged as its codes only', async () => {
  const run = async (debug: string) => {
    const env: Record<string, string> = { ...vars, ...KEYS, DEBUG: debug };
    const ipos = fakeIpos(env);
    const logs: string[] = [];
    const fetch = async (url: string, init: RequestInit) =>
      url === env.IPOSPAYS_PAYMENT_URL
        ? new Response(JSON.stringify({ errorCode: 'HPP_ERR_017', message: 'Invalid request', echo: JSON.parse(String(init.body)) }), { status: 400 })
        : ipos.fetch(url, init);
    const req = new Request('https://summit-pay.example.workers.dev/checkout', { method: 'POST', headers: { Origin: SITE, 'Content-Type': JSON_TYPE }, body: BODY });
    const res = await handle(req, env, { fetch, cache: {}, now: () => Date.now(), log: (l: string) => logs.push(l) });
    assert.equal(res.status, 502);
    return logs.join('\n');
  };
  const log = await run('false');
  assert.match(log, /Create payment page failed: HTTP 400 HPP_ERR_017$/m);
  assert.doesNotMatch(log, /pat|renter|405|main st/i);
  assert.match(await run('true'), /pat@example\.com/, 'while DEBUG is on, for setup, the whole answer is logged');
});
