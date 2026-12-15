/**
 * Every word on the site lives here, so Rise can review the copy in one file. Pages and components
 * only arrange it.
 *
 * `tbd(...)` marks text we do not have yet, or that Rise has not approved. It renders as normal text
 * with a hidden `data-tbd` attribute, and in places that cannot hold markup (titles, meta tags, image
 * descriptions) it carries a visible "TBD: " prefix. `npm run check:placeholders` fails while any of
 * either is left in the build. Do not replace a `tbd(...)` with a guess: prices, times, policies and
 * what the room has must be true (plan: summit/plans/aaron/websites/summit-conf-room-booking-website.md).
 *
 * Not placeholders: the brand's own lines from the Summit brand guide (November 2026), and the words
 * that only explain how the site works (navigation, buttons, the booking steps).
 *
 * Voice (brand guide): warm, direct and quietly confident. Write the way you'd welcome someone into
 * the space. Sentence case.
 */

export type Placeholder = { text: string; tbd: true };
/** A piece of site copy: approved text, or a placeholder awaiting Rise. */
export type CopyText = string | Placeholder;

export const tbd = (text: string): Placeholder => ({ text, tbd: true });

export const isPlaceholder = (t: CopyText): t is Placeholder => typeof t !== 'string';

/** Marks placeholder text wherever markup can't (attributes, <title>). The launch gate looks for it. */
export const TBD_PREFIX = 'TBD: ';

/** Copy as a plain string, for titles, meta tags and alt text. Placeholders keep a visible prefix. */
export const plain = (t: CopyText): string => (isPlaceholder(t) ? `${TBD_PREFIX}${t.text}` : t);

/** A contact detail: what the visitor reads, and where tapping it goes (empty until it's real). */
export interface ContactPoint {
  label: CopyText;
  href: string;
}

export const site = {
  /**
   * The name customers see. Christi confirmed "Summit by Rise" with Cameron (email, 2026-11-16). The
   * logo itself still reads "Summit by Rise Concepts", so its alt text (copy.logoAlt) keeps those words.
   */
  name: 'Summit by Rise',
  /** Flip to true only when `npm run check:placeholders` passes. Until then every page is noindex. */
  launched: false,
  /** The brand guide's headline and supporting line. */
  tagline: 'Make room for what’s next.',
  supportingLine: 'Meet together. Work together. Rise together.',
  /** Christi's room details (email "4312 web info requested", 2026-11-25). */
  description:
    'Rent the conference room at Summit by Rise in Oklahoma City. Seats 10, with an audio-visual setup and casting to a large wall TV, dedicated Wi-Fi and a private refreshment room. $40 an hour, $140 a half day or $275 all day. Our lower-level classroom and meeting space seats 25.',
  /**
   * Rise's main line, as riseconcepts.com/contact/ lists it (checked 2026-11-12; that page's "Call"
   * button dials a different number, +1 405 833 4214, so this uses the one people read). The email is
   * Summit's own inbox, which Cameron named for Summit (email, 2026-11-04; Aaron chose it 2026-11-30).
   */
  contact: {
    phone: { label: '(405) 336-8868', href: 'tel:+14053368868' },
    email: { label: 'summit@riseconcepts.com', href: 'mailto:summit@riseconcepts.com' },
  } satisfies Record<string, ContactPoint>,
  address: ['4312 N. Classen Blvd.', 'Oklahoma City, OK 73118'] as CopyText[],
  /** A link to the address on a map. */
  mapHref: 'https://www.google.com/maps/search/?api=1&query=4312+N.+Classen%2C+Oklahoma+City%2C+OK+73118',
  /** The same place as an embedded Google map (home page, Where to find us). No API key needed. */
  mapEmbed: 'https://www.google.com/maps?q=4312+N.+Classen+Blvd.,+Oklahoma+City,+OK+73118&output=embed',
  /**
   * The Google Calendar booking pages, one per length, on summit@riseconcepts.com (set up 2026-11-30).
   * Each price row links to its own page. Payment is off on all three until Brett settles how the
   * deposit is taken. An empty link brings back the "Online booking opens soon" panel, and the launch
   * gate fails while that panel is on any page.
   */
  booking: {
    hour: 'https://calendar.google.com/calendar/appointments/schedules/AcZssZ3_NJ9nUF7gGkn6_jMGlVttTw7ggrDr_3AcpHs5d3ZDLQvl8y7pveEc2kK1GsgXM3O-qWo9ryMb',
    // 2 and 3 hours (2026-12-01): Google lays these slots end to end from 8:00, so 2 hours starts at
    // 8, 10, 12 or 2, and 3 hours at 8, 11 or 2.
    twoHours: 'https://calendar.google.com/calendar/appointments/schedules/AcZssZ3oV2LVCEKy1mX8DAHBsrsL4ygBUr9nqLbPomeX3eavbPKLSp1x0Ia5jl_4mWw9bjprVP1wTXBy',
    threeHours: 'https://calendar.google.com/calendar/appointments/schedules/AcZssZ00DfGKFwL7fe9dJb1zZk8sIhljZvi-m_o7iNV3AEuCTmdmPa9JLvaDXhnnJikhAtcQ9UIkWvI1',
    halfDay: 'https://calendar.google.com/calendar/appointments/schedules/AcZssZ3Py_VRbaguUh5boAazppgGDht_0lXCuob7P0FhrjpsScTW_1Gz0Sm4fT85qe2rFRilbuJAAVp3',
    fullDay: 'https://calendar.google.com/calendar/appointments/schedules/AcZssZ3lG8f90aAxsKOqbR4kHXu3TiZD09ZUa_WZECT2OWKeyuvrElY7hfXVWM6D-pj0mey8sJotJm_u',
  },
} as const;

/** True only for a secure web address: anything else (empty, `#`, `javascript:`, http) is not connected. */
export const isBookingUrl = (url: string): boolean => {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

/** Online booking is connected only when every length has a secure booking page. */
export const bookingConnected = (): boolean => Object.values(site.booking).every(isBookingUrl);

/** The one call to action. Its label stays the same everywhere it appears. */
export const bookCta = { href: '/book/', label: 'Book the room' } as const;

/** Primary navigation, in order. Each label is also the title of the page it opens, except Home, whose title is the brand line. */
export const nav = [
  { href: '/', label: 'Home' },
  { href: '/room/', label: 'Conference room' },
  { href: '/lower-level/', label: 'Lower level' },
  { href: '/contact/', label: 'Contact' },
] as const;

/**
 * What can be booked: a half day (morning or afternoon) or the full day, plus by the hour
 * (hourlyRateCents). Prices are Christi's rates (email, 2026-11-25): $140 a half day, $275 all day,
 * $40 an hour, no cleaning fee. The hours match the start times the Google booking pages offer
 * (checked 2026-11-30: half day at 8:00 a.m. and 1:00 p.m., full day at 8:00 a.m. for 9 hours).
 * `priceCents` is a whole number of cents (never a decimal), or null until the price is set.
 */
export interface Block {
  id: 'morning' | 'afternoon' | 'full-day';
  name: string;
  hours: CopyText;
  priceCents: number | null;
  /** The booking page for this length. */
  bookingUrl: string;
  /** Where the block sits in the day, as fractions of the bookable day, for the day plan. */
  from: number;
  to: number;
}

export const blocks: Block[] = [
  { id: 'morning', name: 'Morning', hours: '8:00 a.m. to 12:00 p.m.', priceCents: 14000, bookingUrl: site.booking.halfDay, from: 0, to: 0.5 },
  { id: 'afternoon', name: 'Afternoon', hours: '1:00 p.m. to 5:00 p.m.', priceCents: 14000, bookingUrl: site.booking.halfDay, from: 0.5, to: 1 },
  { id: 'full-day', name: 'Full day', hours: '8:00 a.m. to 5:00 p.m.', priceCents: 27500, bookingUrl: site.booking.fullDay, from: 0, to: 1 },
];

/** The hourly rate, in whole cents, for bookings shorter than a half day. */
export const hourlyRateCents = 4000;

/** The hourly lengths, each with its own Google booking page. */
export const hourlyOptions = [
  { hours: 1, label: '1 hour', bookingUrl: site.booking.hour },
  { hours: 2, label: '2 hours', bookingUrl: site.booking.twoHours },
  { hours: 3, label: '3 hours', bookingUrl: site.booking.threeHours },
] as const;

/**
 * The room's photos, from Rise ("Rise Office Photos - Edited" 1, 3, 4, 6, 8, 10 and 12, 2026-11-30; the
 * whiteboard in 4, 6, 8 and 10 was wiped clean in the image, as it held internal notes). `file` is a name in
 * src/assets/photos/; a photo without one shows a "Photo to come" panel instead. The first is the
 * home page hero and leads the room page gallery.
 */
export interface Photo {
  id: string;
  file?: string;
  alt: CopyText;
}

export const photos: Photo[] = [
  { id: 'table', file: 'room-06.jpg', alt: 'The conference table with seating for 10, the wall TV at the far end and sunlight from the windows' },
  { id: 'from-screen', file: 'room-03.jpg', alt: 'The length of the conference table, looking toward the glass-paneled door' },
  { id: 'screen', file: 'room-04.jpg', alt: 'The wall TV at the end of the table, with a whiteboard to one side' },
  { id: 'sunlight', file: 'room-08.jpg', alt: 'Blue leather chairs around the table, with sunlight across the floor' },
  { id: 'length', file: 'room-10.jpg', alt: 'The whole room from the doorway, with the table, pendant lights and windows at the far end' },
  { id: 'window', file: 'room-01.jpg', alt: 'A tall window and an olive tree beside the room’s door' },
  { id: 'sideboard', file: 'room-12.jpg', alt: 'The sideboard with a lamp and framed art between the windows' },
];

/**
 * The lower-level space. Everything here is Christi's listing copy, word for word (email
 * "Summit4312.com: please add our Lower-Level Classroom & Meeting Space", 2026-12-15). Prices are whole
 * cents. Half day and full day only: no hourly bookings. After-hours is by request and is not on the
 * booking calendar. Don't name the alarm brand (her ask).
 */
export const lowerLevel = {
  title: 'Lower-Level Classroom & Meeting Space · Seats 25',
  description:
    'Roomy, bright and ready to work, this lower-level space seats up to 25 in a classroom or meeting setup. Present from any device on the 85-inch display, which supports both Google Cast and Apple AirPlay. A private refreshment area has two beverage coolers and a built-in buffet, so you can serve lunch or set out materials. Just outside the main room, a lobby with a 4-person table gives you a spot for check-in, breakout chats or a coffee break. A full bathroom is attached to the space, so your group never has to leave.',
  accessNote: 'Please note: the space is downstairs and is not ADA compliant.',
  photosLabel: 'Photos of the lower-level space',
  insideTitle: 'What’s in the space',
  pricingTitle: 'Pricing',
  pricingLede: 'Half day or full day only; no hourly bookings and no cleaning fee.',
  prices: [
    { id: 'half-day', name: 'Half day', hours: '4 hours', priceCents: 24000 },
    { id: 'full-day', name: 'Full day', hours: '8 hours', priceCents: 42500 },
  ],
  pricingNote: 'These rates apply during regular business hours on the booking calendar.',
  afterHoursTitle: 'After-hours and weekends',
  afterHoursLines: ['By request only, and not on the booking calendar.', '25% more: $300 half day, $530 full day.'],
  afterHoursAsk: 'Need evenings or weekends? After-hours bookings are available by request.',
  afterHoursButton: 'Contact us',
  /**
   * The header's button on this page. The site-wide "Book the room" books the upstairs conference room,
   * and this space isn't on the booking calendar yet, so here it goes to Contact instead.
   */
  headerCta: { href: '/contact/', label: 'Contact us' },
  checkIn: 'Self check-in is available through our remote-unlock alarm system, with a guest keycode that changes for each booking.',
};

/**
 * Its photos: 01 to 09 in Christi's order (01 is the cover), from her Drive folder (2026-12-15), sharpened and
 * resized for the web. The alt text is her caption for each.
 */
export const lowerLevelPhotos: Photo[] = [
  { id: 'll-cover', file: 'lower-01.jpg', alt: 'The U-shape tables and TV, from the lounge doorway' },
  { id: 'll-classroom', file: 'lower-02.jpg', alt: 'The classroom in its U-shape setup' },
  { id: 'll-tv', file: 'lower-03.jpg', alt: 'The 85-inch TV, whiteboard and presenter chair' },
  { id: 'll-lounge', file: 'lower-04.jpg', alt: 'The lounge, with the buffet, mini fridges and table' },
  { id: 'll-lounge-table', file: 'lower-05.jpg', alt: 'The lounge table with mini fridges' },
  { id: 'll-u-shape', file: 'lower-06.jpg', alt: 'The U-shape tables from the lounge doorway, from another angle' },
  { id: 'll-toward-lounge', file: 'lower-07.jpg', alt: 'The classroom setup, looking toward the lounge doorway' },
  { id: 'll-lounge-seating', file: 'lower-08.jpg', alt: 'Lounge seating, the buffet and the meeting room doorway' },
  { id: 'll-fridge', file: 'lower-09.jpg', alt: 'A close look at the lounge table and a mini fridge' },
  // 10 to 15: photos Aaron added after Christi's nine (2026-12-15): the lounge, the stairs and the bathroom.
  { id: 'll-lounge-wide', file: 'lower-10.jpg', alt: 'The lounge with its table and buffet, looking through to the classroom' },
  { id: 'll-stairs-top', file: 'lower-11.jpg', alt: 'The top of the stairs down to the lower level' },
  { id: 'll-stairs-down', file: 'lower-12.jpg', alt: 'The stairs going down, with handrails on both sides' },
  { id: 'll-stairs-bottom', file: 'lower-13.jpg', alt: 'The stairs seen from the lower level' },
  { id: 'll-bathroom', file: 'lower-14.jpg', alt: 'The full bathroom attached to the space' },
  { id: 'll-bathroom-sink', file: 'lower-15.jpg', alt: 'The bathroom sink and round mirror' },
];

export const copy = {
  skipLink: 'Skip to content',
  /** The logo's own words, as its alt text (header and footer). */
  logoAlt: 'Summit by Rise Concepts',
  menu: 'Menu',
  photoToCome: 'Photo to come',
  room: {
    name: 'The executive conference room',
    /** Shown above the home page headline: what the place is, in the brand's label style. */
    label: 'Executive conference room',
    /** From here to `features`: Christi's room details (email, 2026-11-25). */
    intro:
      'Our bright, modern conference room seats 10 and has everything your meeting needs. Cast straight to the large wall TV with its audio-visual setup, stay connected on dedicated Wi-Fi, and step through to a private refreshment room that’s yours alone for the whole rental.',
    /** What's in the room. Each one must be true on the day a guest arrives. */
    features: [
      { name: 'Seating for 10', detail: 'A bright, modern room with space for your whole group.' },
      { name: 'Audio-visual setup', detail: 'Cast to a large wall TV from your laptop or phone.' },
      { name: 'Dedicated Wi-Fi', detail: 'Stay connected for the whole meeting.' },
      {
        name: 'A private refreshment room',
        detail: 'A beverage fridge, a buffet and a round table for two. You reach it only through the conference room, so it’s never shared during your rental.',
      },
    ] as { name: CopyText; detail: CopyText }[],
    /** Christi asked for this note (email, 2026-11-25). Say it plainly, before anyone books. */
    accessNote: 'Please note: the building is not ADA compliant.',
  },
  /** The brand guide's own story (page 4). "Downstairs meeting space" replaces "lounge" (Christi, 2026-11-30). */
  story: {
    label: 'The story behind the name',
    text: 'Summit is the gathering place before the peak. In our downstairs meeting space, conversations get started. In the executive conference room, teams turn those conversations into plans for what comes next.',
  },
  /**
   * The small numbered labels above section headings ("01 / The space"), after the brand guide's own
   * section markers ("01 / LOGOS"). Decoration: hidden from screen readers, which get the heading.
   */
  eyebrows: {
    home: ['The space', 'Lower level', 'Your day', 'Booking', 'Visit'],
    room: ['Inside', 'Your day', 'Included', 'Visit'],
    lowerLevel: ['Inside', 'Your day', 'After hours'],
  },
  home: {
    roomTitle: 'The conference room',
    roomLink: 'See the conference room',
    /** The lower level on the home page: its first sentence and prices come from `lowerLevel` (Christi's copy). */
    lowerTitle: 'The lower level',
    lowerLink: 'See the lower level',
    blocksTitle: 'Book the conference room by the hour, the half day or the full day',
    blocksLede: 'Pick the time you need. The price covers the room, the refreshment room and everything in them, with no cleaning fee.',
    stepsTitle: 'How booking works',
    /**
     * A real sequence, so it is numbered. The bodies describe the booking flow the plan proposes
     * (Phases 2 and 3), which isn't built yet, so they stay placeholders until each is true.
     */
    steps: [
      { title: 'Pick a length and a time', body: 'Choose an hour, a half day or the full day, then pick an open time on our booking calendar.' },
      { title: 'Tell us about your group', body: 'Add your name, company, phone number and how many people are coming.' },
      // The deposit line follows Christi's draft policy (copy.book.policy), so it stays a placeholder with it.
      {
        title: 'Get your confirmation',
        body: tbd('You’ll get an email with the details and a calendar invite. Then pay the 10% deposit online to hold your time, and you’ll get a receipt. We’ll send a reminder the day before.'),
      },
      { title: 'Walk in', body: tbd('Arrive a few minutes early. We’ll have the room ready.') },
    ] as { title: string; body: CopyText }[],
    findTitle: 'Where to find us',
    mapTitle: 'Map: Summit by Rise, 4312 N. Classen Blvd., Oklahoma City',
    closingTitle: 'Make room for your next meeting',
  },
  roomPage: {
    title: 'Conference room',
    lede: 'A bright, modern room for up to 10, with everything your meeting needs.',
    photosLabel: 'Photos of the room',
    featuresTitle: 'What’s in the room',
    dayTitle: 'How the day is split',
    dayLede: 'Book a morning, an afternoon, the full day, or by the hour.',
    /** Under the day plan, wherever it shows prices. */
    hourlyLabel: 'Or by the hour',
    noCleaningFee: 'No cleaning fee.',
    dayLabel: 'The bookable day',
    includedTitle: 'Every booking includes',
    included: [
      'The conference room and the refreshment room to yourselves for your whole booking',
      'The audio-visual setup with casting to a large wall TV, and dedicated Wi-Fi',
      'No cleaning fee',
    ] as CopyText[],
    accessTitle: 'Getting here',
    parking: tbd('Where to park'),
    arrival: tbd('How to get in when you arrive'),
  },
  book: {
    title: 'Book the room',
    lede: 'Choose a morning, an afternoon, the full day, or book by the hour.',
    /** Shown only if a booking link is missing (site.booking). */
    soonTitle: 'Online booking opens soon',
    soonBody: 'Until then, call or email us and we’ll book the room for you.',
    /** The Book button on each price row. */
    rowLabel: 'Book',
    /** Its accessible name, so every Book button says what it books. */
    rowName: (what: string) => `Book ${what}`,
    /** Under the price list once online booking is connected. */
    howTitle: 'Step 1: Pick a time',
    howBody: 'Each Book button opens our booking calendar for that length in a new tab. Choose an open time and tell us about your group, and you’ll get a confirmation email with a calendar invite. Then come back to this tab to pay your deposit below.',
    questions: 'Questions first? Call or email us.',
    priceToCome: 'Price to come',
    policyTitle: 'Before you book',
    /**
     * Christi's draft deposit and cancellation policy (email, 2026-11-16). Still placeholders: she is
     * setting the processing fee, and whether a deposit can be refunded depends on the final rate.
     * The first line says the deposit is paid online (Aaron, 2026-12-08: put up now, adjusted when
     * Christi replies to the wording sent to her that day).
     */
    policy: [
      tbd('Pick your time on our booking calendar, then pay the 10% deposit online to hold the room. We’ll invoice the remaining balance after your booking is confirmed.'),
      tbd('Cancel 14 or more days before your booking and your deposit is refunded, minus a processing fee.'),
      tbd('Cancel 7 to 13 days before and your deposit becomes a credit toward a booking within 6 months.'),
      tbd('Cancel less than 7 days before, or miss the booking, and the deposit can’t be refunded.'),
      'Please note: the building is not ADA compliant.',
    ] as CopyText[],
    termsLink: 'Read the rental terms',
  },
  contact: {
    title: 'Contact',
    lede: 'Questions about our spaces or a booking? We’re happy to help.',
    phoneLabel: 'Phone',
    emailLabel: 'Email',
    addressLabel: 'Address',
    mapLink: 'Open in maps',
    hoursLabel: 'Room available',
    /** The Google booking pages' availability (set up 2026-11-30). */
    hours: 'Monday to Friday, 8:00 a.m. to 5:00 p.m.',
  },
  legal: {
    terms: {
      title: 'Rental terms',
      lede: 'The agreement you accept when you book with us.',
      /** Christi asked for a "Last updated" date at the top (2026-12-15). Change it whenever the terms change. */
      updated: 'Last updated: December 15, 2026',
      sections: [
        // Booking and payment, Rescheduling and If we cancel: Christi's draft policy (email, 2026-11-16), placeholders until she confirms them.
        {
          title: 'Booking and payment',
          body: tbd(
            'Booking online holds your space. A 10% deposit, paid online when you book, reserves it. The remaining balance will be invoiced after your reservation is confirmed.',
          ),
        },
        // Final (Christi, email "Summit4312.com terms page: filling in the missing sections", 2026-12-15): she
        // changed only the first sentence, to name the $2.00 fee, so the rest of the section stands.
        {
          title: 'Cancellations and refunds',
          body: 'If you cancel 14 or more days before your booking, your deposit is fully refunded, minus a non-refundable $2.00 processing fee. If you cancel 7 to 13 days before, your deposit is applied as a credit toward a future booking within 6 months. If you cancel less than 7 days before, or don’t show, your deposit is non-refundable. Approved refunds are issued to the original payment method within 5 to 10 business days.',
        },
        { title: 'Rescheduling', body: tbd('You may reschedule once at no charge with at least 7 days’ notice, subject to availability.') },
        { title: 'If we cancel', body: tbd('If Summit by Rise needs to cancel your booking for any reason, you’ll receive a full refund of all payments.') },
        { title: 'Accessibility', body: 'Please note: the building is not ADA compliant.' },
        // The next three are Christi's final copy, word for word (same email, 2026-12-15).
        {
          title: 'Using the room',
          body: 'Your booking covers the full time you’re in the space, including setup and cleanup, so please arrive and leave within your reserved window. Food and drink are welcome. Please take your trash with you or bag it before you go, and wipe down the tables and buffet. Alcohol is allowed only with our approval in advance. Smoking, vaping, candles and open flames are not allowed anywhere in the building. Please stay within the room’s capacity: 10 guests in the upstairs conference room and 25 in the lower-level space. Summit is a working building with neighboring offices, so please keep noise at a professional level. Please don’t tape, tack or nail anything to the walls; easels and tabletop signs are fine. For self check-in, your guest code is for your booking only, so please don’t share it, and make sure the door is locked when you leave.',
        },
        {
          title: 'Damage and liability',
          body: 'The renter is responsible for the space, the furniture and the equipment during the booking, and for the conduct of everyone in their group. Damage beyond normal wear and tear, extra cleaning, or lost or broken equipment will be charged to the payment method on file. Summit by Rise is not responsible for lost, stolen or damaged personal property. By booking, the renter accepts responsibility for injuries or losses arising from their event, except those caused by our own negligence, and agrees to hold Summit by Rise and Rise Concepts harmless from claims arising from their use of the space. For larger events we may ask for a certificate of insurance.',
        },
        {
          title: 'Changes to these terms',
          body: 'We may update these terms from time to time, and the date of the latest version will be posted on this page. Your booking is governed by the terms in effect when you booked.',
        },
      ] as { title: string; body: CopyText }[],
    },
    privacy: {
      title: 'Privacy policy',
      lede: 'What we collect when you book, and what we do with it.',
      body: tbd('The privacy policy, from Rise Concepts.'),
    },
  },
  notFound: {
    title: 'That page doesn’t exist',
    lede: 'The link may be old, or the address may have a typo.',
    home: 'Go to the home page',
  },
  social: {
    /** The share image shows the logo and the brand's headline. */
    imageAlt: 'The Summit by Rise Concepts logo with the line “Make room for what’s next.”',
  },
  footer: {
    rights: 'Rise Concepts',
  },
};

export const legalLinks = [
  { href: '/terms/', label: copy.legal.terms.title },
  { href: '/privacy/', label: copy.legal.privacy.title },
] as const;

/** Every page on the site, in order. The sitemap and the browser tests both use this list. */
export const sitePages: string[] = [...nav.map((n) => n.href), bookCta.href, ...legalLinks.map((l) => l.href)];
