import { defineConfig, devices } from "@playwright/test";

// 利用者マニュアル（docs/manual）の画面キャプチャを撮り直す。
// GitHub Actions の「Manual screenshots」ワークフローから手動実行し、成果物の画像を docs/manual/images へ置く。
// 通常の E2E（tests/e2e）とは別ディレクトリなので CI のテストには含まれない。
export default defineConfig({
  testDir: "./tests/manual",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:4173",
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    colorScheme: "light",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
      },
    },
  ],
  webServer: {
    command: "VITE_E2E=true npm run build && npm run preview -- --port 4173",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
