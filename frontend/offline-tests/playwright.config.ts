import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:18181";

export default defineConfig({
  testDir: ".",
  outputDir: "../test-results/offline",
  workers: 1,
  webServer: {
    command:
      "vite build --mode android --config offline-tests/vite.config.ts && vite preview --config offline-tests/vite.config.ts",
    cwd: "..",
    url: baseURL,
  },
  use: {
    baseURL,
    viewport: { width: 390, height: 844 },
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    },
  },
});
