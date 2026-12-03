// Paying online: the site's displayed prices and the endpoint's price table must never disagree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { depositCents, packages, payments, REF_PATTERN } from '../../src/content/payments.ts';

const php = await readFile(new URL('../../payments/src/Pay.php', import.meta.url), 'utf8');
const phpPrices = Object.fromEntries([...php.matchAll(/'([a-z0-9-]+)' => \['cents' => (\d+),/g)].map((m) => [m[1], Number(m[2])]));
const phpConfig = await readFile(new URL('../../payments/config.example.php', import.meta.url), 'utf8');

test('the endpoint charges the prices the site shows, for the same packages', () => {
  assert.deepEqual(Object.fromEntries(packages.map((p) => [p.id, p.priceCents])), phpPrices);
});

test('the deposit the site shows is the share the endpoint charges', () => {
  const percent = Number(phpConfig.match(/'DEPOSIT_PERCENT' => (\d+)/)?.[1]);
  assert.equal(payments.depositPercent, percent);
  assert.equal(depositCents(27500), 2750);
  assert.equal(depositCents(4000), 400);
  assert.equal(depositCents(27500, 33), 9075, 'rounds to the nearest cent, as Pay::amountCents does');
});

test('the site and the endpoint agree on what a reference looks like', () => {
  assert.ok(php.includes(`'/^${REF_PATTERN.source}$/'`));
});

test('no key, token or TPN is in the repo', () => {
  for (const key of ['IPOSPAYS_API_KEY', 'IPOSPAYS_SECRET_KEY', 'IPOSPAYS_ECOM_TOKEN', 'IPOSPAYS_TPN']) {
    assert.match(phpConfig, new RegExp(`'${key}' => 'PASTE'`), key);
  }
});

test('the payment endpoint is a secure address', () => {
  assert.equal(new URL(payments.endpoint).protocol, 'https:');
});
