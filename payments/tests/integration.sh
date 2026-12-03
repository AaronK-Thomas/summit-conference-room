#!/bin/sh
# The whole endpoint against a stand-in for iPOSpays, laid out the way it sits on the GoDaddy hosting.
# Run from the repo root:  docker run --rm -v "$PWD/payments":/app -w /app php:8.3-cli sh tests/integration.sh
set -eu
H=/tmp/home
rm -rf "$H" /tmp/hpp-request.json /tmp/auth-calls
mkdir -p "$H/summit-pay" "$H/public_html/pay.summit4312.com"
cp -R src "$H/summit-pay/src"
cp public/index.php "$H/public_html/pay.summit4312.com/"
sed -e "s/'IPOSPAYS_API_KEY' => 'PASTE'/'IPOSPAYS_API_KEY' => 'test-key'/" \
    -e "s/'IPOSPAYS_SECRET_KEY' => 'PASTE'/'IPOSPAYS_SECRET_KEY' => 'test-secret'/" \
    -e "s/'IPOSPAYS_ECOM_TOKEN' => 'PASTE'/'IPOSPAYS_ECOM_TOKEN' => 'test-ecom'/" \
    -e "s/'IPOSPAYS_TPN' => 'PASTE'/'IPOSPAYS_TPN' => '000000000000'/" \
    -e "s#https://auth.ipospays.com#http://127.0.0.1:9001#" \
    -e "s#https://payment.ipospays.com#http://127.0.0.1:9001#" \
    -e "s#https://api.ipospays.com#http://127.0.0.1:9001#" \
    config.example.php > "$H/summit-pay/config.php"

php -S 127.0.0.1:9001 tests/fake-ipos.php >/dev/null 2>&1 &
php -S 127.0.0.1:9002 "$H/public_html/pay.summit4312.com/index.php" >/dev/null 2>&1 &
sleep 1

fails=0
expect() { if echo "$2" | grep -q -- "$3"; then echo "  ok   $1"; else echo "  FAIL $1"; echo "       got: $2"; fails=$((fails+1)); fi; }
DATE=$(TZ=America/Chicago date -d '+7 days' +%Y-%m-%d)
BODY="{\"package\":\"hour-2\",\"bookingDate\":\"$DATE\",\"name\":\"Pat Renter\",\"email\":\"pat@example.com\",\"phone\":\"405-555-0123\",\"street\":\"123 Main St\",\"zip\":\"73118\",\"amount\":\"1\"}"
U=http://127.0.0.1:9002
req() { php tests/req.php "$@"; }

out=$(req POST $U/checkout https://summit4312.com application/json "$BODY")
expect 'checkout from our site returns the payment page' "$out" '"url":"https://payment.ipospays.com/hpp?t=abc123"'
expect 'and echoes our site for CORS' "$out" 'access-control-allow-origin: https://summit4312.com'
expect 'the amount is the 10% deposit of 2 hours, not what the browser sent' "$(cat /tmp/hpp-request.json)" '"amount":"800"'
expect 'the TPN comes from config' "$(cat /tmp/hpp-request.json)" '"merchantId":"000000000000"'
REF=$(sed 's/.*"transactionReferenceId":"\([A-Z0-9]*\)".*/\1/' /tmp/hpp-request.json)
req POST $U/checkout https://www.summit4312.com application/json "$BODY" >/dev/null
expect 'the sign-in token is reused, not fetched each time' "$(wc -c < /tmp/auth-calls)" '^1$'

out=$(req POST $U/checkout https://evil.example application/json "$BODY")
expect 'another site is refused' "$out" '^403'
expect 'and gets no CORS header' "$(echo "$out" | grep -c access-control-allow-origin || true)" '^0$'
out=$(req POST $U/checkout '' application/json "$BODY")
expect 'no origin is refused' "$out" '^403'
out=$(req OPTIONS $U/checkout https://www.summit4312.com '' '')
expect 'the preflight from www is allowed' "$out" '^204'
out=$(req POST $U/checkout https://summit4312.com application/json '{"package":"hour-2"}')
expect 'missing fields are named' "$out" '"email"'
expect 'with 422' "$out" '^422'

FORM="package=full-day&bookingDate=$DATE&name=Pat+Renter&email=pat%40example.com&phone=4055550123&street=123+Main+St&zip=73118"
out=$(req POST $U/checkout https://summit4312.com application/x-www-form-urlencoded "$FORM")
expect 'a plain form post is sent on to the payment page' "$out" 'location: https://payment.ipospays.com/hpp?t=abc123'
expect 'for the full day deposit' "$(cat /tmp/hpp-request.json)" '"amount":"2750"'
out=$(req POST $U/checkout https://summit4312.com application/x-www-form-urlencoded "package=x")
expect 'a bad form post goes back to the Pay step' "$out" 'location: https://summit4312.com/book/?pay=check#pay'

out=$(req GET "$U/status?ref=$REF" https://summit4312.com '' '')
expect 'status reads paid, with the amount and card' "$out" '"status":"paid","amountCents":800,"cardBrand":"VISA","last4":"1111"'
out=$(req GET "$U/status?ref=../../etc" https://summit4312.com '' '')
expect 'a malformed reference is refused' "$out" '^400'
out=$(req GET "$U/config.php" '' '' '')
expect 'nothing else is served' "$out" '^404'
expect 'the log has no names or emails' "$(cat $H/summit-pay/logs/payments.log)" 'payment page created'
if grep -qi 'pat' "$H/summit-pay/logs/payments.log"; then echo "  FAIL log holds personal data"; fails=$((fails+1)); else echo "  ok   the log holds no personal data"; fi

# Wrong keys: the error names the failed step, and DEBUG shows iPOSpays' own words.
sed -i "s/'test-secret'/'wrong'/; s/'DEBUG' => false/'DEBUG' => true/" "$H/summit-pay/config.php"
rm -f "$H/summit-pay/cache/token.json"
out=$(req POST $U/checkout https://summit4312.com application/json "$BODY")
expect 'with bad keys, checkout fails with 502' "$out" '^502'
expect 'and DEBUG shows the exact iPOSpays error' "$out" 'AUTH_ERR_004'

echo
[ "$fails" = 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
