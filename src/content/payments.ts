/**
 * Paying online: the Pay step on the Book page and the pages a renter comes back to from the card page.
 *
 * The card is taken on iPOSpays' own payment page (Dejavoo). The site never sees a card number. The
 * endpoint (summit-pay on AWS Lambda, code in worker/ in this repo) works out the amount from its own price table;
 * nothing here decides what anyone is charged. The amounts below are for display only, and
 * tests/unit/payments.test.ts fails if they drift from worker/src/pay.js.
 */
import { blocks, hourlyOptions, hourlyRateCents, tbd, type CopyText } from './site.ts';

export const payments = {
  /** The payment endpoint: the Lambda function URL, no trailing slash (worker/README.md). */
  endpoint: 'https://wsgcyxd3nqnssqnj7xvzgveala0txpfz.lambda-url.us-east-2.on.aws',
  /** The share of the price charged now. Must match DEPOSIT_PERCENT in worker/wrangler.toml. */
  depositPercent: 10,
};

const halfDay = blocks.find((b) => b.id === 'morning')?.priceCents ?? null;
const fullDay = blocks.find((b) => b.id === 'full-day')?.priceCents ?? null;

/** What can be paid for, by the endpoint's package ids, with the full price in whole cents. */
export const packages: { id: string; label: string; priceCents: number | null }[] = [
  ...hourlyOptions.map((o) => ({ id: `hour-${o.hours}`, label: o.label, priceCents: o.hours * hourlyRateCents })),
  { id: 'half-day', label: 'Half day', priceCents: halfDay },
  { id: 'full-day', label: 'Full day', priceCents: fullDay },
];

/** The package a day-plan block is paid as: the morning and the afternoon are each a half day. */
export const blockPackage = (blockId: string): string => (blockId === 'full-day' ? 'full-day' : 'half-day');

/** The deposit on a price, rounded to the nearest cent the same way the endpoint rounds it. */
export const depositCents = (priceCents: number, percent = payments.depositPercent): number =>
  Math.floor((priceCents * percent + 50) / 100);

/**
 * The pages a renter comes back to from the card page. Never indexed and not in the sitemap, so they
 * are not in sitePages; the browser tests cover them on their own.
 */
export const paymentPages = ['/payment/complete/', '/payment/failed/', '/payment/cancelled/'];

/** A payment reference as the endpoint makes them: SUM, the date, 9 capitals and digits. */
export const REF_PATTERN = /SUM\d{8}[A-Z0-9]{9}/;

export const payCopy = {
  title: 'Step 2: Pay your deposit',
  /** Rise matches each payment to its calendar booking by these (the paid email, worker/src/aws.js). */
  sameDetails: 'Use the same name and email you booked with, so we can match your payment to your booking.',
  /** Added to each Book button's accessible name: it opens the Google booking page in a new tab. */
  newTab: 'opens the booking calendar in a new tab',
  /** Shown above the form once a Book button has picked the length for the renter. */
  picked: (label: string) => `We’ve picked ${label} for you. Once you’ve booked your time in the other tab, pay your deposit here.`,
  /** Christi's draft policy sets the deposit, so the sentence stays a placeholder with it. */
  lede: tbd('Once you’ve picked your time on the booking calendar, pay the 10% deposit here to hold it.') as CopyText,
  statement: 'Your card statement will show the charge as “Rise Concepts”.',
  secure: 'You’ll enter your card on our payment processor’s secure page. We never see your card number.',
  fields: {
    package: 'What you booked',
    choose: 'Choose one',
    bookingDate: 'Date of your booking',
    name: 'Name on the booking',
    email: 'Email',
    phone: 'Phone',
    street: 'Billing street address',
    streetHint: 'As it appears on your card statement.',
    zip: 'Billing ZIP code',
  },
  dueNow: 'Due now:',
  submit: 'Continue to payment',
  working: 'Opening the payment page…',
  /** Shown when the endpoint can't be reached or iPOSpays fails. */
  error: 'We couldn’t open the payment page. Nothing was charged. Please try again, or call or email us.',
  check: 'Please check the highlighted fields.',
  result: {
    checking: 'Checking your payment…',
    paidTitle: 'Payment received',
    paidBody: 'Thank you. Your deposit is paid and a receipt is on its way to your email.',
    amount: 'Amount',
    card: 'Card',
    reference: 'Reference',
    declinedTitle: 'Your card was declined',
    declinedBody: 'Nothing was charged. You can try again with another card.',
    cancelledTitle: 'Payment cancelled',
    cancelledBody: 'Nothing was charged. You can pay whenever you’re ready.',
    pendingTitle: 'Your payment is still processing',
    pendingBody: 'This can take a minute. Please don’t pay again. Refresh this page shortly, or call or email us with your reference.',
    unknownTitle: 'We couldn’t confirm your payment yet',
    unknownBody: 'Please don’t pay again. Call or email us with your reference and we’ll check it for you.',
    noRef: 'This page needs a payment reference. If you just paid, call or email us and we’ll check it for you.',
    tryAgain: 'Try again',
    failedTitle: 'Your payment didn’t go through',
    failedBody: 'Nothing was charged. You can try again with the same or another card.',
    noScript: 'Turn on JavaScript to see your payment result here, or call or email us and we’ll check it for you.',
  },
};
