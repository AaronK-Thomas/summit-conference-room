<?php
/**
 * The rules for taking a payment: what each booking costs, what a valid request looks like, and how
 * iPOSpays' answers are read. No network and no globals here, so tests/run.php can check all of it.
 *
 * Money is whole cents everywhere. The browser never sends an amount: it names a package, and the
 * price comes from PRICES below.
 */
declare(strict_types=1);

final class Pay
{
    /**
     * The room's prices in whole cents (Christi, 2026-11-25: $40 an hour, $140 a half day, $275 all day).
     * The site shows the same prices from src/content/site.ts; tests/unit/payments.test.ts fails if the
     * two ever differ.
     */
    public const PRICES = [
        'hour-1' => ['cents' => 4000, 'label' => '1 hour'],
        'hour-2' => ['cents' => 8000, 'label' => '2 hours'],
        'hour-3' => ['cents' => 12000, 'label' => '3 hours'],
        'half-day' => ['cents' => 14000, 'label' => 'Half day'],
        'full-day' => ['cents' => 27500, 'label' => 'Full day'],
    ];

    /** How far ahead a booking can be (the Google booking pages open 90 days ahead; a little slack). */
    public const MAX_DAYS_AHEAD = 120;

    /**
     * Our reference: SUM + the date + 9 random capitals and digits. 20 characters, letters and digits only:
     * iPOSpays takes at most 20 in practice, though its docs say 42 (a sandbox-tested integration, 2026-10-08).
     */
    public const REF_PATTERN = '/^SUM\d{8}[A-Z0-9]{9}$/';

    /** What the card is charged for a package: the deposit share of its price, rounded to the nearest cent. */
    public static function amountCents(string $package, int $depositPercent): int
    {
        if (!isset(self::PRICES[$package])) {
            throw new InvalidArgumentException("Unknown package: $package");
        }
        if ($depositPercent < 1 || $depositPercent > 100) {
            throw new InvalidArgumentException("DEPOSIT_PERCENT must be 1 to 100, got $depositPercent");
        }
        return intdiv(self::PRICES[$package]['cents'] * $depositPercent + 50, 100);
    }

    /**
     * Checks a checkout request. Returns ['ok' => true, 'value' => cleaned fields] or
     * ['ok' => false, 'errors' => [field => message]]. `$today` is today's date in Oklahoma City.
     */
    public static function validate(array $in, string $today): array
    {
        $s = static fn (string $k): string => is_string($in[$k] ?? null) ? trim(preg_replace('/\s+/u', ' ', $in[$k]) ?? '') : '';
        $errors = [];
        $v = [];

        $v['package'] = $s('package');
        if (!isset(self::PRICES[$v['package']])) {
            $errors['package'] = 'Choose what you booked.';
        }

        $v['bookingDate'] = $s('bookingDate');
        $date = DateTimeImmutable::createFromFormat('!Y-m-d', $v['bookingDate'], new DateTimeZone('UTC'));
        $first = new DateTimeImmutable($today, new DateTimeZone('UTC'));
        if (!$date || $date->format('Y-m-d') !== $v['bookingDate']) {
            $errors['bookingDate'] = 'Enter the date you booked.';
        } elseif ($date < $first || $date > $first->modify('+' . self::MAX_DAYS_AHEAD . ' days')) {
            $errors['bookingDate'] = 'Enter the date you booked, from today on.';
        }

        $v['name'] = $s('name');
        if (!self::text($v['name'], 2, 80)) {
            $errors['name'] = 'Enter the name on the booking.';
        }

        $v['email'] = $s('email');
        if (strlen($v['email']) > 120 || filter_var($v['email'], FILTER_VALIDATE_EMAIL) === false) {
            $errors['email'] = 'Enter an email address like name@example.com.';
        }

        $digits = preg_replace('/\D/', '', $s('phone')) ?? '';
        if (strlen($digits) === 11 && $digits[0] === '1') {
            $digits = substr($digits, 1);
        }
        if (!preg_match('/^[2-9]\d{2}[2-9]\d{6}$/', $digits)) {
            $errors['phone'] = 'Enter a 10-digit US phone number.';
        }
        $v['phone'] = '+1' . $digits;

        $v['street'] = $s('street');
        if (!self::text($v['street'], 3, 100) || !preg_match('/\d/', $v['street'])) {
            $errors['street'] = 'Enter the street address on your card’s statement, with the number.';
        }

        $v['zip'] = $s('zip');
        if (!preg_match('/^\d{5}(-\d{4})?$/', $v['zip'])) {
            $errors['zip'] = 'Enter a 5-digit ZIP code.';
        }

        return $errors ? ['ok' => false, 'errors' => $errors] : ['ok' => true, 'value' => $v];
    }

    /** Printable text of a sensible length: no control characters, no markup brackets. */
    private static function text(string $t, int $min, int $max): bool
    {
        $len = mb_strlen($t);
        return $len >= $min && $len <= $max && !preg_match('/[\x00-\x1F\x7F<>]/u', $t);
    }

    /** A new reference for one payment: SUM, today's date in Oklahoma City, then 9 random capitals and digits. */
    public static function newRef(string $today): string
    {
        $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        $tail = '';
        for ($i = 0; $i < 9; $i++) {
            $tail .= $alphabet[random_int(0, strlen($alphabet) - 1)];
        }
        return 'SUM' . str_replace('-', '', $today) . $tail;
    }

    /**
     * "Conference room 2 hours Fri Dec 12 2026 10 percent deposit". Letters, digits and spaces only: iPOSpays
     * refuses personalization text with "$" or "." in it.
     */
    public static function description(string $package, string $bookingDate, int $depositPercent): string
    {
        $day = (new DateTimeImmutable($bookingDate, new DateTimeZone('UTC')))->format('D M j Y');
        $what = $depositPercent === 100 ? 'paid in full' : "$depositPercent percent deposit";
        return 'Conference room ' . strtolower(self::PRICES[$package]['label']) . " $day $what";
    }

    /** The street number for address verification: the digits at the start of the street line. */
    public static function streetNo(string $street): string
    {
        return preg_match('/^\s*(\d+)/', $street, $m) ? $m[1] : (preg_replace('/\D/', '', $street) ?? '');
    }

    /** The payment-page request body (docs.ipospays.com/hosted-payment-page). */
    public static function hppRequest(array $v, string $ref, int $amountCents, array $config): array
    {
        $site = rtrim($config['SITE_URL'], '/');
        $back = static fn (string $page): string => "$site/payment/$page/?ref=$ref";
        return [
            'merchantAuthentication' => [
                'merchantId' => $config['IPOSPAYS_TPN'],
                'transactionReferenceId' => $ref,
            ],
            'transactionRequest' => [
                'transactionType' => 1,
                'amount' => (string) $amountCents,
                'calculateFee' => false,
                'calculateTax' => false,
                'tipsInputPrompt' => false,
                'expiry' => 1,
            ],
            'notificationOption' => [
                'notifyByRedirect' => true,
                'returnUrl' => $back('complete'),
                'failureUrl' => $back('failed'),
                'cancelUrl' => $back('cancelled'),
            ],
            'preferences' => [
                'integrationType' => 1,
                'avsVerification' => true,
                'eReceipt' => true,
                'eReceiptInputPrompt' => false,
                'customerName' => $v['name'],
                'customerEmail' => $v['email'],
                'customerMobile' => $v['phone'],
                'requestCardToken' => false,
                'shortenURL' => false,
                'sendPaymentLink' => false,
                'integrationVersion' => 'v2',
            ],
            'avs' => [
                'Zip' => $v['zip'],
                'StreetNo' => self::streetNo($v['street']),
            ],
            'personalization' => [
                'merchantName' => 'Summit by Rise Concepts',
                'description' => self::description($v['package'], $v['bookingDate'], (int) $config['DEPOSIT_PERCENT']),
                'payNowButtonText' => 'Pay now',
            ],
        ];
    }

    /** Is this an iPOSpays payment page we may send the renter to? Only https on an ipospays.com host. */
    public static function isPaymentPageUrl(mixed $url): bool
    {
        if (!is_string($url) || strlen($url) > 2048) {
            return false;
        }
        $p = parse_url($url);
        $host = strtolower($p['host'] ?? '');
        return ($p['scheme'] ?? '') === 'https' && ($host === 'ipospays.com' || str_ends_with($host, '.ipospays.com'));
    }

    /** The CORS origin to echo back, or null when the request's origin isn't one of ours. */
    public static function allowedOrigin(?string $origin, array $allowed): ?string
    {
        return $origin !== null && in_array($origin, $allowed, true) ? $origin : null;
    }

    /**
     * Reads a queryPaymentStatus answer. The only source of truth for "paid": the query string iPOSpays
     * adds to the return page can be typed by anyone.
     *
     * The docs show { iposHPResponse: {...} }; the sandbox has been seen answering { status, data: {...} }
     * instead, with { status: "Pending", data: {} } until the payment settles. All three shapes are read.
     *
     * Returns status (paid | declined | cancelled | pending | unknown) and, when given, the amount in
     * cents, the card brand and its last four digits.
     */
    public static function readStatus(mixed $body): array
    {
        $body = is_array($body) ? $body : [];
        $data = is_array($body['data'] ?? null) ? $body['data'] : [];
        $r = $body['iposHPResponse'] ?? $body['iposhpresponse'] ?? $data['iposHPResponse'] ?? ($data ?: $body);
        $r = is_array($r) ? $r : [];
        $code = (string) ($r['responseCode'] ?? '');
        $message = strtolower((string) ($r['responseMessage'] ?? '') . ' ' . (string) ($r['errResponseMessage'] ?? ''));
        $outer = strtolower(is_string($body['status'] ?? null) ? $body['status'] : '');

        $status = match (true) {
            $code === '200' => 'paid',
            str_contains($message, 'cancel') => 'cancelled',
            str_contains($message, 'declin') || str_contains($message, 'reject') || ($code !== '' && $code !== '200') => 'declined',
            $outer === 'pending' || $code === '' => 'pending',
            default => 'unknown',
        };

        return [
            'status' => $status,
            'amountCents' => self::cents($r['totalAmount'] ?? $r['amount'] ?? null),
            'cardBrand' => self::clean((string) ($r['cardType'] ?? '')),
            'last4' => preg_match('/^\d{4}$/', (string) ($r['cardLast4Digit'] ?? '')) ? (string) $r['cardLast4Digit'] : null,
        ];
    }

    /**
     * iPOSpays amounts are whole cents ("8000" is $80), as seen in the sandbox. Anything with a point in it
     * is left out rather than guessed at, so a format change shows no amount instead of a wrong one.
     */
    private static function cents(mixed $v): ?int
    {
        return (is_string($v) || is_int($v)) && preg_match('/^\d{1,9}$/', (string) $v) ? (int) $v : null;
    }

    private static function clean(string $s): ?string
    {
        $s = trim(preg_replace('/[^A-Za-z ]/', '', $s) ?? '');
        return $s === '' ? null : substr($s, 0, 30);
    }
}
