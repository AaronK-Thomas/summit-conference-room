/**
 * When the room can be booked. No network here, so tests/unit/worker-slots.test.ts checks all of it.
 *
 * Christi's hours (the Google booking pages, 2026-11-30): Monday to Friday, 8:00 a.m. to 5:00 p.m.
 * Central. Aaron (2026-12-08): a 30-minute gap between bookings, bookable from tomorrow to 90 days ahead.
 *
 * Times are "HH:MM" on the room's clock (America/Chicago). Intervals are epoch milliseconds.
 */

export const TZ = 'America/Chicago';
const OPEN = 8 * 60; // 8:00 a.m., minutes after midnight
const CLOSE = 17 * 60; // 5:00 p.m.
export const GAP_MIN = 30;
export const STEP_MIN = 30;
export const MIN_DAYS_AHEAD = 1;
export const MAX_DAYS_AHEAD = 90;
const WEEKDAYS = new Set([1, 2, 3, 4, 5]); // Mon..Fri
const MINUTE = 60_000;

/** How long each package is, and when it may start (null = any half hour that ends by 5:00). */
export const LENGTHS = Object.freeze({
  'hour-1': { minutes: 60, starts: null },
  'hour-2': { minutes: 120, starts: null },
  'hour-3': { minutes: 180, starts: null },
  'half-day': { minutes: 240, starts: ['08:00', '13:00'] },
  'full-day': { minutes: 540, starts: ['08:00'] },
});

const hhmm = (/** @type {number} */ m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const minutes = (/** @type {string} */ t) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** The start times a package may have on an open day, before anything is booked. @param {string} pkg */
export function startsFor(pkg) {
  const len = LENGTHS[/** @type {keyof LENGTHS} */ (pkg)];
  if (!len) return [];
  if (len.starts) return [...len.starts];
  const out = [];
  for (let m = OPEN; m + len.minutes <= CLOSE; m += STEP_MIN) out.push(hhmm(m));
  return out;
}

/** Days between two YYYY-MM-DD dates. */
const dayDiff = (/** @type {string} */ a, /** @type {string} */ b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * Is this date bookable at all: a real date, a weekday, from tomorrow to 90 days out (on the room's clock)?
 * @param {string} date @param {string} today
 */
export function isBookableDay(date, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date) return false;
  const ahead = dayDiff(today, date);
  return ahead >= MIN_DAYS_AHEAD && ahead <= MAX_DAYS_AHEAD && WEEKDAYS.has(new Date(ms).getUTCDay());
}

/**
 * A wall-clock time in Oklahoma City as epoch ms. Works across daylight saving: the offset is read from
 * Intl for that very moment.
 * @param {string} date YYYY-MM-DD @param {string} time HH:MM
 */
export function toEpoch(date, time) {
  const m = minutes(time);
  if (m === null) throw new RangeError(`Bad time: ${time}`);
  const guess = Date.parse(`${date}T${time}:00Z`);
  const offset = (/** @type {number} */ at) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        .formatToParts(new Date(at))
        .map((x) => [x.type, x.value]),
    );
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - at;
  };
  // Two passes settle the offset even on the days the clocks change.
  let at = guess - offset(guess);
  at = guess - offset(at);
  return at;
}

/**
 * The time a booking takes, plus the gap after it: what it keeps anyone else out of.
 * @param {string} pkg @param {string} date @param {string} start
 * @returns {{ start: number, end: number, blockedUntil: number }}
 */
export function span(pkg, date, start) {
  const len = LENGTHS[/** @type {keyof LENGTHS} */ (pkg)];
  if (!len) throw new RangeError(`Unknown package: ${pkg}`);
  const s = toEpoch(date, start);
  const end = s + len.minutes * MINUTE;
  return { start: s, end, blockedUntil: end + GAP_MIN * MINUTE };
}

/**
 * Open start times for one package on one day.
 * @param {string} pkg
 * @param {string} date
 * @param {string} today
 * @param {{ start: number, end: number }[]} busy the calendar's busy times (events), any order
 * @param {{ start: number, end: number }[]} held other renters' unexpired holds, already including their gap
 */
export function openStarts(pkg, date, today, busy, held) {
  if (!isBookableDay(date, today)) return [];
  const gap = GAP_MIN * MINUTE;
  return startsFor(pkg).filter((t) => {
    const s = span(pkg, date, t);
    // A calendar event keeps the gap on both sides of it; a hold already includes the gap after it.
    const clearOfBusy = busy.every((b) => s.blockedUntil <= b.start || b.end + gap <= s.start);
    const clearOfHolds = held.every((h) => s.blockedUntil <= h.start || h.end <= s.start);
    return clearOfBusy && clearOfHolds;
  });
}

/**
 * The half-hour units a booking locks while it is held or paid: from its start up to the end of the gap
 * after it. Two bookings that would break the gap rule always share a unit, so locking units with
 * conditional writes stops double booking.
 * @param {string} pkg @param {string} date @param {string} start
 * @returns {string[]} keys like "2026-12-14T09:30"
 */
export function units(pkg, date, start) {
  const len = LENGTHS[/** @type {keyof LENGTHS} */ (pkg)];
  const m0 = minutes(start);
  if (!len || m0 === null) return [];
  const out = [];
  for (let m = m0; m < m0 + len.minutes + GAP_MIN; m += STEP_MIN) out.push(`${date}T${hhmm(m)}`);
  return out;
}

/** "9:30 a.m." @param {string} t HH:MM */
export function clock(t) {
  const m = minutes(t) ?? 0;
  const h = Math.floor(m / 60);
  return `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'a.m.' : 'p.m.'}`;
}

/** The end time of a booking as HH:MM. @param {string} pkg @param {string} start */
export function endTime(pkg, start) {
  const len = LENGTHS[/** @type {keyof LENGTHS} */ (pkg)];
  return hhmm((minutes(start) ?? 0) + (len?.minutes ?? 0));
}
