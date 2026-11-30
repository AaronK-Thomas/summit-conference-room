// The build checks, as functions over a built site directory, so tests can prove each one fails
// on a broken site as well as passing on a good one. The CLIs in scripts/ wrap these.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';

/** Must match TBD_PREFIX in src/content/site.ts. */
export const TBD_PREFIX = 'TBD: ';

/** Every .html file under `dir`, read into a Map of absolute path → source. */
export async function readPages(dir) {
  const root = resolve(dir);
  const files = (await readdir(root, { recursive: true })).filter((f) => f.endsWith('.html')).sort();
  return new Map(await Promise.all(files.map(async (f) => [join(root, f), await readFile(join(root, f), 'utf8')])));
}

/**
 * A phone link with a real number (7 to 15 digits, the international limit) or an email link with a
 * plausible address. `tel:1` or `mailto:x` would satisfy a looser check while reaching nobody.
 */
export function isWorkingContact(href) {
  if (href.startsWith('tel:')) {
    const digits = href.slice(4).replace(/\D/g, '');
    return /^\+?[\d\s().-]+$/.test(href.slice(4)) && digits.length >= 7 && digits.length <= 15;
  }
  if (href.startsWith('mailto:')) return /^[^\s@?]+@[^\s@?]+\.[a-z]{2,}$/i.test(decodeURIComponent(href.slice(7)));
  return false;
}

const isFile = (p) => stat(p).then((s) => s.isFile(), () => false);

const unescape = (s) =>
  s
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** Every URL a page references: href, src and each srcset candidate. */
function referencedUrls(source) {
  const urls = [];
  for (const [, attr, value] of source.matchAll(/\s(href|src|srcset)="([^"]*)"/g)) {
    if (attr === 'srcset') for (const part of value.split(',')) urls.push([attr, part.trim().split(/\s+/)[0]]);
    else urls.push([attr, value]);
  }
  return urls;
}

/**
 * Internal links, assets and #fragments that don't resolve. Returns { checked, problems }.
 * A URL path maps to a file the way S3 + CloudFront will serve it: "/x/" → "/x/index.html".
 */
export async function findBrokenLinks(dir) {
  const root = resolve(dir);
  const pages = await readPages(root);
  const idsOf = (source) => new Set([...source.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

  async function fileFor(urlPath) {
    const target = join(root, decodeURIComponent(urlPath));
    if (target !== root && !target.startsWith(root + sep)) return null; // escapes the site
    const file = urlPath.endsWith('/') ? join(target, 'index.html') : target;
    return (await isFile(file)) ? file : null;
  }

  const problems = [];
  let checked = 0;
  for (const [page, source] of pages) {
    const pageUrl = '/' + relative(root, page).split(sep).join('/').replace(/index\.html$/, '');
    for (const [attr, value] of referencedUrls(source)) {
      if (!value || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) continue; // external, mailto:, tel:, data:
      checked++;
      const url = new URL(value, `https://site.invalid${pageUrl}`);
      const file = url.pathname === pageUrl ? page : await fileFor(url.pathname);
      const where = `${relative(root, page)}: ${attr}="${value}"`;
      if (!file) {
        problems.push(`${where} → no file for ${url.pathname}`);
        continue;
      }
      if (url.hash) {
        const id = decodeURIComponent(url.hash.slice(1));
        const target = pages.get(file);
        if (!target || !idsOf(target).has(id)) problems.push(`${where} → no id="${id}" on ${url.pathname}`);
      }
    }
  }
  return { pages: pages.size, checked, problems };
}

/**
 * Everything standing between the site and launch. Returns { placeholders, byPage, missing }:
 * - placeholders: unique placeholder texts, from `data-tbd` elements and from the "TBD: " marker in
 *   attributes, <title> and other text that can't hold markup;
 * - missing: launch requirements not met: a working phone or email link for guests, online booking
 *   connected (no page still marked `data-booking-pending`), and what search engines and link
 *   previews need (indexable pages with a canonical URL and share image, unique titles, a noindex
 *   404 page, a sitemap and a robots.txt that points to it).
 */
export async function findLaunchBlockers(dir) {
  const root = resolve(dir);
  const pages = await readPages(root);
  const placeholders = new Set();
  const byPage = [];
  let hasContactLink = false;
  const bookingPending = [];

  for (const [page, source] of pages) {
    const found = [];
    for (const m of source.matchAll(/<(\w+)\b[^>]*\sdata-tbd(?:="[^"]*")?[^>]*>([\s\S]*?)<\/\1>/g)) {
      found.push(unescape(m[2].replace(/<[^>]*>/g, '').trim()));
    }
    for (const m of source.matchAll(new RegExp(`${TBD_PREFIX}([^"<]*)`, 'g'))) found.push(unescape(m[1].trim()));
    if (found.length) byPage.push(`${relative(root, page)} (${found.length})`);
    for (const text of found) placeholders.add(text);
    for (const [, href] of source.matchAll(/\shref="((?:tel|mailto):[^"]*)"/g)) if (isWorkingContact(unescape(href))) hasContactLink = true;
    if (/\sdata-booking-pending\b/.test(source)) bookingPending.push(relative(root, page));
  }

  const missing = hasContactLink ? [] : ['No working phone (tel:) or email (mailto:) link for guests on any page.'];
  for (const name of bookingPending)
    missing.push(`${name}: online booking isn't connected yet. Set the links in site.booking in src/content/site.ts (plan Phases 2 and 3).`);
  missing.push(...(await findSearchGaps(root, pages)));
  return { placeholders: [...placeholders].sort(), byPage, missing };
}

/** What a launched site needs for search engines and shared links. One message per gap. */
async function findSearchGaps(root, pages) {
  const gaps = [];
  const noindex = (source) => /<meta name="robots" content="[^"]*noindex/.test(source);
  const titles = new Map();
  for (const [page, source] of pages) {
    const name = relative(root, page);
    if (name === '404.html') {
      if (!noindex(source)) gaps.push('404.html must stay noindex.');
      continue;
    }
    // Pages that are never indexed on purpose (Base's `noindex` prop). They need no canonical,
    // share image or unique title.
    if (/<meta name="robots" content="[^"]*noindex[^"]*" data-never-index/.test(source)) continue;
    if (noindex(source)) gaps.push(`${name} is noindex: set launched: true in src/content/site.ts.`);
    if (!/<link rel="canonical" href="https?:\/\//.test(source))
      gaps.push(`${name} has no canonical URL: set site in astro.config.mjs.`);
    if (!/<meta property="og:image" content="https?:\/\//.test(source)) gaps.push(`${name} has no share image (og:image).`);
    const title = source.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    titles.set(title, [...(titles.get(title) ?? []), name]);
  }
  for (const [title, names] of titles) if (names.length > 1) gaps.push(`Same title "${title}" on ${names.join(', ')}.`);

  const read = (file) => readFile(join(root, file), 'utf8').catch(() => '');
  if (!/<loc>https?:\/\//.test(await read('sitemap.xml'))) gaps.push('sitemap.xml is missing or lists no pages.');
  if (!/^Sitemap: https?:\/\//m.test(await read('robots.txt'))) gaps.push('robots.txt is missing or has no Sitemap line.');
  return gaps;
}
