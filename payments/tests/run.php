<?php
/**
 * The payment rules, checked with no network: php payments/tests/run.php (PHP 8.1+).
 * tests/integration.sh runs the whole endpoint against a stand-in for iPOSpays.
 */
declare(strict_types=1);
require __DIR__ . '/../src/Pay.php';

$failed = 0;
function check(string $name, bool $ok): void
{
    global $failed;
    echo ($ok ? '  ok   ' : '  FAIL ') . $name . "\n";
    $failed += $ok ? 0 : 1;
}

// Prices and the deposit
check('10% of 1 hour is $4', Pay::amountCents('hour-1', 10) === 400);
check('10% of 2 hours is $8', Pay::amountCents('hour-2', 10) === 800);
check('10% of 3 hours is $12', Pay::amountCents('hour-3', 10) === 1200);
check('10% of a half day is $14', Pay::amountCents('half-day', 10) === 1400);
check('10% of a full day is $27.50', Pay::amountCents('full-day', 10) === 2750);
check('100% is the full price', Pay::amountCents('full-day', 100) === 27500);
check('a share that is not whole cents rounds to the nearest cent', Pay::amountCents('full-day', 33) === 9075);
$threw = static function (callable $f): bool { try { $f(); return false; } catch (InvalidArgumentException) { return true; } };
check('an unknown package is refused', $threw(fn () => Pay::amountCents('free', 10)));
check('a deposit of 0% is refused', $threw(fn () => Pay::amountCents('hour-1', 0)));
check('a deposit over 100% is refused', $threw(fn () => Pay::amountCents('hour-1', 101)));

// Validation
$good = ['package' => 'hour-2', 'bookingDate' => '2026-12-10', 'name' => 'Pat Renter', 'email' => 'pat@example.com',
    'phone' => '(405) 555-0123', 'street' => '123 Main St', 'zip' => '73118'];
$r = Pay::validate($good, '2026-12-03');
check('a good request passes', $r['ok'] === true);
check('the phone becomes +1 and 10 digits', ($r['value']['phone'] ?? '') === '+14055550123');
check('a leading 1 on the phone is accepted', Pay::validate(['phone' => '1-405-555-0123'] + $good, '2026-12-03')['ok']);
$bad = static fn (array $change, string $field): bool => isset(Pay::validate($change + $good, '2026-12-03')['errors'][$field]);
check('an amount from the browser is ignored, not used', Pay::validate(['amount' => '1'] + $good, '2026-12-03')['ok']);
check('an unknown package fails', $bad(['package' => 'hour-9'], 'package'));
check('a past date fails', $bad(['bookingDate' => '2026-12-02'], 'bookingDate'));
check('today is allowed', !$bad(['bookingDate' => '2026-12-03'], 'bookingDate'));
check('a date too far ahead fails', $bad(['bookingDate' => '2027-06-01'], 'bookingDate'));
check('an impossible date fails', $bad(['bookingDate' => '2026-02-30'], 'bookingDate'));
check('a bad email fails', $bad(['email' => 'pat@'], 'email'));
check('a short phone fails', $bad(['phone' => '555-0123'], 'phone'));
check('a street without a number fails', $bad(['street' => 'Main St'], 'street'));
check('a bad ZIP fails', $bad(['zip' => '7311'], 'zip'));
check('ZIP+4 is fine', !$bad(['zip' => '73118-1234'], 'zip'));
check('markup in a name fails', $bad(['name' => '<script>x</script>'], 'name'));
check('a field sent as a list fails, not crashes', $bad(['name' => ['a']], 'name'));

// The reference and the request body
$ref = Pay::newRef('2026-12-03');
check('the reference matches its pattern', (bool) preg_match(Pay::REF_PATTERN, $ref));
check('the reference is 20 letters and digits', strlen($ref) === 20 && ctype_alnum($ref) && str_starts_with($ref, 'SUM20261203'));
check('two references differ', Pay::newRef('2026-12-03') !== Pay::newRef('2026-12-03'));
$config = ['IPOSPAYS_TPN' => '000000000000', 'SITE_URL' => 'https://summit4312.com', 'DEPOSIT_PERCENT' => 10];
$req = Pay::hppRequest($r['value'], $ref, 800, $config);
check('the amount is cents as a string', $req['transactionRequest']['amount'] === '800');
check('the return page carries our reference', $req['notificationOption']['returnUrl'] === "https://summit4312.com/payment/complete/?ref=$ref");
check('AVS gets the street number and ZIP', $req['avs'] === ['Zip' => '73118', 'StreetNo' => '123']);
check('the description is letters, digits and spaces only', (bool) preg_match('/^[A-Za-z0-9 ]+$/', $req['personalization']['description']));
check('the description says what was booked', $req['personalization']['description'] === 'Conference room 2 hours Thu Dec 10 2026 10 percent deposit');

// Where a renter may be sent, and who may call
check('an iPOSpays https page is allowed', Pay::isPaymentPageUrl('https://payment.ipospays.com/page?t=abc'));
check('http is not', !Pay::isPaymentPageUrl('http://payment.ipospays.com/x'));
check('a look-alike host is not', !Pay::isPaymentPageUrl('https://ipospays.com.evil.example/x'));
check('another site is not', !Pay::isPaymentPageUrl('https://evil.example/ipospays.com'));
$allowed = ['https://summit4312.com', 'https://www.summit4312.com'];
check('our site may call', Pay::allowedOrigin('https://www.summit4312.com', $allowed) === 'https://www.summit4312.com');
check('another site may not', Pay::allowedOrigin('https://summit4312.com.evil.example', $allowed) === null);
check('no origin may not', Pay::allowedOrigin(null, $allowed) === null);

// Reading the status answer
$paidDocs = ['iposHPResponse' => ['responseCode' => '200', 'responseMessage' => 'Successful', 'totalAmount' => '800', 'cardType' => 'VISA', 'cardLast4Digit' => '1111']];
check('paid, in the docs shape', Pay::readStatus($paidDocs) === ['status' => 'paid', 'amountCents' => 800, 'cardBrand' => 'VISA', 'last4' => '1111']);
check('paid, in the sandbox shape', Pay::readStatus(['status' => 'Success', 'data' => $paidDocs['iposHPResponse']])['status'] === 'paid');
check('pending until it settles', Pay::readStatus(['status' => 'Pending', 'data' => []])['status'] === 'pending');
check('cancelled by the customer', Pay::readStatus(['data' => ['responseCode' => '400', 'responseMessage' => 'Cancelled By Customer']])['status'] === 'cancelled');
check('declined', Pay::readStatus(['data' => ['responseCode' => '400', 'responseMessage' => 'Failed', 'errResponseMessage' => 'DECLINE']])['status'] === 'declined');
check('a dollar-looking amount is left out, not guessed', Pay::readStatus(['data' => ['responseCode' => '200', 'totalAmount' => '8.00']])['amountCents'] === null);
check('nonsense reads as pending, never paid', Pay::readStatus('garbage')['status'] === 'pending');

echo $failed ? "\n$failed failed\n" : "\nall passed\n";
exit($failed ? 1 : 0);
