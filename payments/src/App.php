<?php
/**
 * pay.summit4312.com: two routes.
 *
 *   POST /checkout  { package, bookingDate, name, email, phone, street, zip }
 *                   JSON in → { url } out. A plain form post (no script) is answered with a redirect to the
 *                   payment page, or back to the Book page if something is wrong.
 *   GET  /status?ref=SUM...  → { status: paid | declined | cancelled | pending | unknown, amountCents, cardBrand, last4 }
 *
 * Only summit4312.com and www.summit4312.com may call it from a browser.
 */
declare(strict_types=1);

final class App
{
    public function __construct(private array $config, private Ipos $ipos, private string $logFile)
    {
    }

    public function handle(string $method, string $path, array $server, string $rawBody, array $query): void
    {
        $origin = Pay::allowedOrigin($server['HTTP_ORIGIN'] ?? null, $this->config['ALLOWED_ORIGINS']);
        header('Vary: Origin');
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: no-store');
        header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'");
        header('Referrer-Policy: no-referrer');
        if ($origin !== null) {
            header("Access-Control-Allow-Origin: $origin");
        }

        $route = rtrim($path, '/') ?: '/';
        if ($method === 'OPTIONS' && in_array($route, ['/checkout', '/status'], true)) {
            if ($origin === null) {
                $this->json(403, ['error' => 'origin']);
                return;
            }
            header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
            header('Access-Control-Allow-Headers: Content-Type');
            header('Access-Control-Max-Age: 600');
            http_response_code(204);
            return;
        }

        match ([$method, $route]) {
            ['POST', '/checkout'] => $this->checkout($origin, $server, $rawBody),
            ['GET', '/status'] => $this->status($query),
            default => $this->json(404, ['error' => 'not_found']),
        };
    }

    private function checkout(?string $origin, array $server, string $rawBody): void
    {
        $type = strtolower((string) ($server['CONTENT_TYPE'] ?? ''));
        $isJson = str_starts_with($type, 'application/json');
        // A browser always sends Origin on a POST. No Origin, or someone else's, is not our Book page.
        if ($origin === null) {
            $this->json(403, ['error' => 'origin']);
            return;
        }

        if ($isJson) {
            $in = json_decode($rawBody, true);
        } else {
            parse_str($rawBody, $in);
        }
        if (!is_array($in) || strlen($rawBody) > 4000) {
            $this->fail($isJson, 400, ['error' => 'bad_request']);
            return;
        }

        $today = $this->today();
        $check = Pay::validate($in, $today);
        if (!$check['ok']) {
            $this->fail($isJson, 422, ['error' => 'invalid', 'fields' => $check['errors']]);
            return;
        }
        $v = $check['value'];
        $percent = (int) $this->config['DEPOSIT_PERCENT'];
        $amount = Pay::amountCents($v['package'], $percent);
        $ref = Pay::newRef($today);

        try {
            $url = $this->ipos->createPaymentPage(Pay::hppRequest($v, $ref, $amount, $this->config));
        } catch (Throwable $e) {
            $this->log("checkout $ref {$v['package']} {$amount}c: " . $e->getMessage());
            $this->fail($isJson, 502, ['error' => 'payment_page'] + $this->debug($e));
            return;
        }

        $this->log("checkout $ref {$v['package']} {$amount}c: payment page created");
        if ($isJson) {
            $this->json(200, ['url' => $url, 'ref' => $ref, 'amountCents' => $amount]);
        } else {
            http_response_code(303);
            header("Location: $url");
        }
    }

    private function status(array $query): void
    {
        $ref = is_string($query['ref'] ?? null) ? $query['ref'] : '';
        if (!preg_match(Pay::REF_PATTERN, $ref)) {
            $this->json(400, ['error' => 'ref']);
            return;
        }
        try {
            $result = Pay::readStatus($this->ipos->queryStatus($ref));
        } catch (Throwable $e) {
            $this->log("status $ref: " . $e->getMessage());
            $this->json(502, ['error' => 'status'] + $this->debug($e));
            return;
        }
        $this->log("status $ref: {$result['status']}");
        $this->json(200, ['ref' => $ref] + $result);
    }

    /** A JSON error, or for a plain form post, back to the Book page's Pay step with a flag. */
    private function fail(bool $isJson, int $code, array $body): void
    {
        if ($isJson) {
            $this->json($code, $body);
            return;
        }
        http_response_code(303);
        $site = rtrim($this->config['SITE_URL'], '/');
        header("Location: $site/book/?pay=" . ($code === 422 ? 'check' : 'error') . '#pay');
    }

    /** iPOSpays' exact error, only while DEBUG is on in config.php (for setup). */
    private function debug(Throwable $e): array
    {
        return empty($this->config['DEBUG']) ? [] : ['detail' => $e->getMessage()];
    }

    private function today(): string
    {
        return (new DateTimeImmutable('now', new DateTimeZone('America/Chicago')))->format('Y-m-d');
    }

    private function json(int $code, array $body): void
    {
        http_response_code($code);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode($body, JSON_UNESCAPED_SLASHES);
    }

    /** One line per payment step. References, packages and amounts only: never a name, email, card or key. */
    private function log(string $line): void
    {
        $stamp = (new DateTimeImmutable('now', new DateTimeZone('America/Chicago')))->format('Y-m-d H:i:s');
        @file_put_contents($this->logFile, "$stamp $line\n", FILE_APPEND | LOCK_EX);
    }
}
