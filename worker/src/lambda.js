/**
 * The same payment endpoint on AWS Lambda ("summit-pay", us-east-2), behind a function URL.
 * It runs the Worker's code (index.js) unchanged; this file only turns Lambda's request into a standard
 * Request and the answer back into what Lambda expects.
 *
 * Settings: settings.json, written into the zip by build-lambda.mjs from wrangler.toml [vars].
 * From the function's encrypted environment, never in the repo or the zip:
 *   the four iPOSpays keys (set-keys.sh); NOTIFY_TO, who gets the paid email (set-notify.sh); and the
 *   Google sign-in for the summit@ calendar (google-signin.mjs). Each script keeps the others' values.
 * DEBUG is always off here: iPOSpays' whole answer is never logged on Lambda.
 * There is no per-visitor rate limit on Lambda; the function's reserved concurrency (5) caps it instead.
 */
import { readFileSync } from 'node:fs';
import { awsDeps } from './aws.js';
import { handle, SECRETS } from './index.js';

/** Taken from the environment; everything else comes from settings.json. */
export const FROM_ENV = [...SECRETS, 'NOTIFY_TO', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'];

/** Kept for the life of the Lambda instance: the iPOSpays sign-in token. */
const tokenCache = {};
/** @type {Record<string, any> | undefined} */
let env;
/** @type {Promise<Awaited<ReturnType<typeof awsDeps>>> | undefined} */
let aws;

/** @param {Record<string, any>} event a function URL event (payload format 2.0) */
export async function handler(event) {
  env ??= settings(JSON.parse(readFileSync(new URL('./settings.json', import.meta.url), 'utf8')), process.env);
  aws ??= awsDeps(env).catch((e) => {
    console.log(`store and email off: ${e instanceof Error ? e.name : 'error'}`);
    return {};
  });
  return respond(event, env, {
    fetch: (url, init) => fetch(url, init),
    cache: tokenCache,
    now: () => Date.now(),
    log: (line) => console.log(line),
    ...(await aws),
  });
}

/**
 * The settings from the zip, plus only FROM_ENV from the environment. DEBUG is forced off.
 * @param {Record<string, string>} vars @param {Record<string, string | undefined>} processEnv
 */
export function settings(vars, processEnv) {
  /** @type {Record<string, string>} */
  const out = { ...vars, DEBUG: 'false' };
  for (const k of FROM_ENV) out[k] = processEnv[k] ?? '';
  return out;
}

/**
 * @param {Record<string, any>} event @param {Record<string, any>} e
 * @param {import('./index.js').Deps} deps
 */
export async function respond(event, e, deps) {
  return fromResponse(await handle(toRequest(event), e, deps));
}

/** @param {Record<string, any>} event */
export function toRequest(event) {
  const http = event.requestContext?.http ?? {};
  const method = String(http.method ?? 'GET').toUpperCase();
  const host = event.requestContext?.domainName ?? 'localhost';
  const query = event.rawQueryString ? `?${event.rawQueryString}` : '';
  const headers = new Headers();
  for (const [k, v] of Object.entries(event.headers ?? {})) if (typeof v === 'string') headers.set(k, v);
  /** @type {RequestInit} */
  const init = { method, headers };
  if (event.body != null && method !== 'GET' && method !== 'HEAD') {
    init.body = event.isBase64Encoded ? Buffer.from(event.body, 'base64') : String(event.body);
  }
  return new Request(`https://${host}${event.rawPath ?? '/'}${query}`, init);
}

/** @param {Response} res */
export async function fromResponse(res) {
  /** @type {Record<string, string>} */
  const headers = {};
  res.headers.forEach((v, k) => {
    headers[k] = v;
  });
  return { statusCode: res.status, headers, body: await res.text(), isBase64Encoded: false };
}
