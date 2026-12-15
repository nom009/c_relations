import { test, expect, type Page } from "@playwright/test";
import { openEditor } from "./openEditor";

// 支援技術向けの属性（ARIA）の確認。タスク一覧（treegrid）・依存関係グラフ・WBS ツリー・ガントチャートが、
// 画面の見た目と同じ情報（位置・階層・開閉・並べ替え・読み上げ名）を属性として持つこと。

async function openView(page: Page, name: string) {
  await page
    .getByRole("navigation", { name: "メインナビゲーション" })
    .getByRole("button", { name, exact: true })
    .click();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "プロジェクト概要", exact: true }),
  ).toBeVisible();
});

test.describe("タスク一覧（treegrid）", () => {
  test.beforeEach(async ({ page }) => {
    await openView(page, "タスク一覧");
    await expect(page.getByTestId("table-scroll")).toBeVisible();
    await expect(page.locator(".trow").first()).toBeVisible();
  });

  test("ARIA: 列数・行数・階層の位置を伝える", async ({ page }) => {
    const grid = page.getByRole("treegrid", { name: "タスク一覧" });
    await expect(grid).toBeVisible();
    await expect(grid).toHaveAttribute("aria-multiselectable", "true");

    // 見出しセルの数は aria-colcount と一致する。
    const colCount = Number(await grid.getAttribute("aria-colcount"));
    expect(colCount).toBeGreaterThan(0);
    await expect(grid.getByRole("columnheader")).toHaveCount(colCount);

    // aria-rowcount は見出し行を含む（画面の「行 N」より 1 多い）。
    const rows = Number(
      await page.getByTestId("table-count").locator("b").first().textContent(),
    );
    await expect(grid).toHaveAttribute("aria-rowcount", String(rows + 1));

    // 先頭は最上位の WBS 行（階層 1・見出しの次の行）。タスク行はそれより深く、開閉の属性は持たない。
    const first = grid.locator(".trow").first();
    await expect(first).toHaveAttribute("aria-level", "1");
    await expect(first).toHaveAttribute("aria-rowindex", "2");
    const taskRow = grid.locator(".trow:not(.trow-wbs)").first();
    expect(Number(await taskRow.getAttribute("aria-level"))).toBeGreaterThan(1);
    await expect(taskRow).not.toHaveAttribute("aria-expanded", /.*/);
  });

  test("ARIA: WBS 行の開閉ボタンが aria-expanded と名前で状態を伝える", async ({ page }) => {
    const grid = page.getByRole("treegrid", { name: "タスク一覧" });
    const wbsRow = grid.locator(".trow-wbs").first();
    const rowCount = async () => Number(await grid.getAttribute("aria-rowcount"));

    // 既定ではすべて展開されている。
    await expect(wbsRow).toHaveAttribute("aria-expanded", "true");
    const before = await rowCount();

    await wbsRow.getByRole("button", { name: /^WBS .+ を折り畳む$/ }).click();
    await expect(wbsRow).toHaveAttribute("aria-expanded", "false");
    await expect(wbsRow.getByRole("button", { name: /^WBS .+ を展開$/ })).toBeVisible();
    await expect.poll(rowCount).toBeLessThan(before);

    await wbsRow.getByRole("button", { name: /^WBS .+ を展開$/ }).click();
    await expect(wbsRow).toHaveAttribute("aria-expanded", "true");
    await expect(wbsRow.getByRole("button", { name: /^WBS .+ を折り畳む$/ })).toBeVisible();
    await expect.poll(rowCount).toBe(before);
  });

  test("ARIA: 見出しはキーボードで並べ替えられ、aria-sort が並び順を伝える", async ({ page }) => {
    const grid = page.getByRole("treegrid", { name: "タスク一覧" });
    const header = grid.getByRole("columnheader", { name: "タスク名", exact: true });
    const sorted = grid.locator('[role="columnheader"][aria-sort]');

    await expect(header).toHaveAttribute("tabindex", "0");
    await expect(sorted).toHaveCount(0);

    await header.focus();
    await expect(header).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(header).toHaveAttribute("aria-sort", "ascending");
    await expect(sorted).toHaveCount(1);

    await page.keyboard.press("Space");
    await expect(header).toHaveAttribute("aria-sort", "descending");

    // 降順の次は解除（WBS 順に戻る）。
    await page.keyboard.press("Enter");
    await expect(sorted).toHaveCount(0);
  });
});

test("ARIA: 依存関係グラフのカードと線が日本語の読み上げ名を持つ", async ({ page }) => {
  await openView(page, "依存関係");
  await expect(page.locator(".react-flow__node").first()).toBeVisible();

  const node = page.locator(".react-flow__node").first();
  await expect(node).toHaveAttribute("aria-roledescription", /^(タスクカード|集約カード)$/);
  await expect(node).toHaveAttribute("aria-label", /.+/);

  const edge = page.locator(".react-flow__edge").first();
  await expect(edge).toHaveAttribute("aria-roledescription", "依存関係の線");
  await expect(edge).toHaveAttribute("aria-label", /.+ から .+ への依存関係/);

  // React Flow 既定の英語（"node" / "edge"）が残っていない。
  await expect(page.locator('.react-flow__node[aria-roledescription="node"]')).toHaveCount(0);
  await expect(page.locator('.react-flow__edge[aria-roledescription="edge"]')).toHaveCount(0);
});

test("ARIA: WBS ツリーの開閉ボタンと下位グループ", async ({ page }) => {
  await openEditor(page);
  const tree = page.getByTestId("wbs-tree");
  await expect(tree).toBeVisible();

  const toggle = tree.locator("button.wbs-tree-tog").first();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAttribute("aria-label", /の下位を展開$/);
  await expect(toggle).not.toHaveAttribute("aria-controls", /.*/);
  await expect(tree.getByRole("group", { name: /の下位$/ })).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveAttribute("aria-label", /の下位を折り畳む$/);
  const group = tree.getByRole("group", { name: /の下位$/ });
  await expect(group).toBeVisible();
  // aria-controls が開いた下位グループを指す。
  const groupId = await group.getAttribute("id");
  expect(groupId).toBeTruthy();
  await expect(toggle).toHaveAttribute("aria-controls", groupId!);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(tree.getByRole("group", { name: /の下位$/ })).toHaveCount(0);
});

test.describe("ガントチャート", () => {
  test.beforeEach(async ({ page }) => {
    await openView(page, "ガントチャート");
    await expect(page.getByTestId("gantt-scroll")).toBeVisible();
    await expect(page.locator(".gantt-bar").first()).toBeVisible();
  });

  test("ARIA: バーは画像として、ツールチップと同じ内容を 1 行の読み上げ名で持つ", async ({ page }) => {
    // WBS サマリのバーも含め、すべてのバーが画像として名前を持つ。
    const anyBar = page.locator(".gantt-bar").first();
    await expect(anyBar).toHaveAttribute("role", "img");
    await expect(anyBar).toHaveAttribute("aria-label", /.+/);

    // タスクのバーはツールチップが複数行で、読み上げ名では改行を「、」に置き換える。
    const bar = page.locator(".gantt-bar:not(.summary)").first();
    await expect(bar).toHaveAttribute("role", "img");
    const title = await bar.getAttribute("title");
    const label = await bar.getAttribute("aria-label");
    expect(title).toContain("\n");
    expect(label).toBeTruthy();
    expect(label).not.toContain("\n");
    expect(label).toBe(title!.replace(/\n/g, "、"));
  });

  test("ARIA: マイルストーンも画像として読み上げ名を持つ", async ({ page }) => {
    const ms = page.locator(".gantt-ms").first();
    await expect(ms).toHaveAttribute("role", "img");
    await expect(ms).toHaveAttribute("aria-label", /.+/);
    expect(await ms.getAttribute("aria-label")).not.toContain("\n");
  });
});
