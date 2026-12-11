import { openEditor } from "./openEditor";
import { test, expect } from "@playwright/test";

// 元に戻せる操作は確認ダイアログなしで即実行し、トーストの「元に戻す」で復元できる。
test("削除: インスペクターの「タスクを削除」は確認なしで実行され、トーストの「元に戻す」で復元できる", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  const id: string = await page.evaluate(() => {
    const app = (window as any).__APP.getState();
    const t = app.addTask({ wbsCode: "94", name: "UNDO-TOAST-E2E" });
    app.setSelection({ taskId: t.id });
    return t.id;
  });
  const exists = () =>
    page.evaluate(
      (tid) =>
        (window as any).__APP.getState().tasks.some((t: any) => t.id === tid),
      id,
    );
  expect(await exists()).toBe(true);

  await page.locator(".redesigned-inspector .delete-task").click();
  await expect.poll(exists).toBe(false);
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  const toast = page.locator(".toasts .toast", { hasText: "タスクを削除しました" });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "元に戻す" }).click();
  await expect.poll(exists).toBe(true);
  await expect(toast).toHaveCount(0);
});

test("削除後に別の編集をしたら、トーストの「元に戻す」は消える（後の編集を戻さない）", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  const [delId, editId]: string[] = await page.evaluate(() => {
    const app = (window as any).__APP.getState();
    const a = app.addTask({ wbsCode: "95", name: "UNDO-RACE-DEL" });
    const b = app.addTask({ wbsCode: "95", name: "UNDO-RACE-EDIT" });
    app.setSelection({ taskId: a.id });
    return [a.id, b.id];
  });

  await page.locator(".redesigned-inspector .delete-task").click();
  const toast = page.locator(".toasts .toast", { hasText: "タスクを削除しました" });
  await expect(toast.getByTestId("toast-undo")).toBeVisible();

  await page.evaluate(
    (tid) => (window as any).__APP.getState().updateTask(tid, { name: "UNDO-RACE-EDITED" }),
    editId,
  );
  await expect(toast.getByTestId("toast-undo")).toHaveCount(0);
  const state = await page.evaluate(
    ([d, e]) => {
      const tasks = (window as any).__APP.getState().tasks as any[];
      return {
        deletedStillGone: !tasks.some((t) => t.id === d),
        editKept: tasks.find((t) => t.id === e)?.name,
      };
    },
    [delId, editId],
  );
  expect(state).toEqual({ deletedStillGone: true, editKept: "UNDO-RACE-EDITED" });
});
