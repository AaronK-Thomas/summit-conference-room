<?php
// req.php METHOD URL ORIGIN CONTENT-TYPE BODY → prints "STATUS", the lower-cased headers, then the body.
[, $method, $url, $origin, $type, $body] = $argv + [5 => ''];
$ch = curl_init($url);
$h = [];
if ($origin !== '') $h[] = "Origin: $origin";
if ($type !== '') $h[] = "Content-Type: $type";
curl_setopt_array($ch, [CURLOPT_CUSTOMREQUEST => $method, CURLOPT_RETURNTRANSFER => true, CURLOPT_HEADER => true, CURLOPT_HTTPHEADER => $h]);
if ($body !== '') curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
$out = curl_exec($ch);
$size = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
echo curl_getinfo($ch, CURLINFO_RESPONSE_CODE), "\n", strtolower(substr($out, 0, $size)), substr($out, $size), "\n";
