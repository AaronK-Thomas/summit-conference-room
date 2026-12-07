// The Lambda wrapper (worker/src/lambda.js): function URL events in, the Worker's answers out, the keys
// only from the environment, and DEBUG always off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { respond, settings, toRequest } from '../../worker/src/lambda.js';
import { SECRETS } from '../../worker/src/index.js';

const toml = await readFile(new URL('../../worker/wrangler.toml', import.meta.url), 'utf8');
const vars: Record<string, string> = Object.fromEntries(
  [...toml.slice(toml.indexOf('[vars]')).matchAll(/^([A-Z_]+) = "([^"]*)"$/gm)].map((m) => [m[1], m[2]]),
);
const KEYS = { IPOSPAYS_TPN: '000000000000', IPOSPAYS_API_KEY: 'test-key', IPOSPAYS_SECRET_KEY: 'test-secret', IPOSPAYS_ECOM_TOKEN: 'test-ecom' };
const PAGE = 'https://payment.ipospays.com/hpp?t=abc123';
const SITE = 'https://summit4312.com';
const HOST = 'abc123.lambda-url.us-east-2.on.aws';

function setup(processEnv: Record<string, string | undefined> = KEYS) {
  const env: Record<string, any> = settings({ ...vars, DEBUG: 'true' }, processEnv);
  const logs: string[] = [];
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fetch = async (url: string, init: RequestInit) => {
    const h = new Headers(init.headers);
    if (url === env.IPOSPAYS_AUTH_URL) {
      return h.get('apiKey') === 'test-key'
        ? reply(200, { responseCode: '00', token: 'jwt-123' })
        : reply(401, { errorCode: 'AUTH_ERR_004', errorMessage: 'Invalid credentials', echo: String(init.body ?? '') });
    }
    if (url === env.IPOSPAYS_PAYMENT_URL) return reply(200, { information: PAGE });
    if (url.startsWith(`${env.IPOSPAYS_QUERY_URL}?`)) return reply(200, { status: 'Pending', data: {} });
    return reply(404, {});
  };
  const deps = { fetch, cache: {}, now: () => Date.now(), log: (l: string) => logs.push(l) };
  return { env, logs, run: (event: Record<string, any>) => respond(event, env, deps) };
}

const event = (method: string, path: string, opts: { query?: string; headers?: Record<string, string>; body?: string; base64?: boolean } = {}) => ({
  version: '2.0',
  rawPath: path,
  rawQueryString: opts.query ?? '',
  headers: opts.headers ?? {},
  body: opts.body === undefined ? undefined : opts.base64 ? Buffer.from(opts.body).toString('base64') : opts.body,
  isBase64Encoded: Boolean(opts.base64),
  requestContext: { domainName: HOST, http: { method, path, sourceIp: '203.0.113.9' } },
});

const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(Date.now() + 7 * 86_400_000));
const BODY = JSON.stringify({ package: 'hour-2', bookingDate: date, name: 'Pat Renter', email: 'pat@example.com', phone: '405-555-0123', street: '123 Main St', zip: '73118' });

test('settings take only the four keys from the environment, and DEBUG is always off', () => {
  const s = settings({ ...vars, DEBUG: 'true' }, { ...KEYS, DEPOSIT_PERCENT: '100', AWS_SECRET_ACCESS_KEY: 'x' });
  assert.equal(s.DEBUG, 'false');
  assert.equal(s.DEPOSIT_PERCENT, '10', 'the deposit comes from the zip, not the environment');
  assert.equal(s.AWS_SECRET_ACCESS_KEY, undefined, 'nothing else is copied from the environment');
  for (const k of SECRETS) assert.equal(s[k], (KEYS as Record<string, string>)[k]);
  assert.equal(settings(vars, {}).IPOSPAYS_TPN, '', 'a missing key stays empty, so checkout says it is not configured');
});

test('a function URL event becomes the same request the Worker gets', async () => {
  const r = toRequest(event('POST', '/checkout', { query: 'a=1', headers: { origin: SITE, 'content-type': 'application/json' }, body: '{"x":1}', base64: true }));
  assert.equal(r.method, 'POST');
  assert.equal(r.url, `https://${HOST}/checkout?a=1`);
  assert.equal(r.headers.get('Origin'), SITE);
  assert.equal(await r.text(), '{"x":1}', 'a base64 body is decoded');
  const g = toRequest(event('GET', '/status', { body: 'ignored' }));
  assert.equal(g.body, null, 'a GET has no body');
});

test('checkout through Lambda returns the payment page, with CORS for our site', async () => {
  const { run } = setup();
  const res = await run(event('POST', '/checkout', { headers: { origin: SITE, 'content-type': 'application/json', 'content-length': String(BODY.length) }, body: BODY }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['access-control-allow-origin'], SITE);
  assert.equal(res.headers['cache-control'], 'no-store');
  const body = JSON.parse(res.body);
  assert.equal(body.url, PAGE);
  assert.equal(body.amountCents, 800);
});

test('preflight, a foreign site and status through Lambda', async () => {
  const { run } = setup();
  const pre = await run(event('OPTIONS', '/checkout', { headers: { origin: 'https://www.summit4312.com' } }));
  assert.equal(pre.statusCode, 204);
  assert.equal(pre.headers['access-control-allow-origin'], 'https://www.summit4312.com');
  const evil = await run(event('POST', '/checkout', { headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: BODY }));
  assert.equal(evil.statusCode, 403);
  assert.equal(evil.headers['access-control-allow-origin'], undefined);
  const st = await run(event('GET', '/status', { query: 'ref=SUM20261214ABCDEFGH2' }));
  assert.equal(st.statusCode, 200);
  assert.equal(JSON.parse(st.body).status, 'pending');
  const form = await run(event('POST', '/checkout', { headers: { origin: SITE, 'content-type': 'application/x-www-form-urlencoded' }, body: 'package=nope' }));
  assert.equal(form.statusCode, 303);
  assert.equal(form.headers.location, 'https://summit4312.com/book/?pay=check#pay');
});

test('wrong keys: the answer has no detail and the log has no renter details, even if DEBUG was on in the settings', async () => {
  const { run, logs } = setup({ ...KEYS, IPOSPAYS_API_KEY: 'wrong' });
  const res = await run(event('POST', '/checkout', { headers: { origin: SITE, 'content-type': 'application/json' }, body: BODY }));
  assert.equal(res.statusCode, 502);
  assert.deepEqual(JSON.parse(res.body), { error: 'payment_page' });
  const all = logs.join('\n');
  assert.match(all, /AUTH_ERR_004/);
  assert.doesNotMatch(all, /pat@|pat renter|405|main st|wrong|test-secret|Invalid credentials/i);
});

test('missing keys: checkout says which are missing in the log, not in the answer', async () => {
  const { run, logs } = setup({});
  const res = await run(event('POST', '/checkout', { headers: { origin: SITE, 'content-type': 'application/json' }, body: BODY }));
  assert.equal(res.statusCode, 502);
  assert.match(logs.join('\n'), /Not configured: .*IPOSPAYS_TPN/);
});
