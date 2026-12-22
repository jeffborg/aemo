// The site in a real browser, against the fake proxy.
import { expect, test } from '@playwright/test';

import { NOW, dashboard, respond } from './fake-proxy.mjs';

const PROXY = /\/(Reports|dashboard)\//;
const DASHBOARD = 'https://dashboards.public.aemo.com.au/**';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'x-api-key' };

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
  await expect(tile(page, 'NSW')).toContainText('$1,234.50');
  await expect(page.locator('.key-card')).toContainText('17:15');
});

test('live prices show on the region tabs and extend the price chart', async ({ page }) => {
  await page.goto('/#prices');
  await expect(page.locator('#tabs button', { hasText: 'SA' })).toContainText('-$7.01');
  summary = dashboard(1035);
  await untilDue(page);
  await expect(page.locator('.updated')).toHaveText('Actual prices to 22/12/2026 17:15');
});

test('falls back to NEMWeb when the dashboard refuses', async ({ page }) => {
  await page.route(DASHBOARD, (route) => route.fulfill({ status: 401, headers: CORS }));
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

test('no sideways scrolling on any view', async ({ page }) => {
  for (const view of ['home', 'demand', 'supply', 'prices']) {
    await page.goto(`/#${view}`);
    await expect(page.locator(view === 'home' ? '.tiles' : '.plot').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
});
