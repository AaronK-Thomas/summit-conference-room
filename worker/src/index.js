/**
 * The payment endpoint (Cloudflare Worker "summit-pay"): two routes.
 *
 *   POST /checkout  { package, bookingDate, name, email, phone, street, zip }
 *                   JSON in → { url, ref, amountCents } out. A plain form post (no script) is answered with
 *                   a redirect to the payment page, or back to the Book page if something is wrong.
 *   GET  /status?ref=SUM...  → { ref, status: paid | declined | cancelled | pending | unknown, amountCents, cardBrand, last4 }
 *
 * Only summit4312.com and www.summit4312.com may call it from a browser (ALLOWED_ORIGINS in wrangler.toml).
 */
import { Ipos, IposError } from './ipos.js';
import { allowedOrigin, amountCents, hppRequest, newRef, readStatus, REF_PATTERN, validate } from './pay.js';

/** The secrets set with `wrangler secret put`. Never in the repo. */
export const SECRETS = ['IPOSPAYS_TPN', 'IPOSPAYS_API_KEY', 'IPOSPAYS_SECRET_KEY', 'IPOSPAYS_ECOM_TOKEN'];

/** Biggest request body accepted, in bytes. A real checkout is under 400. */
const MAX_BODY = 4000;

/** Kept for the life of the Worker instance: the iPOSpays sign-in token. */
const tokenCache = {};

export default {
  /** @param {Request} request @param {Record<string, any>} env */
  fetch(request, env) {
    return handle(request, env, {
      // Called through a wrapper: workerd refuses fetch() called as a method of another object.
      fetch: (url, init) => fetch(url, init),
      cache: tokenCache,
      now: () => Date.now(),
      log: (line) => console.log(line),
    });
  },
};

/**
 * @typedef {{ fetch: import('./ipos.js').Fetch, cache: import('./ipos.js').TokenCache, now: () => number, log: (line: string) => void }} Deps
 */

/**
 * @param {Request} request
 * @param {Record<string, any>} env the vars and secrets, plus the rate limiters (wrangler.toml [[ratelimits]])
 * @param {Deps} deps
 * @returns {Promise<Response>}
 */
export async function handle(request, env, deps) {
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  const origin = allowedOrigin(request.headers.get('Origin'), allowed);
  const headers = new Headers({
    Vary: 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'Strict-Transport-Security': 'max-age=31536000',
  });
  if (origin !== null) headers.set('Access-Control-Allow-Origin', origin);

  const url = new URL(request.url);
  const route = url.pathname.replace(/\/+$/, '') || '/';
  const ctx = { env, deps, headers, origin, ip: request.headers.get('CF-Connecting-IP') ?? 'unknown' };

  if (request.method === 'OPTIONS' && (route === '/checkout' || route === '/status')) {
    if (origin === null) return json(ctx, 403, { error: 'origin' });
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type');
    headers.set('Access-Control-Max-Age', '600');
    return new Response(null, { status: 204, headers });
  }
  if (request.method === 'POST' && route === '/checkout') return checkout(ctx, request);
  if (request.method === 'GET' && route === '/status') {
    if (!(await withinLimit(ctx, ctx.env.STATUS_LIMIT))) return json(ctx, 429, { error: 'too_many' });
    return status(ctx, url.searchParams.get('ref') ?? '');
  }
  return json(ctx, 404, { error: 'not_found' });
}

/** @typedef {{ env: Record<string, any>, deps: Deps, headers: Headers, origin: string | null, ip: string }} Ctx */

/**
 * Per-visitor rate limit (Cloudflare's rate limiting binding, keyed by IP address). It slows anyone
 * scripting the endpoint, for example to make payment pages for testing stolen cards. With no binding
 * (the unit tests, wrangler dev without it), everything is allowed.
 * @param {Ctx} ctx @param {{ limit: (o: { key: string }) => Promise<{ success: boolean }> } | undefined} limiter
 */
async function withinLimit(ctx, limiter) {
  if (!limiter) return true;
  const { success } = await limiter.limit({ key: ctx.ip });
  if (!success) log(ctx, 'rate limited');
  return success;
}

/** @param {Ctx} ctx @param {Request} request */
async function checkout(ctx, request) {
  const isJson = (request.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json');
  // A browser always sends Origin on a POST. No Origin, or someone else's, is not our Book page.
  if (ctx.origin === null) return json(ctx, 403, { error: 'origin' });
  if (!(await withinLimit(ctx, ctx.env.CHECKOUT_LIMIT))) return fail(ctx, isJson, 429, { error: 'too_many' });
  // Refuse an oversized body before reading it, when it says how big it is.
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BODY) return fail(ctx, isJson, 400, { error: 'bad_request' });

  const raw = await request.text();
  /** @type {unknown} */
  let input = null;
  if (new TextEncoder().encode(raw).length <= MAX_BODY) {
    if (isJson) {
      try {
        input = JSON.parse(raw);
      } catch {
        input = null;
      }
    } else {
      input = Object.fromEntries(new URLSearchParams(raw));
    }
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return fail(ctx, isJson, 400, { error: 'bad_request' });

  const today = todayInOkc(ctx.deps.now());
  const check = validate(input, today);
  if (!check.ok) return fail(ctx, isJson, 422, { error: 'invalid', fields: check.errors });
  const v = /** @type {Record<string, string>} */ (check.value);

  const percent = Number.parseInt(ctx.env.DEPOSIT_PERCENT, 10);
  const amount = amountCents(v.package, percent);
  const ref = newRef(today);

  let pageUrl;
  try {
    assertConfigured(ctx.env);
    const body = hppRequest(v, ref, amount, { tpn: ctx.env.IPOSPAYS_TPN, siteUrl: ctx.env.SITE_URL, depositPercent: percent });
    pageUrl = await new Ipos(ctx.env, ctx.deps).createPaymentPage(body);
  } catch (e) {
    log(ctx, `checkout ${ref} ${v.package} ${amount}c: ${forLog(ctx, e)}`);
    return fail(ctx, isJson, 502, { error: 'payment_page', ...debug(ctx, e) });
  }

  log(ctx, `checkout ${ref} ${v.package} ${amount}c: payment page created`);
  if (isJson) return json(ctx, 200, { url: pageUrl, ref, amountCents: amount });
  ctx.headers.set('Location', pageUrl);
  return new Response(null, { status: 303, headers: ctx.headers });
}

/** @param {Ctx} ctx @param {string} ref */
async function status(ctx, ref) {
  if (!REF_PATTERN.test(ref)) return json(ctx, 400, { error: 'ref' });
  let result;
  try {
    assertConfigured(ctx.env);
    result = readStatus(await new Ipos(ctx.env, ctx.deps).queryStatus(ref));
  } catch (e) {
    log(ctx, `status ${ref}: ${forLog(ctx, e)}`);
    return json(ctx, 502, { error: 'status', ...debug(ctx, e) });
  }
  log(ctx, `status ${ref}: ${result.status}`);
  return json(ctx, 200, { ref, ...result });
}

/** Names (never values) of any secret that hasn't been set, so setup mistakes say what is missing. */
function assertConfigured(/** @type {Record<string, any>} */ env) {
  const missing = SECRETS.filter((k) => !env[k]);
  if (missing.length) throw new Error(`Not configured: missing ${missing.join(', ')}`);
}

/**
 * A JSON error, or for a plain form post, back to the Book page's Pay step with a flag.
 * @param {Ctx} ctx @param {boolean} isJson @param {number} code @param {object} body
 */
function fail(ctx, isJson, code, body) {
  if (isJson) return json(ctx, code, body);
  const site = (ctx.env.SITE_URL ?? '').replace(/\/+$/, '');
  ctx.headers.set('Location', `${site}/book/?pay=${code === 422 ? 'check' : 'error'}#pay`);
  return new Response(null, { status: 303, headers: ctx.headers });
}

/** iPOSpays' exact error, only while DEBUG is "true" in wrangler.toml (for setup). */
function debug(/** @type {Ctx} */ ctx, /** @type {unknown} */ e) {
  return ctx.env.DEBUG === 'true' ? { detail: message(e) } : {};
}

/** @param {unknown} e */
const message = (e) => (e instanceof Error ? e.message : String(e));

/**
 * What goes in the log about a failure. iPOSpays' answer can repeat what was sent to it (the renter's
 * name, email, phone), so the log keeps only its HTTP status and error codes. While DEBUG is on, for
 * setup, the whole message is logged.
 * @param {Ctx} ctx @param {unknown} e
 */
function forLog(ctx, e) {
  if (ctx.env.DEBUG === 'true' || !(e instanceof IposError)) return message(e);
  let codes = '';
  try {
    const j = JSON.parse(e.body);
    codes = ['errorCode', 'responseCode', 'code']
      .map((k) => (typeof j?.[k] === 'string' || typeof j?.[k] === 'number' ? String(j[k]).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) : ''))
      .filter(Boolean)
      .join(' ');
  } catch {
    // not JSON: the status alone
  }
  return `${e.step} failed: HTTP ${e.httpStatus}${codes ? ` ${codes}` : ''}`;
}

/** @param {Ctx} ctx @param {number} code @param {object} body */
function json(ctx, code, body) {
  ctx.headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status: code, headers: ctx.headers });
}

/** Today's date in Oklahoma City, YYYY-MM-DD. */
function todayInOkc(/** @type {number} */ nowMs) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(nowMs));
  const get = (/** @type {string} */ t) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * One line per payment step, in the Worker's logs (Cloudflare dashboard → the Worker → Logs, or
 * `wrangler tail`). References, packages and amounts only: never a name, email, card or key.
 * @param {Ctx} ctx @param {string} line
 */
function log(ctx, line) {
  ctx.deps.log(line);
}
