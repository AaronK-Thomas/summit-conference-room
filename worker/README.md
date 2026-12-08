# Payments: the summit-pay endpoint

The site (GitHub Pages) can't keep a secret, so card payments go through this small endpoint. It holds
the iPOSpays keys, works out the amount from its own price table, and sends the renter to iPOSpays'
payment page. The site never sees a card number.

It runs on **AWS Lambda** in the Summit account, as the function `summit-pay` (us-east-2), at its
function URL:

`https://wsgcyxd3nqnssqnj7xvzgveala0txpfz.lambda-url.us-east-2.on.aws`

`payments.endpoint` in `src/content/payments.ts` holds that address. There is no custom domain and
nothing changes at GoDaddy. Brett set up the access on 2026-12-07 (below).

```
Book page  ── POST /checkout ──▶  summit-pay  ── iPOSpays: sign in, create page
   ▲                                  │
   │                         { url } or a redirect
   │                                  ▼
   │                      iPOSpays payment page (card entered there)
   │                                  │
/payment/complete/?ref=…  ◀───────────┘   (or /payment/failed/, /payment/cancelled/)
   └── GET /status?ref=…  ──▶  summit-pay  ── iPOSpays: queryPaymentStatus
```

- **`POST /checkout`** takes `package` (`hour-1`, `hour-2`, `hour-3`, `half-day`, `full-day`),
  `bookingDate`, `name`, `email`, `phone`, `street` and `zip`. It answers JSON `{ url, ref, amountCents }`,
  or for a plain form post, a redirect. It never takes an amount: the price comes from `src/pay.js`,
  times `DEPOSIT_PERCENT` (10 now).
- **`GET /status?ref=SUM…`** answers `paid`, `declined`, `cancelled`, `pending` or `unknown`, with the
  amount, card brand and last four. Only this counts as paid. Anyone can type what iPOSpays adds to the
  return address.
- **`POST /notify?ref=SUM…`** is iPOSpays telling us a payment finished. Served only while the paid
  email is on (below). What iPOSpays sends is ignored: the endpoint asks iPOSpays' status itself.
- Only `https://summit4312.com` and `https://www.summit4312.com` may call it from a browser.

| File | What it holds |
|---|---|
| `src/pay.js` | The rules: prices, validation, the reference, the iPOSpays request, reading the status, the paid email's text |
| `src/ipos.js` | The three iPOSpays calls |
| `src/index.js` | The routes, CORS, the paid email's timing and the log |
| `src/lambda.js` | Runs `index.js` on Lambda: turns the function URL's request and answer into standard ones |
| `src/aws.js` | The paid email on Lambda: DynamoDB for waiting bookings, SES to send |
| `wrangler.toml` | Settings that aren't secret: deposit %, allowed sites, iPOSpays addresses, the bookings table and sender (its `[vars]`) |
| `build-lambda.mjs` | Builds `dist/summit-pay.zip`: the code plus `settings.json` from `wrangler.toml` |
| `set-keys.sh` | Sets the four iPOSpays keys on the function, without them showing anywhere |
| `set-notify.sh` | Sets who gets the paid email (or turns it off), keeping the keys as they are |

## The paid email
When a deposit is paid, Rise gets one email: what was booked, the date, the renter's name, email and
phone, the amount, the card and the reference, so it can be matched to the booking on the
summit@riseconcepts.com calendar.

- **At checkout** the booking details are saved in the DynamoDB table `summit-pay-bookings` under the
  reference, and iPOSpays is given `/notify?ref=…` to call when the payment finishes.
- **When "paid" is first seen,** by the renter's return page (`/status`) or by iPOSpays' notice
  (`/notify`), whichever comes first, the row is marked emailed and SES sends the email from
  `summit@riseconcepts.com` to `NOTIFY_TO`. A refresh or a second notice sends nothing more. If sending
  fails, the mark is taken off so the next check tries again.
- Rows expire 30 days after checkout. The details are never logged; the log says `paid email SUM…: sent`.
- **It is on only when** `BOOKINGS_TABLE` and `NOTIFY_FROM` (in `wrangler.toml`) and `NOTIFY_TO` (on the
  function) are all set. Without them nothing is saved, `/notify` isn't served, and iPOSpays isn't asked
  to notify. Set or change the address with `sh worker/set-notify.sh clandis@riseconcepts.com`, or
  `sh worker/set-notify.sh off`.
- **Needs from Brett:** the table, the two SES identities (sender and recipient, each verified by
  clicking AWS's email), and permission for the function's role to use them. SES stays in its sandbox, so
  it can only send to verified addresses. riseconcepts.com's DMARC is `p=none`, so no DNS changes.
- Not confirmed yet: iPOSpays' notice (`notifyByPOST` and `postAPI` in the payment request). If it never
  arrives, the email still goes when the renter comes back to the site.

The four keys are **Lambda environment variables**, stored encrypted by AWS. They are never in the
repo, the zip, `wrangler.toml`, a plan or a note.

## What Brett set up (2026-12-07)
- The role `summit-pay-exec`, used by the function. It can only write the function's logs.
- The policy `aaron-summit-pay` on the `RiseAaron` key (profile `summit-staging`), separate from the
  staging policy. It allows only the function named `summit-pay` in us-east-2: create, read and update
  it, its function URL, its public-invoke permission and its concurrency, plus reading its logs.
- **Not allowed, on purpose:** the AWS console (the key is command-line only), tags (`--tags` on create
  is refused), and delete. Ask Brett to remove or rebuild it.
- **Brett's rules:** it never logs the keys, iPOSpays' whole answers, or renters' details. If the
  address answers `403` from AWS itself, run `aws lambda get-policy --function-name summit-pay` and
  send Brett the output (the public-invoke permission is usually missing).

## How it was deployed (for a rebuild)
From the repo root, with `AWS_PROFILE=summit-staging AWS_REGION=us-east-2`:

```sh
node worker/build-lambda.mjs
aws lambda create-function --function-name summit-pay --runtime nodejs22.x --handler lambda.handler \
  --role "arn:aws:iam::$(aws sts get-caller-identity --query Account --output text):role/summit-pay-exec" --zip-file fileb://worker/dist/summit-pay.zip \
  --timeout 30 --memory-size 256 --architectures arm64
aws lambda put-function-concurrency --function-name summit-pay --reserved-concurrent-executions 5
aws lambda create-function-url-config --function-name summit-pay --auth-type NONE
aws lambda add-permission --function-name summit-pay --statement-id FunctionURLAllowPublicAccess \
  --action lambda:InvokeFunctionUrl --principal "*" --function-url-auth-type NONE
aws lambda add-permission --function-name summit-pay --statement-id FunctionURLInvokeAllowPublicAccess \
  --action lambda:InvokeFunction --principal "*" --invoked-via-function-url
sh worker/set-keys.sh
```

The function URL has no CORS settings of its own: the code answers CORS, so leave them off. The 30-second
timeout covers iPOSpays' slowest answer (the code gives up on a call after 25 seconds).

## Updating the code
```sh
node worker/build-lambda.mjs
AWS_PROFILE=summit-staging AWS_REGION=us-east-2 aws lambda update-function-code \
  --function-name summit-pay --zip-file fileb://worker/dist/summit-pay.zip --query LastUpdateStatus
```
The keys stay as they are. Settings (deposit %, allowed sites) are in `wrangler.toml` `[vars]` and go
into the zip, so change them there and redeploy. Prices live in `src/pay.js` **and**
`../src/content/site.ts` (site): change both, and `npm run test:unit` fails until they agree.

## The four keys
Run `sh worker/set-keys.sh` yourself, in your own terminal. It asks for each key without showing it,
writes them to a file only you can read, sends that to Lambda and deletes it. Lambda replaces **all**
its environment variables on every update, so the script always asks for all four. Never put the keys
on a command line (shell history) or in an email or message.

**Never print the function's configuration in full:** `aws lambda get-function-configuration` shows the
keys. Use `--query` to pick what you need, for example
`--query '{Update:LastUpdateStatus,Keys:keys(Environment.Variables)}'` (names only).

Where each one comes from, in the iPOSpays merchant portal (ipospays.com), for the Rise Concepts terminal:

| Key | Where to get it |
|---|---|
| `IPOSPAYS_TPN` | The terminal's TPN (12 digits), on the terminal's page in the portal |
| `IPOSPAYS_API_KEY` | Settings → Generate Ecom/API keys (Merchant Admin) → API key |
| `IPOSPAYS_SECRET_KEY` | Same screen → secret key. Shown once: paste it straight into the prompt |
| `IPOSPAYS_ECOM_TOKEN` | Settings → Merchant Keys / Ecom Token → pick the TPN → Generate Token |

If the portal doesn't show these, ask Dejavoo dev support (devsupport@dejavoo.io) or Brock to turn on
**Hosted Payment Page (PaymentTokenization)** for the TPN and issue production keys.

## When checkout fails
The Book page says it couldn't open the payment page, and the endpoint answers `502`. The reason is in
the log (it never goes in the answer):

```sh
AWS_PROFILE=summit-staging AWS_REGION=us-east-2 aws logs filter-log-events \
  --log-group-name /aws/lambda/summit-pay --start-time $(( ($(date +%s) - 3600) * 1000 )) \
  --query 'events[].message' --output text | tr '\t' '\n' | grep -E 'checkout|status '
```

- `AUTH_ERR_004`: the API key or secret is wrong. Run `set-keys.sh` again.
- `AUTH_ERR_005` or "not registered for PaymentTokenization": HPP isn't on for this TPN. Dejavoo dev
  support has to turn it on.
- `Not configured: missing IPOSPAYS_…`: that key hasn't been set.

On Lambda the log keeps only iPOSpays' HTTP status and error codes, never its whole answer (`DEBUG` is
always off there).

## Keeping it secure
- **The AWS key is the thing to protect.** Whoever has `RiseAaron`'s key can change the code, and with
  it where renters are sent to pay. Keep it in `~/.aws/credentials` only.
- **What it already does:** the amount comes from its own price table; only iPOSpays' status lookup
  counts as paid; only our two sites may call it from a browser; references can't practically be
  guessed; the log keeps references, amounts and iPOSpays' error codes, never names, emails, cards,
  keys or IP addresses.
- **At most 5 requests at a time** (the function's reserved concurrency). Past that, AWS answers `429`.
  It slows anyone scripting the endpoint, for example to make payment pages for testing stolen cards.
- **Card testing is mostly iPOSpays' side.** Once someone has a payment page, the card attempts happen
  there. Ask Dejavoo what fraud controls are on for the TPN, and watch the iPOSpays portal for bursts of
  small declined payments.

## Tests
From the repo root, `npm run test:unit` runs them along with the site's:
- `tests/unit/worker-pay.test.ts` checks the rules.
- `tests/unit/worker-app.test.ts` runs the whole endpoint against a stand-in for iPOSpays, using the
  settings in `wrangler.toml`.
- `tests/unit/worker-lambda.test.ts` runs it through the Lambda wrapper: function URL requests in, the
  keys only from the environment, `DEBUG` always off.
- `tests/unit/payments.test.ts` checks that the site and the endpoint agree on prices, deposit and
  reference.

## Running it on Cloudflare instead
The same code also runs as a Cloudflare Worker (`src/index.js` is a Worker; `wrangler.toml` is its
setup). It isn't deployed. To use it: a free Cloudflare account with two-factor sign-in, `wrangler login`,
`wrangler deploy` from `worker/`, then `wrangler secret put` for each of the four keys. Then change
`payments.endpoint` to its `https://summit-pay.<subdomain>.workers.dev` address. On Cloudflare it also
limits each visitor (5 checkouts and 30 status checks a minute) and can show iPOSpays' exact error with
`wrangler deploy --var DEBUG:true` during setup.

## Not confirmed yet (iPOSpays' docs site blocks automated reading)
Built from the brief and from public integrations that ran against iPOSpays' sandbox. The first real
payment settles these, and the log shows what came back:
- the token lifetime header: it is sent as both `TokenExpiryMinutes` and `jwtTokenExpiryMinutes`;
- the status answer's shape: `{ iposHPResponse }`, `{ status, data }` and `{ data: { iposHPResponse } }`
  are all read;
- amounts in the status answer are read as whole cents; anything with a decimal point is left off the
  page rather than guessed at;
- the reference is 20 characters, because a sandbox-tested integration found iPOSpays takes no more.

Settled on 2026-12-07 with the real keys: sign-in works, the payment page is created (its address is on
`pay.ipospays.com`), and the status of an unpaid page reads `pending`.
