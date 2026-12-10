// Stand-ins for the endpoint's outside world, shared by the worker tests: the store (DynamoDB's rules,
// in memory), Google Calendar and iPOSpays. Not a test file itself (npm run test:unit runs *.test.ts).
import { readFileSync } from 'node:fs';
import { handle } from '../../worker/src/index.js';
import { toEpoch } from '../../worker/src/slots.js';

const toml = readFileSync(new URL('../../worker/wrangler.toml', import.meta.url), 'utf8');
export const vars: Record<string, string> = Object.fromEntries(
  [...toml.slice(toml.indexOf('[vars]')).matchAll(/^([A-Z_]+) = "([^"]*)"$/gm)].map((m) => [m[1], m[2]]),
);
export const KEYS = { IPOSPAYS_TPN: '000000000000', IPOSPAYS_API_KEY: 'test-key', IPOSPAYS_SECRET_KEY: 'test-secret', IPOSPAYS_ECOM_TOKEN: 'test-ecom' };
export const GOOGLE = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', GOOGLE_REFRESH_TOKEN: 'refresh' };
export const SITE = 'https://summit4312.com';
export const HOST = 'https://abc.lambda-url.us-east-2.on.aws';

/** The store with DynamoDB's rules: save once, claim a field once, holds that run out. */
export function fakeStore(now: () => number, opts: { failSave?: boolean } = {}) {
  const rows = new Map<string, any>();
  const units = new Map<string, { ref: string; until: number }>();
  return {
    rows,
    units,
    save: async (ref: string, booking: any) => {
      if (opts.failSave) throw Object.assign(new Error('pat@example.com denied'), { name: 'AccessDeniedException' });
      if (rows.has(ref)) throw new Error('exists');
      rows.set(ref, { ...booking });
    },
    get: async (ref: string) => (rows.has(ref) ? { ...rows.get(ref) } : null),
    claim: async (ref: string, field: string) => {
      const r = rows.get(ref);
      if (!r || r[field]) return null;
      r[field] = Math.floor(now() / 1000);
      return { ...r };
    },
    release: async (ref: string, field: string) => {
      if (rows.has(ref)) delete rows.get(ref)[field];
    },
    setPlaced: async (ref: string, placed: string) => {
      if (rows.has(ref)) rows.get(ref).placed = placed;
    },
    hold: async (ref: string, keys: string[], until: number) => {
      const free = keys.every((k) => !units.has(k) || units.get(k)!.ref === ref || units.get(k)!.until < now());
      if (!free) return false;
      for (const k of keys) units.set(k, { ref, until });
      return true;
    },
    releaseHold: async (ref: string, keys: string[]) => {
      for (const k of keys) if (units.get(k)?.ref === ref) units.get(k)!.until = 0;
    },
    held: async (date: string) =>
      [...units.entries()]
        .filter(([k, u]) => k.startsWith(`${date}T`) && u.until > now())
        .map(([k]) => {
          const start = toEpoch(date, k.slice(11));
          return { start, end: start + 30 * 60_000 };
        }),
  };
}

/** A Google Calendar with events in it. */
export function fakeGoogle() {
  const events: { id: string; start: number; end: number; attendees: any[]; summary: string; description: string }[] = [];
  const state = { tokenCalls: 0, failAdd: 0, failBusy: false, sendUpdates: '' };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fetch = async (url: string, init: RequestInit) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      state.tokenCalls++;
      const p = new URLSearchParams(String(init.body));
      return p.get('refresh_token') === 'refresh' ? reply(200, { access_token: 'g-at', expires_in: 3600 }) : reply(400, { error: 'invalid_grant' });
    }
    if (!url.startsWith('https://www.googleapis.com/calendar/v3/')) return null;
    if (new Headers(init.headers).get('Authorization') !== 'Bearer g-at') return reply(401, { error: { status: 'UNAUTHENTICATED' } });
    if ((init.method ?? 'GET') === 'GET') {
      const id = decodeURIComponent(new URL(url).pathname.split('/').at(-1) ?? '');
      return events.some((e) => e.id === id) ? reply(200, { id, status: 'confirmed' }) : reply(404, { error: { status: 'NOT_FOUND' } });
    }
    const body = JSON.parse(String(init.body));
    if (url.endsWith('/freeBusy')) {
      if (state.failBusy) return reply(500, { error: { status: 'INTERNAL', message: 'pat@example.com' } });
      const from = Date.parse(body.timeMin);
      const to = Date.parse(body.timeMax);
      const busy = events.filter((e) => e.start < to && e.end > from).map((e) => ({ start: new Date(e.start).toISOString(), end: new Date(e.end).toISOString() }));
      return reply(200, { calendars: { [body.items[0].id]: { busy } } });
    }
    if (url.includes('/events')) {
      state.sendUpdates = new URL(url).searchParams.get('sendUpdates') ?? '';
      if (state.failAdd > 0) {
        state.failAdd--;
        return reply(503, { error: { status: 'UNAVAILABLE', message: `could not add ${body.attendees?.[0]?.email}` } });
      }
      if (events.some((e) => e.id === body.id)) return reply(409, { error: { status: 'ALREADY_EXISTS' } });
      events.push({ id: body.id, start: Date.parse(body.start.dateTime), end: Date.parse(body.end.dateTime), attendees: body.attendees, summary: body.summary, description: body.description });
      return reply(200, { id: body.id });
    }
    return reply(404, {});
  };
  /** An event someone else put on the calendar (or booked through the old Google pages). */
  const block = (date: string, from: string, to: string) => events.push({ id: `x${events.length}`, start: toEpoch(date, from), end: toEpoch(date, to), attendees: [], summary: 'busy', description: '' });
  return { events, state, fetch, block };
}

/** iPOSpays: sign in, payment page, status (paid, pending, declined or cancelled). */
export function fakeIpos(env: Record<string, string>) {
  const seen = { hpp: null as any, queries: 0, failPage: false };
  let paid = false;
  let outcome: 'pending' | 'declined' | 'cancelled' = 'pending';
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fetch = async (url: string, init: RequestInit) => {
    if (url === env.IPOSPAYS_AUTH_URL) return reply(200, { responseCode: '00', token: 'jwt' });
    if (url === env.IPOSPAYS_PAYMENT_URL) {
      seen.hpp = JSON.parse(String(init.body));
      return seen.failPage ? reply(500, { errorCode: 'HPP_ERR' }) : reply(200, { information: 'https://pay.ipospays.com/externalPay?t=x' });
    }
    if (url.startsWith(`${env.IPOSPAYS_QUERY_URL}?`)) {
      seen.queries++;
      return paid
        ? reply(200, { iposHPResponse: { responseCode: '200', responseMessage: 'Approved', totalAmount: '800', cardType: 'VISA', cardLast4Digit: '1111' } })
        : outcome === 'declined'
          ? reply(200, { iposHPResponse: { responseCode: '400', responseMessage: 'Declined' } })
          : outcome === 'cancelled'
            ? reply(200, { iposHPResponse: { responseCode: '401', responseMessage: 'Cancelled by user' } })
            : reply(200, { status: 'Pending', data: {} });
    }
    return null;
  };
  return { seen, fetch, setPaid: (p: boolean) => (paid = p), setOutcome: (o: typeof outcome) => (outcome = o) };
}

/** The whole endpoint wired to the stand-ins. */
export function setup(o: { calendar?: boolean; store?: boolean; email?: boolean; failSave?: boolean; failSend?: number; clock?: { t: number } } = {}) {
  const clock = o.clock ?? { t: Date.now() };
  const now = () => clock.t;
  const env: Record<string, any> = { ...vars, ...KEYS, ...(o.calendar ? { ...GOOGLE, BOOK_ON_SITE: 'true' } : {}) };
  const ipos = fakeIpos(env);
  const google = fakeGoogle();
  const store = fakeStore(now, { failSave: o.failSave });
  const sent: { subject: string; text: string }[] = [];
  let failSend = o.failSend ?? 0;
  const logs: string[] = [];
  const fetch = async (url: string, init: RequestInit) => (await ipos.fetch(url, init)) ?? (await google.fetch(url, init)) ?? new Response('{}', { status: 404 });
  const deps: Record<string, any> = { fetch, cache: {}, now, log: (l: string) => logs.push(l) };
  if (o.store !== false) deps.store = store;
  if (o.email !== false && o.store !== false) {
    deps.sendEmail = async (subject: string, text: string) => {
      if (failSend > 0) {
        failSend--;
        throw Object.assign(new Error('Email address is not verified: pat@example.com'), { name: 'MessageRejected' });
      }
      sent.push({ subject, text });
    };
  }
  const call = (method: string, path: string, body?: string, origin = SITE) =>
    handle(new Request(`${HOST}${path}`, { method, headers: origin ? { Origin: origin, 'Content-Type': 'application/json' } : {}, body }), env, deps as any);
  return { env, deps, call, ipos, google, store, sent, logs, clock };
}

/** YYYY-MM-DD, n days from today on the room's clock. */
export const dayAhead = (n: number, from = Date.now()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(from + n * 86_400_000));

/** The next weekday at least n days ahead. */
export function weekdayAhead(n: number, from = Date.now()) {
  for (let i = n; i < n + 7; i++) {
    const d = dayAhead(i, from);
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (wd >= 1 && wd <= 5) return d;
  }
  throw new Error('unreachable');
}

export const renter = { name: 'Pat Renter', email: 'pat@example.com', phone: '405-555-0123', street: '123 Main St', zip: '73118' };
export const noPii = (logs: string[]) => {
  const all = logs.join('\n');
  if (/pat@|pat renter|555|main st|73118|test-secret|csecret|refresh|g-at/i.test(all)) throw new Error(`personal data or a secret in the log:\n${all}`);
};
