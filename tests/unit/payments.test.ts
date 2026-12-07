// Paying online: the site's displayed prices and the Worker's price table must never disagree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { depositCents, packages, payments, REF_PATTERN } from '../../src/content/payments.ts';
import { PRICES, REF_PATTERN as WORKER_REF } from '../../worker/src/pay.js';

const toml = await readFile(new URL('../../worker/wrangler.toml', import.meta.url), 'utf8');

test('the Worker charges the prices the site shows, for the same packages', () => {
  assert.deepEqual(
    Object.fromEntries(packages.map((p) => [p.id, p.priceCents])),
    Object.fromEntries(Object.entries(PRICES).map(([id, p]) => [id, p.cents])),
  );
});

test('the deposit the site shows is the share the Worker charges', () => {
  assert.equal(payments.depositPercent, Number(toml.match(/^DEPOSIT_PERCENT = "(\d+)"$/m)?.[1]));
  assert.equal(depositCents(27500), 2750);
  assert.equal(depositCents(4000), 400);
  assert.equal(depositCents(27500, 33), 9075, 'rounds to the nearest cent, as amountCents in worker/src/pay.js does');
});

test('the site and the Worker agree on what a reference looks like', () => {
  assert.equal(`^${REF_PATTERN.source}$`, WORKER_REF.source);
});

test('the payment endpoint is a secure address with no path', () => {
  const u = new URL(payments.endpoint);
  assert.equal(u.protocol, 'https:');
  assert.equal(u.pathname, '/');
  assert.ok(!payments.endpoint.endsWith('/'), 'the form adds /checkout itself');
});
