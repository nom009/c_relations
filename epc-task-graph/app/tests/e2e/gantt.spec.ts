import { openEditor } from "./openEditor";
import { test, expect, type Page } from "@playwright/test";

// 設計書 §12.4 / §9.3 Phase 3（PR-G）: ガントが View Shell の第3タブに乗り、
// 行=deriveTableRows・バー=CPM es/ef・WBSサマリ=esMin/efMax・CP強調が効くことを実駆動で確認。

function tasksLen(page: Page) {
  return page.evaluate(() => (window as any).__APP.getState().tasks.length);
}

test("ガント: Yショートカット→軸/バー描画→クリティカルパスだけで全バー critical", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  // 4,000デモ生成
  await page.evaluate(() => (window as any).__APP.getState().generateDemo());
  await expect.poll(async () => await tasksLen(page)).toBe(4000);
  await page.evaluate(() => (window as any).__APP.getState().setExpandLevel(9));

  // Y ショートカットでガントへ
  await page.locator("body").click();
  await page.keyboard.press("y");
  await expect
    .poll(async () =>
      page.evaluate(() => (window as any).__APP.getState().activeView),
    )
    .toBe("gantt");
  await expect(page.getByTestId("gantt-scroll")).toBeVisible();

  // 日付軸（2段の時間目盛り。上段は「2026年」「2026年4月」など年を含む）が出る
  await expect(page.locator(".gantt-tick").first()).toBeVisible();
  await expect(page.locator(".gantt-tick > span").first()).toHaveText(
    /\d{4}年/,
  );

  // タスクバー（CPM es/ef 由来）が描画される
  await expect
    .poll(async () => await page.locator(".gantt-bar").count())
    .toBeGreaterThan(1);

  // クリティカルパスだけ → 表示中のバーはすべて critical（背骨だけ残る）
  await page.evaluate(() =>
    (window as any).__APP.getState().quickCriticalOnly(),
  );
  await expect
    .poll(async () => {
      const total = await page.locator(".gantt-bar").count();
      const crit = await page.locator(".gantt-bar.crit").count();
      return total > 0 && total === crit;
    })
    .toBe(true);
});

// クリティカルの赤強調（バー・凡例）は「クリティカルパス」トグルに従う。OFF では工種色のまま。
test("ガント: クリティカル強調は CP トグルに従う（OFFで通常色・ONで赤）", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  // A→B の鎖（どちらもクリティカル）だけにしてガントへ。
  const aId: string = await page.evaluate(() => {
    const app = (window as any).__APP.getState();
    app.deleteTasks(app.tasks.map((t: any) => t.id));
    const a = app.addTask(
      { wbsCode: "90", name: "CPT-A", durationDays: 5 },
      { edit: false },
    );
    const b = app.addTask(
      { wbsCode: "90", name: "CPT-B", durationDays: 4 },
      { edit: false },
    );
    app.addDependencyChecked(a.id, b.id);
    app.setSelection({ taskId: null });
    app.setExpandLevel(9);
    app.setActiveView("gantt");
    return a.id;
  });
  await expect(page.getByTestId("gantt-scroll")).toBeVisible();

  const crit = /(^|\s)crit(\s|$)/;
  const bar = page.locator(`.gantt-track[data-id="${aId}"] .gantt-bar`).first();
  await expect(bar).toBeVisible();

  // 初期（OFF）: 赤の強調なし。凡例にも「クリティカル」は出ない。
  await expect(bar).not.toHaveClass(crit);
  await expect(page.locator(".gantt-bar.crit")).toHaveCount(0);
  await expect(page.locator(".gantt-dep-line.crit")).toHaveCount(0);
  await expect(page.locator(".gantt-legend .sw.crit")).toHaveCount(0);

  // ON: クリティカルなバー・依存線・凡例が赤強調になる。
  await page.getByTestId("cp-toggle").click();
  await expect(bar).toHaveClass(crit);
  await expect(page.locator(".gantt-dep-line.crit").first()).toBeAttached();
  await expect(page.locator(".gantt-legend .sw.crit")).toHaveCount(1);

  // 再度 OFF で戻る。
  await page.getByTestId("cp-toggle").click();
  await expect(bar).not.toHaveClass(crit);
});
