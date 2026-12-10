// Booking on the site (worker/src/index.js with the store and the Google sign-in): open times, the hold
// while the renter pays, and the paid booking going on the summit@ calendar once, with the renter invited.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventId } from '../../worker/src/google.js';
import { toEpoch } from '../../worker/src/slots.js';
import { dayAhead, noPii, renter, setup, weekdayAhead } from './fakes.ts';

const day = weekdayAhead(7);
const body = (start: string, pkg = 'hour-2', more: Record<string, string> = {}) => JSON.stringify({ package: pkg, bookingDate: day, startTime: start, ...renter, ...more });

test('off without the Google sign-in: /slots is not served and checkout ignores startTime', async () => {
  const s = setup({ calendar: false });
  assert.equal((await s.call('GET', `/slots?package=hour-2&date=${day}`)).status, 404);
  const res = await s.call('POST', '/checkout', body('09:00'));
  assert.equal(res.status, 200);
  assert.equal(s.store.units.size, 0, 'nothing held');
});

test('signed in to Google but BOOK_ON_SITE not on: checkout works as before, with no time', async () => {
  const s = setup({ calendar: true });
  s.env.BOOK_ON_SITE = 'false';
  assert.equal((await s.call('GET', `/slots?package=hour-2&date=${day}`)).status, 404);
  const res = await s.call('POST', '/checkout', JSON.stringify({ package: 'hour-2', bookingDate: day, ...renter }));
  assert.equal(res.status, 200, "the live site's form, which sends no time, keeps working");
  assert.equal(s.store.units.size, 0);
});

test('BOOK_ON_SITE is off in the repo until the site is switched over too', async () => {
  const { vars } = await import('./fakes.ts');
  const { payments } = await import('../../src/content/payments.ts');
  assert.equal(vars.BOOK_ON_SITE === 'true', payments.pickTimeOnSite, 'wrangler.toml BOOK_ON_SITE and payments.pickTimeOnSite move together');
});

test('open times leave out calendar events, with the gap around them', async () => {
  const s = setup({ calendar: true });
  s.google.block(day, '10:00', '12:00');
  const res = await s.call('GET', `/slots?package=hour-1&date=${day}`);
  assert.equal(res.status, 200);
  const { times } = await res.json();
  assert.ok(times.includes('08:30'));
  for (const t of ['09:00', '09:30', '10:00', '11:30', '12:00']) assert.ok(!times.includes(t), t);
  assert.ok(times.includes('12:30'));
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://summit4312.com');
  assert.deepEqual((await (await s.call('GET', `/slots?package=full-day&date=${day}`)).json()).times, []);
  assert.equal((await s.call('GET', `/slots?package=free&date=${day}`)).status, 400);
  assert.equal((await s.call('GET', '/slots?package=hour-1&date=soon')).status, 400);
});

test('checkout with calendar booking needs an open time on a bookable day', async () => {
  const s = setup({ calendar: true });
  let res = await s.call('POST', '/checkout', body(''));
  assert.equal(res.status, 422);
  assert.ok((await res.json()).fields.startTime);
  res = await s.call('POST', '/checkout', body('16:30'));
  assert.equal(res.status, 422, '2 hours from 4:30 runs past 5:00');
  res = await s.call('POST', '/checkout', body('09:00', 'hour-2', { bookingDate: dayAhead(0) }));
  assert.equal(res.status, 422, 'not today');
});

test('the chosen time is held while they pay, so a second renter gets 409 and no longer sees it', async () => {
  const s = setup({ calendar: true });
  const first = await s.call('POST', '/checkout', body('09:00'));
  assert.equal(first.status, 200);
  const { ref } = await first.json();
  assert.equal(s.store.rows.get(ref).start, '09:00');
  const second = await s.call('POST', '/checkout', body('10:00'));
  assert.equal(second.status, 409, '10:00 is inside the hold (9 to 11 plus the gap)');
  assert.deepEqual(await second.json(), { error: 'taken' });
  const { times } = await (await s.call('GET', `/slots?package=hour-1&date=${day}`)).json();
  assert.ok(!times.includes('09:00') && !times.includes('11:00') && times.includes('11:30'));
  noPii(s.logs);
});

test('a hold runs out after 30 minutes if they never pay', async () => {
  const s = setup({ calendar: true });
  await s.call('POST', '/checkout', body('09:00'));
  s.clock.t += 31 * 60_000;
  assert.equal((await s.call('POST', '/checkout', body('09:00'))).status, 200);
});

test('a time taken on the calendar since the list was shown is refused', async () => {
  const s = setup({ calendar: true });
  s.google.block(day, '11:00', '12:00');
  assert.equal((await s.call('POST', '/checkout', body('09:00'))).status, 409, '9 to 11 leaves no gap before 11:00');
});

test("if the payment page can't be made, the hold is let go at once", async () => {
  const s = setup({ calendar: true });
  s.ipos.seen.failPage = true;
  assert.equal((await s.call('POST', '/checkout', body('09:00'))).status, 502);
  s.ipos.seen.failPage = false;
  assert.equal((await s.call('POST', '/checkout', body('09:00'))).status, 200);
});

test('paid: the booking goes on the calendar once with the renter invited, Rise is emailed once, and the page gets the time', async () => {
  const s = setup({ calendar: true });
  const { ref } = await (await s.call('POST', '/checkout', body('09:00'))).json();
  s.ipos.setPaid(true);
  const st = await (await s.call('GET', `/status?ref=${ref}`)).json();
  assert.equal(st.status, 'paid');
  assert.deepEqual(st.booking, { date: day, start: '09:00', end: '11:00', package: 'hour-2', placed: 'added' });
  await s.call('GET', `/status?ref=${ref}`); // a refresh
  await s.call('POST', `/notify?ref=${ref}`, '', ''); // and iPOSpays' notice
  assert.equal(s.google.events.length, 1);
  const e = s.google.events[0];
  assert.equal(e.id, eventId(ref));
  assert.equal(e.start, toEpoch(day, '09:00'));
  assert.equal(e.end, toEpoch(day, '11:00'));
  assert.deepEqual(e.attendees, [{ email: 'pat@example.com', displayName: 'Pat Renter' }]);
  assert.equal(s.google.state.sendUpdates, 'all', 'Google emails the renter the invite');
  assert.doesNotMatch(e.description, /Card:/, 'no card details on the calendar');
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0].subject, /^Deposit paid: 2 hours, .+, 9:00 a\.m\. to 11:00 a\.m\. \(Pat Renter\)$/);
  assert.match(s.sent[0].text, /It is on the summit@riseconcepts\.com calendar, and they were sent a calendar invite/);
  noPii(s.logs);
});

test("a retry finds its own event already there and doesn't call it a clash", async () => {
  const s = setup({ calendar: true });
  const { ref } = await (await s.call('POST', '/checkout', body('09:00'))).json();
  s.ipos.setPaid(true);
  await s.call('GET', `/status?ref=${ref}`);
  // As if saving "placed" had failed after Google added the event.
  delete s.store.rows.get(ref).placed;
  delete s.store.rows.get(ref).placing;
  const st = await (await s.call('GET', `/status?ref=${ref}`)).json();
  assert.equal(st.booking.placed, 'added');
  assert.equal(s.google.events.length, 1);
});

test('event ids are valid for Google (0-9 and a-v, 5 to 1024 long) and one per reference', () => {
  const id = eventId('SUM20261214ABCDEFGH2');
  assert.match(id, /^[0-9a-v]{5,1024}$/);
  assert.notEqual(id, eventId('SUM20261214ABCDEFGH3'));
});

test('paid after the hold ran out and someone else took the time: no double booking, and Rise is told to act', async () => {
  const s = setup({ calendar: true });
  const { ref } = await (await s.call('POST', '/checkout', body('09:00'))).json();
  s.clock.t += 31 * 60_000;
  s.google.block(day, '09:00', '10:00'); // someone else, e.g. Rise's own meeting
  s.ipos.setPaid(true);
  const st = await (await s.call('GET', `/status?ref=${ref}`)).json();
  assert.equal(st.booking.placed, 'conflict');
  assert.equal(s.google.events.length, 1, 'only the other event');
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0].subject, /^ACTION NEEDED, time taken\. Deposit paid/);
  assert.match(s.sent[0].text, /NOT on the calendar/);
});

test("if Google fails when they pay, nothing is lost: the next check adds it, and Rise's email waits for it", async () => {
  const s = setup({ calendar: true });
  const { ref } = await (await s.call('POST', '/checkout', body('13:00', 'half-day'))).json();
  s.ipos.setPaid(true);
  s.google.state.failAdd = 1;
  const st = await (await s.call('GET', `/status?ref=${ref}`)).json();
  assert.equal(st.booking.placed, 'pending');
  assert.equal(s.sent.length, 0, 'the email waits until the calendar step is done');
  assert.match(s.logs.join('\n'), new RegExp(`paid ${ref}: calendar not updated yet: Calendar add event failed: HTTP 503 UNAVAILABLE`));
  const again = await (await s.call('POST', `/notify?ref=${ref}`, '', '')).json();
  assert.deepEqual(again, { received: true });
  assert.equal(s.google.events.length, 1);
  assert.equal(s.sent.length, 1);
  assert.equal((await (await s.call('GET', `/status?ref=${ref}`)).json()).booking.placed, 'added');
  noPii(s.logs);
});

test('the calendar is not reachable: open times say so and checkout refuses, without leaking anything', async () => {
  const s = setup({ calendar: true });
  s.google.state.failBusy = true;
  assert.equal((await s.call('GET', `/slots?package=hour-1&date=${day}`)).status, 502);
  assert.equal((await s.call('POST', '/checkout', body('09:00'))).status, 502);
  assert.equal(s.store.units.size, 0);
  assert.match(s.logs.join('\n'), /Calendar free\/busy failed: HTTP 500 INTERNAL/);
  noPii(s.logs);
});

test('a plain form post that loses the race goes back to the Book page with ?pay=taken', async () => {
  const s = setup({ calendar: true });
  await s.call('POST', '/checkout', body('09:00'));
  const { handle } = await import('../../worker/src/index.js');
  const form = new URLSearchParams({ package: 'hour-1', bookingDate: day, startTime: '09:00', ...renter }).toString();
  const res = await handle(
    new Request('https://abc.lambda-url.us-east-2.on.aws/checkout', { method: 'POST', headers: { Origin: 'https://summit4312.com', 'Content-Type': 'application/x-www-form-urlencoded' }, body: form }),
    s.env,
    s.deps as any,
  );
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), 'https://summit4312.com/book/?pay=taken#pay');
});

test('declined: the renter can try the same time again at once, not 30 minutes later', async () => {
  const s = setup({ calendar: true });
  const { ref } = await (await s.call('POST', '/checkout', body('09:00'))).json();
  s.ipos.setOutcome('declined');
  const st = await (await s.call('GET', `/status?ref=${ref}`)).json();
  assert.equal(st.status, 'declined');
  const { times } = await (await s.call('GET', `/slots?package=hour-2&date=${day}`)).json();
  assert.ok(times.includes('09:00'), 'their time is open again');
  assert.equal((await s.call('POST', '/checkout', body('09:00'))).status, 200, 'a retry is not refused as taken');
  noPii(s.logs);
});

test('back on the failed or cancelled page: /release asks iPOSpays, then lets the time go', async () => {
  for (const outcome of ['cancelled', 'pending'] as const) {
    const s = setup({ calendar: true });
    const { ref } = await (await s.call('POST', '/checkout', body('09:00'))).json();
    s.ipos.setOutcome(outcome);
    const queries = s.ipos.seen.queries;
    const res = await s.call('POST', `/release?ref=${ref}`, '');
    assert.deepEqual(await res.json(), { released: true }, outcome);
    assert.equal(s.ipos.seen.queries, queries + 1, 'iPOSpays was asked first');
    assert.equal((await s.call('POST', '/checkout', body('09:00'))).status, 200, outcome);
    noPii(s.logs);
  }
});

test('/release never lets go of a paid booking: it books it instead', async () => {
  const s = setup({ calendar: true });
  const { ref } = await (await s.call('POST', '/checkout', body('09:00'))).json();
  s.ipos.setPaid(true);
  assert.deepEqual(await (await s.call('POST', `/release?ref=${ref}`, '')).json(), { released: false });
  assert.equal(s.google.events.length, 1, 'booked on the calendar');
  assert.equal(s.sent.length, 1, 'Rise emailed');
  assert.equal((await s.call('POST', '/checkout', body('09:00'))).status, 409, 'still theirs');
  // And after it is placed, a later /release does nothing.
  assert.deepEqual(await (await s.call('POST', `/release?ref=${ref}`, '')).json(), { released: false });
  assert.equal((await s.call('POST', '/checkout', body('09:00'))).status, 409);
});

test("/release only lets go of that reference's own time, and only from our site", async () => {
  const s = setup({ calendar: true });
  const { ref } = await (await s.call('POST', '/checkout', body('09:00'))).json();
  assert.equal((await s.call('POST', `/release?ref=${ref}`, '', 'https://evil.example')).status, 403);
  assert.equal((await s.call('POST', `/release?ref=${ref}`, '', '')).status, 403);
  assert.equal((await s.call('POST', '/release?ref=nope', '')).status, 400);
  assert.deepEqual(await (await s.call('POST', '/release?ref=SUM20261210ABCDEFGHJ', '')).json(), { released: false }, 'unknown reference');
  assert.equal((await s.call('POST', '/checkout', body('10:00'))).status, 409, 'the real hold is untouched');
});

test('/release is not served without a store', async () => {
  const s = setup({ store: false });
  assert.equal((await s.call('POST', '/release?ref=SUM20261210ABCDEFGHJ', '')).status, 404);
});
