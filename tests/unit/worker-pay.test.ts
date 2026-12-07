// The payment rules in the Worker (worker/src/pay.js), checked with no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  allowedOrigin,
  amountCents,
  hppRequest,
  isPaymentPageUrl,
  newRef,
  readStatus,
  REF_PATTERN,
  validate,
} from '../../worker/src/pay.js';

test('prices and the deposit', () => {
  assert.equal(amountCents('hour-1', 10), 400, '10% of 1 hour is $4');
  assert.equal(amountCents('hour-2', 10), 800, '10% of 2 hours is $8');
  assert.equal(amountCents('hour-3', 10), 1200, '10% of 3 hours is $12');
  assert.equal(amountCents('half-day', 10), 1400, '10% of a half day is $14');
  assert.equal(amountCents('full-day', 10), 2750, '10% of a full day is $27.50');
  assert.equal(amountCents('full-day', 100), 27500, '100% is the full price');
  assert.equal(amountCents('full-day', 33), 9075, 'a share that is not whole cents rounds to the nearest cent');
  assert.throws(() => amountCents('free', 10), RangeError, 'an unknown package is refused');
  assert.throws(() => amountCents('toString', 10), RangeError, 'an inherited name is not a package');
  assert.throws(() => amountCents('hour-1', 0), RangeError, 'a deposit of 0% is refused');
  assert.throws(() => amountCents('hour-1', 101), RangeError, 'a deposit over 100% is refused');
});

const good = {
  package: 'hour-2',
  bookingDate: '2026-12-10',
  name: 'Pat Renter',
  email: 'pat@example.com',
  phone: '(405) 555-0123',
  street: '123 Main St',
  zip: '73118',
};
const TODAY = '2026-12-03';
const errorsFor = (change: Record<string, unknown>) => {
  const r = validate({ ...good, ...change }, TODAY);
  return r.ok ? {} : (r.errors as Record<string, string>);
};

test('validation', () => {
  const r = validate(good, TODAY);
  assert.equal(r.ok, true, 'a good request passes');
  assert.equal(r.value?.phone, '+14055550123', 'the phone becomes +1 and 10 digits');
  assert.equal(validate({ ...good, phone: '1-405-555-0123' }, TODAY).ok, true, 'a leading 1 on the phone is accepted');
  assert.equal(validate({ ...good, amount: '1' }, TODAY).ok, true, 'an amount from the browser is ignored, not used');
  assert.ok(errorsFor({ package: 'hour-9' }).package, 'an unknown package fails');
  assert.ok(errorsFor({ package: '__proto__' }).package, 'an inherited name fails');
  assert.ok(errorsFor({ bookingDate: '2026-12-02' }).bookingDate, 'a past date fails');
  assert.ok(!errorsFor({ bookingDate: TODAY }).bookingDate, 'today is allowed');
  assert.ok(!errorsFor({ bookingDate: '2027-04-02' }).bookingDate, '120 days ahead is allowed');
  assert.ok(errorsFor({ bookingDate: '2027-06-01' }).bookingDate, 'a date too far ahead fails');
  assert.ok(errorsFor({ bookingDate: '2026-02-30' }).bookingDate, 'an impossible date fails');
  assert.ok(errorsFor({ email: 'pat@' }).email, 'a bad email fails');
  assert.ok(errorsFor({ phone: '555-0123' }).phone, 'a short phone fails');
  assert.ok(errorsFor({ street: 'Main St' }).street, 'a street without a number fails');
  assert.ok(errorsFor({ zip: '7311' }).zip, 'a bad ZIP fails');
  assert.ok(!errorsFor({ zip: '73118-1234' }).zip, 'ZIP+4 is fine');
  assert.ok(errorsFor({ name: '<script>x</script>' }).name, 'markup in a name fails');
  assert.ok(errorsFor({ name: ['a'] }).name, 'a field sent as a list fails, not crashes');
  assert.equal(validate(['x'], TODAY).ok, false, 'a list instead of an object fails, not crashes');
});

test('the reference and the request body', () => {
  const ref = newRef(TODAY);
  assert.match(ref, REF_PATTERN, 'the reference matches its pattern');
  assert.ok(ref.length === 20 && /^[A-Z0-9]+$/.test(ref) && ref.startsWith('SUM20261203'), 'the reference is 20 letters and digits');
  assert.notEqual(newRef(TODAY), newRef(TODAY), 'two references differ');

  const v = validate(good, TODAY).value as Record<string, string>;
  const req = hppRequest(v, ref, 800, { tpn: '000000000000', siteUrl: 'https://summit4312.com', depositPercent: 10 });
  assert.equal(req.transactionRequest.amount, '800', 'the amount is cents as a string');
  assert.equal(req.notificationOption.returnUrl, `https://summit4312.com/payment/complete/?ref=${ref}`, 'the return page carries our reference');
  assert.deepEqual(req.avs, { Zip: '73118', StreetNo: '123' }, 'AVS gets the street number and ZIP');
  assert.match(req.personalization.description, /^[A-Za-z0-9 ]+$/, 'the description is letters, digits and spaces only');
  assert.equal(req.personalization.description, 'Conference room 2 hours Thu Dec 10 2026 10 percent deposit', 'the description says what was booked');
});

test('where a renter may be sent, and who may call', () => {
  assert.ok(isPaymentPageUrl('https://payment.ipospays.com/page?t=abc'), 'an iPOSpays https page is allowed');
  assert.ok(!isPaymentPageUrl('http://payment.ipospays.com/x'), 'http is not');
  assert.ok(!isPaymentPageUrl('https://ipospays.com.evil.example/x'), 'a look-alike host is not');
  assert.ok(!isPaymentPageUrl('https://evil.example/ipospays.com'), 'another site is not');
  assert.ok(!isPaymentPageUrl('https://payment.ipospays.com@evil.example/x'), 'a login part does not fool it');
  const allowed = ['https://summit4312.com', 'https://www.summit4312.com'];
  assert.equal(allowedOrigin('https://www.summit4312.com', allowed), 'https://www.summit4312.com', 'our site may call');
  assert.equal(allowedOrigin('https://summit4312.com.evil.example', allowed), null, 'another site may not');
  assert.equal(allowedOrigin(null, allowed), null, 'no origin may not');
});

test('reading the status answer', () => {
  const paid = { responseCode: '200', responseMessage: 'Successful', totalAmount: '800', cardType: 'VISA', cardLast4Digit: '1111' };
  assert.deepEqual(readStatus({ iposHPResponse: paid }), { status: 'paid', amountCents: 800, cardBrand: 'VISA', last4: '1111' }, 'paid, in the docs shape');
  assert.equal(readStatus({ status: 'Success', data: paid }).status, 'paid', 'paid, in the sandbox shape');
  assert.equal(readStatus({ data: { iposHPResponse: paid } }).status, 'paid', 'paid, nested in data');
  assert.equal(readStatus({ status: 'Pending', data: {} }).status, 'pending', 'pending until it settles');
  assert.equal(readStatus({ data: { responseCode: '400', responseMessage: 'Cancelled By Customer' } }).status, 'cancelled', 'cancelled by the customer');
  assert.equal(readStatus({ data: { responseCode: '400', responseMessage: 'Failed', errResponseMessage: 'DECLINE' } }).status, 'declined', 'declined');
  assert.equal(readStatus({ data: { responseCode: '200', totalAmount: '8.00' } }).amountCents, null, 'a dollar-looking amount is left out, not guessed');
  assert.equal(readStatus('garbage').status, 'pending', 'nonsense reads as pending, never paid');
});
