/** Money is whole cents everywhere; it becomes dollars only when shown. */

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
// Whole dollars drop the cents ($140, not $140.00), to match the booking calendars (Christi, 2026-11-30).
const usdWhole = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

/** Cents for display: 15000 → "$150", 123456 → "$1,234.56". Throws on anything but a whole, non-negative number. */
export function formatMoney(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0) throw new TypeError(`A price must be whole, non-negative cents, got ${cents}`);
  return (cents % 100 === 0 ? usdWhole : usd).format(cents / 100);
}
