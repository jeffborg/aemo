import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'web-tests',
  testMatch: '*.spec.mjs',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: 'http://127.0.0.1:18795', trace: 'retain-on-failure' },
  webServer: {
    command: 'python3 -m http.server 18795 --bind 127.0.0.1 -d web',
    url: 'http://127.0.0.1:18795',
  },
  projects: [
    { name: 'phone', use: devices['Pixel 7'] },
    { name: 'iphone', use: devices['iPhone 15'] },
    { name: 'desktop', use: devices['Desktop Chrome'] },
  ],
});
