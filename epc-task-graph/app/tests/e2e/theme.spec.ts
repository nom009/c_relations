import { test, expect, type Page } from "@playwright/test";

// 画面の配色（ライト／ダーク／自動）。<html data-theme> と CSS トークン、記憶、OS 設定への追従を確認する。
// ビルド時の CSS 圧縮で #ffffff は #fff に短縮されるため、白はどちらの書き方でも受け付ける。

const toggle = (page: Page, value: "light" | "dark" | "system") =>
  page.getByTestId(`theme-${value}`);

const surface = (page: Page) =>
  page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--surface").trim(),
  );

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "プロジェクト概要", exact: true }),
  ).toBeVisible();
});

test("配色: 既定はライトで、ダークに切り替えると色トークンが変わり、再読み込み後も保たれる", async ({
  page,
}) => {
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(toggle(page, "light")).toHaveAttribute("aria-pressed", "true");
  await expect(toggle(page, "dark")).toHaveAttribute("aria-pressed", "false");
  await expect(toggle(page, "system")).toHaveAttribute("aria-pressed", "false");
  expect(await surface(page)).toMatch(/^#fff(fff)?$/i);

  await toggle(page, "dark").click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(toggle(page, "dark")).toHaveAttribute("aria-pressed", "true");
  await expect(toggle(page, "light")).toHaveAttribute("aria-pressed", "false");
  expect(await surface(page)).toBe("#161b26");
  expect(await page.evaluate(() => localStorage.getItem("epc-app-theme"))).toBe("dark");

  await page.reload();
  await expect(
    page.getByRole("heading", { name: "プロジェクト概要", exact: true }),
  ).toBeVisible();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(toggle(page, "dark")).toHaveAttribute("aria-pressed", "true");
  expect(await surface(page)).toBe("#161b26");

  await toggle(page, "light").click();
  await expect(html).toHaveAttribute("data-theme", "light");
  expect(await surface(page)).toMatch(/^#fff(fff)?$/i);
});

test("配色: 自動は OS の配色設定に従い、変わったらその場で切り替わる", async ({ page }) => {
  const html = page.locator("html");

  // ライト固定のあいだは OS がダークでも変わらない。
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveAttribute("data-theme", "light");

  await toggle(page, "system").click();
  await expect(toggle(page, "system")).toHaveAttribute("aria-pressed", "true");
  await expect(html).toHaveAttribute("data-theme", "dark");

  await page.emulateMedia({ colorScheme: "light" });
  await expect(html).toHaveAttribute("data-theme", "light");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveAttribute("data-theme", "dark");
});

test("配色: コマンドパレットから切り替えられる", async ({ page }) => {
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "light");

  await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
  await expect(page.getByTestId("search-input")).toBeVisible();
  await page.getByTestId("search-input").fill("配色をダーク");
  await expect(page.getByTestId("search-results").getByRole("option").first()).toHaveText(
    /配色をダークにする/,
  );
  await page.getByTestId("search-input").press("Enter");

  await expect(page.getByTestId("search-input")).toHaveCount(0);
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(toggle(page, "dark")).toHaveAttribute("aria-pressed", "true");
});
