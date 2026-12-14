import { openEditor } from "./openEditor";
import { test, expect, type Page } from "@playwright/test";

// 表示範囲（この工程だけ表示）: グラフを 1 つの WBS 配下に絞り、パンくずで全体へ戻る（非永続・グラフ専用）。

async function openDemo(page: Page) {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);
  await page.evaluate(() => (window as any).__APP.getState().generateDemo());
  await expect
    .poll(async () => page.evaluate(() => (window as any).__APP.getState().tasks.length))
    .toBe(4000);
}

const collapsed = (page: Page) =>
  page.evaluate(() => [...(window as any).__APP.getState().viewSpec.collapsedWbs].sort());
const scopeWbs = (page: Page) =>
  page.evaluate(() => (window as any).__APP.getState().viewSpec.scopeWbs ?? null);

test("この工程だけ表示: 見出しのボタンで入り、パンくずの「全体」で入る前の折り畳みへ戻る", async ({ page }) => {
  await openDemo(page);
  await page.evaluate(() => {
    const s = (window as any).__APP.getState();
    s.setGraphLayout("auto");
    s.setExpandLevel(2);
  });
  const before = await collapsed(page);
  await expect(page.getByTestId("scopebar")).toHaveCount(0);

  // 第2階層まで開くと第1階層ごとに見出しが付く。画面外でも押せるよう click イベントを直接送る。
  const head = page.locator('[data-testid="wbs-group-head"][data-key="2"]');
  await expect(head).toHaveCount(1);
  await head.getByTestId("wbs-group-scope").dispatchEvent("click");

  const bar = page.getByTestId("scopebar");
  await expect(bar).toBeVisible();
  await expect(bar.locator(".scope-current")).toHaveText("2");
  expect(await scopeWbs(page)).toBe("2");
  // 描かれるまとめカードは「2.」配下だけ（ほかの工程は消え、外とのつながりは ext カードになる）
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const ps = [...document.querySelectorAll(".agg-card:not(.continuation) .agg-prefix")].map(
            (e) => e.textContent || "",
          );
          return ps.length > 0 && ps.every((p) => p.startsWith("2."));
        }),
      { timeout: 8000 },
    )
    .toBe(true);

  await page.getByTestId("scope-crumb-root").click();
  await expect(bar).toHaveCount(0);
  expect(await scopeWbs(page)).toBeNull();
  expect(await collapsed(page)).toEqual(before);
});

test("この工程だけ表示: まとめカードを選んで S キーで入り、「全体に戻る」で戻る", async ({ page }) => {
  await openDemo(page);
  await page.evaluate(() => (window as any).__APP.getState().setExpandLevel(1));
  const before = await collapsed(page);

  // 選択はグラフの再描画で外れることがあるため、入れるまで選び直して S を押す。
  await expect
    .poll(async () => {
      await page.evaluate(() => (window as any).__APP.getState().setSelection({ aggId: "wbs::3" }));
      await page.keyboard.press("s");
      return scopeWbs(page);
    })
    .toBe("3");
  const bar = page.getByTestId("scopebar");
  await expect(bar).toBeVisible();
  await expect(bar.locator(".scope-current")).toHaveText("3");
  // 範囲の 1 つ下（3.x）がまとまり、範囲自体は 1 枚に潰れない
  const inside = await collapsed(page);
  expect(inside).not.toContain("3");
  expect(inside).toContain("3.1");

  await page.getByTestId("scope-clear").click();
  await expect(bar).toHaveCount(0);
  expect(await collapsed(page)).toEqual(before);
});
