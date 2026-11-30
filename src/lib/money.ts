/** Money is whole cents everywhere; it becomes dollars only when shown. */

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

/** Cents for display: 15000 → "$150.00". Throws on anything but a whole, non-negative number. */
export function formatMoney(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0) throw new TypeError(`A price must be whole, non-negative cents, got ${cents}`);
  return usd.format(cents / 100);
}
