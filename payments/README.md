# Payments: pay.summit4312.com

The site (GitHub Pages) can't keep a secret, so card payments go through this small PHP endpoint on
Rise's GoDaddy hosting. It holds the iPOSpays keys, works out the amount from its own price table, and
sends the renter to iPOSpays' payment page. The site never sees a card number.

```
Book page  ── POST /checkout ──▶  pay.summit4312.com  ── iPOSpays: sign in, create page
   ▲                                     │
   │                            { url } or a redirect
   │                                     ▼
   │                         iPOSpays payment page (card entered there)
   │                                     │
/payment/complete/?ref=…  ◀──────────────┘   (or /payment/failed/, /payment/cancelled/)
   └── GET /status?ref=…  ──▶  pay.summit4312.com  ── iPOSpays: queryPaymentStatus
```

- **`POST /checkout`** takes `package` (`hour-1`, `hour-2`, `hour-3`, `half-day`, `full-day`),
  `bookingDate`, `name`, `email`, `phone`, `street`, `zip`. It answers JSON `{ url }`, or for a plain
  form post, a redirect. It never takes an amount: the price comes from `src/Pay.php`, times
  `DEPOSIT_PERCENT` (10 now).
- **`GET /status?ref=SUM…`** answers `paid`, `declined`, `cancelled`, `pending` or `unknown`, with the
  amount, card brand and last four. Only this counts as paid. What iPOSpays adds to the return address
  can be typed by anyone.
- Only `https://summit4312.com` and `https://www.summit4312.com` may call it from a browser.

## What goes where on the hosting

```
/home/<cpanel user>/
├── summit-pay/                 ← OUTSIDE public_html: nothing here can be downloaded
│   ├── config.php              ← the keys (from config.example.php). Never in the repo.
│   ├── src/Pay.php, Ipos.php, App.php
│   ├── cache/                  ← made on first use: the iPOSpays sign-in token
│   └── logs/payments.log       ← made on first use: references and amounts only, no names or cards
└── public_html/pay.summit4312.com/   ← the subdomain's folder (whatever cPanel names it)
    ├── index.php
    └── .htaccess
```

`index.php` finds `summit-pay/` by looking in the folders above itself, so it works whether cPanel puts
the subdomain's folder in `public_html/` or beside it.

## Setting it up (once)

### 1. Make the subdomain on the hosting
1. GoDaddy → **My Products** → Web Hosting → **Manage** → **cPanel Admin**.
2. cPanel → **Domains** → **Create A New Domain** (older cPanel: **Subdomains**).
   Domain: `pay.summit4312.com`. Leave "Share document root" **unticked**. Note the document root it
   shows (for example `/home/<user>/public_html/pay.summit4312.com`). Submit.
3. Note the hosting's IP address: cPanel's right-hand column, **Shared IP Address** (or **Server
   Information**).

### 2. Point the subdomain at the hosting (GoDaddy DNS)
GoDaddy → **My Products** → summit4312.com → **DNS** → **Add New Record**:

| Type | Name | Value | TTL |
|---|---|---|---|
| A | `pay` | the IP from step 1.3 | 1 hour |

Change nothing else. The `@` and `www` records keep the main site on GitHub Pages.

### 3. HTTPS for pay.summit4312.com
Once `pay.summit4312.com` resolves (minutes to an hour): cPanel → **SSL/TLS Status** → tick
`pay.summit4312.com` → **Run AutoSSL**. If the plan has no AutoSSL, use GoDaddy's own SSL for the
subdomain (My Products → SSL Certificates). Check `https://pay.summit4312.com/status` in a browser:
it should load with a padlock and show `{"error":"ref"}`.

### 4. Upload the files (cPanel → File Manager)
1. In your home folder (the level that holds `public_html`, not inside it): **+ Folder** → `summit-pay`.
   Inside it: **+ Folder** → `src`. Upload `payments/src/Pay.php`, `Ipos.php` and `App.php` into
   `summit-pay/src/`.
2. Open the subdomain's document root from step 1.2. Upload `payments/public/index.php`. For
   `.htaccess`: File Manager → **Settings** → tick **Show Hidden Files**, then **+ File** → `.htaccess`
   and paste in the contents of `payments/public/.htaccess`. (Mac Finder hides dot-files, so uploading
   it is fiddly.)
3. In `summit-pay/`: **+ File** → `config.php`. Right-click → **Edit**, paste the whole of
   `payments/config.example.php`, then fill in the four `PASTE` values (next section) and save.
4. Right-click `config.php` → **Change Permissions** → `600` (owner read/write only).

SFTP works too (cPanel → **SSH Access** / **FTP Accounts** for the login). The paths are the same.

### 5. Where each key comes from
In the iPOSpays merchant portal (ipospays.com), for the Rise Concepts terminal:

| `config.php` line | Where to get it |
|---|---|
| `IPOSPAYS_TPN` | The terminal's TPN (12 digits), on the terminal's page in the portal |
| `IPOSPAYS_API_KEY` | Settings → Generate Ecom/API keys (Merchant Admin) → API key |
| `IPOSPAYS_SECRET_KEY` | Same screen → secret key. Shown once: paste it straight into config.php |
| `IPOSPAYS_ECOM_TOKEN` | Settings → Merchant Keys / Ecom Token → pick the TPN → Generate Token |

If the portal doesn't show these, ask Dejavoo dev support (devsupport@dejavoo.io) or Brock to turn on
**Hosted Payment Page (PaymentTokenization)** for the TPN and issue production keys.

Never email or message the keys, and never put them in the repo, a plan or a note.

### 6. First check (no card)
1. In `config.php`, set `'DEBUG' => true` for now.
2. Go to `https://summit4312.com/book/#pay`, fill in the form with a real-looking test booking, and
   click **Continue to payment**.
3. **Working:** you land on an iPOSpays page showing "Summit by Rise Concepts" and the deposit. **Stop
   there**: closing the tab charges nothing.
4. **Not working:** the form says it couldn't open the payment page. In the browser's developer tools
   (Network tab → `checkout` → Response), `detail` has iPOSpays' exact words. The same line is in
   `summit-pay/logs/payments.log`. Common ones:
   - `AUTH_ERR_004`: the API key or secret is wrong.
   - `AUTH_ERR_005` or "User is not registered for PaymentTokenization": HPP isn't on for this TPN
     yet. Dejavoo dev support has to turn it on.
5. Set `'DEBUG' => false` again when it works.

## Updating the code later
Upload the changed files from `payments/src/` over the ones in `summit-pay/src/`. `config.php` stays
as it is. Prices live in `src/Pay.php` **and** `src/content/site.ts` (site): change both, and
`npm run test:unit` fails until they agree.

## Tests
From the repo root (needs Docker; nothing is installed on the Mac):

```sh
docker run --rm -v "$PWD/payments":/app -w /app php:8.3-cli php tests/run.php          # the rules
docker run --rm -v "$PWD/payments":/app -w /app php:8.3-cli sh tests/integration.sh     # the endpoint, against a stand-in for iPOSpays
```

## Not confirmed yet (iPOSpays' docs site blocks automated reading)
Built from the brief and from public integrations that ran against iPOSpays' sandbox. The first real
payment settles these, and `logs/payments.log` plus `DEBUG` show what came back:
- the token lifetime header: sent as both `TokenExpiryMinutes` and `jwtTokenExpiryMinutes`;
- the status answer's shape: `{ iposHPResponse }`, `{ status, data }` and `{ data: { iposHPResponse } }`
  are all read;
- amounts in the status answer are read as whole cents; anything with a decimal point is left off the
  page rather than guessed at;
- the reference is 20 characters, because a sandbox-tested integration found iPOSpays takes no more.
