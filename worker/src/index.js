/**
 * The payment and booking endpoint ("summit-pay", on AWS Lambda: lambda.js).
 *
 *   GET  /slots?package=hour-2&date=2026-12-14  → { date, package, times: ["08:00", ...] }
 *                   Open start times. Only when calendar booking is on (below).
 *   POST /checkout  { package, bookingDate, startTime?, name, email, phone, street, zip }
 *                   JSON in → { url, ref, amountCents } out. A plain form post (no script) is answered with
 *                   a redirect to the payment page, or back to the Book page if something is wrong.
 *                   With calendar booking on, startTime is required and the time is held while they pay.
 *   GET  /status?ref=SUM...  → { ref, status: paid | declined | cancelled | pending | unknown, amountCents,
 *                   cardBrand, last4, booking? }
 *   POST /notify?ref=SUM...  iPOSpays' notice that a payment finished. Only with a store (below).
 *   POST /release?ref=SUM... The renter is back from the card page without paying (the failed and cancelled
 *                   pages): their held time is let go at once, so they can try the same time again.
 *                   Only with a store; iPOSpays is asked first, and a payment that went through is booked.
 *
 * What is on depends on what the function has (all off on Cloudflare and in most tests):
 *   - a store (DynamoDB: aws.js) keeps each checkout's details under its reference, and /notify is served;
 *   - plus sendEmail (SES): Rise is emailed once per paid deposit;
 *   - plus the Google sign-in (google.js): renters pick an open time, it is held while they pay, and a paid
 *     booking is added to the summit@ calendar with the renter invited.
 * "Paid" only ever comes from iPOSpays' own status, never from anything a browser or a notice sends.
 *
 * Only summit4312.com and www.summit4312.com may call it from a browser (ALLOWED_ORIGINS in wrangler.toml).
 */
import { Calendar, GoogleError, googleConfigured } from './google.js';
import { Ipos, IposError } from './ipos.js';
import { allowedOrigin, amountCents, bookingDetails, hppRequest, newRef, paidEmail, readStatus, REF_PATTERN, validate } from './pay.js';
import { endTime, GAP_MIN, isBookableDay, openStarts, span, startsFor, units } from './slots.js';

/** The secrets set on the function. Never in the repo. */
export const SECRETS = ['IPOSPAYS_TPN', 'IPOSPAYS_API_KEY', 'IPOSPAYS_SECRET_KEY', 'IPOSPAYS_ECOM_TOKEN'];

/** Biggest request body accepted, in bytes. A real checkout is under 400. */
const MAX_BODY = 4000;

/** How long a chosen time is held while the renter pays. */
export const HOLD_MS = 30 * 60_000;
const GAP_MS = GAP_MIN * 60_000;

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
 * @typedef {ReturnType<typeof bookingDetails> & { placed?: 'added' | 'conflict' }} Booking
 * @typedef {{
 *   save: (ref: string, booking: Booking) => Promise<void>,
 *   get: (ref: string) => Promise<(Booking & { emailedAt?: number, placing?: number }) | null>,
 *   claim: (ref: string, field: string) => Promise<Booking | null>,
 *   release: (ref: string, field: string) => Promise<void>,
 *   setPlaced: (ref: string, placed: 'added' | 'conflict') => Promise<void>,
 *   hold: (ref: string, unitKeys: string[], until: number) => Promise<boolean>,
 *   releaseHold: (ref: string, unitKeys: string[]) => Promise<void>,
 *   held: (date: string) => Promise<{ start: number, end: number }[]>,
 * }} Store where checkouts wait until paid, and where times are held (DynamoDB: aws.js).
 *   claim() sets a field once and returns the booking only to the first caller; release() undoes it.
 *   hold() locks half-hour units for one reference with conditional writes in one transaction: false if
 *   any is held by someone else and not expired.
 * @typedef {{
 *   fetch: import('./ipos.js').Fetch, cache: Record<string, any>, now: () => number, log: (line: string) => void,
 *   store?: Store, sendEmail?: (subject: string, text: string) => Promise<void>,
 * }} Deps
 */

/**
 * @param {Request} request
 * @param {Record<string, any>} env the vars and secrets, plus the rate limiters (wrangler.toml [[ratelimits]])
 * @param {Deps} deps
 * @returns {Promise<Response>}
 */
export async function handle(request, env, deps) {
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((/** @type {string} */ o) => o.trim()).filter(Boolean);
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
  const q = (/** @type {string} */ k) => url.searchParams.get(k) ?? '';

  if (request.method === 'OPTIONS' && ['/checkout', '/status', '/slots', '/release'].includes(route)) {
    if (origin === null) return json(ctx, 403, { error: 'origin' });
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type');
    headers.set('Access-Control-Max-Age', '600');
    return new Response(null, { status: 204, headers });
  }
  if (request.method === 'POST' && route === '/checkout') return checkout(ctx, request);
  if (request.method === 'GET' && route === '/status') {
    if (!(await withinLimit(ctx, ctx.env.STATUS_LIMIT))) return json(ctx, 429, { error: 'too_many' });
    return status(ctx, q('ref'));
  }
  if (request.method === 'GET' && route === '/slots' && calendarOn(ctx)) {
    if (!(await withinLimit(ctx, ctx.env.STATUS_LIMIT))) return json(ctx, 429, { error: 'too_many' });
    return slots(ctx, q('package'), q('date'));
  }
  if ((request.method === 'POST' || request.method === 'GET') && route === '/notify' && ctx.deps.store) {
    if (!(await withinLimit(ctx, ctx.env.STATUS_LIMIT))) return json(ctx, 429, { error: 'too_many' });
    return notify(ctx, q('ref'));
  }
  if (request.method === 'POST' && route === '/release' && ctx.deps.store) {
    if (ctx.origin === null) return json(ctx, 403, { error: 'origin' });
    if (!(await withinLimit(ctx, ctx.env.STATUS_LIMIT))) return json(ctx, 429, { error: 'too_many' });
    return release(ctx, q('ref'));
  }
  return json(ctx, 404, { error: 'not_found' });
}

/** @typedef {{ env: Record<string, any>, deps: Deps, headers: Headers, origin: string | null, ip: string }} Ctx */

/**
 * Calendar booking is on when there is a store, the Google sign-in is set, and BOOK_ON_SITE is "true".
 * The last is turned on together with the site's pickTimeOnSite: while the site's form sends no time,
 * checkout must not ask for one.
 */
const calendarOn = (/** @type {Ctx} */ ctx) => Boolean(ctx.deps.store) && googleConfigured(ctx.env) && ctx.env.BOOK_ON_SITE === 'true';
const store = (/** @type {Ctx} */ ctx) => /** @type {Store} */ (ctx.deps.store);
const calendar = (/** @type {Ctx} */ ctx) => new Calendar(ctx.env, ctx.deps);

/**
 * Per-visitor rate limit (Cloudflare's rate limiting binding, keyed by IP address). With no binding
 * (Lambda, the unit tests), everything is allowed; on Lambda the reserved concurrency caps it instead.
 * @param {Ctx} ctx @param {{ limit: (o: { key: string }) => Promise<{ success: boolean }> } | undefined} limiter
 */
async function withinLimit(ctx, limiter) {
  if (!limiter) return true;
  const { success } = await limiter.limit({ key: ctx.ip });
  if (!success) log(ctx, 'rate limited');
  return success;
}

/**
 * Open start times for one length on one day: the room's rules, minus the calendar's busy times (with
 * the gap around them), minus times other renters are paying for right now.
 * @param {Ctx} ctx @param {string} pkg @param {string} date
 */
async function slots(ctx, pkg, date) {
  if (!startsFor(pkg).length) return json(ctx, 400, { error: 'package' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(ctx, 400, { error: 'date' });
  const today = todayInOkc(ctx.deps.now());
  if (!isBookableDay(date, today)) return json(ctx, 200, { date, package: pkg, times: [] });
  try {
    const dayStart = span('hour-1', date, '08:00').start - GAP_MS;
    const dayEnd = span('hour-1', date, '16:00').end + GAP_MS;
    const [busy, held] = await Promise.all([calendar(ctx).busy(dayStart, dayEnd), store(ctx).held(date)]);
    return json(ctx, 200, { date, package: pkg, times: openStarts(pkg, date, today, busy, held) });
  } catch (e) {
    log(ctx, `slots ${date}: ${forLog(ctx, e)}`);
    return json(ctx, 502, { error: 'slots' });
  }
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
  const withCalendar = calendarOn(ctx);
  /** @type {Record<string, string>} */
  const errors = check.ok ? {} : { ...check.errors };
  const startTime = typeof (/** @type {any} */ (input).startTime) === 'string' ? /** @type {any} */ (input).startTime.trim() : '';
  if (withCalendar) {
    const v0 = /** @type {any} */ (check.ok ? check.value : input);
    if (!errors.bookingDate && !isBookableDay(String(v0.bookingDate ?? '').trim(), today)) {
      errors.bookingDate = 'Choose a weekday from tomorrow to 90 days ahead.';
    }
    if (!errors.package && !startsFor(String(v0.package ?? '').trim()).includes(startTime)) errors.startTime = 'Choose a time.';
  }
  if (Object.keys(errors).length) return fail(ctx, isJson, 422, { error: 'invalid', fields: errors });
  const v = /** @type {Record<string, string>} */ (/** @type {{ value: Record<string, string> }} */ (check).value);

  const percent = Number.parseInt(ctx.env.DEPOSIT_PERCENT, 10);
  const amount = amountCents(v.package, percent);
  const ref = newRef(today);
  const booking = bookingDetails(v, amount, withCalendar ? startTime : undefined);
  /** @type {string[]} */
  let lockedUnits = [];

  if (withCalendar) {
    // The time must still be free on the calendar and not being paid for by someone else; then it is
    // held for this reference while they pay.
    const s = span(v.package, v.bookingDate, startTime);
    try {
      const busy = await calendar(ctx).busy(s.start - GAP_MS, s.blockedUntil);
      const keys = units(v.package, v.bookingDate, startTime);
      if (busy.length || !(await store(ctx).hold(ref, keys, ctx.deps.now() + HOLD_MS))) {
        log(ctx, `checkout ${ref} ${v.package}: time taken`);
        return fail(ctx, isJson, 409, { error: 'taken' });
      }
      lockedUnits = keys;
    } catch (e) {
      log(ctx, `checkout ${ref}: could not hold the time: ${forLog(ctx, e)}`);
      return fail(ctx, isJson, 502, { error: 'calendar' });
    }
  }

  // Keep the details under the reference before the payment page exists, so iPOSpays' notice can't
  // arrive first. Without calendar booking a failure here only costs the paid email.
  let notifyUrl;
  if (ctx.deps.store) {
    try {
      await store(ctx).save(ref, booking);
      notifyUrl = `${new URL(request.url).origin}/notify?ref=${ref}`;
    } catch (e) {
      log(ctx, `checkout ${ref}: booking not saved: ${errorName(e)}`);
      if (withCalendar) {
        await store(ctx).releaseHold(ref, lockedUnits).catch(() => {});
        return fail(ctx, isJson, 502, { error: 'payment_page' });
      }
    }
  }

  let pageUrl;
  try {
    assertConfigured(ctx.env);
    const body = hppRequest(v, ref, amount, { tpn: ctx.env.IPOSPAYS_TPN, siteUrl: ctx.env.SITE_URL, depositPercent: percent, notifyUrl });
    pageUrl = await new Ipos(ctx.env, ctx.deps).createPaymentPage(body);
  } catch (e) {
    log(ctx, `checkout ${ref} ${v.package} ${amount}c: ${forLog(ctx, e)}`);
    if (lockedUnits.length) await store(ctx).releaseHold(ref, lockedUnits).catch(() => {});
    return fail(ctx, isJson, 502, { error: 'payment_page', ...debug(ctx, e) });
  }

  log(ctx, `checkout ${ref} ${v.package} ${amount}c: payment page created${lockedUnits.length ? ', time held' : ''}`);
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
  const booked = result.status === 'paid' ? await whenPaid(ctx, ref, result) : null;
  if (result.status === 'declined' || result.status === 'cancelled') await releaseUnpaid(ctx, ref);
  return json(ctx, 200, { ref, ...result, ...(booked ? { booking: booked } : {}) });
}

/**
 * iPOSpays' notice that a payment finished (postAPI). What it sends is never trusted: only a reference we
 * still have is looked up, and nothing happens unless iPOSpays' own status says paid. The answer is the
 * same either way, so it tells a caller nothing.
 * @param {Ctx} ctx @param {string} ref
 */
async function notify(ctx, ref) {
  if (!REF_PATTERN.test(ref)) return json(ctx, 400, { error: 'ref' });
  try {
    const b = await store(ctx).get(ref);
    if (b && !(b.emailedAt && (b.placed || !b.start))) {
      assertConfigured(ctx.env);
      const result = readStatus(await new Ipos(ctx.env, ctx.deps).queryStatus(ref));
      log(ctx, `notify ${ref}: ${result.status}`);
      if (result.status === 'paid') await whenPaid(ctx, ref, result);
    }
  } catch (e) {
    log(ctx, `notify ${ref}: ${forLog(ctx, e)}`);
  }
  return json(ctx, 200, { received: true });
}

/**
 * The renter came back from the card page without paying. iPOSpays is asked what happened: paid is
 * booked as usual (they may have paid after all); anything else lets their held time go, so a retry with
 * a new reference isn't refused as "taken" by their own first try. If they then go back and pay on the
 * old card page anyway, the paid steps hold the time again, or report a conflict if it was taken.
 * The answer says only whether the time was let go.
 * @param {Ctx} ctx @param {string} ref
 */
async function release(ctx, ref) {
  if (!REF_PATTERN.test(ref)) return json(ctx, 400, { error: 'ref' });
  try {
    const b = await store(ctx).get(ref);
    if (!b?.start || b.placed) return json(ctx, 200, { released: false });
    assertConfigured(ctx.env);
    const result = readStatus(await new Ipos(ctx.env, ctx.deps).queryStatus(ref));
    log(ctx, `release ${ref}: ${result.status}`);
    if (result.status === 'paid') {
      await whenPaid(ctx, ref, result);
      return json(ctx, 200, { released: false });
    }
    return json(ctx, 200, { released: await releaseUnpaid(ctx, ref, b) });
  } catch (e) {
    log(ctx, `release ${ref}: ${forLog(ctx, e)}`);
    return json(ctx, 200, { released: false });
  }
}

/**
 * Lets go of the time held for a reference that iPOSpays says is not paid. Never one already booked.
 * Never fails the request it rides on.
 * @param {Ctx} ctx @param {string} ref @param {(Booking & { placing?: number }) | null} [known]
 */
async function releaseUnpaid(ctx, ref, known) {
  if (!ctx.deps.store) return false;
  try {
    const b = known ?? (await store(ctx).get(ref));
    if (!b?.start || b.placed || b.placing) return false;
    await store(ctx).releaseHold(ref, units(b.package, b.bookingDate, b.start));
    log(ctx, `release ${ref}: time let go`);
    return true;
  } catch (e) {
    log(ctx, `release ${ref}: hold kept: ${errorName(e)}`);
    return false;
  }
}

/**
 * Everything that follows a confirmed payment, each step once however many times "paid" is seen (the
 * renter's return, a refresh, iPOSpays' notice): put the booking on the calendar, then email Rise. A step
 * that fails is let go, so the next sighting tries again. Never fails the request it rides on.
 * Returns the booked time for the renter's page, when there is one.
 * @param {Ctx} ctx @param {string} ref @param {ReturnType<typeof readStatus>} result
 * @returns {Promise<{ date: string, start: string, end: string, package: string, placed: 'added' | 'conflict' | 'pending' } | null>}
 */
async function whenPaid(ctx, ref, result) {
  if (!ctx.deps.store) return null;
  /** @type {(Booking & { emailedAt?: number }) | null} */
  let b = null;
  try {
    b = await store(ctx).get(ref);
  } catch (e) {
    log(ctx, `paid ${ref}: could not read the booking: ${errorName(e)}`);
    return null;
  }
  if (!b) return null;

  let placed = b.placed;
  if (b.start && !placed && googleConfigured(ctx.env)) {
    // A booking that was given a time is still placed if BOOK_ON_SITE has been turned off since.
    let mine = null;
    try {
      mine = await store(ctx).claim(ref, 'placing');
      if (mine) {
        placed = await place(ctx, ref, b);
        await store(ctx).setPlaced(ref, placed);
        log(ctx, `paid ${ref}: calendar ${placed}`);
      }
    } catch (e) {
      log(ctx, `paid ${ref}: calendar not updated yet: ${forLog(ctx, e)}`);
      if (mine) await store(ctx).release(ref, 'placing').catch(() => {});
      placed = undefined;
    }
  }

  // Rise's email waits for the calendar step, so it can say whether the booking is on the calendar.
  if (ctx.deps.sendEmail && (placed || !b.start) && !b.emailedAt) {
    let claimed = null;
    try {
      claimed = await store(ctx).claim(ref, 'emailedAt');
      if (claimed) {
        const { subject, text } = paidEmail(ref, { ...claimed, placed }, result);
        await ctx.deps.sendEmail(subject, text);
        log(ctx, `paid email ${ref}: sent`);
      }
    } catch (e) {
      log(ctx, `paid email ${ref}: not sent: ${errorName(e)}`);
      if (claimed) await store(ctx).release(ref, 'emailedAt').catch(() => {});
    }
  }

  return b.start ? { date: b.bookingDate, start: b.start, end: endTime(b.package, b.start), package: b.package, placed: placed ?? 'pending' } : null;
}

/**
 * Puts a paid booking on the calendar. The hold is kept until the booking ends, so nobody can take the
 * time while Google catches up. If the hold was lost (they paid after it ran out and someone else took
 * the time) or the calendar now has something there, it is a conflict for Rise to sort out with the
 * renter, never a double booking.
 * @param {Ctx} ctx @param {string} ref @param {Booking} b
 * @returns {Promise<'added' | 'conflict'>}
 */
async function place(ctx, ref, b) {
  const start = /** @type {string} */ (b.start);
  const s = span(b.package, b.bookingDate, start);
  if (!(await store(ctx).hold(ref, units(b.package, b.bookingDate, start), s.blockedUntil))) return 'conflict';
  const cal = calendar(ctx);
  if (await cal.hasBooking(ref)) return 'added';
  if ((await cal.busy(s.start - GAP_MS, s.blockedUntil)).length) return 'conflict';
  const e = paidEmail(ref, b, { amountCents: null, cardBrand: null, last4: null });
  await cal.addBooking(ref, {
    summary: `Summit room: ${b.name}`,
    description: e.text.split('\n').filter((l) => !/^Card:/.test(l)).join('\n'),
    start: s.start,
    end: s.end,
    email: b.email,
    name: b.name,
  });
  return 'added';
}

/** An error's name and AWS code only: AWS messages can repeat what was sent (the renter's details). */
function errorName(/** @type {unknown} */ e) {
  if (!(e instanceof Error)) return 'error';
  const code = /** @type {{ Code?: unknown, code?: unknown }} */ (e).Code ?? /** @type {{ code?: unknown }} */ (e).code;
  return [e.name, typeof code === 'string' ? code : ''].filter(Boolean).join(' ').replace(/[^A-Za-z0-9_ .-]/g, '').slice(0, 80);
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
  const flag = code === 422 ? 'check' : code === 409 ? 'taken' : 'error';
  ctx.headers.set('Location', `${site}/book/?pay=${flag}#pay`);
  return new Response(null, { status: 303, headers: ctx.headers });
}

/** iPOSpays' exact error, only while DEBUG is "true" in wrangler.toml (for setup). */
function debug(/** @type {Ctx} */ ctx, /** @type {unknown} */ e) {
  return ctx.env.DEBUG === 'true' ? { detail: message(e) } : {};
}

/** @param {unknown} e */
const message = (e) => (e instanceof Error ? e.message : String(e));

/**
 * What goes in the log about a failure. iPOSpays' and Google's answers can repeat what was sent to them
 * (the renter's name, email, phone), so the log keeps only the HTTP status and error codes. While DEBUG
 * is on, for setup, the whole message is logged.
 * @param {Ctx} ctx @param {unknown} e
 */
function forLog(ctx, e) {
  if (ctx.env.DEBUG === 'true') return message(e);
  const safe = (/** @type {unknown} */ x) => (typeof x === 'string' || typeof x === 'number' ? String(x).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) : '');
  if (e instanceof IposError) {
    let codes = '';
    try {
      const j = JSON.parse(e.body);
      codes = ['errorCode', 'responseCode', 'code'].map((k) => safe(j?.[k])).filter(Boolean).join(' ');
    } catch {
      // not JSON: the status alone
    }
    return `${e.step} failed: HTTP ${e.httpStatus}${codes ? ` ${codes}` : ''}`;
  }
  if (e instanceof GoogleError) {
    let codes = '';
    try {
      const j = JSON.parse(e.body);
      codes = [typeof j?.error === 'string' ? j.error : j?.error?.status, j?.error?.errors?.[0]?.reason].map(safe).filter(Boolean).join(' ');
    } catch {
      codes = e.httpStatus === 0 ? safe(e.body.replace(/^network error: /, '')) : '';
    }
    return `${e.step} failed: HTTP ${e.httpStatus}${codes ? ` ${codes}` : ''}`;
  }
  return errorName(e) === 'Error' ? message(e) : errorName(e);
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
 * One line per step, in the function's log (CloudWatch). References, packages and amounts only: never a
 * name, email, card or key.
 * @param {Ctx} ctx @param {string} line
 */
function log(ctx, line) {
  ctx.deps.log(line);
}
