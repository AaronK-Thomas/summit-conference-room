<?php
/**
 * The three iPOSpays calls (docs.ipospays.com/hosted-payment-page). Every failure throws IposError with
 * what iPOSpays said, so the log, and the response when DEBUG is on, show the exact error.
 *
 * The keys come from config.php, which lives outside public_html and is never in the repo.
 */
declare(strict_types=1);

final class IposError extends RuntimeException
{
    public function __construct(string $step, public readonly int $httpStatus, public readonly string $body)
    {
        parent::__construct("$step failed: HTTP $httpStatus " . substr($body, 0, 2000));
    }
}

final class Ipos
{
    /** Ask for a token that lasts this long, and stop using it this many seconds before it ends. */
    private const TOKEN_MINUTES = 60;
    private const TOKEN_MARGIN = 300;

    public function __construct(private array $config, private string $cacheDir)
    {
    }

    /** Creates the payment page and returns its address. */
    public function createPaymentPage(array $request): string
    {
        [$status, $body] = $this->send('POST', $this->config['IPOSPAYS_PAYMENT_URL'], ['token: ' . $this->token()], $request);
        $json = json_decode($body, true);
        $url = is_array($json) ? ($json['information'] ?? null) : null;
        if ($status !== 200 || !Pay::isPaymentPageUrl($url)) {
            throw new IposError('Create payment page', $status, $body);
        }
        return $url;
    }

    /** What iPOSpays says happened to one payment. */
    public function queryStatus(string $ref): mixed
    {
        $url = $this->config['IPOSPAYS_QUERY_URL'] . '?' . http_build_query([
            'tpn' => $this->config['IPOSPAYS_TPN'],
            'transactionReferenceId' => $ref,
        ]);
        [$status, $body] = $this->send('GET', $url, ['Authorization: ' . $this->config['IPOSPAYS_ECOM_TOKEN']]);
        $json = json_decode($body, true);
        if ($status !== 200 || !is_array($json)) {
            throw new IposError('Payment status', $status, $body);
        }
        return $json;
    }

    /** A sign-in token, reused from the cache until shortly before it ends. */
    private function token(): string
    {
        $file = $this->cacheDir . '/token.json';
        $fh = fopen($file, 'c+');
        if ($fh === false) {
            throw new RuntimeException("Can't open $file: is the cache folder there and writable?");
        }
        try {
            flock($fh, LOCK_EX);
            $cached = json_decode((string) stream_get_contents($fh), true);
            if (is_array($cached) && is_string($cached['token'] ?? null) && ($cached['until'] ?? 0) > time()) {
                return $cached['token'];
            }

            [$status, $body] = $this->send('POST', $this->config['IPOSPAYS_AUTH_URL'], [
                'apiKey: ' . $this->config['IPOSPAYS_API_KEY'],
                'secretKey: ' . $this->config['IPOSPAYS_SECRET_KEY'],
                // The brief and some docs name this jwtTokenExpiryMinutes; integrations that work send
                // TokenExpiryMinutes. Both are sent, so whichever iPOSpays reads, the token lasts an hour.
                'TokenExpiryMinutes: ' . self::TOKEN_MINUTES,
                'jwtTokenExpiryMinutes: ' . self::TOKEN_MINUTES,
            ]);
            $json = json_decode($body, true);
            $token = is_array($json) ? ($json['token'] ?? null) : null;
            if ($status !== 200 || ($json['responseCode'] ?? null) !== '00' || !is_string($token) || $token === '') {
                throw new IposError('Sign in (authenticate-token)', $status, $body);
            }

            ftruncate($fh, 0);
            rewind($fh);
            fwrite($fh, json_encode(['token' => $token, 'until' => time() + self::TOKEN_MINUTES * 60 - self::TOKEN_MARGIN]));
            return $token;
        } finally {
            flock($fh, LOCK_UN);
            fclose($fh);
        }
    }

    /** @return array{0:int,1:string} the HTTP status and the body */
    private function send(string $method, string $url, array $headers, ?array $json = null): array
    {
        $ch = curl_init($url);
        $headers[] = 'Accept: application/json';
        $opts = [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 25,
            CURLOPT_FOLLOWLOCATION => false,
        ];
        if ($json !== null) {
            $headers[] = 'Content-Type: application/json';
            $opts[CURLOPT_POSTFIELDS] = json_encode($json, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        } elseif ($method === 'POST') {
            $opts[CURLOPT_POSTFIELDS] = '';
        }
        $opts[CURLOPT_HTTPHEADER] = $headers;
        curl_setopt_array($ch, $opts);
        $body = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $err = curl_error($ch);
        curl_close($ch);
        if ($body === false) {
            throw new IposError("$method $url", 0, "network error: $err");
        }
        return [$status, (string) $body];
    }
}
