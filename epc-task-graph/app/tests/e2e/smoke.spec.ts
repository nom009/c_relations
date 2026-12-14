import { openEditor } from "./openEditor";
import { test, expect, type Page } from "@playwright/test";

// 設計書 §10 共通ルールのスモーク: 起動 → ノード作成 → 接続 → リロード後残存。
// UI 操作（キーボード）で実際に駆動し、状態は露出した window.__APP から検証する。

function counts(page: Page) {
  return page.evaluate(() => {
    const s = (window as any).__APP.getState();
    return { tasks: s.tasks.length, deps: s.dependencies.length };
  });
}

// 注: Playwright は各テストに独立したブラウザコンテキストを与えるため localStorage は初期状態で空。
// （addInitScript でのクリアはリロード時にも走り保存を消してしまうため使わない）

test("起動→タスク作成→後続接続→リロード後も残存する", async ({ page }) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);
  await expect(page.locator(".react-flow__pane")).toBeVisible();

  const base = await counts(page);
  expect(base.tasks).toBeGreaterThan(0); // スターター4件

  // ツールバー「＋タスク」で新規タスク作成（ビューポート中央・インライン編集状態）→ 名前入力 → Enter 確定
  await page.getByRole("button", { name: "タスクを追加", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "タスクを追加" });
  await dialog.getByLabel("タスク名").fill("E2E作成タスク");
  await dialog
    .getByRole("button", { name: "タスクを追加", exact: true })
    .click();
  await page.getByTestId("viewtab-graph").click();
  await page.getByRole("button", { name: "詳細を閉じる" }).click();
  await page.evaluate(() => {
    const s = (window as any).__APP.getState();
    const t = s.tasks.find((t: any) => t.name === "E2E作成タスク");
    s.setSelection({ taskId: t.id });
  });
  await page.locator(".viewtabs-bar").click({ position: { x: 5, y: 5 } });
  await expect
    .poll(async () => (await counts(page)).tasks)
    .toBe(base.tasks + 1);

  // 編集入力が閉じてフォーカスが外れてから Tab（入力にフォーカス中はグラフの Tab 経路が無効）。
  await expect(page.locator("input.task-name-input")).toBeHidden();

  // 選択中タスクから Tab で後続タスク＋依存を自動生成（§1.2-6 連続作成）
  await page.keyboard.press("Tab");
  const nameForSucc = page.locator("input.task-name-input");
  await expect(nameForSucc).toBeVisible();
  await nameForSucc.press("Enter");

  await expect
    .poll(async () => await counts(page))
    .toEqual({
      tasks: base.tasks + 2,
      deps: base.deps + 1,
    });

  // 自動保存の完了を待つ（デバウンス500ms → 保存済みバッジ）
  await expect(page.getByTestId("savebadge")).toHaveText(/保存済み/);

  // リロードして localStorage から復元されることを確認
  await page.reload();
  await page.waitForFunction(() => !!(window as any).__APP);
  await expect
    .poll(async () => await counts(page))
    .toEqual({
      tasks: base.tasks + 2,
      deps: base.deps + 1,
    });

  // 作成したタスク名が復元後も存在する
  const hasName = await page.evaluate(() =>
    (window as any).__APP
      .getState()
      .tasks.some((t: any) => t.name === "E2E作成タスク"),
  );
  expect(hasName).toBe(true);
});

test("4,000デモ生成→ISOLATEフィルタで可視数が大幅に減る（§10 受入(e)）", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  await page.evaluate(() => (window as any).__APP.getState().generateDemo());
  await expect.poll(async () => (await counts(page)).tasks).toBe(4000);

  // デザイン刷新の回帰ガード: 俯瞰（Lv2集約30件）が灰色LOD箱でなく判読可能な
  // 集約カードとして描画される（グリッド整列で読める倍率に収まる）。
  await expect
    .poll(async () => await page.locator(".agg-card").count())
    .toBeGreaterThan(10);
  const firstCard = page.locator(".agg-card .agg-prefix").first();
  await expect(firstCard).toBeVisible();
  await expect(firstCard).toHaveText(/\d/); // WBSプレフィックス（数字を含む）

  // 集約カードの赤枠は「クリティカルパス」ボタン ON の時だけ。CP バッジ（含む）は常時表示。
  await expect(page.locator(".agg-card .agg-cp").first()).toBeVisible();
  await expect(page.locator(".agg-card.has-cp")).toHaveCount(0);
  await page.getByTestId("cp-toggle").click();
  await expect(page.locator(".agg-card.has-cp").first()).toBeVisible();
  await page.getByTestId("cp-toggle").click();
  await expect(page.locator(".agg-card.has-cp")).toHaveCount(0);

  // 表示階層は MS Project のアウトライン レベルと同じ意味（第3階層の WBS 自体もまとめる）で、選択肢にカード数を添える。
  const level = page.getByLabel("工程の表示階層");
  await expect(level.locator('option[value="lv2"]')).toHaveText("第2階層まで（30）");
  await expect(level.locator('option[value="lv3"]')).toHaveText("第3階層まで（149）");
  await expect(level.locator('option[value="all"]')).toHaveText("タスクをすべて展開（4,000）");
  const collapsedCount = () =>
    page.evaluate(() => (window as any).__APP.getState().viewSpec.collapsedWbs.length);
  await level.selectOption("lv3");
  await expect.poll(collapsedCount).toBe(149); // 4,000件÷27件/WBS で末尾の WBS 1件は空
  // 閉じた選択欄にはいまの表示階層が出る。
  const current = level.locator('option[value=""]');
  await expect(current).toHaveText("第3階層まで");
  await level.selectOption("lv2");
  await expect.poll(collapsedCount).toBe(30);
  await expect(current).toHaveText("第2階層まで");

  // カードを開くと1段下の WBS カードに分かれる（1.1 → 1.1.1〜1.1.5）。個別に開いた後は「表示階層」。
  await page.evaluate(() => (window as any).__APP.getState().expandAggregate("wbs::1.1"));
  await expect.poll(collapsedCount).toBe(34);
  await expect(current).toHaveText("表示階層");
  await page.evaluate(() => (window as any).__APP.getState().setExpandLevel(2));
  await expect(current).toHaveText("第2階層まで");

  // 上位 WBS に名称があれば、カードに「上位 ›」のパンくずが出る（同名の WBS を見分ける）。
  // 自身の名称はカード本体の agg-name に出る。
  await page.evaluate(() => {
    const names: Record<string, string> = { "1": "設計" };
    for (let a = 1; a <= 6; a++)
      for (let b = 1; b <= 5; b++) names[`${a}.${b}`] = `機器${a}.${b}`;
    (window as any).__APP.getState().setWbsNames(names);
  });
  await expect(page.getByTestId("agg-parent").first()).toHaveText("設計 ›");
  await expect(page.getByTestId("agg-name").first()).toHaveText(/^機器\d\.\d$/);

  // ISOLATE + 担当1部署でフィルタ
  const visible = await page.evaluate(() => {
    const app = (window as any).__APP;
    const dept = app.getState().tasks[0].assignee;
    app.getState().setDisplayMode("ISOLATE");
    app.getState().setFilter({ assignees: [dept] });
    // deriveVisibleGraph は左パネル統計に反映される
    return dept;
  });
  expect(visible).toBeTruthy();

  // 統計は「詳細設定」に折り畳まれているため開く。
  await page.getByTestId("details-toggle").click();
  // 統計パネルの可視数が数十〜数百（4,000 の半分未満）へ
  await expect
    .poll(async () => {
      const txt = await page.getByTestId("visible-count").innerText();
      const m = txt.match(/表示中のカード:\s*(\d+)/);
      return m ? Number(m[1]) : -1;
    })
    .toBeLessThan(2000);
});

test("俯瞰のまま展開・階層変更しても全体へフィットし直し、開いた中身を解除まで強調する", async ({ page }) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);
  await page.evaluate(() => (window as any).__APP.getState().generateDemo());
  await expect.poll(async () => (await counts(page)).tasks).toBe(4000);

  // 2行になる名称（1.1）と1行の名称（1.2）を混ぜ、カードの高さが揃わなくても重ならないことも確かめる。
  await page.evaluate(() =>
    (window as any).__APP.getState().setWbsNames({
      "1": "設計",
      "1.1": "基本設計とプロセス設計の確認項目",
      "1.2": "配管設計",
    }),
  );

  const view = () =>
    page.evaluate(() => {
      const area = document.querySelector(".react-flow")!.getBoundingClientRect();
      const rects = Array.from(document.querySelectorAll(".agg-card")).map((e) => e.getBoundingClientRect());
      const eps = 1;
      const inside = rects.every(
        (r) => r.left >= area.left - eps && r.top >= area.top - eps && r.right <= area.right + eps && r.bottom <= area.bottom + eps,
      );
      let overlap = false;
      for (let i = 0; i < rects.length; i++)
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i];
          const b = rects[j];
          if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlap = true;
        }
      return {
        transform: (document.querySelector(".react-flow__viewport") as HTMLElement).style.transform,
        count: rects.length,
        inside,
        overlap,
      };
    });
  // フィットのアニメーション（約0.5秒）が終わり、ビューポートが動かなくなるまで待つ。
  const settled = async (changedFrom: string) => {
    let prev = "";
    await expect
      .poll(async () => {
        const t = (await view()).transform;
        const ok = t !== changedFrom && t === prev;
        prev = t;
        return ok;
      })
      .toBe(true);
    return view();
  };

  // 俯瞰（第2階層・30枚）→ 第1階層（6枚）: 全カードが集約のままでも新しい内容へフィットし直す。
  await expect.poll(async () => await page.locator(".agg-card").count()).toBeGreaterThan(10);
  const lv2 = (await view()).transform;
  await page.evaluate(() => (window as any).__APP.getState().setExpandLevel(1));
  await expect(page.locator(".agg-card")).toHaveCount(6);
  const lv1 = await settled(lv2);
  expect(lv1).toMatchObject({ count: 6, inside: true, overlap: false });

  // 開いた先も集約カードだけ（1 → 1.1〜1.5）。全体へフィットし直し、開いた5枚だけが強調される。
  await page.evaluate(() => (window as any).__APP.getState().expandAggregate("wbs::1"));
  await expect
    .poll(
      () =>
        page.locator(".react-flow__node.just-revealed").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")).sort()),
      { intervals: [50, 100], timeout: 3000 },
    )
    .toEqual(["wbs::1.1", "wbs::1.2", "wbs::1.3", "wbs::1.4", "wbs::1.5"]);
  const opened = await settled(lv1.transform);
  expect(opened).toMatchObject({ count: 10, inside: true, overlap: false });

  // 強調は解除されるまで残り、画面下のチップで何を開いたかを示す。
  const chip = page.getByTestId("canvas-reveal");
  await expect(chip).toContainText("「1 設計」の中身 5 件");
  await page.waitForTimeout(3000);
  await expect(page.locator(".react-flow__node.just-revealed")).toHaveCount(5);

  // 「中身へ移動」で、強調中の5枚が描画域に収まる。
  await page.getByTestId("canvas-reveal-go").click();
  await page.waitForTimeout(800);
  const revealed = await page.evaluate(() => {
    const area = document.querySelector(".react-flow")!.getBoundingClientRect();
    const rects = Array.from(document.querySelectorAll(".react-flow__node.just-revealed")).map((e) => e.getBoundingClientRect());
    const eps = 1;
    return {
      count: rects.length,
      inside: rects.every(
        (r) => r.left >= area.left - eps && r.top >= area.top - eps && r.right <= area.right + eps && r.bottom <= area.bottom + eps,
      ),
    };
  });
  expect(revealed).toEqual({ count: 5, inside: true });

  // Esc で解除される。
  await page.keyboard.press("Escape");
  await expect(page.locator(".react-flow__node.just-revealed")).toHaveCount(0);
  await expect(chip).toHaveCount(0);

  // 別の展開で再び強調され、階層を変えると消える。
  await page.evaluate(() => (window as any).__APP.getState().expandAggregate("wbs::2"));
  await expect
    .poll(
      () =>
        page.locator(".react-flow__node.just-revealed").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")).sort()),
      { intervals: [50, 100], timeout: 3000 },
    )
    .toEqual(["wbs::2.1", "wbs::2.2", "wbs::2.3", "wbs::2.4", "wbs::2.5"]);
  await expect(chip).toBeVisible();
  await page.evaluate(() => (window as any).__APP.getState().setExpandLevel(1));
  await expect(page.locator(".react-flow__node.just-revealed")).toHaveCount(0);
  await expect(chip).toHaveCount(0);
});

test("クリティカルパスだけ表示で背骨チェーンが抽出される（§9.2 / PR4）", async ({ page }) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  // 余裕ありのダイヤ A(2)→B(4)→D(1), A→C(2)→D を作る（背骨=A,B,D、C は TF=2 で除外）。
  await page.evaluate(async () => {
    const app = (window as any).__APP;
    await app.getState().newProject("CPテスト");
    const s = () => app.getState();
    const A = s().addTask(
      { name: "A", durationDays: 2, position: { x: 0, y: 0 } },
      { edit: false },
    );
    const B = s().addTask(
      { name: "B", durationDays: 4, position: { x: 220, y: 0 } },
      { edit: false },
    );
    const C = s().addTask(
      { name: "C", durationDays: 2, position: { x: 220, y: 160 } },
      { edit: false },
    );
    const D = s().addTask(
      { name: "D", durationDays: 1, position: { x: 440, y: 0 } },
      { edit: false },
    );
    s().addDependencyChecked(A.id, B.id);
    s().addDependencyChecked(B.id, D.id);
    s().addDependencyChecked(A.id, C.id);
    s().addDependencyChecked(C.id, D.id);
  });

  // 全4タスクが揃うのを待つ
  await expect.poll(async () => (await counts(page)).tasks).toBe(4);

  // 「クリティカルパスだけ」ビュー適用 → 背骨（A,B,D）の3カードだけが表示される
  await page.getByRole("button", { name: "クリティカルパスだけ" }).click();
  // 統計は「詳細設定」に折り畳まれているため開く。
  await page.getByTestId("details-toggle").click();
  await expect
    .poll(async () => {
      const txt = await page.getByTestId("visible-count").innerText();
      const m = txt.match(/表示中のカード:\s*(\d+)/);
      return m ? Number(m[1]) : -1;
    })
    .toBe(3);

  // クリティカル強調（赤ノード）が描画される
  await expect(page.locator(".task-node.critical").first()).toBeVisible();

  // ヘッダの完了日サマリが実値を表示（—未計算ではない）
  await page
    .getByRole("button", { name: "プロジェクト概要", exact: true })
    .click();
  await expect(page.locator(".date-value")).toContainText(/\d+\/\d+/);
});

// 詳細パネルがキャンバスに重なる幅（≤1280px）でも、右端でクリックしたタスクはパネルに隠れない。
test("右端のタスクを選んでも詳細パネルに隠れない", async ({ page }) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  const lastId: string = await page.evaluate(async () => {
    const app = (window as any).__APP;
    await app.getState().newProject("右端テスト");
    const s = () => app.getState();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const t = s().addTask(
        { name: "R" + i, durationDays: 1, position: { x: i * 260, y: 0 } },
        { edit: false },
      );
      if (ids.length) s().addDependencyChecked(ids[ids.length - 1], t.id);
      ids.push(t.id);
    }
    s().setSelection({ taskId: null });
    return ids[ids.length - 1];
  });
  await expect(page.locator(".task-node")).toHaveCount(4);
  await expect(page.locator(".inspector")).toHaveCount(0);
  // 追加直後の自動フィットが終わってから全体を表示する（fitView の Promise は中断されると解決しないため待たない）。
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    (window as any).__APP.getState().runners.fitView?.();
  });
  await page.waitForTimeout(600);

  await page.locator(`.react-flow__node[data-id="${lastId}"]`).click();
  const inspector = page.locator(".inspector");
  await expect(inspector).toBeVisible();
  await expect
    .poll(async () => {
      const n = await page
        .locator(`.react-flow__node[data-id="${lastId}"]`)
        .boundingBox();
      const i = await inspector.boundingBox();
      const a = await page.locator(".canvas-area").boundingBox();
      if (!n || !i || !a) return false;
      return n.x >= a.x && n.x + n.width <= Math.min(i.x, a.x + a.width);
    })
    .toBe(true);
});

// マイルストーンは名前の下に予定日を出し、絞り込み（淡色表示）の対象にもなる。
test("マイルストーンに名前と予定日が出て、絞り込みで淡色になる", async ({ page }) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  await page.evaluate(async () => {
    const app = (window as any).__APP;
    await app.getState().newProject("MSテスト");
    const s = () => app.getState();
    const A = s().addTask(
      { name: "据付", durationDays: 3, discipline: "E", position: { x: 0, y: 0 } },
      { edit: false },
    );
    const M = s().addTask(
      { name: "完成", isMilestone: true, discipline: "P", position: { x: 260, y: 0 } },
      { edit: false },
    );
    s().addDependencyChecked(A.id, M.id);
    s().setSelection({ taskId: null });
  });
  // 追加後の自動フィットで簡易表示（zoom<0.4）にならず、カードが描画されるのを待つ。
  await expect(page.locator(".task-node")).toHaveCount(1);

  const ms = page.locator(".react-flow__node-milestone");
  await expect(ms).toHaveCount(1);
  await expect(ms.locator(".ms-label")).toHaveText("完成");
  await expect(ms.locator(".ms-date")).toHaveText(
    /予定 \d+\/\d+|完了 \d+\/\d+|予定 \d{4}\/\d+\/\d+/,
  );
  await expect(ms.locator(".ms-wrap")).not.toHaveClass(/\bdim\b/);

  // 工種 E だけに絞る（淡色表示）: 工種 P のマイルストーンは薄くなり、E のタスクは残る。
  await page.evaluate(() => {
    const s = (window as any).__APP.getState();
    s.setDisplayMode("DIM");
    s.setFilter({ disciplines: ["E"] });
  });
  await expect(ms.locator(".ms-wrap")).toHaveClass(/\bdim\b/);
  await expect(page.locator(".task-node")).not.toHaveClass(/\bdim\b/);
});

// 集約カードと実タスクが混在する自動配置では WBS 順に並び、開いた中身が元のカードの位置（兄弟の間）にまとまる。
test("カードとタスクが混在する自動配置でも、開いた中身が WBS 順で元の位置にまとまる", async ({ page }) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);
  await page.evaluate(() => (window as any).__APP.getState().generateDemo());
  await expect.poll(async () => (await counts(page)).tasks).toBe(4000);
  await expect.poll(async () => await page.locator(".agg-card").count()).toBeGreaterThan(10);
  await page.evaluate(() => {
    const s = (window as any).__APP.getState();
    s.setGraphLayout("auto");
    s.setExpandLevel(1);
  });
  await expect(page.locator(".agg-card")).toHaveCount(6);

  const revealedIds = () =>
    page.locator(".react-flow__node.just-revealed").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")).sort());
  const expand = async (prefix: string, expected: string[]) => {
    await page.evaluate((id) => (window as any).__APP.getState().expandAggregate(id), "wbs::" + prefix);
    await expect.poll(revealedIds, { timeout: 5000 }).toEqual(expected);
  };

  // 2 → 2.1〜2.5 → 2.3.1〜2.3.5（ここまでは集約カードだけの俯瞰）→ 2.3.2 の実タスク（カードとタスクが混在）。
  await expand("2", ["wbs::2.1", "wbs::2.2", "wbs::2.3", "wbs::2.4", "wbs::2.5"]);
  await expand("2.3", ["wbs::2.3.1", "wbs::2.3.2", "wbs::2.3.3", "wbs::2.3.4", "wbs::2.3.5"]);
  const leafIds: string[] = await page.evaluate(() =>
    (window as any).__APP
      .getState()
      .tasks.filter((t: any) => t.wbsCode === "2.3.2")
      .map((t: any) => t.id)
      .sort(),
  );
  expect(leafIds.length).toBeGreaterThan(5);
  await expand("2.3.2", leafIds);

  // 「中身へ移動」で、開いた中身が描画域に収まる。
  await page.getByTestId("canvas-reveal-go").click();
  await page.waitForTimeout(800);
  const revealed = await page.evaluate(() => {
    const area = document.querySelector(".react-flow")!.getBoundingClientRect();
    const rects = Array.from(document.querySelectorAll(".react-flow__node.just-revealed")).map((e) => e.getBoundingClientRect());
    const eps = 1;
    return {
      count: rects.length,
      inside: rects.every(
        (r) => r.left >= area.left - eps && r.top >= area.top - eps && r.right <= area.right + eps && r.bottom <= area.bottom + eps,
      ),
    };
  });
  expect(revealed).toEqual({ count: leafIds.length, inside: true });

  // 全体を表示して順序を確かめる。WBS 順で手前（1・2.1・2.2・2.3.1）はすべて中身より上、
  // 後ろ（2.3.3〜・2.4・2.5・3〜6）はすべて中身より下にあり、中身は他のカードと行を共有しない。
  const before = ["wbs::1", "wbs::2.1", "wbs::2.2", "wbs::2.3.1"];
  const after = ["wbs::2.3.3", "wbs::2.3.4", "wbs::2.3.5", "wbs::2.4", "wbs::2.5", "wbs::3", "wbs::4", "wbs::5", "wbs::6"];
  await page.evaluate(() => (window as any).__APP.getState().runners.fitView?.());
  type Geo = { missing: number; beforeBottom: number; bandTop: number; bandBottom: number; afterTop: number };
  const geos: Geo[] = [];
  await expect
    .poll(
      async () => {
        const g = await page.evaluate(
          ({ before, band, after }: { before: string[]; band: string[]; after: string[] }) => {
            const rectsOf = (ids: string[]) =>
              ids
                .map((id) => document.querySelector(`.react-flow__node[data-id="${id}"]`)?.getBoundingClientRect())
                .filter((r): r is DOMRect => !!r);
            const b = rectsOf(before);
            const m = rectsOf(band);
            const a = rectsOf(after);
            return {
              missing: before.length + band.length + after.length - b.length - m.length - a.length,
              beforeBottom: Math.max(...b.map((r) => r.bottom)),
              bandTop: Math.min(...m.map((r) => r.top)),
              bandBottom: Math.max(...m.map((r) => r.bottom)),
              afterTop: Math.min(...a.map((r) => r.top)),
            };
          },
          { before, band: leafIds, after },
        );
        if (g.missing === 0) geos.push(g);
        return g.missing;
      },
      { timeout: 8000 },
    )
    .toBe(0);
  const geo = geos[geos.length - 1];
  expect(geo.beforeBottom).toBeLessThanOrEqual(geo.bandTop + 1);
  expect(geo.afterTop).toBeGreaterThanOrEqual(geo.bandBottom - 1);
});

// WBS 順の配置: 開いた最上位 WBS（第1階層）に見出しが付き、「工程へ移動」で見出しへ移動、「たたむ」で 1 枚のカードに戻る。
// 選んだカードの依存の線は強調され、ほかの線は薄くなる。
test("WBS 順の配置: 第1階層の見出し・たたむ・工程へ移動・選んだカードの線の強調", async ({ page }) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);
  await page.evaluate(() => (window as any).__APP.getState().generateDemo());
  await expect.poll(async () => (await counts(page)).tasks).toBe(4000);
  await expect.poll(async () => await page.locator(".agg-card").count()).toBeGreaterThan(10);
  await page.evaluate(() => {
    const s = (window as any).__APP.getState();
    s.setGraphLayout("auto");
    s.setExpandLevel(2);
  });

  // 第2階層まで開くと、最上位の WBS ごとに見出しが付く（見出しが 2 つ以上あるので「工程へ移動」も出る）。
  const heads = page.getByTestId("wbs-group-head");
  const head = (key: string) => page.locator(`[data-testid="wbs-group-head"][data-key="${key}"]`);
  await expect.poll(async () => await heads.count()).toBeGreaterThanOrEqual(2);
  await expect(head("1")).toHaveCount(1);
  await expect(page.getByTestId("wbs-jump")).toBeVisible();
  await expect(page.locator(".canvas-area.wbs-grid")).toHaveCount(1);

  // 見出しの大きさ（画面上の高さ）と、描画域に対する位置。
  const headBox = (key: string) =>
    page.evaluate((k) => {
      const el = document.querySelector(`[data-testid="wbs-group-head"][data-key="${k}"]`);
      const area = document.querySelector(".canvas-area");
      if (!el || !area) return null;
      const r = el.getBoundingClientRect();
      const a = area.getBoundingClientRect();
      return { top: r.top - a.top, left: r.left - a.left, bottom: a.bottom - r.bottom, h: r.height };
    }, key);

  // 縮小して見出しを小さくしてから移動する（移動で読める倍率へ戻ることを確かめる）。
  for (let i = 0; i < 2; i++) {
    await page.locator(".react-flow__controls-zoomout").click();
    await page.waitForTimeout(300);
  }
  const small = await headBox("3");
  expect(small).not.toBeNull();
  await page.getByTestId("wbs-jump").selectOption("3");
  await expect
    .poll(
      async () => {
        const b = await headBox("3");
        return !!b && !!small && b.top >= -1 && b.left >= -1 && b.bottom >= -1 && b.h > small.h * 1.3;
      },
      { timeout: 8000 },
    )
    .toBe(true);

  // 「たたむ」: その第1階層が 1 枚のカードに戻り、見出しは消える。
  await head("3").getByTestId("wbs-group-fold").click();
  await expect.poll(async () => await head("3").count(), { timeout: 8000 }).toBe(0);
  const card3 = page.locator(".agg-card").filter({ has: page.locator(".agg-prefix", { hasText: /^3$/ }) });
  await expect.poll(async () => await card3.count(), { timeout: 8000 }).toBeGreaterThan(0);

  // 選んだカードにつながる線は強調（edge-active）され、ほかの線は薄くなる（edge-faint）。選択を外すと元に戻る。
  await page.mouse.move(0, 0);
  const edgeSource = () =>
    page.evaluate(() => {
      const el = document.querySelector(".react-flow__edge");
      if (!el) return "";
      const raw = el.getAttribute("data-id") ?? (el.getAttribute("data-testid") ?? "").replace(/^rf__edge-/, "");
      return raw.replace(/^e::/, "").split("->")[0];
    });
  await expect.poll(edgeSource, { timeout: 8000 }).not.toBe("");
  const srcId = await edgeSource();
  await expect(page.locator(".react-flow__edge.edge-faint")).toHaveCount(0);
  // 線の端のカードは画面外のこともあるため、クリックと同じストアの選択で選ぶ。
  await page.evaluate(
    (id) =>
      (window as any).__APP.getState().setSelection(id.startsWith("wbs::") ? { aggId: id } : { taskId: id }),
    srcId,
  );
  await expect.poll(async () => await page.locator(".react-flow__edge.edge-active").count()).toBeGreaterThan(0);
  await expect.poll(async () => await page.locator(".react-flow__edge.edge-faint").count()).toBeGreaterThan(0);
  // マウスを外しても、選択中のカードの線の強調は残る。
  await page.mouse.move(0, 0);
  await page.waitForTimeout(300);
  await expect(page.locator(".react-flow__edge.edge-active").first()).toBeAttached();
  await page.evaluate(() => (window as any).__APP.getState().setSelection({}));
  await expect.poll(async () => await page.locator(".react-flow__edge.edge-faint").count()).toBe(0);
  await expect(page.locator(".react-flow__edge.edge-active")).toHaveCount(0);
});