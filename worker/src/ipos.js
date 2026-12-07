/**
 * The three iPOSpays calls (docs.ipospays.com/hosted-payment-page). Every failure throws IposError with
 * what iPOSpays said, so the log, and the response when DEBUG is on, show the exact error.
 *
 * The keys are Worker secrets (wrangler secret put), never in the repo.
 */
import { isPaymentPageUrl } from './pay.js';

export class IposError extends Error {
  /**
   * @param {string} step
   * @param {number} httpStatus
   * @param {string} body
   */
  constructor(step, httpStatus, body) {
    super(`${step} failed: HTTP ${httpStatus} ${body.slice(0, 2000)}`);
    this.name = 'IposError';
    this.step = step;
    this.httpStatus = httpStatus;
    this.body = body;
  }
}

/** Ask for a token that lasts this long, and stop using it this many seconds before it ends. */
const TOKEN_MINUTES = 60;
const TOKEN_MARGIN_S = 300;
const TIMEOUT_MS = 25_000;

/**
 * @typedef {{ token?: string, until?: number, key?: string }} TokenCache
 * @typedef {(url: string, init: RequestInit) => Promise<Response>} Fetch
 */

export class Ipos {
  /**
   * @param {Record<string, string>} env the Worker's vars and secrets
   * @param {{ fetch: Fetch, cache: TokenCache, now: () => number }} deps
   */
  constructor(env, deps) {
    this.env = env;
    this.deps = deps;
  }

  /**
   * Creates the payment page and returns its address.
   * @param {object} request
   */
  async createPaymentPage(request) {
    const [status, body] = await this.send('POST', this.env.IPOSPAYS_PAYMENT_URL, { token: await this.token() }, request);
    const url = parse(body)?.information;
    if (status !== 200 || !isPaymentPageUrl(url)) throw new IposError('Create payment page', status, body);
    return /** @type {string} */ (url);
  }

  /**
   * What iPOSpays says happened to one payment.
   * @param {string} ref
   */
  async queryStatus(ref) {
    const url = `${this.env.IPOSPAYS_QUERY_URL}?${new URLSearchParams({ tpn: this.env.IPOSPAYS_TPN, transactionReferenceId: ref })}`;
    const [status, body] = await this.send('GET', url, { Authorization: this.env.IPOSPAYS_ECOM_TOKEN });
    const json = parse(body);
    if (status !== 200 || json === null) throw new IposError('Payment status', status, body);
    return json;
  }

  /**
   * A sign-in token, reused until shortly before it ends. The cache lives as long as the Worker instance
   * does, so a cold start signs in again; that is cheap and always correct.
   */
  async token() {
    const c = this.deps.cache;
    const nowS = Math.floor(this.deps.now() / 1000);
    if (c.token && c.key === this.env.IPOSPAYS_API_KEY && (c.until ?? 0) > nowS) return c.token;

    const [status, body] = await this.send('POST', this.env.IPOSPAYS_AUTH_URL, {
      apiKey: this.env.IPOSPAYS_API_KEY,
      secretKey: this.env.IPOSPAYS_SECRET_KEY,
      // The brief and some docs name this jwtTokenExpiryMinutes; integrations that work send
      // TokenExpiryMinutes. Both are sent, so whichever iPOSpays reads, the token lasts an hour.
      TokenExpiryMinutes: String(TOKEN_MINUTES),
      jwtTokenExpiryMinutes: String(TOKEN_MINUTES),
    });
    const json = parse(body);
    const token = json?.token;
    if (status !== 200 || json?.responseCode !== '00' || typeof token !== 'string' || token === '') {
      throw new IposError('Sign in (authenticate-token)', status, body);
    }
    c.token = token;
    c.key = this.env.IPOSPAYS_API_KEY;
    c.until = nowS + TOKEN_MINUTES * 60 - TOKEN_MARGIN_S;
    return token;
  }

  /**
   * @param {string} method
   * @param {string} url
   * @param {Record<string, string>} headers
   * @param {object} [json]
   * @returns {Promise<[number, string]>} the HTTP status and the body
   */
  async send(method, url, headers, json) {
    /** @type {Record<string, string>} */
    const h = { ...headers, Accept: 'application/json' };
    /** @type {RequestInit} */
    const init = { method, headers: h, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) };
    if (json !== undefined) {
      h['Content-Type'] = 'application/json';
      init.body = JSON.stringify(json);
    } else if (method === 'POST') {
      init.body = '';
    }
    let res;
    try {
      res = await this.deps.fetch(url, init);
    } catch (e) {
      throw new IposError(`${method} ${url.split('?')[0]}`, 0, `network error: ${e instanceof Error ? e.message : String(e)}`);
    }
    return [res.status, await res.text()];
  }
}

/** @param {string} body @returns {Record<string, any> | null} */
function parse(body) {
  try {
    const j = JSON.parse(body);
    return j !== null && typeof j === 'object' && !Array.isArray(j) ? j : null;
  } catch {
    return null;
  }
}
