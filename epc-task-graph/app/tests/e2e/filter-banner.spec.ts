import { openEditor } from "./openEditor";
import { test, expect } from "@playwright/test";

// 「filter したものだけを分かりやすく」: 絞り込み状態バナー（何で絞っているか・件数・ワンクリック解除）。
test("フィルタバナー: 絞り込むと内容と件数が明示され、ワンクリックで解除できる", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  // 未フィルタ時はバナーなし。
  await expect(page.getByTestId("filter-banner")).toHaveCount(0);

  // 工種E + ISOLATE で絞る。
  await page.evaluate(() => {
    const s = (window as any).__APP.getState();
    s.setDisplayMode("ISOLATE");
    s.setFilter({ disciplines: ["E"] });
  });

  // バナーが「絞り込み中 / 工種: 設計 / N件 / すべて表示」を表示（工種はコードでなく名称）。
  const banner = page.getByTestId("filter-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("絞り込み中");
  await expect(banner).toContainText("工種: 設計");
  await expect(page.getByTestId("filter-count")).toHaveText(/\d+件/);

  // 「すべて表示 ✕」でフィルタ解除 → バナー消える。
  await page.getByTestId("filter-clear").click();
  await expect(page.getByTestId("filter-banner")).toHaveCount(0);
  const cleared = await page.evaluate(
    () => (window as any).__APP.getState().viewSpec.filter,
  );
  expect(Object.keys(cleared).length).toBe(0);
});

// 大規模案件の絞り込み: 期間（ルックアヘッド）・工程の状況・担当の複数選択がバナーに言語化される。
test("フィルタバナー: ルックアヘッド・期限超過・担当複数を AND で表示する", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  const names = await page.evaluate(() => {
    const s = (window as any).__APP.getState();
    const list = [
      ...new Set(
        s.tasks.map((t: any) => t.assignee).filter((a: string) => !!a),
      ),
    ].slice(0, 2) as string[];
    s.setDisplayMode("ISOLATE");
    s.setFilter({ lookaheadDays: 14, overdueOnly: true, assignees: list });
    return list;
  });

  const banner = page.getByTestId("filter-banner");
  await expect(banner).toContainText("今後2週");
  await expect(banner).toContainText("期限超過");
  for (const n of names) await expect(banner).toContainText(n);
  await expect(page.getByTestId("filter-count")).toHaveText(/\d+件/);
});
