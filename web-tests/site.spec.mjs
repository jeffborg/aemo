// The site in a real browser, against the fake proxy.
import { expect, test } from '@playwright/test';

import { NOW, dashboard, respond } from './fake-proxy.mjs';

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
});

const tile = (page, region) => page.locator('.region', { has: page.getByRole('heading', { name: region }) });

test('home shows dispatch, interconnectors and the outlook', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.key-card')).toContainText('22/12/2026 17:10');
  await expect(tile(page, 'SA')).toContainText('-$7.01');
  await expect(tile(page, 'SA')).toContainText('5,000MW');
  await expect(page.locator('.region')).toHaveCount(5);
  await expect(page.locator('.link.limit')).toHaveCount(1);
  await expect(page.locator('.link.limit')).toContainText('V-SA');
  await expect(page.locator('.tiles').first()).toContainText('$307.57');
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
    () => page.getByRole('link', { name: 'Demand' }).click(),
    () => button.click(),
  ];
  for (const close of leave) {
    await button.click();
    await expect(menu).toBeVisible();
    await close();
    await expect(menu).toBeHidden();
  }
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

test('supply lists fuels and battery charging', async ({ page }) => {
  await page.goto('/#supply');
  const row = (name) => page.locator('.extra tr', { hasText: name });
  await expect(row('Black coal')).toContainText('600 MW');
  await expect(row('Batteries charging')).toContainText('50 MW');
  await expect(row('Total')).toContainText('1,100 MW');
});

// The 17:15 interval is first asked for at 17:10:15. Going much further in one step
// would trip the request timeout, as the clock moves faster than the responses.
const untilDue = (page) => page.clock.runFor(3 * 60_000 + 15_000);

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
  await page.goto('/#prices');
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
  for (const view of ['demand', 'supply', 'prices']) {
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
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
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

test('no sideways scrolling on any view', async ({ page }) => {
  for (const view of ['home', 'demand', 'supply', 'prices']) {
    await page.goto(`/#${view}`);
    await expect(page.locator(view === 'home' ? '.tiles' : '.plot').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
});
