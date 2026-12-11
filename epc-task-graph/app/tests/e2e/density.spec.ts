import { openEditor } from "./openEditor";
import { test, expect, type Page } from "@playwright/test";

// 表示密度（標準=44px／コンパクト=28px）: 一覧の「列 ▾」メニューとガントのツールバーから切り替えられ、
// 一覧・ガントの行高に反映され、リロード後も（localStorage）残り、Undo 履歴には積まれないことを確認。

const COMFORTABLE = 44;
const COMPACT = 28;

function density(page: Page) {
  return page.evaluate(() => (window as any).__APP.getState().rowDensity);
}
function storedDensity(page: Page) {
  return page.evaluate(() => localStorage.getItem("epc-app-row-density"));
}
function pastLen(page: Page) {
  return page.evaluate(
    () => (window as any).__APP.temporal.getState().pastStates.length,
  );
}
async function heightOf(page: Page, selector: string) {
  const box = await page.locator(selector).first().boundingBox();
  return box ? Math.round(box.height) : null;
}

// 決まった2タスクだけにして全展開（タスク行を確実に描画させる）。
async function seed(page: Page) {
  await page.evaluate(() => {
    const app = (window as any).__APP.getState();
    app.deleteTasks(app.tasks.map((t: any) => t.id));
    const a = app.addTask(
      { wbsCode: "90", name: "DENSITY-A", durationDays: 5 },
      { edit: false },
    );
    const b = app.addTask(
      { wbsCode: "90", name: "DENSITY-B", durationDays: 4 },
      { edit: false },
    );
    app.addDependencyChecked(a.id, b.id);
    app.setSelection({ taskId: null });
    app.setExpandLevel(9);
  });
}

test("表示密度: 一覧の列メニューでコンパクトに→行高28px→リロード後も維持・Undo対象外", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);
  await seed(page);

  await page.getByTestId("viewtab-table").click();
  await expect(page.getByTestId("table-scroll")).toBeVisible();
  const taskRow = ".trow:not(.trow-wbs)";
  await expect(page.locator(taskRow).first()).toBeVisible();

  // 既定は標準（44px）。
  expect(await density(page)).toBe("comfortable");
  await expect.poll(() => heightOf(page, taskRow)).toBe(COMFORTABLE);

  // 「列 ▾」→「表示密度」→「コンパクト」。
  const past = await pastLen(page);
  await page.locator(".colmenu > .btn").click();
  await expect(page.getByTestId("density-comfortable")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByTestId("density-compact").click();
  await expect(page.getByTestId("density-compact")).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await expect.poll(() => heightOf(page, taskRow)).toBe(COMPACT);
  expect(await density(page)).toBe("compact");
  expect(await storedDensity(page)).toBe("compact");
  // 表示設定なので Undo 履歴には積まれない。
  expect(await pastLen(page)).toBe(past);

  // 自動保存の完了を待ってからリロード（タスク行が復元される前提）。密度は localStorage から復元される。
  await expect(page.getByTestId("savebadge")).toHaveText(/保存済み/);
  await page.reload();
  await page.waitForFunction(() => !!(window as any).__APP);
  await expect.poll(() => density(page)).toBe("compact");
  await openEditor(page);
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).__APP.getState().tasks.length),
    )
    .toBeGreaterThan(0);
  await page.evaluate(() => (window as any).__APP.getState().setExpandLevel(9));
  await page.getByTestId("viewtab-table").click();
  await expect(page.locator(taskRow).first()).toBeVisible();
  await expect.poll(() => heightOf(page, taskRow)).toBe(COMPACT);

  // 「標準」に戻すと 44px に戻る。
  await page.locator(".colmenu > .btn").click();
  await page.getByTestId("density-comfortable").click();
  await expect.poll(() => heightOf(page, taskRow)).toBe(COMFORTABLE);
  expect(await storedDensity(page)).toBe("comfortable");
});

test("表示密度: ガントのツールバーからも切り替わり、一覧と状態を共有する", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);
  await seed(page);

  await page.getByTestId("viewtab-gantt").click();
  await expect(page.getByTestId("gantt-scroll")).toBeVisible();
  const track = ".gantt-track";
  await expect(page.locator(track).first()).toBeVisible();
  await expect.poll(() => heightOf(page, track)).toBe(COMFORTABLE);

  await page.getByTestId("gantt-density-compact").click();
  await expect(page.getByTestId("gantt-density-compact")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect.poll(() => heightOf(page, track)).toBe(COMPACT);
  expect(await density(page)).toBe("compact");

  // 依存線（矢印）も圧縮後の行高に追従して描画され続ける。
  await expect(page.locator(".gantt-dep-line").first()).toBeAttached();

  // 一覧側も同じ状態（28px）になっている。
  await page.getByTestId("viewtab-table").click();
  await expect(page.locator(".trow:not(.trow-wbs)").first()).toBeVisible();
  await expect
    .poll(() => heightOf(page, ".trow:not(.trow-wbs)"))
    .toBe(COMPACT);
});
