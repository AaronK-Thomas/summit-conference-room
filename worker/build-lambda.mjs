// Builds worker/dist/summit-pay.zip for AWS Lambda: the code in src/, settings.json (wrangler.toml [vars],
// with DEBUG off) and a package.json that marks the files as ES modules. No keys go in the zip.
// Run from the repo root or worker/: node worker/build-lambda.mjs
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = new URL('.', import.meta.url).pathname;
const FILES = ['index.js', 'ipos.js', 'pay.js', 'lambda.js', 'aws.js', 'slots.js', 'google.js'];
const toml = readFileSync(join(here, 'wrangler.toml'), 'utf8');
const vars = Object.fromEntries(
  [...toml.slice(toml.indexOf('[vars]')).matchAll(/^([A-Z_]+) = "([^"]*)"$/gm)].map((m) => [m[1], m[2]]),
);
vars.DEBUG = 'false';
for (const k of ['IPOSPAYS_TPN', 'IPOSPAYS_API_KEY', 'IPOSPAYS_SECRET_KEY', 'IPOSPAYS_ECOM_TOKEN']) {
  if (k in vars) throw new Error(`${k} must not be in wrangler.toml`);
}

const stage = mkdtempSync(join(tmpdir(), 'summit-pay-'));
try {
  for (const f of FILES) cpSync(join(here, 'src', f), join(stage, f));
  writeFileSync(join(stage, 'settings.json'), `${JSON.stringify(vars, null, 2)}\n`);
  writeFileSync(join(stage, 'package.json'), '{ "type": "module" }\n');
  mkdirSync(join(here, 'dist'), { recursive: true });
  const zip = join(here, 'dist', 'summit-pay.zip');
  rmSync(zip, { force: true });
  execFileSync('zip', ['-q', '-X', zip, ...FILES, 'settings.json', 'package.json'], { cwd: stage });
  console.log(`Built ${zip}`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
