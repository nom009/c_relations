import { openEditor } from "./openEditor";
import { test, expect } from "@playwright/test";
import { MSPDI_SAMPLE } from "../fixtures/mspdiSample";

// 設計書 §8 / Phase5 下ごしらえ: MSPDI(MS Project XML) を出力し、そのファイルを取込で往復できる。
test("MSPDI: 出力→ファイル取込 で往復（新プロジェクトとして復元）", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  // 既知タスク＋依存を追加。
  await page.evaluate(() => {
    const app = (window as any).__APP.getState();
    const a = app.addTask(
      { wbsCode: "77", name: "MSPXTASK", durationDays: 6 },
      { edit: false },
    );
    const b = app.addTask(
      { wbsCode: "77", name: "MSPYTASK", durationDays: 2 },
      { edit: false },
    );
    app.addDependencyChecked(a.id, b.id);
    app.setSelection({ taskId: null });
  });
  const beforeProjectId = await page.evaluate(
    () => (window as any).__APP.getState().project.id,
  );

  // MSPDI出力（データメニュー→ダウンロード）。
  await page.getByTestId("data-menu").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: /MS Project XMLを書き出す/ }).click(),
  ]);
  const path = await download.path();
  expect(path).toBeTruthy();

  // そのファイルを MSPDI取込 → 確認ダイアログで「取り込む」→ 新プロジェクトとして復元。
  await page.getByTestId("mspdi-file").setInputFiles(path!);
  await expect(page.getByTestId("mspdi-import-dialog")).toBeVisible();
  await page.getByTestId("mspdi-import-apply").click();
  await expect(page.getByTestId("mspdi-import-dialog")).toHaveCount(0);

  // 別プロジェクトIDになり、タスク/依存が復元される。
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).__APP.getState().project.id),
    )
    .not.toBe(beforeProjectId);
  const state = await page.evaluate(() => {
    const s = (window as any).__APP.getState();
    return {
      hasX: s.tasks.some(
        (t: any) => t.name === "MSPXTASK" && t.durationDays === 6,
      ),
      hasY: s.tasks.some((t: any) => t.name === "MSPYTASK"),
      deps: s.dependencies.length,
    };
  });
  expect(state.hasX).toBe(true);
  expect(state.hasY).toBe(true);
  expect(state.deps).toBeGreaterThanOrEqual(1);
});

// MS Project が書き出した XML（カレンダー・カスタム項目・要約タスクへの依存あり）を確認ダイアログ経由で取り込む。
test("MSPDI: MS Project 形式の取込（確認→カレンダー・担当・工種・日付一致）", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  await page.getByTestId("mspdi-file").setInputFiles({
    name: "sample.xml",
    mimeType: "application/xml",
    buffer: Buffer.from(MSPDI_SAMPLE, "utf8"),
  });
  await expect(page.getByTestId("mspdi-import-dialog")).toBeVisible();
  await expect(page.getByTestId("mspdi-import-tasks")).toHaveText("4");
  await expect(page.getByTestId("mspdi-import-deps")).toHaveText("6");
  await expect(page.getByTestId("mspdi-import-check")).toContainText("4 / 4");
  await expect(page.getByTestId("mspdi-import-assignee")).toHaveValue("188743731");
  await page.getByTestId("mspdi-import-apply").click();
  await expect(page.getByTestId("mspdi-import-dialog")).toHaveCount(0);

  await expect
    .poll(() => page.evaluate(() => (window as any).__APP.getState().project.name))
    .toBe("sample");
  const s = await page.evaluate(() => {
    const st = (window as any).__APP.getState();
    const cal = st.calendars.find((c: any) => c.id === st.project.calendarId);
    const t = st.tasks.find((x: any) => x.name === "基本設計");
    return {
      tasks: st.tasks.length,
      deps: st.dependencies.length,
      dataDate: st.project.dataDate,
      holidays: cal?.holidays,
      workingDays: cal?.workingDays,
      wbsNames: st.project.wbsNames,
      assignee: t?.assignee,
      discipline: t?.discipline,
    };
  });
  expect(s).toEqual({
    tasks: 4,
    deps: 6,
    dataDate: "2026-01-05",
    holidays: ["2026-01-12"],
    workingDays: [1, 2, 3, 4, 5],
    wbsNames: { "1": "設計", "2": "調達" },
    assignee: "設計部",
    discipline: "E",
  });
});

// 再取込: 同じ XML の一部を変えて読み込み、現在のプロジェクトを更新する（日程は MS Project に合わせ、担当は残す）。
test("MSPDI: 再取込で現在のプロジェクトを更新（所要日数は反映・担当は保持）", async ({
  page,
}) => {
  await page.goto("/");
  await openEditor(page);
  await page.waitForFunction(() => !!(window as any).__APP);

  const loadXml = (xml: string) =>
    page.getByTestId("mspdi-file").setInputFiles({
      name: "sample.xml",
      mimeType: "application/xml",
      buffer: Buffer.from(xml, "utf8"),
    });

  // 1回目: 新しいプロジェクトとして取り込む（タスクに MS Project の UID が記録される）。
  await loadXml(MSPDI_SAMPLE);
  await expect(page.getByTestId("mspdi-import-dialog")).toBeVisible();
  await page.getByTestId("mspdi-import-apply").click();
  await expect(page.getByTestId("mspdi-import-dialog")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as any).__APP.getState().project.name))
    .toBe("sample");

  // アプリ側で担当を入れておく。
  const before = await page.evaluate(() => {
    const app = (window as any).__APP.getState();
    const t = app.tasks.find((x: any) => x.name === "詳細設計");
    app.updateTask(t.id, { assignee: "現場担当" });
    return { projectId: app.project.id, tasks: app.tasks.length, duration: t.durationDays };
  });
  expect(before.duration).toBe(2);

  // 2回目: 「詳細設計」の所要日数だけ 2日→3日 にした XML。UID が一致するので更新が既定になる。
  const edited = MSPDI_SAMPLE.replace("PT16H0M0S", "PT24H0M0S");
  expect(edited).not.toBe(MSPDI_SAMPLE);
  await loadXml(edited);
  await expect(page.getByTestId("mspdi-import-dialog")).toBeVisible();
  await expect(page.getByTestId("mspdi-mode-update")).toBeChecked();
  await expect(page.getByTestId("mspdi-merge-added")).toHaveText("0");
  await expect(page.getByTestId("mspdi-merge-updated")).toHaveText("1");
  await expect(page.getByTestId("mspdi-merge-missing")).toHaveText("0");
  await page.getByTestId("mspdi-import-apply").click();
  await expect(page.getByTestId("mspdi-import-dialog")).toHaveCount(0);

  // 同じプロジェクトのまま、所要日数だけ変わり、担当は残る。
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).__APP.getState().tasks.find((x: any) => x.name === "詳細設計")
            ?.durationDays,
      ),
    )
    .toBe(3);
  const after = await page.evaluate(() => {
    const st = (window as any).__APP.getState();
    const t = st.tasks.find((x: any) => x.name === "詳細設計");
    return { projectId: st.project.id, tasks: st.tasks.length, assignee: t.assignee };
  });
  expect(after).toEqual({
    projectId: before.projectId,
    tasks: before.tasks,
    assignee: "現場担当",
  });
});