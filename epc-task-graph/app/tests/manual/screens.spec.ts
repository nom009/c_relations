import { test, expect, type Locator, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

// 利用者マニュアル（docs/manual）用の画面キャプチャ。
// 実行: npx playwright test -c playwright.manual.config.ts
// 出力先: MANUAL_SHOT_DIR（未指定ならリポジトリの docs/manual/images）
// 新しいブラウザーコンテキストはサンプルプロジェクト（千葉プラント 増設プロジェクト）で起動する。

const OUT =
  process.env.MANUAL_SHOT_DIR ??
  path.resolve(process.cwd(), "../../docs/manual/images");

test.beforeAll(() => {
  fs.mkdirSync(OUT, { recursive: true });
});

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}

async function shot(page: Page, name: string) {
  await settle(page);
  await page.screenshot({
    path: path.join(OUT, `${name}.png`),
    animations: "disabled",
    caret: "hide",
  });
}

async function shotOf(target: Locator, name: string) {
  await settle(target.page());
  await target.screenshot({
    path: path.join(OUT, `${name}.png`),
    animations: "disabled",
    caret: "hide",
  });
}

// ポップアップ（メニュー等）を、押したボタンを含む画面上部ごと切り出す。
async function shotTopAround(page: Page, target: Locator, name: string) {
  await settle(page);
  const box = await target.boundingBox();
  const vp = page.viewportSize();
  if (!box || !vp) throw new Error(`no bounding box for ${name}`);
  const x = Math.max(0, box.x - 320);
  const right = Math.min(vp.width, box.x + box.width + 40);
  const bottom = Math.min(vp.height, box.y + box.height + 40);
  await page.screenshot({
    path: path.join(OUT, `${name}.png`),
    animations: "disabled",
    caret: "hide",
    clip: { x, y: 0, width: right - x, height: bottom },
  });
}

async function openApp(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => !!(window as any).__APP);
  await expect(
    page.getByRole("heading", { name: "プロジェクト概要" }).first(),
  ).toBeVisible();
  // 操作ごとのトースト通知は画像に写さない。
  await page.addStyleTag({ content: ".toasts{display:none!important}" });
}

async function goView(
  page: Page,
  label: "依存関係" | "ガントチャート" | "タスク一覧",
) {
  await page
    .getByRole("navigation", { name: "メインナビゲーション" })
    .getByRole("button", { name: label, exact: true })
    .click();
}

function taskId(page: Page, name: string): Promise<string> {
  return page.evaluate(
    (n) =>
      (window as any).__APP.getState().tasks.find((t: any) => t.name === n)
        ?.id as string,
    name,
  );
}

// 縮小時（zoom < 0.4）のノードは名前を描かない簡略表示になるため、テキストではなく ID で探す。
async function node(page: Page, name: string) {
  const id = await taskId(page, name);
  if (!id) throw new Error(`task not found: ${name}`);
  return page.locator(`.react-flow__node[data-id="${id}"]`);
}

async function expectGraphNodes(page: Page) {
  await expect(
    page.locator(".react-flow__node .task-node, .react-flow__node .lod-node").first(),
  ).toBeVisible();
}

// 現在のグラフ倍率（React Flow のビューポート transform の拡大率）。
async function currentZoom(page: Page): Promise<number> {
  return page
    .locator(".react-flow__viewport")
    .evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
}

// 全体表示のあと、指定位置を中心にマウスホイールで目標倍率まで拡大する
// （0.4 未満は簡略表示になるため。全体表示の倍率は画面幅やパネル開閉で変わるので、実測から差分を求める）。
async function fitAndZoomAt(page: Page, at: Locator | "left", zoom = 0.6) {
  await page.evaluate(() => (window as any).__APP.getState().fit(0));
  await page.waitForTimeout(700);
  const pane = await page.locator(".react-flow").boundingBox();
  if (!pane) throw new Error("no react-flow pane");
  let x = pane.x + pane.width * 0.2;
  let y = pane.y + pane.height * 0.45;
  if (at !== "left") {
    const b = await at.boundingBox();
    if (b) {
      x = b.x + b.width / 2;
      y = b.y + b.height / 2;
    }
  }
  // React Flow のホイール拡大は 1 イベントで 2^(-deltaY*0.002) 倍。
  const deltaY = -Math.log2(zoom / (await currentZoom(page))) / 0.002;
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, deltaY);
  await page.waitForTimeout(600);
  await page.mouse.move(pane.x + 5, pane.y + pane.height - 5);
  await expect.poll(() => currentZoom(page)).toBeGreaterThan(0.45);
}

async function showGraph(page: Page) {
  await goView(page, "依存関係");
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
}

test("概要・メニュー・検索", async ({ page }) => {
  await openApp(page);
  await shot(page, "overview");

  await page.getByTestId("actions-menu").click();
  const actions = page.locator(".menu-pop").first();
  await expect(actions).toBeVisible();
  await shotTopAround(page, actions, "menu-actions");
  await page.getByTestId("actions-menu").click();
  await expect(actions).toBeHidden();

  await page.getByTestId("data-menu").click();
  const data = page.locator(".menu-pop").first();
  await expect(data).toBeVisible();
  await shotTopAround(page, data, "menu-data");
  await page.keyboard.press("Escape");
  await expect(data).toBeHidden();

  await page.getByRole("button", { name: "タスクを検索・操作" }).first().click();
  await expect(page.getByTestId("search-input")).toBeVisible();
  // 入力が空のときは「操作」一覧とタスク候補が並ぶ（検索・操作パレット）。
  await expect(page.getByTestId("search-results")).toBeVisible();
  await shot(page, "search");
});

test("依存関係グラフ", async ({ page }) => {
  await openApp(page);
  await showGraph(page);
  // サンプルはタスクをすべて展開した状態で開くため、表示階層で第2階層ごとにまとめる（カードに名称と上位名称（「設計 ›」など）が出る）。
  await page.getByLabel("工程の表示階層").selectOption("lv2");
  await expect(page.locator(".agg-card").first()).toBeVisible();
  await page.evaluate(() => (window as any).__APP.getState().fit(0));
  await page.waitForTimeout(700);
  await shot(page, "graph-aggregate");

  await page.evaluate(() => (window as any).__APP.getState().setExpandLevel(9));
  await expectGraphNodes(page);
  await fitAndZoomAt(page, "left");
  await shot(page, "graph");

  // 絞り込みパネル（工種＝設計で絞った状態）
  await page.evaluate(() =>
    (window as any).__APP.getState().setFilter({ disciplines: ["E"] }),
  );
  await page.getByRole("button", { name: "絞り込み", exact: true }).click();
  await expect(page.locator(".filter-drawer")).toBeVisible();
  await page.locator(".filter-drawer").evaluate((el) => el.scrollTo(0, 0));
  await fitAndZoomAt(page, "left");
  await shot(page, "filter-panel");

  // 保存した表示
  await page.getByTestId("saveview-name").fill("設計の工程");
  await page.getByTestId("saveview-btn").click();
  await expect(page.getByTestId("saveview-list")).toBeVisible();
  await page.getByTestId("saveview-list").scrollIntoViewIfNeeded();
  await shotOf(page.locator(".filter-drawer"), "saved-views");
  await page.evaluate(() => (window as any).__APP.getState().clearFilter());
  await page.getByRole("button", { name: "絞り込みを閉じる" }).click();

  // フォーカス（選択タスクの前後）
  const focusId = await taskId(page, "配置・配管設計");
  await page.evaluate((id) => {
    const s = (window as any).__APP.getState();
    s.setSelection({ taskId: id });
    s.toggleFocus(id);
  }, focusId);
  await page.getByRole("button", { name: "詳細を閉じる" }).click();
  await fitAndZoomAt(page, await node(page, "配置・配管設計"), 0.65);
  await shot(page, "graph-focus");
  await page.evaluate(() => (window as any).__APP.getState().clearFocus());

  // つなぐモード
  await page.getByTestId("connect-toggle").click();
  await expect(page.getByTestId("connect-hint")).toBeVisible();
  const order = await node(page, "機器発注");
  await fitAndZoomAt(page, order, 0.9);
  await order.click();
  await expect(page.getByTestId("connect-hint")).toContainText("機器発注");
  // クリックで詳細パネルが開き描画域が狭まるため、起点タスクを中央へ寄せ直す。
  await page.evaluate(() => (window as any).__APP.getState().runners.centerSelected?.());
  await page.waitForTimeout(700);
  await shot(page, "graph-connect");
  await page.getByTestId("connect-toggle").click();
});

test("クリティカルパス", async ({ page }) => {
  await openApp(page);
  // クイックアクセスはメインナビゲーション（nav）の外にある。
  await page.locator("button.nav-item", { hasText: "クリティカルパス" }).click();
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  await page.evaluate(() => (window as any).__APP.getState().setExpandLevel(9));
  await expect(
    page.locator(".task-node.critical, .lod-node.critical").first(),
  ).toBeVisible();
  await fitAndZoomAt(page, "left", 0.65);
  await shot(page, "graph-critical");
});

test("タスクの追加と詳細パネル", async ({ page }) => {
  await openApp(page);
  await showGraph(page);
  await page.evaluate(() => (window as any).__APP.getState().setExpandLevel(9));

  await page.getByRole("button", { name: "タスクを追加", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "タスクを追加" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("タスク名").fill("配管サポートの製作");
  await shotOf(dialog, "task-dialog");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog).toBeHidden();

  const id = await taskId(page, "主要機器の仕様確定");
  await page.evaluate(
    (tid) => (window as any).__APP.getState().setSelection({ taskId: tid }),
    id,
  );
  const inspector = page.locator(".inspector");
  await expect(inspector).toBeVisible();
  // 詳細パネルで狭くなった画面に全体を収めると簡略表示になるため、選択タスクを中心に読める倍率で表示する。
  await page.evaluate(() => (window as any).__APP.getState().runners.centerSelected?.());
  await page.waitForTimeout(700);
  await shot(page, "inspector");

  await inspector.getByRole("tab", { name: /^依存関係/ }).click();
  await shotOf(inspector, "inspector-relations");
  await inspector.getByRole("tab", { name: "日程", exact: true }).click();
  await shotOf(inspector, "inspector-schedule");
});

test("ガントチャート", async ({ page }) => {
  await openApp(page);
  await goView(page, "ガントチャート");
  await expect(page.getByTestId("gantt-scroll")).toBeVisible();
  await page.evaluate(() => (window as any).__APP.getState().setExpandLevel(9));
  await expect
    .poll(async () => await page.locator(".gantt-bar").count())
    .toBeGreaterThan(10);
  // クリティカルの赤強調は「クリティカルパス」ボタンが ON のときだけ出る（マニュアルでは赤を見せる）。
  await page.getByTestId("cp-toggle").click();
  await shot(page, "gantt");
});

test("タスク一覧", async ({ page }) => {
  await openApp(page);
  await goView(page, "タスク一覧");
  await expect(page.getByTestId("table-scroll")).toBeVisible();
  await page.evaluate(() => (window as any).__APP.getState().setExpandLevel(9));
  await expect(page.locator(".trow:not(.trow-wbs)").first()).toBeVisible();
  await shot(page, "table");

  await page.getByTitle("表示する列を選択").click();
  const colmenu = page.locator(".colmenu-pop");
  await expect(colmenu).toBeVisible();
  await shotTopAround(page, colmenu, "table-columns");
  await page.getByTitle("表示する列を選択").click();
  await expect(colmenu).toBeHidden();

  // 一括編集（調達のタスクを複数選択）
  const ids = await page.evaluate(() =>
    (window as any).__APP
      .getState()
      .tasks.filter((t: any) => t.wbsCode.startsWith("2."))
      .map((t: any) => t.id as string),
  );
  await page.evaluate(
    (sel) => (window as any).__APP.getState().setSelectedIds(sel, sel[0]),
    ids,
  );
  await expect(page.getByTestId("bulkbar")).toBeVisible();
  await shot(page, "table-bulk");
});

test("プロジェクト設定・WBS名称・新規プロジェクト", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "ワークスペース設定" }).click();
  const settings = page.getByRole("dialog", { name: "プロジェクト設定" });
  await expect(settings).toBeVisible();
  await shotOf(settings, "settings");
  await shotOf(settings.locator(".storage-note"), "settings-storage");

  await page.getByTestId("settings-wbs-names").click();
  const wbs = page.getByRole("dialog", { name: "WBSの名称" });
  await expect(wbs).toBeVisible();
  await shotOf(wbs, "wbs-names");
  await wbs.getByRole("button", { name: "キャンセル" }).click();
  await expect(wbs).toBeHidden();
  await settings.getByRole("button", { name: "キャンセル" }).click();
  await expect(settings).toBeHidden();

  await page.getByTestId("actions-menu").click();
  await page.getByRole("button", { name: "新規プロジェクト" }).click();
  const create = page.getByRole("dialog", { name: "プロジェクトを作成" });
  await expect(create).toBeVisible();
  await shotOf(create, "new-project");
});

test("ヘルプ", async ({ page }) => {
  await openApp(page);
  await showGraph(page);
  await page.getByTestId("help-btn").click();
  const help = page.getByTestId("help-pop");
  await expect(help).toBeVisible();
  await shotOf(help, "help");
});

test("CSVで現在のプロジェクトを更新", async ({ page }) => {
  await openApp(page);
  await page.getByTestId("data-menu").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "CSV（Excel）を書き出す" }).click(),
  ]);
  const csv = fs
    .readFileSync(await download.path(), "utf8")
    .replace("機器発注", "機器発注（再見積）");
  await page.getByTestId("csv-update-file").setInputFiles({
    name: "千葉プラント 増設プロジェクト.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv, "utf8"),
  });
  await expect(page.getByTestId("csv-merge-dialog")).toBeVisible();
  await shotOf(
    page.getByRole("dialog", { name: "CSVで現在のプロジェクトを更新" }),
    "csv-update",
  );
});
