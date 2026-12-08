// When the room can be booked (worker/src/slots.js): Christi's hours, the 30-minute gap, tomorrow to 90
// days, and Central time through daylight saving.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endTime, isBookableDay, LENGTHS, openStarts, span, startsFor, toEpoch, units, clock } from '../../worker/src/slots.js';
import { PRICES } from '../../worker/src/pay.js';

const H = 3_600_000;

test('every package that can be paid for has a length, and the other way round', () => {
  assert.deepEqual(Object.keys(LENGTHS).sort(), Object.keys(PRICES).sort());
});

test('start times: by the hour on every half hour ending by 5:00; half day at 8 or 1; full day at 8', () => {
  assert.equal(startsFor('hour-1')[0], '08:00');
  assert.equal(startsFor('hour-1').at(-1), '16:00');
  assert.equal(startsFor('hour-1').length, 17);
  assert.equal(startsFor('hour-3').at(-1), '14:00');
  assert.deepEqual(startsFor('half-day'), ['08:00', '13:00']);
  assert.deepEqual(startsFor('full-day'), ['08:00']);
  assert.deepEqual(startsFor('nope'), []);
});

test('bookable days: weekdays, from tomorrow to 90 days ahead', () => {
  const today = '2026-12-07'; // a Monday
  assert.equal(isBookableDay('2026-12-07', today), false, 'not today');
  assert.equal(isBookableDay('2026-12-08', today), true, 'tomorrow');
  assert.equal(isBookableDay('2026-12-12', today), false, 'Saturday');
  assert.equal(isBookableDay('2026-12-13', today), false, 'Sunday');
  assert.equal(isBookableDay('2027-03-05', today), true, '88 days, a Friday');
  assert.equal(isBookableDay('2027-03-08', today), false, '91 days');
  assert.equal(isBookableDay('2026-02-30', today), false, 'not a date');
  assert.equal(isBookableDay('12/08/2026', today), false);
});

test("Central time, through daylight saving: 8:00 a.m. is 14:00 UTC in winter and 13:00 UTC in summer", () => {
  assert.equal(new Date(toEpoch('2026-12-14', '08:00')).toISOString(), '2026-12-14T14:00:00.000Z');
  assert.equal(new Date(toEpoch('2026-07-14', '08:00')).toISOString(), '2026-07-14T13:00:00.000Z');
  // The days the clocks change (8 March and 1 November 2026): 8 a.m. is after the change either way.
  assert.equal(new Date(toEpoch('2026-03-09', '08:00')).toISOString(), '2026-03-09T13:00:00.000Z');
  assert.equal(new Date(toEpoch('2026-11-02', '08:00')).toISOString(), '2026-11-02T14:00:00.000Z');
});

test('open times: an event keeps the 30-minute gap on both sides of it', () => {
  const today = '2026-12-07';
  const d = '2026-12-14';
  const busy = [{ start: toEpoch(d, '10:00'), end: toEpoch(d, '11:00') }];
  const open = openStarts('hour-1', d, today, busy, []);
  assert.ok(open.includes('08:30'), '8:30 to 9:30, then the 30-minute gap');
  assert.ok(!open.includes('09:00'), '9:00 to 10:00 leaves no gap before 10:00');
  assert.ok(!open.includes('10:30'));
  assert.ok(!open.includes('11:00'), 'no gap after 11:00');
  assert.ok(open.includes('11:30'));
  assert.deepEqual(openStarts('full-day', d, today, busy, []), []);
  assert.deepEqual(openStarts('half-day', d, today, busy, []), ['13:00']);
  assert.deepEqual(openStarts('hour-1', '2026-12-12', today, [], []), [], 'Saturday');
});

test("open times: another renter's hold already includes its gap", () => {
  const d = '2026-12-14';
  const held = units('hour-2', d, '09:00').map((u) => ({ start: toEpoch(d, u.slice(11)), end: toEpoch(d, u.slice(11)) + 30 * 60_000 }));
  const open = openStarts('hour-1', d, '2026-12-07', [], held);
  assert.ok(open.includes('07:30') === false && open.includes('08:00') === false, '8:00 to 9:00 leaves no gap before 9:00');
  assert.ok(!open.includes('11:00'), 'the hold runs to 11:00 plus its gap');
  assert.ok(open.includes('11:30'));
});

test('holds: two bookings that break the gap rule always share a half-hour unit, and ones that keep it never do', () => {
  const d = '2026-12-14';
  const pkgs = Object.keys(LENGTHS);
  let checked = 0;
  for (const a of pkgs) {
    for (const b of pkgs) {
      for (const sa of startsFor(a)) {
        for (const sb of startsFor(b)) {
          const A = span(a, d, sa);
          const B = span(b, d, sb);
          const clash = A.start < B.blockedUntil && B.start < A.blockedUntil;
          const ua = new Set(units(a, d, sa));
          const share = units(b, d, sb).some((u) => ua.has(u));
          assert.equal(share, clash, `${a} at ${sa} and ${b} at ${sb}`);
          checked++;
        }
      }
    }
  }
  assert.ok(checked > 1000);
});

test('span, end time and clock', () => {
  const s = span('hour-2', '2026-12-14', '09:30');
  assert.equal(s.end - s.start, 2 * H);
  assert.equal(s.blockedUntil - s.end, H / 2);
  assert.equal(endTime('half-day', '13:00'), '17:00');
  assert.equal(clock('09:30'), '9:30 a.m.');
  assert.equal(clock('12:00'), '12:00 p.m.');
  assert.equal(clock('16:00'), '4:00 p.m.');
});
