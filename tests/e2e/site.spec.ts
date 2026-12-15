import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { blocks, bookCta, hourlyOptions, nav, photos, site, sitePages as pages } from '../../src/content/site';
import { payments, paymentPages } from '../../src/content/payments';

/**
 * How far the furthest element sticks out past the right edge of the viewport, in px. Measures
 * every element rather than the document's scroll width, because body has overflow-x: clip, which
 * would hide (and so silently pass) content that is too wide.
 */
const overflowPx = (page: Page) =>
  page.evaluate(() => {
    let right = 0;
    for (const el of document.body.querySelectorAll('*')) {
      const box = el.getBoundingClientRect();
      if (box.width > 1) right = Math.max(right, box.right); // skip 1px visually-hidden text
    }
    return Math.round(right - document.documentElement.clientWidth);
  });

for (const path of [...pages, '/no-such-page/']) {
  test.describe(path, () => {
    test('has no axe violations (WCAG 2.2 AA and best practice)', async ({ page }) => {
      await page.goto(path);
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
        .analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    });

    test('fits the screen with nothing cut off at the side', async ({ page }) => {
      await page.goto(path);
      await expect.poll(() => overflowPx(page)).toBeLessThanOrEqual(0);
    });
  });
}

for (const path of pages) {
  test(`${path} has one h1 and a title naming the site`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page).toHaveTitle(new RegExp(site.name));
  });
}

test('the overflow check catches content wider than the screen', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    const wide = document.createElement('div');
    wide.style.width = '3000px';
    wide.style.height = '10px';
    document.querySelector('main')!.append(wide);
  });
  expect(await overflowPx(page)).toBeGreaterThan(0);
});

test('unknown paths get the 404 page, which offers a way on', async ({ request, page }) => {
  // `astro preview` serves 404.html for unknown routes, as CloudFront will be configured to.
  const response = await request.get('/no-such-page/');
  expect(response.status()).toBe(404);
  await page.goto('/no-such-page/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('That page doesn’t exist');
  await expect(page.getByRole('main').getByRole('link', { name: 'Go to the home page' })).toHaveAttribute('href', '/');
});

test('the skip link moves focus to the main content', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
});

test('the home page leads with the brand headline and the place', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Make room for what’s next.');
  await expect(page.getByText('Meet together. Work together. Rise together.').first()).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: bookCta.label }).first()).toHaveAttribute('href', bookCta.href);
});

test('headlines use the brand’s display face, and body text uses Barlow', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveCSS('font-family', /^"Julius Sans One"/);
  await expect(page.locator('body')).toHaveCSS('font-family', /^Barlow/);
  // The fonts really load (a missing file would fall back silently).
  expect(await page.evaluate(async () => (await document.fonts.ready, document.fonts.check('16px "Julius Sans One"')))).toBe(true);
});

test.describe('the day plan', () => {
  test('lists every block with its hours, and a price or "Price to come"', async ({ page }) => {
    await page.goto('/book/');
    const day = page.getByRole('list', { name: 'The bookable day' });
    await expect(day.getByRole('listitem')).toHaveCount(blocks.length);
    for (const block of blocks) {
      const row = day.locator(`[data-block="${block.id}"]`);
      await expect(row).toContainText(block.name);
      await expect(row).toContainText(block.priceCents === null ? 'Price to come' : /\$\d/);
    }
  });

  test('draws the full day across both halves, and each half across its own', async ({ page, isMobile }) => {
    test.skip(isMobile, 'measured once, on the wide layout');
    await page.goto('/room/');
    const bar = async (id: string) => (await page.locator(`[data-block="${id}"] .day__bar`).boundingBox())!;
    const track = (await page.locator('[data-block="full-day"] .day__track').boundingBox())!;
    const [morning, afternoon, full] = [await bar('morning'), await bar('afternoon'), await bar('full-day')];
    expect(Math.round(full.width)).toBe(Math.round(track.width));
    expect(Math.round(morning.width)).toBe(Math.round(track.width / 2));
    expect(Math.round(afternoon.x)).toBe(Math.round(track.x + track.width / 2));
  });

  test('keeps the drawing away from screen readers', async ({ page }) => {
    await page.goto('/');
    for (const track of await page.locator('.day__track').all()) await expect(track).toHaveAttribute('aria-hidden', 'true');
  });
});

test('in high-contrast mode the day plan’s bars stay visible and the decorative ridge steps aside', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto('/');
  await expect(page.locator('.ridge')).toBeHidden();
  const bar = page.locator('[data-block="morning"] .day__bar');
  const track = page.locator('[data-block="morning"] .day__track');
  const bg = (l: typeof bar) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await bg(bar)).not.toBe('rgba(0, 0, 0, 0)');
  expect(await bg(bar)).not.toBe(await bg(track));
});

test('the hero photo loads first; the rest wait until scrolled to', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.hero img')).toHaveAttribute('loading', 'eager');
  await page.goto('/room/');
  for (const img of await page.locator('.gallery img').all()) await expect(img).toHaveAttribute('loading', 'lazy');
});

test('each length on the booking page links to its own booking calendar', async ({ page }) => {
  test.skip(payments.pickTimeOnSite, 'with booking on the site, the Book buttons stay on this page');
  await page.goto('/book/');
  await expect(page.locator('[data-booking-pending]')).toHaveCount(0);
  const newTab = ', opens the booking calendar in a new tab';
  for (const block of blocks) {
    const link = page.getByRole('link', { name: `Book the ${block.name.toLowerCase()}${newTab}`, exact: true });
    await expect(link).toHaveAttribute('href', block.bookingUrl);
    await expect(link).toHaveAttribute('target', '_blank');
  }
  for (const o of hourlyOptions) {
    const link = page.getByRole('link', { name: `Book ${o.label}${newTab}`, exact: true });
    await expect(link).toHaveAttribute('href', o.bookingUrl);
    await expect(link).toHaveAttribute('target', '_blank');
  }
  await expect(page.getByRole('main').getByRole('term').filter({ hasText: /^Phone$/ })).toBeVisible();
});

test('the home and room pages show prices without Book buttons, which live on the booking page', async ({ page }) => {
  for (const path of ['/', '/room/']) {
    await page.goto(path);
    await expect(page.locator('.day__book')).toHaveCount(0);
  }
});

test('the booking page states the policy before anyone books, and links the full terms', async ({ page }) => {
  await page.goto('/book/');
  await expect(page.getByRole('heading', { name: 'Before you book' })).toBeVisible();
  await page.getByRole('link', { name: 'Read the rental terms' }).click();
  await expect(page).toHaveURL(/\/terms\/$/);
  await expect(page.getByRole('heading', { name: 'Cancellations and refunds' })).toBeVisible();
});

test('the room photos line up in rows of three under the lead photo', async ({ page, isMobile }) => {
  test.skip(isMobile, 'one column on phones');
  await page.goto('/room/');
  const tops = await page.locator('.gallery .photo').evaluateAll((els) => els.slice(1).map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(tops.length).toBe(6);
  expect(new Set(tops).size).toBe(2);
});

test('every room photo is a real picture, described for screen readers', async ({ page }) => {
  await page.goto('/room/');
  const gallery = page.getByRole('region', { name: 'Photos of the room' });
  await expect(gallery.getByRole('figure')).toHaveCount(photos.length);
  await expect(gallery.getByText('Photo to come')).toHaveCount(0);
  for (const p of photos) await expect(gallery.getByRole('img', { name: String(p.alt), exact: true })).toBeVisible();
  // Each one has really loaded (a broken file has no natural width).
  for (const img of await gallery.locator('img').all()) {
    await img.scrollIntoViewIfNeeded();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  }
});

test('placeholder copy carries the launch-gate marker', async ({ page }) => {
  await page.goto('/room/');
  await expect(page.locator('[data-tbd]').first()).toBeAttached();
});

test('the contact page links the phone number and email it shows, and the map', async ({ page }) => {
  await page.goto('/contact/');
  const main = page.getByRole('main');
  for (const point of Object.values(site.contact)) {
    await expect(main.getByRole('link', { name: String(point.label), exact: true })).toHaveAttribute('href', point.href);
  }
  await expect(main.getByRole('link', { name: 'Open in maps' })).toHaveAttribute('href', site.mapHref);
  await expect(main.locator('[data-tbd]')).toHaveCount(0); // the booking hours are set (the Google booking pages)
});

test('pages are noindex until launch', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
});

test('the 404 page has no canonical URL to point search engines at', async ({ page }) => {
  await page.goto('/no-such-page/');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
});

test('robots.txt lets crawlers in, and the sitemap is valid XML', async ({ request }) => {
  const robots = await request.get('/robots.txt');
  expect(robots.ok()).toBe(true);
  expect(await robots.text()).toContain('Allow: /');
  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.ok()).toBe(true);
  expect(await sitemap.text()).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
});

test('the icons and share image the pages point to exist', async ({ page, request }) => {
  await page.goto('/');
  const hrefs = await page
    .locator('link[rel="icon"], link[rel="apple-touch-icon"]')
    .evaluateAll((links) => links.map((l) => l.getAttribute('href')!));
  for (const href of [...hrefs, '/og-image.png', '/logo.png']) {
    expect((await request.get(href)).ok(), href).toBe(true);
  }
});

test('images carry their size, so nothing jumps as they load', async ({ page }) => {
  for (const path of ['/', '/room/']) {
    await page.goto(path);
    for (const img of await page.locator('img').all()) {
      await expect(img).toHaveAttribute('width', /\d+/);
      await expect(img).toHaveAttribute('height', /\d+/);
    }
  }
});

test.describe('phone menu', () => {
  test.skip(({ isMobile }) => !isMobile, 'phone layout only');

  test('is closed from the first paint', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  });

  test('opens, navigates and closes with Escape', async ({ page }) => {
    await page.goto('/');
    const menu = page.getByRole('button', { name: 'Menu' });
    const room = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Conference room', exact: true });

    await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(room).toBeVisible();

    await room.focus();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toBeFocused();

    await menu.click();
    await room.click();
    await expect(page).toHaveURL(/\/room\/$/);
  });

  test('works from the keyboard alone', async ({ page }) => {
    await page.goto('/');
    const menu = page.getByRole('button', { name: 'Menu' });
    await menu.focus();
    await page.keyboard.press('Enter');
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Home', exact: true })).toBeFocused();
  });

  test('Escape leaves focus alone when it is outside the menu', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Menu' }).click();
    const cta = page.getByRole('main').getByRole('link', { name: bookCta.label }).first();
    await cta.focus();
    await page.keyboard.press('Escape');
    await expect(cta).toBeFocused();
  });

  test('the bar stays one row from 320px wide, with the booking button once it fits', async ({ page }) => {
    for (const width of [320, 360, 390, 480, 600]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/');
      const banner = page.getByRole('banner').first();
      const barCta = banner.locator('.header__cta');
      if (width >= 480) await expect(barCta, `${width}px`).toBeVisible();
      else await expect(barCta, `${width}px`).toBeHidden();
      expect((await banner.boundingBox())!.height, `${width}px`).toBeLessThanOrEqual(80);
    }
  });

  test('closes when focus moves past it, so it never covers the focused element', async ({ page }) => {
    await page.goto('/');
    const menu = page.getByRole('button', { name: 'Menu' });
    await menu.click();
    const links = page.getByRole('navigation', { name: 'Main' }).getByRole('link');
    await links.last().focus();
    await page.keyboard.press('Tab');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
  });

  test('every menu link can be reached on a short, zoomed-in screen', async ({ page }) => {
    // 320×256 CSS px is a 1280×1024 screen at 400% zoom (WCAG 1.4.10).
    await page.setViewportSize({ width: 320, height: 256 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Menu' }).click();
    const last = page.getByRole('navigation', { name: 'Main' }).getByRole('link').last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
  });

  test('the current page is marked in the menu', async ({ page }) => {
    await page.goto('/contact/');
    await page.getByRole('button', { name: 'Menu' }).click();
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Contact' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});

test.describe('without JavaScript on a phone', () => {
  test.skip(({ isMobile }) => !isMobile, 'phone layout only');
  test.use({ javaScriptEnabled: false });

  test('the links show and the header does not stick', async ({ page }) => {
    await page.goto('/');
    const main = page.getByRole('navigation', { name: 'Main' });
    await expect(page.getByRole('button', { name: 'Menu' })).toBeHidden();
    await expect(main.getByRole('link', { name: 'Conference room', exact: true })).toBeVisible();
    await expect(main.getByRole('link', { name: bookCta.label })).toBeVisible();
    await expect(page.getByRole('banner').first()).not.toHaveCSS('position', 'sticky');
  });
});

test.describe('desktop nav', () => {
  test.skip(({ isMobile }) => isMobile, 'desktop layout only');

  test('shows every link with no menu button', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Menu' })).toBeHidden();
    for (const name of [...nav.map((n) => n.label), bookCta.label]) {
      await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true })).toBeVisible();
    }
  });

  test('every nav label is the title of the page it opens', async ({ page }) => {
    // Home is the one exception: its title is the brand line, not the word "Home".
    for (const item of [...nav, bookCta].filter((i) => i.href !== '/')) {
      await page.goto(item.href);
      await expect(page).toHaveTitle(new RegExp(`^${item.label} · `));
    }
  });

  test('on the lower level, the header button goes to Contact, not to booking the conference room', async ({ page }) => {
    await page.goto('/lower-level/');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: bookCta.label })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Contact us', exact: true })).toHaveAttribute('href', '/contact/');
  });

  test('the header stays at the top while the page scrolls', async ({ page }) => {
    await page.goto('/room/');
    await page.mouse.wheel(0, 1500);
    await expect(page.getByRole('banner').first().getByRole('link', { name: bookCta.label })).toBeInViewport();
  });
});

/** Every revealed element and every child of a staggered group, with its opacity and the day bars' transforms. */
const revealState = (page: Page) =>
  page.evaluate(() => {
    const targets = [...document.querySelectorAll<HTMLElement>('[data-reveal]')].flatMap((el) =>
      el.dataset.reveal === 'stagger' ? [...el.children] : [el],
    );
    return {
      count: targets.length,
      hidden: targets.filter((el) => getComputedStyle(el).opacity !== '1').length,
      squashedBars: [...document.querySelectorAll('.day__bar')].filter((el) => getComputedStyle(el).transform !== 'none').length,
    };
  });

/** Scrolls to every revealed element in turn, then waits for every time-based animation to finish (the header's shadow follows the scroll position instead, so it never "finishes"). */
const scrollThrough = async (page: Page) => {
  for (const el of await page.locator('[data-reveal]').all()) await el.scrollIntoViewIfNeeded();
  // The observer reports a moment after the scroll, so wait until it has seen everything.
  await expect(page.locator('[data-reveal]:not(.is-in)')).toHaveCount(0);
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.timeline === document.timeline).map((a) => a.finished)));
};

test.describe('motion', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('content below the fold waits for the scroll, then ends fully shown', async ({ page }) => {
    await page.goto('/room/');
    // The day plan starts below the fold at both sizes, so it is held back until scrolled to.
    await expect(page.locator('.day')).not.toBeInViewport();
    expect((await revealState(page)).hidden).toBeGreaterThan(0);
    await scrollThrough(page);
    expect(await revealState(page)).toMatchObject({ hidden: 0, squashedBars: 0 });
  });

  for (const path of pages) {
    test(`${path} has no axe violations once the motion has played`, async ({ page }) => {
      await page.goto(path);
      await scrollThrough(page);
      expect((await revealState(page)).hidden).toBe(0);
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
      expect(violations.map((v) => v.id)).toEqual([]);
    });
  }

  test('nothing is still moving once the arrival has played', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.timeline === document.timeline).map((a) => a.finished)));
    // Finished, not looping: an endless animation would never resolve the line above.
    expect(await page.evaluate(() => document.getAnimations().filter((a) => a.timeline === document.timeline && a.playState === 'running').length)).toBe(0);
  });
});

test('with reduced motion nothing is held back and nothing animates', async ({ page }) => {
  await page.goto('/room/');
  const state = await revealState(page);
  expect(state.count).toBeGreaterThan(0);
  expect(state).toMatchObject({ hidden: 0, squashedBars: 0 });
  // The header's scroll-linked shadow is a fade tied to scroll position, not motion, so it stays.
  expect(await page.evaluate(() => document.getAnimations().filter((a) => a.timeline === document.timeline).length)).toBe(0);
});

test.describe('motion without JavaScript', () => {
  test.use({ javaScriptEnabled: false, reducedMotion: 'no-preference' });

  test('nothing is ever held back for a script that cannot run', async ({ page }) => {
    await page.goto('/room/');
    await page.locator('footer').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500); // longer than any arrival animation
    expect(await revealState(page)).toMatchObject({ hidden: 0, squashedBars: 0 });
  });
});

/** The length and date fields, whose labels depend on payments.pickTimeOnSite. */
const lengthField = (page: Page) => page.getByLabel(payments.pickTimeOnSite ? 'Length' : 'What you booked', { exact: true });
const dateField = (page: Page) => page.getByLabel(payments.pickTimeOnSite ? 'Day' : 'Date of your booking', { exact: true });

// ── Paying online (src/content/payments.ts, worker/) ───────────────────────────────────────────────
// The Worker is stood in for with page.route: these tests never reach it or iPOSpays.
test.describe('paying online', () => {
  // With booking on the site the same form has a Start time, filled from /slots: stood in for here.
  test.beforeEach(async ({ page }) => {
    await page.route(`${payments.endpoint}/slots?**`, (route) => route.fulfill({ json: { date: '2030-01-15', package: 'hour-2', times: ['09:00'] } }));
  });
  const fill = async (page: Page) => {
    await lengthField(page).selectOption('hour-2');
    await dateField(page).fill('2030-01-15');
    await page.getByLabel('Name on the booking').fill('Pat Renter');
    await page.getByLabel('Email').fill('pat@example.com');
    await page.getByLabel('Phone').fill('405-555-0123');
    await page.getByLabel('Billing street address').fill('123 Main St');
    await page.getByLabel('Billing ZIP code').fill('73118');
  };

  test('the Pay step shows the deposit due and the statement name', async ({ page }) => {
    test.skip(payments.pickTimeOnSite, 'with booking on the site, the Book buttons stay on this page');
    await page.goto('/book/');
    await expect(page.getByRole('heading', { name: 'Pay your deposit' })).toBeVisible();
    await expect(page.getByText('“Rise Concepts”')).toBeVisible();
    await lengthField(page).selectOption('full-day');
    await expect(page.getByText('Due now:')).toContainText('$27.50');
  });

  test('a Book button opens the calendar in a new tab and picks the same length in Step 2', async ({ page, context }) => {
    test.skip(payments.pickTimeOnSite, 'with booking on the site, the Book buttons stay on this page');
    await context.route('https://calendar.google.com/**', (route) => route.fulfill({ body: '<title>Booking calendar</title>' }));
    await page.goto('/book/');
    const [calendar] = await Promise.all([
      context.waitForEvent('page'),
      page.getByRole('link', { name: 'Book 2 hours, opens the booking calendar in a new tab' }).click(),
    ]);
    await expect(calendar).toHaveURL(/calendar\.google\.com/);
    await expect(page).toHaveURL(/\/book\/\?package=hour-2#pay$/, { timeout: 10_000 });
    await expect(lengthField(page)).toHaveValue('hour-2');
    await expect(page.getByText('Due now:')).toHaveText(/Due now:\s*\$8$/);
    await expect(page.getByRole('status').filter({ hasText: 'We’ve picked 2 hours for you' })).toBeVisible();

    await page.bringToFront();
    const [fullDay] = await Promise.all([
      context.waitForEvent('page'),
      page.getByRole('link', { name: 'Book the full day, opens the booking calendar in a new tab' }).click(),
    ]);
    await fullDay.close();
    await expect(lengthField(page)).toHaveValue('full-day');
  });

  test('?package= in the address picks the length, and anything else is ignored', async ({ page }) => {
    await page.goto('/book/?package=half-day#pay');
    await expect(lengthField(page)).toHaveValue('half-day');
    await expect(page.getByText('Due now:')).toHaveText(/Due now:\s*\$14$/);
    await page.goto('/book/?package=free#pay');
    await expect(lengthField(page)).toHaveValue('');
  });

  test('sends the booking, never an amount, and goes on to the iPOSpays page', async ({ page }) => {
    let sent: Record<string, string> = {};
    await page.route(`${payments.endpoint}/checkout`, async (route) => {
      sent = route.request().postDataJSON();
      await route.fulfill({ json: { url: 'https://payment.ipospays.com/hpp?t=abc' } });
    });
    await page.route('https://payment.ipospays.com/**', (route) => route.fulfill({ body: '<title>iPOSpays</title>' }));
    await page.goto('/book/');
    await fill(page);
    await page.getByRole('button', { name: 'Continue to payment' }).click();
    await expect(page).toHaveURL('https://payment.ipospays.com/hpp?t=abc');
    expect(sent).toMatchObject({ package: 'hour-2', bookingDate: '2030-01-15', zip: '73118' });
    expect(sent).not.toHaveProperty('amount');
  });

  test('never sends the renter anywhere but ipospays.com', async ({ page }) => {
    await page.route(`${payments.endpoint}/checkout`, (route) => route.fulfill({ json: { url: 'https://evil.example/pay' } }));
    await page.goto('/book/');
    await fill(page);
    await page.getByRole('button', { name: 'Continue to payment' }).click();
    await expect(page.getByRole('alert')).toContainText('Nothing was charged');
    await expect(page).toHaveURL(/\/book\/$/);
  });

  test('field errors from the endpoint show beside their fields', async ({ page }) => {
    await page.route(`${payments.endpoint}/checkout`, (route) =>
      route.fulfill({ status: 422, json: { error: 'invalid', fields: { zip: 'Enter a 5-digit ZIP code.' } } }),
    );
    await page.goto('/book/');
    await fill(page);
    await page.getByRole('button', { name: 'Continue to payment' }).click();
    await expect(page.getByLabel('Billing ZIP code')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel('Billing ZIP code')).toHaveAccessibleDescription('Enter a 5-digit ZIP code.');
    await expect(page.getByLabel('Billing ZIP code')).toBeFocused();
    // Errors are red (--error), the message and the field's border alike, so a missed field stands out.
    await expect(page.locator('#pay-zip-err')).toHaveCSS('color', 'rgb(179, 38, 30)');
    await expect(page.getByLabel('Billing ZIP code')).toHaveCSS('border-top-color', 'rgb(179, 38, 30)');
  });

  const REF = 'SUM20300115ABCDE2345';

  test('the complete page shows only what the status check confirms', async ({ page }) => {
    await page.route(`${payments.endpoint}/status?ref=${REF}`, (route) =>
      route.fulfill({ json: { ref: REF, status: 'paid', amountCents: 800, cardBrand: 'VISA', last4: '1111' } }),
    );
    // iPOSpays adds its own "?..." after ours.
    await page.goto(`/payment/complete/?ref=${REF}?responseCode=200&transactionReferenceId=${REF}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Payment received');
    await expect(page.getByText('$8.00')).toBeVisible();
    await expect(page.getByText('VISA ending in 1111')).toBeVisible();
    // Nothing on a paid page invites a second payment.
    await expect(page.getByRole('link', { name: 'Try again' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Check again' })).toBeHidden();
  });

  test('a faked "approved" in the address is not believed', async ({ page }) => {
    await page.route(`${payments.endpoint}/status?ref=${REF}`, (route) => route.fulfill({ json: { ref: REF, status: 'pending' } }));
    await page.goto(`/payment/complete/?ref=${REF}&responseCode=200&responseMessage=Successful`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your payment is still processing');
    await expect(page.getByText('Payment received')).toHaveCount(0);
  });

  test('when the status check fails, it says so and asks them not to pay again', async ({ page }) => {
    await page.route(`${payments.endpoint}/status?ref=${REF}`, (route) => route.fulfill({ status: 502, json: { error: 'status' } }));
    await page.goto(`/payment/complete/?ref=${REF}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('We couldn’t confirm your payment yet');
    await expect(page.getByText(REF)).toBeVisible();
  });

  for (const [path, heading] of [
    ['/payment/failed/', 'Your payment didn’t go through'],
    ['/payment/cancelled/', 'Payment cancelled'],
  ]) {
    test(`${path} says nothing was charged and offers another try`, async ({ page }) => {
      await page.goto(`${path}?ref=${REF}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
      await expect(page.getByText('Nothing was charged')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Try again' })).toHaveAttribute('href', '/book/#pay');
    });
  }

  test('still processing: the page checks again by itself and shows the payment once it settles', async ({ page }) => {
    let asked = 0;
    await page.route(`${payments.endpoint}/status?ref=${REF}`, (route) =>
      route.fulfill({ json: ++asked < 3 ? { ref: REF, status: 'pending' } : { ref: REF, status: 'paid', amountCents: 800 } }),
    );
    await page.clock.install();
    await page.goto(`/payment/complete/?ref=${REF}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your payment is still processing');
    await expect(page.getByText('it will update by itself')).toBeVisible();
    for (const n of [1, 2]) {
      await expect.poll(() => asked).toBe(n);
      await page.clock.runFor(4_000);
    }
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Payment received');
    expect(asked).toBe(3);
  });

  test('still processing after half a minute: it stops asking and offers Check again', async ({ page }) => {
    let asked = 0;
    await page.route(`${payments.endpoint}/status?ref=${REF}`, (route) => {
      asked++;
      return route.fulfill({ json: { ref: REF, status: 'pending' } });
    });
    await page.clock.install();
    await page.goto(`/payment/complete/?ref=${REF}`);
    // One check at a time: each waits for the answer before it sets the next timer.
    for (let n = 1; n < 8; n++) {
      await expect.poll(() => asked).toBe(n);
      await expect(page.getByRole('button', { name: 'Check again' })).toBeHidden();
      await page.clock.runFor(4_000);
    }
    await expect(page.getByRole('button', { name: 'Check again' })).toBeVisible();
    await expect(page.getByText('Refresh this page shortly')).toBeVisible();
    const before = asked;
    expect(before).toBe(8);
    await page.clock.runFor(60_000);
    expect(asked).toBe(before);
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect.poll(() => asked).toBe(before + 1);
  });

  test('"Try again" after a payment that didn\'t go through brings back a filled-in form; a paid one clears it', async ({ page }) => {
    await page.route(`${payments.endpoint}/checkout`, (route) => route.fulfill({ json: { url: 'https://payment.ipospays.com/hpp?t=abc' } }));
    await page.route('https://payment.ipospays.com/**', (route) => route.fulfill({ body: '<title>iPOSpays</title>' }));
    let released = 0;
    await page.route(`${payments.endpoint}/release?**`, (route) => {
      released++;
      return route.fulfill({ json: { released: true } });
    });
    await page.goto('/book/');
    await fill(page);
    await page.getByRole('button', { name: 'Continue to payment' }).click();
    await expect(page).toHaveURL(/ipospays\.com/);

    await page.goto(`/payment/cancelled/?ref=${REF}`);
    await page.getByRole('link', { name: 'Try again' }).click();
    await expect(lengthField(page)).toHaveValue('hour-2');
    await expect(page.getByText('Due now:')).toHaveText(/Due now:\s*\$8$/);
    await expect(page.getByLabel('Name on the booking')).toHaveValue('Pat Renter');
    await expect(page.getByLabel('Email')).toHaveValue('pat@example.com');
    await expect(page.getByLabel('Billing ZIP code')).toHaveValue('73118');
    // The hold is let go only when times are picked on the site; otherwise there is none to let go.
    expect(released).toBe(payments.pickTimeOnSite ? 1 : 0);

    await page.route(`${payments.endpoint}/status?ref=${REF}`, (route) => route.fulfill({ json: { ref: REF, status: 'paid', amountCents: 800 } }));
    await page.goto(`/payment/complete/?ref=${REF}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Payment received');
    await page.goto('/book/');
    await expect(page.getByLabel('Name on the booking')).toHaveValue('');
  });

  for (const path of paymentPages) {
    test(`${path} has no axe violations and is never indexed`, async ({ page }) => {
      await page.route(`${payments.endpoint}/**`, (route) => route.fulfill({ json: { status: 'pending' } }));
      await page.goto(`${path}?ref=${REF}`);
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
      expect(violations.map((v) => v.id)).toEqual([]);
      await expect.poll(() => overflowPx(page)).toBeLessThanOrEqual(0);
    });
  }
});

// ── Booking on the site (payments.pickTimeOnSite) ───────────────────────────────────────────────────
// Runs only with the switch on. The endpoint is stood in for with page.route.
test.describe('booking on the site', () => {
  test.skip(!payments.pickTimeOnSite, 'pickTimeOnSite is off');
  const DAY = '2030-01-15';
  const slots = (page: Page, times: string[] | null) =>
    page.route(`${payments.endpoint}/slots?**`, (route) =>
      times ? route.fulfill({ json: { date: DAY, package: 'hour-2', times } }) : route.fulfill({ status: 502, json: { error: 'slots' } }),
    );

  test('picking a length and a day lists only the open times, with their end times', async ({ page }) => {
    let asked = '';
    await page.route(`${payments.endpoint}/slots?**`, (route) => {
      asked = route.request().url();
      return route.fulfill({ json: { date: DAY, package: 'hour-2', times: ['09:00', '13:30'] } });
    });
    await page.goto('/book/');
    await expect(page.getByRole('heading', { name: 'Pick your time and pay the deposit' })).toBeVisible();
    await expect(page.getByLabel('Start time')).toBeDisabled();
    await page.getByLabel('Length', { exact: true }).selectOption('hour-2');
    await page.getByLabel('Day', { exact: true }).fill(DAY);
    await expect(page.getByLabel('Start time')).toBeEnabled();
    expect(asked).toContain(`package=hour-2&date=${DAY}`);
    await expect(page.getByLabel('Start time').locator('option')).toHaveText(['Choose a time', '9:00 a.m. to 11:00 a.m.', '1:30 p.m. to 3:30 p.m.']);
  });

  test('a day with nothing open says so, and a failure says to call or email', async ({ page }) => {
    await slots(page, []);
    await page.goto('/book/');
    await page.getByLabel('Length', { exact: true }).selectOption('hour-2');
    await page.getByLabel('Day', { exact: true }).fill(DAY);
    await expect(page.getByLabel('Start time').locator('option')).toHaveText(['No open times that day. Try another day.']);
    await page.unroute(`${payments.endpoint}/slots?**`);
    await slots(page, null);
    await page.getByLabel('Day', { exact: true }).fill('2030-01-16');
    await expect(page.getByLabel('Start time').locator('option')).toHaveText(['We couldn’t load the open times. Please try again, or call or email us.']);
  });

  test('a Book button above picks the length here and moves to the Day field', async ({ page }) => {
    await slots(page, ['09:00']);
    await page.goto('/book/');
    await page.getByRole('link', { name: 'Book 2 hours', exact: true }).click();
    await expect(page.getByLabel('Length', { exact: true })).toHaveValue('hour-2');
    await expect(page.getByLabel('Day', { exact: true })).toBeFocused();
    await expect(page.getByRole('status').filter({ hasText: 'Now choose a day and a time' })).toBeVisible();
  });

  test('sends the chosen time; if it was just taken, says so and refreshes the times', async ({ page }) => {
    let sent: Record<string, string> = {};
    let times = ['09:00', '13:30'];
    await page.route(`${payments.endpoint}/slots?**`, (route) => route.fulfill({ json: { date: DAY, package: 'hour-2', times } }));
    await page.route(`${payments.endpoint}/checkout`, async (route) => {
      sent = route.request().postDataJSON();
      times = ['13:30'];
      await route.fulfill({ status: 409, json: { error: 'taken' } });
    });
    await page.goto('/book/');
    await page.getByLabel('Length', { exact: true }).selectOption('hour-2');
    await page.getByLabel('Day', { exact: true }).fill(DAY);
    await page.getByLabel('Start time').selectOption('09:00');
    await page.getByLabel('Name on the booking').fill('Pat Renter');
    await page.getByLabel('Email').fill('pat@example.com');
    await page.getByLabel('Phone').fill('405-555-0123');
    await page.getByLabel('Billing street address').fill('123 Main St');
    await page.getByLabel('Billing ZIP code').fill('73118');
    await page.getByRole('button', { name: 'Continue to payment' }).click();
    await expect(page.getByRole('alert')).toHaveText('That time was just taken. Please choose another time.');
    expect(sent).toMatchObject({ package: 'hour-2', bookingDate: DAY, startTime: '09:00' });
    expect(sent).not.toHaveProperty('amount');
    await expect(page.getByLabel('Start time').locator('option')).toHaveText(['Choose a time', '1:30 p.m. to 3:30 p.m.']);
    await expect(page.getByLabel('Start time')).toBeFocused();
  });

  test('the complete page shows the booked time and that the invite is coming', async ({ page }) => {
    const REF = 'SUM20300115ABCDE2345';
    await page.route(`${payments.endpoint}/status?ref=${REF}`, (route) =>
      route.fulfill({ json: { ref: REF, status: 'paid', amountCents: 800, cardBrand: 'VISA', last4: '1111', booking: { date: DAY, start: '09:00', end: '11:00', package: 'hour-2', placed: 'added' } } }),
    );
    await page.goto(`/payment/complete/?ref=${REF}`);
    await expect(page.getByText('Tuesday, January 15, 2030, 9:00 a.m. to 11:00 a.m.')).toBeVisible();
    await expect(page.getByText(/A calendar invite is on its way from summit@riseconcepts\.com/)).toBeVisible();
  });

  test('the Book page has no axe violations with the booking form', async ({ page }) => {
    await slots(page, ['09:00']);
    await page.goto('/book/');
    await page.getByLabel('Length', { exact: true }).selectOption('hour-2');
    await page.getByLabel('Day', { exact: true }).fill(DAY);
    await expect(page.getByLabel('Start time')).toBeEnabled();
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
  });
});
