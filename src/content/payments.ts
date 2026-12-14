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
  /**
   * Renters pick an open time on our own form and it's booked once the deposit is paid (worker/README.md,
   * "Booking on the site"). Off: the Book buttons open the Google booking pages and the form only takes the
   * deposit. Turn on only once the endpoint has the bookings table and the Google sign-in, or /slots
   * isn't there and no times can be picked.
   */
  pickTimeOnSite: true,
  /**
   * The Google Maps key for the billing address lookup on the Pay form (project summit4312-site on
   * summit@riseconcepts.com). It is read at build time from PUBLIC_GOOGLE_MAPS_API_KEY: a .env file
   * locally, the repo variable of the same name in GitHub Actions. A browser key is visible in the page
   * by design; Google only accepts it from summit4312.com and localhost:4321, and only for Places API (New)
   * and Maps JavaScript API. Empty: no lookup, and the form works exactly as before.
   */
  mapsKey: (import.meta.env?.PUBLIC_GOOGLE_MAPS_API_KEY as string | undefined) ?? '',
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

/**
 * Where the Book form keeps what the renter typed while they're on the card page (sessionStorage, this
 * tab only), so "Try again" starts filled in. Never card details: the form has none. The paid page clears it.
 */
export const DRAFT_KEY = 'summit-pay-draft';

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
  /** With pickTimeOnSite: one form books the time and takes the deposit. */
  bookTitle: 'Pick your time and pay the deposit',
  /** The hold matches HOLD_MS in worker/src/index.js; the deposit follows Christi's draft policy. */
  bookLede: tbd('Choose a length, a day and an open time. We hold your time for 30 minutes while you pay the 10% deposit, and it’s booked the moment your payment goes through.') as CopyText,
  /** With pickTimeOnSite, after a Book button above picks the length. */
  pickedHere: (label: string) => `We’ve picked ${label} for you. Now choose a day and a time.`,
  /** The chosen time was taken between showing it and paying (endpoint answers 409). */
  taken: 'That time was just taken. Please choose another time.',
  time: {
    label: 'Start time',
    hint: 'Central time. Weekdays, 8:00 a.m. to 5:00 p.m., from tomorrow up to 90 days ahead.',
    first: 'Choose a length and a day first',
    loading: 'Checking open times…',
    choose: 'Choose a time',
    none: 'No open times that day. Try another day.',
    error: 'We couldn’t load the open times. Please try again, or call or email us.',
  },
  statement: 'Your card statement will show the charge as “Rise Concepts”.',
  secure: 'You’ll enter your card on our payment processor’s secure page. We never see your card number.',
  fields: {
    package: 'What you booked',
    choose: 'Choose one',
    bookingDate: 'Date of your booking',
    /** With pickTimeOnSite. */
    length: 'Length',
    day: 'Day',
    name: 'Name on the booking',
    email: 'Email',
    phone: 'Phone',
    street: 'Billing street address',
    streetHint: 'As it appears on your card statement.',
    /** The Google address lookup above the street field (only when payments.mapsKey is set). */
    lookup: 'Find your billing address',
    lookupHint: 'Start typing and pick your address to fill in the street and ZIP code. You can still edit them.',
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
    /** With pickTimeOnSite: the booked time, and whether it's on the calendar. */
    booked: 'Booked',
    bookedAdded: 'You’re booked. A calendar invite is on its way from summit@riseconcepts.com.',
    bookedPending: 'We’re adding your booking to our calendar now. Your invite from summit@riseconcepts.com will follow shortly.',
    bookedConflict: 'That time was taken just before your payment went through, so it isn’t booked yet. We’ll contact you today to pick another time or refund your deposit.',
    declinedTitle: 'Your card was declined',
    declinedBody: 'Nothing was charged. You can try again with another card.',
    cancelledTitle: 'Payment cancelled',
    cancelledBody: 'Nothing was charged. You can pay whenever you’re ready.',
    pendingTitle: 'Your payment is still processing',
    pendingBody: 'This can take a minute. Please don’t pay again. Refresh this page shortly, or call or email us with your reference.',
    /** While the page checks again by itself (complete.astro), before it falls back to pendingBody. */
    pendingWaiting: 'This can take a minute. Please don’t pay again or leave this page; it will update by itself.',
    checkAgain: 'Check again',
    unknownTitle: 'We couldn’t confirm your payment yet',
    unknownBody: 'Please don’t pay again. Call or email us with your reference and we’ll check it for you.',
    noRef: 'This page needs a payment reference. If you just paid, call or email us and we’ll check it for you.',
    tryAgain: 'Try again',
    failedTitle: 'Your payment didn’t go through',
    failedBody: 'Nothing was charged. You can try again with the same or another card.',
    noScript: 'Turn on JavaScript to see your payment result here, or call or email us and we’ll check it for you.',
  },
};
