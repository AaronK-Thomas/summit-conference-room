/**
 * The summit@riseconcepts.com Google Calendar: its busy times, and adding a paid booking to it.
 *
 * The endpoint signs in as summit@ with a refresh token (set once with worker/google-signin.mjs, kept in
 * the function's encrypted environment, never in the repo). Events are made by summit@ itself, so Google
 * emails the renter a calendar invite from summit@.
 */

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3';
const TIMEOUT_MS = 15_000;

export class GoogleError extends Error {
  /** @param {string} step @param {number} httpStatus @param {string} body */
  constructor(step, httpStatus, body) {
    super(`${step} failed: HTTP ${httpStatus} ${body.slice(0, 500)}`);
    this.name = 'GoogleError';
    this.step = step;
    this.httpStatus = httpStatus;
    this.body = body;
  }
}

/** The Google settings, or null when calendar booking isn't set up. @param {Record<string, any>} env */
export function googleConfigured(env) {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN && env.CALENDAR_ID);
}

/**
 * A calendar event id from our reference: Google takes 5 to 1024 characters of 0-9 and a-v. Hex fits, and
 * the same reference always gives the same id, so adding the same booking twice can't make two events.
 * @param {string} ref
 */
export const eventId = (ref) => `sum${[...ref].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')}`;

export class Calendar {
  /**
   * @param {Record<string, any>} env
   * @param {{ fetch: (url: string, init: RequestInit) => Promise<Response>, cache: { gToken?: string, gUntil?: number }, now: () => number }} deps
   */
  constructor(env, deps) {
    this.env = env;
    this.deps = deps;
  }

  async token() {
    const c = this.deps.cache;
    if (c.gToken && (c.gUntil ?? 0) > this.deps.now()) return c.gToken;
    const body = new URLSearchParams({
      client_id: this.env.GOOGLE_CLIENT_ID,
      client_secret: this.env.GOOGLE_CLIENT_SECRET,
      refresh_token: this.env.GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }).toString();
    const [status, text] = await this.send('Google sign-in', TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    const j = parse(text);
    if (status !== 200 || typeof j?.access_token !== 'string') throw new GoogleError('Google sign-in', status, text);
    c.gToken = j.access_token;
    c.gUntil = this.deps.now() + (Number(j.expires_in) || 3600) * 1000 - 300_000;
    return c.gToken;
  }

  /**
   * Busy times on the calendar between two moments.
   * @param {number} from @param {number} to epoch ms
   * @returns {Promise<{ start: number, end: number }[]>}
   */
  async busy(from, to) {
    const [status, text] = await this.authed('Calendar free/busy', `${API}/freeBusy`, 'POST', {
      timeMin: new Date(from).toISOString(),
      timeMax: new Date(to).toISOString(),
      items: [{ id: this.env.CALENDAR_ID }],
    });
    const cal = parse(text)?.calendars?.[this.env.CALENDAR_ID];
    if (status !== 200 || !cal || (Array.isArray(cal.errors) && cal.errors.length)) throw new GoogleError('Calendar free/busy', status, text);
    return (Array.isArray(cal.busy) ? cal.busy : [])
      .map((/** @type {any} */ b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) }))
      .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end));
  }

  /**
   * Is this booking's event already on the calendar (a retry after it was added)?
   * @param {string} ref
   */
  async hasBooking(ref) {
    const url = `${API}/calendars/${encodeURIComponent(this.env.CALENDAR_ID)}/events/${eventId(ref)}`;
    const token = await this.token();
    const [status, text] = await this.send('Calendar get event', url, { method: 'GET', headers: { Authorization: `Bearer ${token}` } });
    if (status === 404 || status === 410) return false;
    if (status !== 200) throw new GoogleError('Calendar get event', status, text);
    return parse(text)?.status !== 'cancelled';
  }

  /**
   * Adds the booking to the calendar and invites the renter. Already there (a retry) counts as done.
   * @param {string} ref
   * @param {{ summary: string, description: string, start: number, end: number, email: string, name: string }} e
   * @returns {Promise<'added' | 'already'>}
   */
  async addBooking(ref, e) {
    const url = `${API}/calendars/${encodeURIComponent(this.env.CALENDAR_ID)}/events?sendUpdates=all`;
    const [status, text] = await this.authed('Calendar add event', url, 'POST', {
      id: eventId(ref),
      summary: e.summary,
      description: e.description,
      location: '4312 N. Classen Blvd., Oklahoma City, OK 73118',
      start: { dateTime: new Date(e.start).toISOString(), timeZone: 'America/Chicago' },
      end: { dateTime: new Date(e.end).toISOString(), timeZone: 'America/Chicago' },
      attendees: [{ email: e.email, displayName: e.name }],
      guestsCanInviteOthers: false,
      guestsCanSeeOtherGuests: false,
    });
    if (status === 200) return 'added';
    if (status === 409) return 'already';
    throw new GoogleError('Calendar add event', status, text);
  }

  /** @param {string} step @param {string} url @param {string} method @param {object} json */
  async authed(step, url, method, json) {
    const token = await this.token();
    return this.send(step, url, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(json) });
  }

  /** @param {string} step @param {string} url @param {RequestInit} init @returns {Promise<[number, string]>} */
  async send(step, url, init) {
    let res;
    try {
      res = await this.deps.fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new GoogleError(step, 0, `network error: ${e instanceof Error ? e.name : 'error'}`);
    }
    return [res.status, await res.text()];
  }
}

/** @param {string} t @returns {any} */
function parse(t) {
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}
