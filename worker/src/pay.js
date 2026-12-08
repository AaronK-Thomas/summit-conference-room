/**
 * The rules for taking a payment: what each booking costs, what a valid request looks like, and how
 * iPOSpays' answers are read. No network and no globals here, so tests/unit/worker-pay.test.ts can check
 * all of it.
 *
 * Money is whole cents everywhere. The browser never sends an amount: it names a package, and the price
 * comes from PRICES below.
 */

import { clock, endTime } from './slots.js';

/**
 * The room's prices in whole cents (Christi, 2026-11-25: $40 an hour, $140 a half day, $275 all day).
 * The site shows the same prices from src/content/site.ts; tests/unit/payments.test.ts fails if the two
 * ever differ.
 */
export const PRICES = Object.freeze({
  'hour-1': { cents: 4000, label: '1 hour' },
  'hour-2': { cents: 8000, label: '2 hours' },
  'hour-3': { cents: 12000, label: '3 hours' },
  'half-day': { cents: 14000, label: 'Half day' },
  'full-day': { cents: 27500, label: 'Full day' },
});

/** How far ahead a booking can be (the Google booking pages open 90 days ahead; a little slack). */
export const MAX_DAYS_AHEAD = 120;

/**
 * Our reference: SUM + the date + 9 random capitals and digits. 20 characters, letters and digits only:
 * iPOSpays takes at most 20 in practice, though its docs say 42 (a sandbox-tested integration, 2026-10-08).
 */
export const REF_PATTERN = /^SUM\d{8}[A-Z0-9]{9}$/;

const DAY_MS = 86_400_000;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** @param {string} pkg */
const isPackage = (pkg) => Object.hasOwn(PRICES, pkg);

/**
 * What the card is charged for a package: the deposit share of its price, rounded to the nearest cent.
 * @param {string} pkg
 * @param {number} depositPercent
 */
export function amountCents(pkg, depositPercent) {
  if (!isPackage(pkg)) throw new RangeError(`Unknown package: ${pkg}`);
  if (!Number.isInteger(depositPercent) || depositPercent < 1 || depositPercent > 100) {
    throw new RangeError(`DEPOSIT_PERCENT must be 1 to 100, got ${depositPercent}`);
  }
  return Math.floor((PRICES[/** @type {keyof PRICES} */ (pkg)].cents * depositPercent + 50) / 100);
}

/** A YYYY-MM-DD date as milliseconds at UTC midnight, or null if it isn't a real date. */
function dateMs(/** @type {string} */ s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ms).toISOString().slice(0, 10) === s ? ms : null;
}

/** Printable text of a sensible length: no control characters, no markup brackets. */
function text(/** @type {string} */ t, /** @type {number} */ min, /** @type {number} */ max) {
  const len = [...t].length;
  return len >= min && len <= max && !/[\x00-\x1F\x7F<>]/u.test(t);
}

const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/**
 * Checks a checkout request. Returns { ok: true, value: cleaned fields } or { ok: false, errors: { field: message } }.
 * `today` is today's date in Oklahoma City (YYYY-MM-DD).
 * @param {unknown} input
 * @param {string} today
 */
export function validate(input, today) {
  const src = /** @type {Record<string, unknown>} */ (input && typeof input === 'object' && !Array.isArray(input) ? input : {});
  const s = (/** @type {string} */ k) => {
    const v = Object.hasOwn(src, k) ? src[k] : undefined;
    return typeof v === 'string' ? v.replace(/\s+/gu, ' ').trim() : '';
  };
  /** @type {Record<string, string>} */
  const errors = {};
  /** @type {Record<string, string>} */
  const v = {};

  v.package = s('package');
  if (!isPackage(v.package)) errors.package = 'Choose what you booked.';

  v.bookingDate = s('bookingDate');
  const date = dateMs(v.bookingDate);
  const first = dateMs(today) ?? 0;
  if (date === null) {
    errors.bookingDate = 'Enter the date you booked.';
  } else if (date < first || date > first + MAX_DAYS_AHEAD * DAY_MS) {
    errors.bookingDate = 'Enter the date you booked, from today on.';
  }

  v.name = s('name');
  if (!text(v.name, 2, 80)) errors.name = 'Enter the name on the booking.';

  v.email = s('email');
  if (v.email.length > 120 || !EMAIL.test(v.email)) errors.email = 'Enter an email address like name@example.com.';

  let digits = s('phone').replace(/\D/g, '');
  if (digits.length === 11 && digits[0] === '1') digits = digits.slice(1);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) errors.phone = 'Enter a 10-digit US phone number.';
  v.phone = `+1${digits}`;

  v.street = s('street');
  if (!text(v.street, 3, 100) || !/\d/.test(v.street)) {
    errors.street = 'Enter the street address on your card’s statement, with the number.';
  }

  v.zip = s('zip');
  if (!/^\d{5}(-\d{4})?$/.test(v.zip)) errors.zip = 'Enter a 5-digit ZIP code.';

  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: v };
}

/**
 * A new reference for one payment: SUM, today's date in Oklahoma City, then 9 random capitals and digits.
 * @param {string} today
 */
export function newRef(today) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 characters, so `byte & 31` has no bias
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return `SUM${today.replaceAll('-', '')}${[...bytes].map((b) => alphabet[b & 31]).join('')}`;
}

/**
 * "Conference room 2 hours Fri Dec 12 2026 10 percent deposit". Letters, digits and spaces only: iPOSpays
 * refuses personalization text with "$" or "." in it.
 * @param {string} pkg
 * @param {string} bookingDate
 * @param {number} depositPercent
 */
export function description(pkg, bookingDate, depositPercent) {
  const d = new Date(dateMs(bookingDate) ?? 0);
  const day = `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ${d.getUTCFullYear()}`;
  const what = depositPercent === 100 ? 'paid in full' : `${depositPercent} percent deposit`;
  return `Conference room ${PRICES[/** @type {keyof PRICES} */ (pkg)].label.toLowerCase()} ${day} ${what}`;
}

/**
 * The street number for address verification: the digits at the start of the street line.
 * @param {string} street
 */
export function streetNo(street) {
  return /^\s*(\d+)/.exec(street)?.[1] ?? street.replace(/\D/g, '');
}

/**
 * The payment-page request body (docs.ipospays.com/hosted-payment-page).
 * @param {Record<string, string>} v the cleaned fields from validate()
 * @param {string} ref
 * @param {number} cents
 * @param {{ tpn: string, siteUrl: string, depositPercent: number, notifyUrl?: string }} config notifyUrl:
 *   where iPOSpays tells us a payment finished (POST /notify on this endpoint), only when paid emails are on.
 */
export function hppRequest(v, ref, cents, config) {
  const site = config.siteUrl.replace(/\/+$/, '');
  const back = (/** @type {string} */ page) => `${site}/payment/${page}/?ref=${ref}`;
  return {
    merchantAuthentication: {
      merchantId: config.tpn,
      transactionReferenceId: ref,
    },
    transactionRequest: {
      transactionType: 1,
      amount: String(cents),
      calculateFee: false,
      calculateTax: false,
      tipsInputPrompt: false,
      expiry: 1,
    },
    notificationOption: {
      notifyByRedirect: true,
      returnUrl: back('complete'),
      failureUrl: back('failed'),
      cancelUrl: back('cancelled'),
      ...(config.notifyUrl ? { notifyByPOST: true, postAPI: config.notifyUrl } : {}),
    },
    preferences: {
      integrationType: 1,
      avsVerification: true,
      eReceipt: true,
      eReceiptInputPrompt: false,
      customerName: v.name,
      customerEmail: v.email,
      customerMobile: v.phone,
      requestCardToken: false,
      shortenURL: false,
      sendPaymentLink: false,
      integrationVersion: 'v2',
    },
    avs: {
      Zip: v.zip,
      StreetNo: streetNo(v.street),
    },
    personalization: {
      merchantName: 'Summit by Rise Concepts',
      description: description(v.package, v.bookingDate, config.depositPercent),
      payNowButtonText: 'Pay now',
    },
  };
}

/**
 * Is this an iPOSpays payment page we may send the renter to? Only https on an ipospays.com host.
 * @param {unknown} url
 */
export function isPaymentPageUrl(url) {
  if (typeof url !== 'string' || url.length > 2048) return false;
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  return u.protocol === 'https:' && (host === 'ipospays.com' || host.endsWith('.ipospays.com'));
}

/**
 * The CORS origin to echo back, or null when the request's origin isn't one of ours.
 * @param {string | null} origin
 * @param {string[]} allowed
 */
export function allowedOrigin(origin, allowed) {
  return origin !== null && allowed.includes(origin) ? origin : null;
}

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

/**
 * Reads a queryPaymentStatus answer. The only source of truth for "paid": the query string iPOSpays adds
 * to the return page can be typed by anyone.
 *
 * The docs show { iposHPResponse: {...} }; the sandbox has been seen answering { status, data: {...} }
 * instead, with { status: "Pending", data: {} } until the payment settles. All three shapes are read.
 *
 * Returns status (paid | declined | cancelled | pending | unknown) and, when given, the amount in cents,
 * the card brand and its last four digits.
 * @param {unknown} input
 */
export function readStatus(input) {
  const body = isObject(input) ? input : {};
  const data = isObject(body.data) ? body.data : {};
  const r0 = body.iposHPResponse ?? body.iposhpresponse ?? data.iposHPResponse ?? (Object.keys(data).length ? data : body);
  const r = isObject(r0) ? r0 : {};
  const str = (/** @type {unknown} */ x) => (typeof x === 'string' || typeof x === 'number' ? String(x) : '');
  const code = str(r.responseCode);
  const message = `${str(r.responseMessage)} ${str(r.errResponseMessage)}`.toLowerCase();
  const outer = typeof body.status === 'string' ? body.status.toLowerCase() : '';

  let status;
  if (code === '200') status = 'paid';
  else if (message.includes('cancel')) status = 'cancelled';
  else if (message.includes('declin') || message.includes('reject') || code !== '') status = 'declined';
  else if (outer === 'pending' || code === '') status = 'pending';
  else status = 'unknown';

  const last4 = str(r.cardLast4Digit);
  return {
    status,
    amountCents: cents(r.totalAmount ?? r.amount),
    cardBrand: clean(str(r.cardType)),
    last4: /^\d{4}$/.test(last4) ? last4 : null,
  };
}

/**
 * iPOSpays amounts are whole cents ("8000" is $80), as seen in the sandbox. Anything with a point in it is
 * left out rather than guessed at, so a format change shows no amount instead of a wrong one.
 * @param {unknown} v
 */
function cents(v) {
  return (typeof v === 'string' || (typeof v === 'number' && Number.isInteger(v))) && /^\d{1,9}$/.test(String(v))
    ? Number(v)
    : null;
}

/** @param {string} s */
function clean(s) {
  const t = s.replace(/[^A-Za-z ]/g, '').trim();
  return t === '' ? null : t.slice(0, 30);
}

/**
 * The booking details kept until the deposit is paid, for the email to Rise. Only what the email needs.
 * @param {Record<string, string>} v the cleaned fields from validate() @param {number} amount cents charged
 * @param {string} [start] the chosen time (HH:MM), when renters pick a time on the site
 * @returns {{ package: string, bookingDate: string, start?: string, name: string, email: string, phone: string, amountCents: number }}
 */
export function bookingDetails(v, amount, start) {
  return { package: v.package, bookingDate: v.bookingDate, ...(start ? { start } : {}), name: v.name, email: v.email, phone: v.phone, amountCents: amount };
}

/** @param {number} c */
const dollars = (c) => `$${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;

/**
 * The email to Rise when a deposit is paid (and the description on the calendar event). Plain text. Line
 * breaks are taken out of every value.
 * @param {string} ref
 * @param {{ package: string, bookingDate: string, start?: string, name: string, email: string, phone: string, amountCents: number, placed?: 'added' | 'conflict' }} b
 *   start: the booked time (HH:MM) when renters pick a time on the site; placed: what happened on the calendar
 * @param {{ amountCents: number | null, cardBrand: string | null, last4: string | null }} paid what iPOSpays reported
 */
export function paidEmail(ref, b, paid) {
  const one = (/** @type {unknown} */ x) => String(x ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  const pkg = isPackage(b.package) ? PRICES[/** @type {keyof PRICES} */ (b.package)] : null;
  const d = new Date(dateMs(one(b.bookingDate)) ?? 0);
  const day = `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  const amount = paid.amountCents ?? b.amountCents;
  const card = paid.cardBrand || paid.last4 ? `${paid.cardBrand ?? 'Card'}${paid.last4 ? ` ending ${paid.last4}` : ''}` : 'not given';
  const what = pkg ? pkg.label : one(b.package);
  const time = b.start ? `, ${clock(b.start)} to ${clock(endTime(b.package, b.start))}` : '';
  const conflict = b.placed === 'conflict';
  const calendarLines = !b.start
    ? ['Match it to their booking on the summit@riseconcepts.com calendar. The payment is in the iPOSpays', 'portal under the reference above.']
    : conflict
      ? [
          'ACTION NEEDED: this time was taken by the time they paid, so it is NOT on the calendar.',
          'Please contact them to pick another time or refund the deposit. The payment is in the iPOSpays',
          'portal under the reference above.',
        ]
      : ['It is on the summit@riseconcepts.com calendar, and they were sent a calendar invite.', 'The payment is in the iPOSpays portal under the reference above.'];
  return {
    subject: one(`${conflict ? 'ACTION NEEDED, time taken. ' : ''}Deposit paid: ${what}, ${day}${time} (${one(b.name)})`).slice(0, 200),
    text: [
      'A deposit was paid on summit4312.com.',
      '',
      `Booked:     ${what} on ${day}${time}`,
      `Name:       ${one(b.name)}`,
      `Email:      ${one(b.email)}`,
      `Phone:      ${one(b.phone)}`,
      '',
      `Paid:       ${dollars(amount)}${pkg ? ` (deposit on ${dollars(pkg.cents)})` : ''}`,
      `Card:       ${card}`,
      `Reference:  ${ref}`,
      '',
      ...calendarLines,
    ].join('\n'),
  };
}
