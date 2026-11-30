// Each build check must pass a good site AND fail a broken one: a gate that cannot fail is no gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findBrokenLinks, findLaunchBlockers, isWorkingContact, TBD_PREFIX } from '../../scripts/lib/checks.mjs';
import { TBD_PREFIX as SITE_TBD_PREFIX } from '../../src/content/site.ts';

/** Writes { 'path/file.html': '...' } into a fresh temp dir, runs fn(dir), then cleans up. */
async function withSite(files: Record<string, string>, fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'summit-check-'));
  try {
    for (const [path, body] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), body);
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const page = (body: string, title = 'Page') => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;

test('the gate and the site agree on the placeholder marker', () => {
  assert.equal(TBD_PREFIX, SITE_TBD_PREFIX);
});

test('links: a good site passes', async () => {
  await withSite(
    {
      'index.html': page('<a href="/features/">F</a> <a href="/features/#pay">P</a> <img src="/logo.svg" srcset="/logo.svg 1x, /logo.svg 2x"> <a href="#main">S</a><main id="main"></main> <a href="https://example.com">x</a> <a href="mailto:a@b.c">m</a>'),
      'features/index.html': page('<h2 id="pay">Payments</h2>'),
      'logo.svg': '<svg/>',
    },
    async (dir) => {
      const r = await findBrokenLinks(dir);
      assert.deepEqual(r.problems, []);
      assert.equal(r.checked, 6);
    },
  );
});

test('links: missing pages, missing anchors, bad srcset and escapes all fail', async () => {
  await withSite(
    {
      'site/index.html': page(
        '<a href="/nope/">a</a> <a href="/other/#gone">b</a> <img srcset="/a.png 1x, /missing.png 2x" src="/a.png"> <a href="/..%2Fsite-old/x.html">c</a>',
      ),
      'site/other/index.html': page('<p id="here"></p>'),
      'site/a.png': 'x',
      'site-old/x.html': page(''),
    },
    async (dir) => {
      const r = await findBrokenLinks(join(dir, 'site'));
      assert.equal(r.problems.length, 4, r.problems.join('\n'));
      assert.match(r.problems.join('\n'), /no file for \/nope\//);
      assert.match(r.problems.join('\n'), /no id="gone"/);
      assert.match(r.problems.join('\n'), /missing\.png/);
      assert.match(r.problems.join('\n'), /site-old/);
    },
  );
});

/** The head a launched page carries: a canonical URL and a share image, and no noindex. */
const launchedPage = (body: string, title: string, path: string) =>
  page(
    `<link rel="canonical" href="https://x.test${path}"><meta property="og:image" content="https://x.test/og.png">${body}`,
    title,
  );

/** A complete launched site; tests override one file to break one requirement. */
const finishedSite = (overrides: Record<string, string> = {}) => ({
  'index.html': launchedPage('<p>Real copy</p><a href="tel:+15555550100">Call</a>', 'Summit', '/'),
  'book/index.html': launchedPage('<a class="button" href="https://book.x.test/">Choose a day</a>', 'Book · Summit', '/book/'),
  // Never indexed on purpose: no canonical, no share image, and its title may repeat.
  'thanks/index.html': page('<meta name="robots" content="noindex, nofollow" data-never-index><p>Thanks</p>', 'Summit'),
  '404.html': page('<meta name="robots" content="noindex, nofollow"><p>Not found</p>', 'Not found'),
  'sitemap.xml': '<urlset><url><loc>https://x.test/</loc></url></urlset>',
  'robots.txt': 'User-agent: *\nAllow: /\n\nSitemap: https://x.test/sitemap.xml\n',
  ...overrides,
});

test('launch gate: a finished site passes', async () => {
  await withSite(finishedSite(), async (dir) => {
    assert.deepEqual(await findLaunchBlockers(dir), { placeholders: [], byPage: [], missing: [] });
  });
});

test('launch gate: fails on each missing search and sharing requirement', async () => {
  const cases: [string, Record<string, string>, RegExp][] = [
    ['still noindex', { 'book/index.html': launchedPage('<meta name="robots" content="noindex, nofollow">', 'Book', '/book/') }, /book\/index\.html is noindex/],
    ['no canonical', { 'book/index.html': page('<meta property="og:image" content="https://x.test/og.png">', 'Book') }, /no canonical/],
    ['no share image', { 'book/index.html': page('<link rel="canonical" href="https://x.test/book/">', 'Book') }, /no share image/],
    ['duplicate title', { 'book/index.html': launchedPage('', 'Summit', '/book/') }, /Same title "Summit"/],
    ['indexable 404', { '404.html': page('<p>Not found</p>', 'Not found') }, /404\.html must stay noindex/],
    ['empty sitemap', { 'sitemap.xml': '<urlset></urlset>' }, /sitemap\.xml/],
    ['robots without sitemap', { 'robots.txt': 'User-agent: *\nAllow: /\n' }, /robots\.txt/],
    ['booking not connected', { 'book/index.html': launchedPage('<div class="soon" data-booking-pending><p>Opens soon</p></div>', 'Book', '/book/') }, /book\/index\.html: online booking isn't connected/],
  ];
  for (const [name, overrides, expected] of cases) {
    await withSite(finishedSite(overrides), async (dir) => {
      const { missing } = await findLaunchBlockers(dir);
      assert.equal(missing.length, 1, `${name}: ${missing.join(' | ')}`);
      assert.match(missing[0], expected, name);
    });
  }
});

test('launch gate: catches marked elements, including nested markup', async () => {
  await withSite(
    { 'index.html': page('<h1><span class="tbd" data-tbd>Tagline</span></h1><a href="mailto:s@x.y"><span data-tbd="">Contact <b>email</b></span></a>') },
    async (dir) => {
      const r = await findLaunchBlockers(dir);
      assert.deepEqual(r.placeholders, ['Contact email', 'Tagline']);
    },
  );
});

test('launch gate: catches the marker in titles, meta tags and image descriptions', async () => {
  await withSite(
    {
      'index.html': page(
        `<meta name="description" content="${TBD_PREFIX}Description"><div role="img" aria-label="${TBD_PREFIX}Screenshot"></div><a href="tel:+15555550100">c</a>`,
        `${TBD_PREFIX}Room · Summit`,
      ),
    },
    async (dir) => {
      const r = await findLaunchBlockers(dir);
      assert.deepEqual(r.placeholders, ['Description', 'Room · Summit', 'Screenshot']);
    },
  );
});

test('launch gate: only the never-index marker exempts a page from the search checks', async () => {
  await withSite(finishedSite({ 'thanks/index.html': page('<p>Thanks</p>', 'Thanks') }), async (dir) => {
    const { missing } = await findLaunchBlockers(dir);
    assert.ok(missing.some((m) => m.startsWith('thanks/index.html has no canonical')), missing.join(' | '));
  });
});

test('launch gate: fails when no page offers a way to reach Rise', async () => {
  const noContact = { 'index.html': launchedPage('<p>All real copy, but no phone or email link.</p>', 'Summit', '/') };
  await withSite(finishedSite(noContact), async (dir) => {
    const r = await findLaunchBlockers(dir);
    assert.deepEqual(r.placeholders, []);
    assert.deepEqual(r.missing, ['No working phone (tel:) or email (mailto:) link for guests on any page.']);
  });
});

test('contact links: only a real number or address counts', () => {
  for (const good of ['tel:+15555550100', 'tel:(555) 555-0100', 'tel:555-0100', 'mailto:summit@example.com', 'mailto:a.b@rise.example.co'])
    assert.ok(isWorkingContact(good), good);
  for (const bad of ['tel:', 'tel:1', 'tel:foo', 'tel:12345678901234567', 'mailto:', 'mailto:x', 'mailto:x@y', 'mailto:a b@c.com', 'https://x.test'])
    assert.ok(!isWorkingContact(bad), bad);
});

test('launch gate: a made-up phone or email link does not count as a way to reach Rise', async () => {
  const fake = { 'index.html': launchedPage('<a href="tel:1">Call</a> <a href="mailto:x">Email</a>', 'Summit', '/') };
  await withSite(finishedSite(fake), async (dir) => {
    const { missing } = await findLaunchBlockers(dir);
    assert.deepEqual(missing, ['No working phone (tel:) or email (mailto:) link for guests on any page.']);
  });
});
