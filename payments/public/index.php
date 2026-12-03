<?php
/**
 * The one public file at pay.summit4312.com. Everything else, the keys included, lives in the
 * summit-pay folder OUTSIDE public_html, which this finds by looking up from here.
 */
declare(strict_types=1);

$dir = __DIR__;
$base = null;
for ($i = 0; $i < 6 && $base === null; $i++) {
    $dir = dirname($dir);
    if (is_file("$dir/summit-pay/config.php")) {
        $base = "$dir/summit-pay";
    }
}
if ($base === null) {
    http_response_code(500);
    header('Content-Type: application/json');
    echo '{"error":"not_configured"}';
    exit;
}

foreach (["$base/cache", "$base/logs"] as $folder) {
    is_dir($folder) || @mkdir($folder, 0700);
}

require "$base/src/Pay.php";
require "$base/src/Ipos.php";
require "$base/src/App.php";
$config = require "$base/config.php";

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$app = new App($config, new Ipos($config, "$base/cache"), "$base/logs/payments.log");
$app->handle($_SERVER['REQUEST_METHOD'] ?? 'GET', $path, $_SERVER, (string) file_get_contents('php://input'), $_GET);
