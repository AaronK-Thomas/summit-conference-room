// The launch gate: fails while any placeholder copy is left in the built site, while visitors have
// no working way to reach sales, or while search engines and link previews lack what they need
// (see findLaunchBlockers). Run after `npm run build`.
import { findLaunchBlockers } from './lib/checks.mjs';

const { placeholders, byPage, missing } = await findLaunchBlockers(process.argv[2] ?? 'dist');

if (placeholders.length || missing.length) {
  if (placeholders.length) {
    console.error(`✗ ${placeholders.length} placeholder(s) still on the site. Fill them in src/content/site.ts:\n`);
    for (const text of placeholders) console.error(`  - ${text}`);
    console.error(`\nBy page:\n  ${byPage.join('\n  ')}\n`);
  }
  for (const m of missing) console.error(`✗ ${m}`);
  process.exit(1);
}
console.log('✓ No placeholders left, guests can reach Rise, booking is connected, and the site is ready for search.');
