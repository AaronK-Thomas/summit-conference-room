// Signs the summit-pay endpoint in to the summit@riseconcepts.com Google Calendar, once. Run it yourself:
//   node worker/google-signin.mjs ~/Downloads/client_secret_….json
// The file is the OAuth client you download from Google Cloud: a "Web application" client with
// http://localhost:53682/callback as its authorized redirect URI, or a "Desktop app" client. A browser opens:
// sign in as summit@riseconcepts.com and allow it. The script then checks it can read the calendar, and
// saves the client and the sign-in on the summit-pay Lambda (keeping everything else there unchanged).
// Nothing is printed but the result. Delete the downloaded file afterwards.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ACCOUNT = 'summit@riseconcepts.com';
const SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.readonly'];
const AWS_ENV = { ...process.env, AWS_PROFILE: process.env.AWS_PROFILE ?? 'summit-staging', AWS_REGION: process.env.AWS_REGION ?? 'us-east-2', AWS_PAGER: '' };

const file = process.argv[2];
if (!file) {
  console.error('Give the downloaded client file: node worker/google-signin.mjs ~/Downloads/client_secret_….json');
  process.exit(1);
}
const downloaded = JSON.parse(readFileSync(file, 'utf8'));
// A Web application client only accepts the redirect URI registered on it; a Desktop app takes any port.
const WEB_PORT = 53682;
const client = downloaded.web ?? downloaded.installed;
const isWeb = Boolean(downloaded.web);
if (!client?.client_id || !client?.client_secret) {
  console.error('That file is not an OAuth client (Web application or Desktop app). Nothing was changed.');
  process.exit(1);
}

const b64url = (/** @type {Buffer} */ b) => b.toString('base64url');
const verifier = b64url(randomBytes(32));
const state = b64url(randomBytes(16));

const code = await new Promise((resolve, reject) => {
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.pathname !== (isWeb ? '/callback' : '/')) return res.writeHead(404).end();
    const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(ok ? 'Signed in. You can close this tab and go back to the terminal.' : 'Sign-in failed. Go back to the terminal.');
    server.close();
    ok ? resolve(u.searchParams.get('code')) : reject(new Error(u.searchParams.get('error') ?? 'the sign-in did not match'));
  });
  server.on('error', (e) => reject(new Error(`can't listen on port ${WEB_PORT}: ${e.code ?? e.message}`)));
  server.listen(isWeb ? WEB_PORT : 0, isWeb ? 'localhost' : '127.0.0.1', () => {
    const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    redirect = isWeb ? `http://localhost:${WEB_PORT}/callback` : `http://127.0.0.1:${port}`;
    const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    for (const [k, v] of Object.entries({
      client_id: client.client_id,
      redirect_uri: redirect,
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      login_hint: ACCOUNT,
      state,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
    })) auth.searchParams.set(k, v);
    console.log(`Opening the browser. Sign in as ${ACCOUNT} and allow access.`);
    execFileSync('open', [auth.toString()]);
  });
  setTimeout(() => reject(new Error('no sign-in within 5 minutes')), 300_000).unref();
});
/** @type {string} */
var redirect;

const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id: client.client_id, client_secret: client.client_secret, code, code_verifier: verifier, redirect_uri: redirect, grant_type: 'authorization_code' }),
});
const tokens = await tokenRes.json();
if (!tokenRes.ok || !tokens.refresh_token) {
  const hint = tokens.error === 'redirect_uri_mismatch' ? ` Add http://localhost:${WEB_PORT}/callback to the client's authorized redirect URIs.` : '';
  console.error(`Google didn't give a lasting sign-in (${tokens.error ?? tokenRes.status}).${hint} Nothing was changed.`);
  process.exit(1);
}

// Signed in as the right account?
const idPayload = JSON.parse(Buffer.from(String(tokens.id_token).split('.')[1] ?? '', 'base64url').toString('utf8') || '{}');
if (String(idPayload.email).toLowerCase() !== ACCOUNT) {
  console.error(`That was ${idPayload.email ?? 'another account'}, not ${ACCOUNT}. Run it again and pick ${ACCOUNT}. Nothing was changed.`);
  process.exit(1);
}

// Can it read the calendar's free/busy?
const now = new Date();
const fb = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
  method: 'POST',
  headers: { Authorization: `Bearer ${tokens.access_token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ timeMin: now.toISOString(), timeMax: new Date(now.getTime() + 86_400_000).toISOString(), items: [{ id: ACCOUNT }] }),
});
const fbJson = await fb.json();
if (!fb.ok || fbJson.calendars?.[ACCOUNT]?.errors?.length) {
  console.error(`Signed in, but the calendar can't be read (HTTP ${fb.status}). Is the Calendar API turned on in the project? Nothing was changed.`);
  process.exit(1);
}

// Save it on the function, keeping its other values.
const dir = mkdtempSync(join(tmpdir(), 'summit-google-'));
try {
  const cur = join(dir, 'cur.json');
  const next = join(dir, 'next.json');
  writeFileSync(cur, '', { mode: 0o600 });
  writeFileSync(next, '', { mode: 0o600 });
  const vars = JSON.parse(
    execFileSync('aws', ['lambda', 'get-function-configuration', '--function-name', 'summit-pay', '--query', 'Environment.Variables', '--output', 'json'], { env: AWS_ENV, encoding: 'utf8' }),
  ) ?? {};
  Object.assign(vars, { GOOGLE_CLIENT_ID: client.client_id, GOOGLE_CLIENT_SECRET: client.client_secret, GOOGLE_REFRESH_TOKEN: tokens.refresh_token });
  writeFileSync(next, JSON.stringify({ Variables: vars }), { mode: 0o600 });
  const out = execFileSync(
    'aws',
    ['lambda', 'update-function-configuration', '--function-name', 'summit-pay', '--environment', `file://${next}`, '--query', 'LastUpdateStatus', '--output', 'text'],
    { env: AWS_ENV, encoding: 'utf8' },
  );
  console.log(`Signed in as ${ACCOUNT}, the calendar can be read, and it is saved on summit-pay (${out.trim()}).`);
  console.log('Everything else on the function is unchanged. You can delete the downloaded client file now.');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
