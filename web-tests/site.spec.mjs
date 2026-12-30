// The site in a real browser, against the fake proxy.
import { expect, test } from '@playwright/test';

import { NOW, dailyData, dashboard, respond } from './fake-proxy.mjs';

const PROXY = '**/Reports/**';
const DASHBOARD = '**/live';
const CORS = { 'Access-Control-Allow-Origin': '*' };

let requests;
let summary;

function fromProxy(route) {
  requests++;
  const { status, type, body } = respond(route.request().url());
  return route.fulfill({ status, contentType: type, body, headers: CORS });
}

test.beforeEach(async ({ page }) => {
  requests = 0;
  summary = dashboard();
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.clock.install({ time: NOW });
  await page.route(PROXY, fromProxy);
  await page.route(DASHBOARD, (route) => route.fulfill({ json: summary, headers: CORS }));
  await page.route('**/data/**', (route) => route.fulfill({ json: dailyData(route.request().url()) }));
});

const tile = (page, region) => page.locator('.region', { has: page.getByRole('heading', { name: region }) });

test('home shows dispatch, interconnectors and the outlook', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.key-card')).toContainText('22/12/2026 17:10');
  await expect(tile(page, 'SA')).toContainText('-$7.01');
  await expect(tile(page, 'SA')).toHaveText(/7,000MW.*5,000MW.*900MW.*600MW/s);
  await expect(page.locator('.region')).toHaveCount(5);
  await expect(page.locator('.link.limit')).toHaveCount(1);
  await expect(page.locator('.link.limit')).toContainText('V-SA');
  await expect(page.locator('.tiles').first()).toHaveText(/VIC.*\$313\.57.*\$308\.07.*\$302\.57/s);
});

test('demand forecasts load when switched on', async ({ page }) => {
  await page.goto('/#demand');
  await expect(page.locator('.updated')).toHaveText('Actual demand to 22/12/2026 17:00');
  await expect(page.locator('.line')).toHaveCount(2);
  const before = requests;
  await page.getByRole('button', { name: '4Hr ahead forecast' }).click();
  await expect(page.locator('.line')).toHaveCount(3);
  expect(requests).toBeGreaterThan(before);
  await page.getByRole('button', { name: 'Actual' }).click();
  await expect(page.locator('.line')).toHaveCount(2);
});

test('changing region and day', async ({ page }) => {
  await page.goto('/#demand');
  await page.locator('#tabs').getByRole('button', { name: 'TAS' }).click();
  await expect(page.locator('.chart-title')).toHaveText('TAS operational demand forecast tracking');
  await page.locator('input[type=date]').fill('2026-12-21');
  await expect(page.locator('.updated')).toHaveText('Actual demand to 22/12/2026 00:00');
  await page.locator('input[type=date]').fill('2026-11-01');
  await expect(page.locator('.empty')).toBeVisible();
});

test('tapping the price on a region tab picks that region', async ({ page }) => {
  for (const view of ['demand', 'supply', 'prices']) {
    await page.goto(`/#${view}/NEM`);
    const tab = page.locator('#tabs button', { hasText: 'SA' });
    await expect(tab).toContainText('-$7.01');
    await tab.locator('small').click();
    await expect(tab).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.chart-title')).toHaveText(/^SA/);
  }
});

const theme = (page) => page.evaluate(() => [document.documentElement.dataset.theme, getComputedStyle(document.body).backgroundColor]);
const LIGHT = ['light', 'rgb(225, 231, 233)'];
const DARK = ['dark', 'rgb(20, 26, 32)'];

test('theme follows the device until one is chosen, which is remembered', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  expect(await theme(page)).toEqual(DARK);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => theme(page)).toEqual(LIGHT);

  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.getByRole('radio', { name: 'Auto' })).toBeChecked();
  await page.getByRole('radio', { name: 'Dark' }).check();
  expect(await theme(page)).toEqual(DARK);
  await page.reload();
  expect(await theme(page)).toEqual(DARK);

  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked();
  await page.getByRole('radio', { name: 'Auto' }).check();
  expect(await theme(page)).toEqual(LIGHT);
});

test('menu closes on Escape, a tap elsewhere or a change of view', async ({ page }) => {
  await page.goto('/');
  const button = page.getByRole('button', { name: 'Menu' });
  const menu = page.locator('#menu');
  const leave = [
    () => page.keyboard.press('Escape'),
    () => page.locator('h1').click(),
    () => page.getByRole('link', { name: 'Demand', exact: true }).click(),
    () => button.click(),
  ];
  for (const close of leave) {
    await button.click();
    await expect(menu).toBeVisible();
    await close();
    await expect(menu).toBeHidden();
  }
});

test('the menu fits above the bottom bar on a small phone, with every link in reach', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 550 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Menu' }).click();
  const menu = await page.locator('#menu').boundingBox();
  const bar = await page.locator('nav').boundingBox();
  expect(menu.y + menu.height).toBeLessThanOrEqual(bar.y);
  await page.getByRole('radio', { name: 'Dark' }).check();
  await page.locator('#menu').getByRole('link').last().click();
  await expect(page.locator('h1')).toHaveText('Week-ahead reserve');
});

test('tooltip stays on screen and shows values', async ({ page }) => {
  await page.goto('/#demand');
  const chart = page.locator('.plot svg');
  await expect(chart).toBeVisible();
  const box = await chart.boundingBox();
  for (const across of [0.3, 0.5, 0.95]) {
    await page.mouse.move(box.x + box.width * across, box.y + 100);
    const tip = await page.locator('.tip').boundingBox();
    expect(tip.x).toBeGreaterThanOrEqual(0);
    expect(tip.x + tip.width).toBeLessThanOrEqual(page.viewportSize().width);
  }
  await expect(page.locator('.tip')).toContainText('80% range');
});

test('prices show actuals and forecasts, and spikes can be trimmed', async ({ page }) => {
  await page.goto('/#prices/VIC1');
  await expect(page.locator('.updated')).toHaveText('Actual prices to 22/12/2026 17:10');
  await expect(page.locator('.line')).toHaveCount(3);
  await expect(page.locator('.plot')).toContainText('$20,000');
  await page.locator('#clip').check();
  await expect(page.locator('.plot')).toContainText('$600');
  await expect(page.locator('.plot')).not.toContainText('$20,000');
  await page.getByText('Show as table').click();
  await expect(page.locator('.data-table tbody tr').first()).toContainText('$297.57');
});

const part = (page, name) => page.locator(`[data-part=${name}]`);

test('prices open on an overview of every region', async ({ page }) => {
  await page.goto('/#prices');
  await expect(page.locator('#tabs')).toBeHidden();
  await expect(part(page, 'current')).toContainText('-$7.01');
  await expect(part(page, 'current')).toContainText('Dispatch interval: 22/12/2026 17:10');
  await expect(part(page, 'cumulative')).toContainText('$1.07M');
  await expect(part(page, 'cumulative')).toContainText('$894K');
  await expect(part(page, 'day')).toContainText('$275.00');
  await expect(part(page, 'day')).toContainText('Trading day to 22/12/2026 04:00');
  await expect(part(page, 'weeks')).toContainText('$178.57');
  await expect(part(page, 'outlook').locator('.spark')).toHaveCount(5);
});

test('another market can be chosen, and carries into its charts', async ({ page }) => {
  await page.goto('/#prices');
  await page.locator('main select').selectOption('Raise regulation');
  await expect(part(page, 'current')).toContainText('Current Raise regulation price');
  await expect(part(page, 'current')).toContainText('$12.50');
  await expect(part(page, 'day')).toContainText('$12.50');
  await expect(part(page, 'cumulative')).toContainText('$3K');
  await part(page, 'current').getByRole('link', { name: 'SA' }).click();
  await expect(page.locator('.chart-title')).toHaveText('SA Raise regulation price ($/MWh)');
  await expect(page.locator('.extra tr', { hasText: 'SA' })).toContainText('$12.50');
  await page.getByRole('link', { name: 'All prices' }).click();
  await expect(page.locator('main select')).toHaveValue('RAISEREG');
});

test('tiles open their charts', async ({ page }) => {
  const opens = { current: 'VIC Energy price', cumulative: 'VIC cumulative Energy price', day: 'VIC daily average', weeks: 'VIC daily average', outlook: 'VIC Energy price' };
  for (const [name, title] of Object.entries(opens)) {
    await page.goto('/#prices');
    await expect(part(page, name)).not.toContainText('Loading');
    await part(page, name).getByRole('link', { name: 'VIC' }).click();
    await expect(page.locator('.chart-title')).toContainText(title);
    await expect(page.locator('.plot .line').first()).toBeAttached();
    await page.locator('#tabs button', { hasText: 'SA' }).click();
    await expect(page.locator('.chart-title')).toContainText(title.replace('VIC', 'SA'));
  }
  await page.goto('/');
  await tile(page, 'NSW').click();
  await expect(page.locator('.chart-title')).toContainText('NSW Energy price');
  await page.goBack();
  await page.locator('.outlook .tiles').last().getByRole('link', { name: 'QLD' }).click();
  await expect(page.locator('.chart-title')).toContainText('QLD operational demand');
});

test('daily averages are saved, so only new days are fetched', async ({ page }) => {
  let files = 0;
  page.on('request', (request) => (files += /Public_Prices\/.*zip/.test(request.url())));
  await page.goto('/#prices');
  await expect(part(page, 'weeks')).toContainText('$178.57');
  expect(files).toBe(28);
  await page.reload();
  await expect(part(page, 'weeks')).toContainText('$178.57');
  expect(files).toBe(28);
});

test('one part failing leaves the rest of the overview', async ({ page }) => {
  await page.route('**/Public_Prices/**', (route) => route.fulfill({ status: 404, headers: CORS }));
  await page.goto('/#prices');
  await expect(part(page, 'day')).toContainText('Unavailable just now');
  await expect(part(page, 'current')).toContainText('-$7.01');
  await expect(part(page, 'outlook').locator('.spark')).toHaveCount(5);
});

test('demand, wind and solar wait for NEMWeb, dimmed until then', async ({ page }) => {
  await page.goto('/');
  await expect(tile(page, 'SA')).toContainText('900MW');
  await expect(page.locator('.old')).toHaveCount(0);
  summary = dashboard(1035);
  await untilDue(page);
  await expect(page.locator('.key-card')).toContainText('17:15', { timeout: 10_000 });
  await expect(tile(page, 'SA').locator('.old')).toHaveCount(3);
});

test('dragging the zoomed map does not open a chart', async ({ page, isMobile }) => {
  test.skip(isMobile, 'mouse only');
  await page.goto('/');
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.evaluate(() => scrollTo(0, 0));
  const box = await tile(page, 'NSW').boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x - 60, box.y - 40, { steps: 5 });
  await page.mouse.up();
  expect((await tile(page, 'NSW').boundingBox()).x).toBeCloseTo(box.x - 80, 0);
  await expect(page.locator('h1')).toHaveText('Market overview');
  await tile(page, 'NSW').click();
  await expect(page.locator('.chart-title')).toContainText('NSW Energy price');
});

test('supply lists fuels and battery charging', async ({ page }) => {
  await page.goto('/#supply');
  const row = (name) => page.locator('.extra tr', { hasText: name });
  await expect(row('Black coal')).toContainText('600 MW');
  await expect(row('Batteries charging')).toContainText('50 MW');
  await expect(row('Total')).toContainText('1,100 MW');
});

// The 17:15 interval is first asked for at 17:10:15. Going much further in one step
// would trip the request timeout, as the clock moves faster than the responses.
function untilDue(page) {
  return page.clock.runFor(3 * 60_000 + 15_000);
}

test('a new price appears within seconds of being published', async ({ page }) => {
  await page.goto('/');
  await expect(tile(page, 'NSW')).toContainText('$97.00');
  await untilDue(page);
  await expect(tile(page, 'NSW')).toContainText('$97.00');
  summary = dashboard(1035, { NSW1: 1234.5, QLD1: 1, SA1: 2, TAS1: 3, VIC1: 4 });
  await expect(tile(page, 'NSW')).toContainText('$1,234.50', { timeout: 10_000 });
  await expect(page.locator('.key-card')).toContainText('17:15');
});

test('live prices show on the region tabs and extend the price chart', async ({ page }) => {
  await page.goto('/#prices/NEM');
  await expect(page.locator('#tabs button', { hasText: 'SA' })).toContainText('-$7.01');
  summary = dashboard(1035);
  await untilDue(page);
  await expect(page.locator('.updated')).toHaveText('Actual prices to 22/12/2026 17:15', { timeout: 10_000 });
});

test('falls back to NEMWeb when the dashboard refuses', async ({ page }) => {
  await page.route(DASHBOARD, (route) => route.fulfill({ status: 429, headers: CORS }));
  await page.goto('/');
  await expect(tile(page, 'SA')).toContainText('-$7.01');
  await expect(page.locator('#status')).toBeHidden();
});

test('keeps the last price and says so when everything fails, then recovers', async ({ page }) => {
  await page.goto('/');
  await expect(tile(page, 'SA')).toContainText('-$7.01');
  const fail = (route) => route.fulfill({ status: 404, headers: CORS });
  await page.route(PROXY, fail);
  await page.route(DASHBOARD, fail);
  await untilDue(page);
  await expect(page.locator('#status')).toContainText("Couldn't load the latest data");
  await expect(tile(page, 'SA')).toContainText('-$7.01');
  await page.unroute(PROXY, fail);
  await page.unroute(DASHBOARD, fail);
  summary = dashboard(1035);
  await expect(page.locator('.key-card')).toContainText('17:15', { timeout: 10_000 });
  await expect(page.locator('#status')).toBeHidden();
});

test('switching every line off keeps the legend, so they can come back', async ({ page }) => {
  for (const view of ['demand', 'supply', 'prices/NEM']) {
    await page.goto(`/#${view}`);
    await expect(page.locator('.plot')).toBeVisible();
    const on = page.locator('.key[aria-pressed=true]');
    while (await on.count()) {
      const left = await on.count();
      await on.first().click();
      await expect(on).toHaveCount(left - 1);
    }
    await expect(page.locator('.plot .line, .plot .layer')).toHaveCount(0);
    await expect(page.locator('.hint')).toBeVisible();
    await page.locator('button.key').last().click();
    await expect(page.locator('.plot .line, .plot .layer')).toHaveCount(1);
  }
});

const axis = (page) => page.locator('.plot svg').evaluate((svg) => [...svg.querySelectorAll('text')].map((t) => t.textContent).filter((t) => /^\d\d:\d\d$/.test(t)));

test('zoom buttons narrow the chart, and the zoom survives a region change', async ({ page }) => {
  await page.goto('/#demand');
  const whole = await axis(page);
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
  const zoomed = await axis(page);
  await expect(page.locator('.now')).toBeAttached(); // the current time stays in view
  expect(zoomed).not.toEqual(whole);
  await page.locator('#tabs').getByRole('button', { name: 'SA' }).click();
  await expect(page.locator('.chart-title')).toHaveText(/^SA/);
  await expect(page.locator('.plot')).toBeVisible();
  expect(await axis(page)).toEqual(zoomed);
  await page.getByRole('button', { name: 'Reset zoom' }).click();
  expect(await axis(page)).toEqual(whole);
});

test('dragging with a mouse zooms to the selection', async ({ page, isMobile }) => {
  test.skip(isMobile, 'mouse only');
  await page.goto('/#demand');
  const box = await page.locator('.plot svg').boundingBox();
  await page.mouse.move(box.x + box.width * 0.3, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + 100, { steps: 5 });
  await expect(page.locator('.selection')).toBeVisible();
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Reset zoom' })).toBeVisible();
  expect((await axis(page)).every((t) => t > '03:00' && t < '12:00')).toBe(true);
});

test('fingers pinch to zoom, drag to pan and hold to read', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || !test.info().project.use.hasTouch, 'needs scripted touches');
  await page.goto('/#demand');
  await page.locator('.plot svg').scrollIntoViewIfNeeded();
  const box = await page.locator('.plot svg').boundingBox();
  const client = await page.context().newCDPSession(page);
  const y = box.y + 150;
  const touch = (type, ...xs) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: xs.map((x, id) => ({ x: box.x + x, y, id })) });

  await touch('touchStart', 150);
  await expect(page.locator('.tip')).toBeVisible();
  const first = await page.locator('.tip strong').textContent();
  await touch('touchMove', 250);
  await expect(page.locator('.tip strong')).not.toHaveText(first);
  await touch('touchEnd');
  await expect(page.locator('.tip')).toBeHidden();

  const whole = await axis(page);
  await touch('touchStart', 180, 220);
  for (const d of [30, 50, 70, 90]) await touch('touchMove', 200 - d, 200 + d);
  await touch('touchEnd');
  await expect(page.getByRole('button', { name: 'Reset zoom' })).toBeVisible();
  const pinched = await axis(page);
  expect(pinched).not.toEqual(whole);

  await touch('touchStart', 300);
  for (const x of [250, 200, 150]) await touch('touchMove', x);
  await touch('touchEnd');
  const panned = await axis(page);
  expect(panned[0] > pinched[0]).toBe(true);
});

const stageWidth = async (page) => (await page.locator('.stage').boundingBox()).width;

test('map buttons zoom the map only, and a new price keeps the zoom', async ({ page }) => {
  await page.goto('/');
  await expect(tile(page, 'NSW')).toBeVisible();
  const whole = await stageWidth(page);
  const outlook = await page.locator('.outlook').boundingBox();
  await expect(page.getByRole('button', { name: 'Zoom out' })).toBeDisabled();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  expect(await stageWidth(page)).toBeCloseTo(whole * 2, 0);
  const after = await page.locator('.outlook').boundingBox();
  expect([after.x, after.width]).toEqual([outlook.x, outlook.width]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  summary = dashboard(1035);
  await untilDue(page);
  await expect(page.locator('.key-card')).toContainText('17:15', { timeout: 10_000 });
  expect(await stageWidth(page)).toBeCloseTo(whole * 2, 0);
  await page.getByRole('button', { name: 'Zoom out' }).click();
  expect(await stageWidth(page)).toBeCloseTo(whole, 0);
});

test('pinching the home tab zooms the map, never the page', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || !test.info().project.use.hasTouch, 'needs scripted touches');
  await page.goto('/');
  await expect(page.locator('.tiles').first()).toBeVisible();
  const client = await page.context().newCDPSession(page);
  const touch = (type, ...points) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const pinch = async (y) => {
    await touch('touchStart', [180, y], [220, y]);
    for (const d of [30, 50, 70, 90]) await touch('touchMove', [200 - d, y], [200 + d, y]);
    await touch('touchEnd');
  };
  const pageScale = () => page.evaluate(() => visualViewport.scale);
  const whole = await stageWidth(page);

  await pinch(25); // the header
  expect(await pageScale()).toBe(1);
  expect(await stageWidth(page)).toBeCloseTo(whole, 0);

  await pinch(300);
  expect(await pageScale()).toBe(1);
  expect(await stageWidth(page)).toBeGreaterThan(whole * 2);

  const before = await page.locator('.stage').boundingBox();
  await touch('touchStart', [200, 300]);
  for (const d of [20, 40, 60]) await touch('touchMove', [200 + d, 300 + d]);
  await touch('touchEnd');
  const panned = await page.locator('.stage').boundingBox();
  expect(panned.x - before.x).toBeCloseTo(60, 0);
  expect(panned.y - before.y).toBeCloseTo(60, 0);
});

test("Safari's own pinch is blocked, on the bars and the page", async ({ page }) => {
  await page.goto('/#notices');
  await expect(page.locator('.notices .card').first()).toBeVisible();
  for (const place of ['h1', 'nav a', '.notices .card']) {
    const blocked = await page.locator(place).first().evaluate((node) =>
      ['gesturestart', 'gesturechange'].every((type) => !node.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))),
    );
    expect(blocked).toBe(true);
  }
});

test('one finger scrolls the page past an unzoomed map', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || !test.info().project.use.hasTouch, 'needs scripted touches');
  await page.goto('/');
  await expect(page.locator('.tiles').first()).toBeVisible();
  const client = await page.context().newCDPSession(page);
  const touch = (type, ...touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints });
  await touch('touchStart', { x: 200, y: 500 });
  for (const y of [450, 400, 350, 300]) await touch('touchMove', { x: 200, y });
  await touch('touchEnd');
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(50);
});

test('can be installed as an app', async ({ page, browserName }) => {
  await page.goto('/');
  const manifest = await (await page.request.get('/manifest.webmanifest')).json();
  expect(manifest.display).toBe('standalone');
  const icons = [...manifest.icons, { src: 'apple-touch-icon.png', sizes: '180x180' }];
  for (const { src, sizes } of icons) {
    const png = await (await page.request.get(`/${src}`)).body();
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes);
  }
  if (browserName !== 'chromium') return;
  const client = await page.context().newCDPSession(page);
  const { installabilityErrors } = await client.send('Page.getInstallabilityErrors');
  // Test browsers run in private windows, which can never install
  expect(installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito')).toEqual([]);
});

test('each launch screen fits its device exactly', async ({ page }) => {
  await page.goto('/');
  const links = await page.locator('link[rel=apple-touch-startup-image]').evaluateAll((all) => all.map(({ href, media }) => ({ href, media })));
  expect(links.length).toBeGreaterThan(20);
  const sizes = await page.evaluate((hrefs) => Promise.all(hrefs.map(async (src) => {
    const image = Object.assign(new Image(), { src });
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  })), links.map(({ href }) => href));
  links.forEach(({ media }, i) => {
    const [width, height, ratio] = media.match(/\d+/g).map((n) => n * 1);
    const upright = [width * ratio, height * ratio];
    expect(sizes[i]).toEqual(media.includes('landscape') ? upright.reverse() : upright);
  });
});

test('market notices list newest first and open in full', async ({ page }) => {
  await page.goto('/');
  await page.locator('main').getByRole('link', { name: 'Market notices' }).click();
  await expect(page.locator('h1')).toHaveText('Market notices');
  const cards = page.locator('.notices .card');
  await expect(cards).toHaveCount(30);
  await expect(cards.first()).toHaveText('Direction - SA region <b>22/12/2026</b>MARKET INTERVENTION147035 · 22/12/2026 17:05');
  await cards.first().click();
  const dialog = page.getByRole('dialog', { name: 'Direction - SA region' });
  await expect(dialog).toContainText('Text of notice 147035 with <i>odd</i> characters & all.');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  await cards.nth(1).click();
  await expect(page.getByRole('dialog')).toContainText('Text of notice 147034');
  await page.mouse.click(5, 300);
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('button', { name: 'Show older notices' }).click();
  await expect(cards).toHaveCount(35);
  await expect(page.getByRole('button', { name: 'Show older notices' })).toBeHidden();
});

test('pinching resizes notice text, never the page, and is remembered', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium' || !test.info().project.use.hasTouch, 'needs scripted touches');
  await page.goto('/#notices');
  const card = page.locator('.notices .card').first();
  await expect(card).toBeVisible();
  const client = await page.context().newCDPSession(page);
  const pinch = async (from, to) => {
    const touch = (type, ...points) =>
      client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
    const fingers = (d) => [[200, 400 - d], [200, 400 + d]];
    await touch('touchStart', ...fingers(from));
    for (let i = 1; i <= 5; i++) await touch('touchMove', ...fingers(from + ((to - from) * i) / 5));
    await touch('touchEnd');
  };
  const size = (locator) => locator.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
  await pinch(50, 75);
  expect(await size(card)).toBeCloseTo(24, 0);
  await expect(page.getByRole('dialog')).toBeHidden();
  await card.click();
  const body = page.locator('dialog .body');
  const before = await size(body);
  await pinch(75, 50);
  expect(await size(body)).toBeCloseTo((before * 2) / 3, 0);
  await pinch(20, 200);
  expect(await size(body)).toBeCloseTo(0.92 * 16 * 2.5, 0);
  expect(await page.evaluate(() => visualViewport.scale)).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.reload();
  expect(await size(card)).toBeCloseTo(40, 0);
});

test('the menu leads to market notices', async ({ page }) => {
  await page.goto('/#prices');
  const link = page.locator('#menu').getByRole('link', { name: 'Market notices' });
  await page.getByRole('button', { name: 'Menu' }).click();
  await link.click();
  await expect(page.locator('.notices .card')).toHaveCount(30);
  await expect(page.locator('#menu')).toBeHidden();
  await page.getByRole('button', { name: 'Menu' }).click();
  await link.click();
  await expect(page.locator('#menu')).toBeHidden();
});

test('week-ahead reserve shows one region, and the lowest point of each', async ({ page }) => {
  await page.goto('/');
  await page.locator('main').getByRole('link', { name: 'Week-ahead reserve' }).click();
  await expect(page.locator('.chart-title')).toHaveText('NSW forecast reserve, next 7 days');
  await expect(page.locator('.updated')).toHaveText('Forecast to 29/12/2026 04:00');
  await expect(page.locator('#tabs').getByRole('button', { name: 'NEM' })).toBeHidden();
  await expect(page.locator('.line')).toHaveCount(4);
  await page.getByRole('button', { name: 'Wind available' }).click();
  await expect(page.locator('.line')).toHaveCount(5);
  await page.getByRole('button', { name: 'Demand', exact: true }).click();
  await expect(page.locator('.line')).toHaveCount(4);
  await expect(page.locator('.extra tr', { hasText: 'SA' })).toHaveText(/400 MW.*18:30, 25\/12.*LOR1/);
  await expect(page.locator('.extra tr', { hasText: 'VIC' })).toHaveText(/3,500 MW.*None/);
  await page.locator('#tabs').getByRole('button', { name: 'SA' }).click();
  await expect(page.locator('.chart-title')).toHaveText('SA forecast reserve, next 7 days');
  await page.getByRole('link', { name: '‹ Home' }).click();
  await expect(page.locator('.map')).toBeVisible();
});

test('region summary charts supply, demand and price, which zoom together', async ({ page }) => {
  await page.goto('/');
  await page.locator('main').getByRole('link', { name: 'Region summary' }).click();
  await expect(page.locator('.chart-title').first()).toHaveText('NSW supply and demand, last 24 hours');
  await expect(page.locator('.updated')).toHaveText('Last dispatch interval 22/12/2026 17:10');
  const [supply, price] = [page.locator('.chart').first(), page.locator('.chart.prices')];
  await expect(supply.locator('.line')).toHaveCount(5);
  await expect(price.locator('.line')).toHaveCount(1);
  await price.getByRole('button', { name: 'Zoom in' }).click();
  await expect(supply.getByRole('button', { name: 'Reset zoom' })).toBeVisible();
  await supply.getByRole('button', { name: 'Reset zoom' }).click();
  await expect(price.getByRole('button', { name: 'Reset zoom' })).toBeHidden();
  await page.locator('#tabs').getByRole('button', { name: 'TAS' }).click();
  await expect(page.locator('.chart-title').first()).toHaveText('TAS supply and demand, last 24 hours');
});

test('stations can be searched, filtered and opened', async ({ page }) => {
  await page.goto('/#supply/NEM');
  await page.locator('main').getByRole('link', { name: 'Station output' }).click();
  const cards = page.locator('.stations .card');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toHaveText(/Bayswater Power Station\s*NSW · Black coal · 660 MW maximum\s*600 MW/);
  await page.getByLabel('Fuel').selectOption('battery');
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Hornsdale Power Reserve');
  await page.getByLabel('Fuel').selectOption('');
  await page.locator('#tabs').getByRole('button', { name: 'VIC' }).click();
  await expect(page.locator('.stations')).toHaveText('No stations match');
  await page.locator('#tabs').getByRole('button', { name: 'NEM' }).click();
  await page.getByRole('searchbox').fill('bw01');
  await expect(cards).toHaveCount(1);
  await cards.click();
  await expect(page.locator('.chart-title')).toHaveText('Bayswater Power Station');
  await expect(page.locator('#tabs')).toBeHidden();
  await expect(page.locator('.line')).toHaveCount(1);
  await expect(page.locator('.extra')).toContainText('BW01');
  await expect(page.locator('.extra')).toHaveText(/Energy value, last 24 hours\s*\$776K/);
  await page.getByRole('link', { name: '‹ All stations' }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('bw01');
  await expect(cards).toHaveCount(1);
});

test('forecast accuracy compares the three forecasts', async ({ page }) => {
  await page.goto('/#demand/SA1');
  await page.locator('main').getByRole('link', { name: 'Forecast accuracy' }).click();
  await expect(page.locator('.chart-title')).toHaveText('SA average demand forecast error');
  await expect(page.locator('.updated')).toHaveText('28 trading days to 22/12/2026 04:00', { timeout: 15_000 });
  await expect(page.locator('.line')).toHaveCount(3);
  await expect(page.locator('.extra tr', { hasText: '1Hr ahead' })).toHaveText(/199 MW\s*199 MW\s*4\.0%/);
  const before = requests;
  await page.reload();
  await expect(page.locator('.line')).toHaveCount(3);
  expect(requests - before).toBeLessThan(10);
});

test('interconnectors show direction, limits and flows against price', async ({ page }) => {
  await page.goto('/');
  await page.locator('main').getByRole('link', { name: 'Interconnectors' }).click();
  await expect(page.locator('#tabs')).toBeHidden();
  await expect(page.locator('.updated')).toHaveText('Dispatch interval 22/12/2026 17:10, 1 at limit');
  const cards = page.locator('.flows .card');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toHaveText(/VIC → SA\s*110MW\s*Heywood · V-SA\s*At limitAgainst price.*VIC \$297\.57\s*SA -\$7\.01/s);
  await expect(cards.last()).toHaveText(/QLD → NSW\s*442MW/);
  await expect(cards.last()).not.toContainText('limit');
  await cards.first().click();
  await expect(page.locator('h1')).toHaveText('VIC – SA flow');
  await expect(page.locator('.said')).toContainText('110 MW from VIC to SA');
  await expect(page.locator('.said')).toContainText('moving to the cheaper region');
  await expect(page.locator('.chart').first().locator('.band, .span')).toHaveCount(2);
  await expect(page.locator('.chart.prices .line')).toHaveCount(2);
  await page.getByRole('link', { name: '‹ All interconnectors' }).click();
  await expect(cards).toHaveCount(2);
});

test('binding constraints are explained, and linked to the interconnector they limit', async ({ page }) => {
  await page.goto('/#links/V-SA');
  await expect(page.locator('.extra .said')).toHaveText(/What set the limit at 17:10\s*Gunnedah to Tamworth: it was as full as it can safely run\.\s*N>NIL_969/);
  await page.locator('main').getByRole('link', { name: 'All binding constraints' }).click();
  await expect(page.locator('h1')).toHaveText('Binding constraints');
  await expect(page.locator('nav a[aria-current]')).toHaveText('Home');
  const cards = page.locator('main > .limits .card');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toHaveText(/Gunnedah to Tamworth\s*\$1,083 per MW.*This set the VIC – SA limit\./s);
  await expect(cards.last()).toHaveText(/NEW<b>ONE\s*\$50 per MW\s*No description on file/);
  await page.getByText('2 more, 1 of them for frequency control').click();
  await expect(page.locator('.rest .card').first()).toHaveText(/SVML_ZERO\s*Over the cap/);
});

test('a constraint opens a map of its lines and the generators it holds back', async ({ page }) => {
  await page.goto('/#constraints');
  await page.locator('main > .limits .card').first().click();
  await expect(page).toHaveURL(/#constraints\/N%3ENIL_969$/);
  await expect(page.locator('h1')).toHaveText('Binding constraint');
  await expect(page.locator('.chart-title').first()).toHaveText('Gunnedah to Tamworth');
  await expect(page.locator('.said')).toContainText('At 17:10, more room was worth $1,083 per MW.');
  await expect(page.locator('.network .full')).toHaveAttribute('d', /^M/);
  await expect(page.locator('.network .place-name')).toHaveText(['Gunnedah', 'Tamworth']);
  await expect(page.locator('.held tr').first()).toHaveText(/Gunnedah Solar Farm\s*Large solar\s*100%/);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.locator('.network')).toHaveClass(/zoomed/);
  await page.getByRole('button', { name: 'Whole NEM' }).click();
  await expect(page.locator('.network .here')).toBeVisible();
  await expect(page.locator('.network .town-name', { hasText: 'Sydney' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Zoom out' })).toBeDisabled();
  await page.getByRole('button', { name: 'Zoom to it' }).click();
  await expect(page.locator('.network .place-name')).toHaveCount(2);
  await page.getByRole('link', { name: '‹ All binding constraints' }).click();
  await expect(page.locator('main > .limits .card')).toHaveCount(2);
});

test('one map marks every constraint, and says what each one is', async ({ page }) => {
  await page.goto('/#constraints');
  const marks = page.locator('.where .spot');
  const popup = page.locator('.popup');
  await expect(marks).toHaveCount(1);
  await expect(page.locator('.off-map')).toContainText("3 more aren't on the map");
  await marks.click();
  await expect(popup).toHaveText(/Network limit.*Gunnedah to Tamworth\s*\$1,083 per MW\s*It was as full as it can safely run\.\s*N>NIL_969/s);
  await expect(page.locator('.network .picked')).toHaveAttribute('d', /^M/);
  await popup.getByRole('button', { name: 'Close' }).click();
  await expect(popup).toBeHidden();

  await page.getByRole('button', { name: /^All \d+$/ }).click();
  await expect.poll(() => marks.count()).toBeGreaterThan(8);
  await page.locator('.spot.limiting').press('Enter');
  await expect(popup).toContainText('limits here');
  await expect(popup).toContainText('Not limiting');
  await popup.getByRole('button', { name: 'Zoom in' }).click();
  await expect(popup).toBeHidden();
  await expect(page.locator('.network')).toHaveClass(/zoomed/);

  await page.locator('.spot.limiting').press('Enter');
  await popup.getByRole('link', { name: /N>NIL_969/ }).click();
  await expect(page.locator('h1')).toHaveText('Binding constraint');
  await page.getByRole('link', { name: '‹ All binding constraints' }).click();
  await expect(page.locator('.where .network')).toHaveClass(/zoomed/);
  await page.getByRole('button', { name: 'Whole NEM' }).click();
  await page.getByRole('button', { name: 'Limiting the market' }).click();
  await expect(marks).toHaveCount(1);
});

test('the constraints are still listed without their map', async ({ page }) => {
  await page.route('**/limits*.json', (route) => route.abort());
  await page.goto('/#constraints');
  await expect(page.locator('main > .limits .card')).toHaveCount(2);
  await expect(page.locator('.where .network')).toHaveCount(0);
});

test('a constraint nobody has described still opens', async ({ page }) => {
  await page.goto('/#constraints/NEW%3Cb%3EONE');
  await expect(page.locator('.chart-title')).toHaveText('NEW<b>ONE');
  await expect(page.locator('.said')).toContainText('No description on file');
  await expect(page.locator('.said')).toContainText('$50 per MW');
  await expect(page.locator('.network')).toHaveCount(0);
});

test('all markets show in one grid, and open their charts', async ({ page }) => {
  await page.goto('/#prices');
  await page.locator('main').getByRole('link', { name: 'All markets' }).click();
  await expect(page.locator('h1')).toHaveText('All markets');
  await expect(page.locator('.updated')).toHaveText('Dispatch interval 22/12/2026 17:10, $/MWh');
  const rows = page.locator('.grid-table tbody tr');
  await expect(rows).toHaveCount(11);
  await expect(rows.first()).toHaveText(/Energy\s*93\.0997\.00297\.57-7\.01261\.58/);
  await expect(page.locator('.differs')).toHaveCount(1);
  await rows.filter({ hasText: 'Raise regulation' }).getByRole('link').nth(3).click();
  await expect(page.locator('.chart-title')).toHaveText('SA Raise regulation price ($/MWh)');
});

test('cumulative prices show how close each region is to a price cap', async ({ page }) => {
  await page.goto('/#grid');
  const row = (name) => page.locator('.cap .row', { hasText: name });
  await expect(row('SA')).toContainText('85.6%');
  await expect(row('SA').locator('.meter')).toHaveClass(/high/);
  await expect(row('VIC').locator('.meter')).toHaveClass(/raised/);
  await expect(row('TAS').locator('.meter')).not.toHaveClass(/high|raised/);
  await expect(page.locator('.cap')).toContainText('add up to $1,250,000');
  await page.goto('/#prices');
  await expect(part(page, 'cumulative')).toContainText('85.6%');
  await page.locator('main select').selectOption('Raise regulation');
  await expect(part(page, 'cumulative')).not.toContainText('%');
  await page.goto('/#prices/SA1/cumulative/ENERGY');
  await expect(row('SA')).toContainText('85.6%');
  await page.goto('/#prices/SA1/cumulative/RAISEREG');
  await expect(page.locator('.plot')).toBeVisible();
  await expect(page.locator('.cap')).toHaveCount(0);
});

test('notices are marked on the price chart, and can be switched off', async ({ page }) => {
  await page.goto('/#prices/VIC1');
  const cards = page.locator('.events .card');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toHaveText(/1\s*Prices reviewed, no change\s*09:55 to 10:00, 1 interval/);
  await expect(cards.last()).toHaveText(/Low reserve.*None so far today/);
  await expect(page.locator('.mark-label')).toHaveText(['1']);
  await page.getByLabel('Notices').uncheck();
  await expect(page.locator('.mark-label')).toHaveCount(0);
  await expect(cards).toHaveCount(0);
  await page.getByLabel('Notices').check();
  await page.route('**/Market_Notice/**', (route) => route.fulfill({ status: 404, headers: CORS }));
  await page.locator('input[type=date]').fill('2026-12-21');
  await expect(page.locator('.events')).toContainText("Couldn't load these just now");
  await expect(page.locator('.line')).toHaveCount(1);
});

test('forecasts through the day show their range against the actual', async ({ page }) => {
  await page.goto('/#prices/SA1');
  await page.locator('main').getByRole('link', { name: 'Forecasts through the day' }).click();
  await expect(page.locator('.chart-title')).toHaveText('SA energy price ($/MWh)');
  await expect(page.locator('#tabs').getByRole('button', { name: 'NEM' })).toBeHidden();
  await expect(page.locator('.said')).toHaveText(/17:00\s*Actual -\$7\.01\s*First forecast of the day\s*\$45\.00\s*Range across 35 forecasts\s*\$45\.00 to \$79\.00/);
  await expect(page.locator('.line')).toHaveCount(3);
  await expect(page.locator('.line.dashed')).toHaveCount(1);
  await expect(page.locator('.extra tr', { hasText: 'Lower than every' })).toContainText('26 of 26');
  await page.locator('.choice').getByRole('link', { name: 'Demand' }).click();
  await expect(page.locator('.said')).toHaveText(/Actual 6,800 MW.*6,650 to 6,990 MW/s);
  await page.locator('#tabs').getByRole('button', { name: 'VIC' }).click();
  await expect(page.locator('.chart-title')).toHaveText('VIC demand');
});

test('looking back moves every screen to the chosen time, until live again', async ({ page }) => {
  await page.goto('/');
  await expect(tile(page, 'SA')).toBeVisible();
  await page.getByRole('button', { name: 'Look back' }).click();
  const bar = page.locator('#past');
  await expect(bar).toContainText('Tue 22/12, 17:05 NEM time');
  await expect(page.locator('.key-card')).toContainText('22/12/2026 17:05');
  await expect(page.locator('.outlook')).toContainText('VIC had the highest price, at $297.57');
  await expect(page.locator('.outlook')).toContainText('1 interconnector was at its limit, and 1 was moving power against price');
  await bar.getByRole('button', { name: 'Back 5 minutes' }).click();
  await expect(page.locator('.key-card')).toContainText('17:00');
  await bar.getByLabel('Time of day').fill('108');
  await expect(page.locator('.key-card')).toContainText('22/12/2026 09:00');

  // A new price leaves it alone
  summary = dashboard(1035);
  await untilDue(page);
  await expect(page.locator('.key-card')).toContainText('09:00');

  for (const [view, text] of [['links', 'Dispatch interval 22/12/2026 09:00'], ['constraints', 'Dispatch interval 22/12/2026 09:00'], ['grid', 'Dispatch interval 22/12/2026 09:00'], ['supply', 'Reading at 22/12/2026 09:00']]) {
    await page.evaluate((hash) => (location.hash = hash), view);
    await expect(page.locator('.updated')).toContainText(text);
  }
  await page.evaluate(() => (location.hash = 'prices'));
  await expect(part(page, 'current')).toContainText('22/12/2026 09:00');
  await expect(part(page, 'outlook')).toBeHidden();
  await page.evaluate(() => (location.hash = 'notices'));
  await expect(bar).toContainText('This screen always shows the latest');
  await expect(bar.getByLabel('Time of day')).toBeHidden();
  await bar.getByRole('button', { name: 'Back to live' }).click();
  await expect(bar).toBeHidden();
  await page.evaluate(() => (location.hash = 'home'));
  await expect(page.locator('.tiles').first()).toBeVisible();
  await expect(page.locator('.key-card')).toContainText('17:15', { timeout: 10_000 });
});

test('looking back to a day opens its charts, and says when there is no report', async ({ page }) => {
  await page.goto('/');
  await expect(tile(page, 'SA')).toBeVisible();
  await page.getByRole('button', { name: 'Look back' }).click();
  const bar = page.locator('#past');
  await bar.getByLabel('Day', { exact: true }).selectOption('Mon 21/12');
  await expect(page.locator('.key-card')).toContainText('21/12/2026 17:05');
  await bar.getByRole('button', { name: 'Next price spike' }).click();
  await expect(bar).toContainText('No region went over $300/MWh after this');
  await page.evaluate(() => (location.hash = 'prices/VIC1'));
  await expect(page.locator('.updated')).toHaveText('Actual prices to 22/12/2026 00:00');
  await expect(page.locator('.line')).toHaveCount(1);
  await expect(page.locator('.now')).toBeAttached();
  await bar.getByLabel('Day', { exact: true }).selectOption('Sun 20/12');
  await expect(bar).toContainText('AEMO has no report for 17:25. Try another time.');
  await expect(bar).toContainText('Mon 21/12, 17:05');
});

test('output against target shows each fuel, and the biggest misses', async ({ page }) => {
  await page.goto('/#supply/NEM');
  await page.locator('main').getByRole('link', { name: 'Output against target' }).click();
  await expect(page.locator('h1')).toHaveText('Output against target');
  await expect(page.locator('.updated')).toHaveText('Trading day from 21/12/2026 04:00 to 22/12/2026 04:00');
  await expect(page.locator('.line')).toHaveCount(3);
  await page.getByRole('button', { name: 'Battery' }).click();
  await expect(page.locator('.line')).toHaveCount(4);
  await expect(page.locator('.extra tr', { hasText: 'Large solar' })).toHaveText(/23 MW\s*50 MW 04:05\s*10 MW 12:00/);
  const cards = page.locator('.misses .card');
  await expect(cards.first()).toHaveText(/Bayswater Power Station\s*BW01 · NSW · 04:05\s*Target 600 MW, ended 480 MW\s*120 MW under/);
  await expect(cards.last()).toHaveText(/Target charging at 20 MW, ended charging at 50 MW\s*30 MW under/);
  await page.getByLabel('Trading day').selectOption('20/12/2026');
  await expect(page.locator('.updated')).toContainText('from 20/12/2026 04:00');
  await page.locator('#tabs').getByRole('button', { name: 'SA' }).click();
  await expect(cards).toHaveCount(1);
  await expect(page.locator('.updated')).toContainText('from 20/12/2026 04:00');
});

test('pointing at a stacked chart picks out that band in the tooltip', async ({ page }) => {
  await page.goto('/#bids/NSW1');
  const plot = page.locator('.plot svg').first();
  await expect(plot.locator('.layer')).toHaveCount(6);
  const box = await plot.boundingBox();
  const pointed = page.locator('.tip-row.pointed');
  const at = (y) => plot.dispatchEvent('pointermove', { pointerType: 'mouse', clientX: box.x + box.width / 2, clientY: y });

  await at(box.y + box.height - 42);
  await expect(pointed).toHaveCount(1);
  await expect(pointed).toContainText('Below $0');
  await expect(page.locator('.tip').first()).toContainText(/Demand5,500 MW.*NSW output6,100 MW/);
  await expect(plot.locator('.layer.faded')).toHaveCount(5);

  // Above the stack there is no band to name
  await at(box.y + 1);
  await expect(pointed).toHaveCount(0);
  await expect(plot.locator('.layer.faded')).toHaveCount(0);
});

test('generator bids show what was on offer at each price', async ({ page }) => {
  await page.goto('/#prices/SA1');
  await page.locator('main').getByRole('link', { name: 'Generator bids' }).click();
  await expect(page.locator('h1')).toHaveText('Generator bids');
  await expect(page.locator('.chart-title').first()).toHaveText('SA generation on offer, by bid price');
  await expect(page.locator('.layer')).toHaveCount(6);
  await expect(page.locator('.chart.prices .line')).toHaveCount(1);
  await expect(page.locator('.extra tr', { hasText: '$300 to $5,000' })).toHaveText(/300 MW\s*300 MW/);
  await expect(page.locator('.extra')).toContainText("12:25 had the day's highest price: $900.00 in SA");
  await expect(page.locator('.chart').first().locator('.over')).toHaveCount(2);
  await expect(page.locator('.legend').first()).toContainText('SA output');
  await page.getByRole('button', { name: 'Over $5,000' }).click();
  await expect(page.locator('.over')).toHaveCount(0);
  await expect(page.locator('.layer')).toHaveCount(5);
  await page.locator('#tabs').getByRole('button', { name: 'NEM' }).click();
  await expect(page.locator('.chart.prices .line')).toHaveCount(5);
  await expect(page.locator('.extra tr', { hasText: 'Total' })).toContainText('35,000 MW');
});

test('tapping an interconnector on the map opens it', async ({ page }) => {
  await page.goto('/');
  await page.locator('.link', { hasText: 'NSW1-QLD1' }).click();
  await expect(page.locator('h1')).toHaveText('NSW – QLD flow');
  await expect(page.locator('.said')).toContainText('442 MW from QLD to NSW');
});

test('icons stay small, whatever they are called', async ({ page }) => {
  for (const view of ['home', 'demand', 'supply']) {
    await page.goto(`/#${view}`);
    await expect(page.locator(view === 'home' ? '.tiles' : '.plot').first()).toBeVisible();
    const heights = await page.locator('.icon:visible').evaluateAll((icons) => icons.map((icon) => icon.getBoundingClientRect().height));
    expect(Math.max(...heights)).toBeLessThan(40);
  }
});

test('no sideways scrolling on any view', async ({ page }) => {
  for (const view of ['home', 'demand', 'supply', 'prices', 'prices/NEM', 'prices/NEM/cumulative', 'prices/NEM/average', 'notices', 'reserve', 'summary', 'accuracy', 'links', 'links/V-SA', 'constraints', 'constraints/N%3ENIL_969', 'grid', 'forecasts', 'forecasts/NSW1/demand', 'errors', 'bids', 'stations', 'stations/NEM/Bayswater%20Power%20Station']) {
    await page.goto(`/#${view}`);
    await expect(page.locator({ home: '.tiles', prices: '.tiles', notices: '.notices .card', links: '.flows .card', constraints: '.limits .card', 'constraints/N%3ENIL_969': '.network', grid: '.grid-table td', stations: '.stations .card' }[view] ?? '.plot').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});
