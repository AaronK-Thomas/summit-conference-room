// The site's content model: rules that keep the copy honest and the money right.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { blocks, bookCta, lowerLevel, lowerLevelPhotos, bookingConnected, isBookingUrl, isPlaceholder, nav, photos, plain, site, sitePages, tbd, TBD_PREFIX } from '../../src/content/site.ts';
import { formatMoney } from '../../src/lib/money.ts';
import { paymentPages } from '../../src/content/payments.ts';

test('money: whole cents become dollars only when shown', () => {
  assert.equal(formatMoney(15000), '$150');
  assert.equal(formatMoney(0), '$0');
  assert.equal(formatMoney(123456), '$1,234.56');
});

test('money: anything but whole, non-negative cents is refused', () => {
  for (const bad of [150.5, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => formatMoney(bad), TypeError, String(bad));
  }
});

test('blocks: every price is whole cents or not set yet', () => {
  for (const b of blocks) {
    assert.ok(b.priceCents === null || (Number.isInteger(b.priceCents) && b.priceCents >= 0), b.id);
  }
});

test('blocks: each covers a real part of the day, and the full day covers all of it', () => {
  for (const b of blocks) assert.ok(0 <= b.from && b.from < b.to && b.to <= 1, b.id);
  const full = blocks.find((b) => b.id === 'full-day');
  assert.deepEqual([full?.from, full?.to], [0, 1]);
  const ids = blocks.map((b) => b.id);
  assert.equal(new Set(ids).size, ids.length, 'block ids are unique');
});

test('placeholders: plain() keeps the marker the launch gate looks for', () => {
  assert.equal(plain(tbd('Price')), `${TBD_PREFIX}Price`);
  assert.equal(plain('Real'), 'Real');
  assert.ok(isPlaceholder(tbd('x')));
  assert.ok(!isPlaceholder('x'));
});

test('until it is real, a contact detail has no link', () => {
  for (const [name, point] of Object.entries(site.contact)) {
    if (isPlaceholder(point.label)) assert.equal(point.href, '', `${name} links somewhere before its label is real`);
    else assert.match(point.href, /^(tel|mailto):/, name);
  }
});

test('booking counts as connected only for a secure web address', () => {
  assert.ok(isBookingUrl('https://book.example.com/summit'));
  for (const bad of ['', '#', '/book/', 'http://book.example.com', 'javascript:alert(1)', 'not a url'])
    assert.ok(!isBookingUrl(bad), JSON.stringify(bad));
});

test('the site is not marked launched while booking is unconnected', () => {
  if (site.launched) assert.ok(bookingConnected(), 'launched with a booking link missing');
});

test('every bookable length links to its own secure booking page', () => {
  for (const b of blocks) assert.ok(isBookingUrl(b.bookingUrl), b.id);
  for (const [k, url] of Object.entries(site.booking)) assert.ok(isBookingUrl(url), k);
  assert.equal(blocks.find((b) => b.id === 'full-day')!.bookingUrl, site.booking.fullDay);
});

test('every page file is in the page list, so the browser tests and sitemap cover it', async () => {
  const dir = new URL('../../src/pages/', import.meta.url);
  const files = (await readdir(dir, { recursive: true })).filter((f) => f.endsWith('.astro')).sort();
  // 404 and the payment pages are tested on their own (they are never indexed); everything else must be listed.
  const routes = files
    .filter((f) => f !== '404.astro')
    .map((f) => '/' + f.replace(/\.astro$/, '').replace(/(^|\/)index$/, '') + '/')
    .map((r) => r.replace(/\/+/g, '/'))
    .filter((r) => !paymentPages.includes(r));
  for (const route of routes) assert.ok(sitePages.includes(route), `${route} is missing from sitePages in src/content/site.ts`);
  assert.equal(routes.length, sitePages.length, 'sitePages lists a page that has no file');
});

test('every photo says what it shows', () => {
  for (const p of photos) assert.ok((isPlaceholder(p.alt) ? p.alt.text : p.alt).length > 10, p.id);
});

test('the page list holds every nav target and the call to action, once each', () => {
  for (const href of [...nav.map((n) => n.href), bookCta.href, '/']) assert.ok(sitePages.includes(href), href);
  assert.equal(new Set(sitePages).size, sitePages.length);
});

test('lower level: prices are whole cents, and every photo says what it shows', () => {
  for (const p of lowerLevel.prices) assert.ok(Number.isInteger(p.priceCents) && p.priceCents > 0, p.id);
  assert.equal(lowerLevelPhotos.length, 15);
  for (const p of lowerLevelPhotos) assert.ok(plain(p.alt).length > 10, p.id);
});
