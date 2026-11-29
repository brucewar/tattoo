import { defineConfig } from '@playwright/test';

const base = process.env.TATTOO_PAGES_BASE ?? '/';
const deployedUrl = process.env.TATTOO_DEMO_URL;
const baseURL = deployedUrl ?? `http://127.0.0.1:4173${base}`;
export default defineConfig({
  testDir: './tests/demo',
  workers: 1,
  use: {
    baseURL,
    browserName: 'chromium',
    viewport: { width: 1440, height: 1000 },
    launchOptions: process.env.TATTOO_E2E_BROWSER_EXECUTABLE
      ? { executablePath: process.env.TATTOO_E2E_BROWSER_EXECUTABLE }
      : undefined,
  },
  webServer: deployedUrl
    ? undefined
    : {
        command: 'npm run preview:demo',
        url: baseURL,
        reuseExistingServer: false,
      },
});
