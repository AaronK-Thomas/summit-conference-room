<?php
// A stand-in for iPOSpays for tests/integration.sh: checks the headers each call needs and answers the
// way the real service does. It writes the last payment-page request to /tmp/hpp-request.json.
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
header('Content-Type: application/json');
if ($path === '/v1/authenticate-token') {
    $ok = ($_SERVER['HTTP_APIKEY'] ?? '') === 'test-key' && ($_SERVER['HTTP_SECRETKEY'] ?? '') === 'test-secret';
    file_put_contents('/tmp/auth-calls', "x", FILE_APPEND);
    echo $ok ? '{"responseCode":"00","responseMessage":"Success","token":"jwt-123"}' : '{"errorCode":"AUTH_ERR_004","errorMessage":"Invalid credentials"}';
    if (!$ok) http_response_code(401);
} elseif ($path === '/api/v3/external-payment-transaction') {
    if (($_SERVER['HTTP_TOKEN'] ?? '') !== 'jwt-123') { http_response_code(401); echo '{"errors":[{"message":"bad token"}]}'; return; }
    file_put_contents('/tmp/hpp-request.json', file_get_contents('php://input'));
    echo '{"message":"Url generated Successful","information":"https://payment.ipospays.com/hpp?t=abc123"}';
} elseif ($path === '/v1/queryPaymentStatus') {
    if (($_SERVER['HTTP_AUTHORIZATION'] ?? '') !== 'test-ecom') { http_response_code(401); echo '{}'; return; }
    echo '{"status":"Success","data":{"responseCode":"200","responseMessage":"Successful","transactionReferenceId":"' . $_GET['transactionReferenceId'] . '","totalAmount":"800","cardType":"VISA","cardLast4Digit":"1111"}}';
} else { http_response_code(404); echo '{}'; }
