import { describe, it, expect } from "vitest";
import {
  makeTask,
  makeDep,
  computeCpm,
  isFilterActive,
  lookaheadStart,
  lookaheadWindow,
  createFilterPredicate,
  type GraphFilter,
  type Task,
} from "../../src/domain";
import { resolveVisibility } from "../../src/domain/visibility";
import { deriveInsights } from "../../src/domain/insights";
import { showcaseDoc } from "../../src/domain/showcase";

// 大量タスクを実務の観点（期間・状況・担当・WBS・キーワード）で絞り込めること。
const DATA_DATE = "2026-09-01";
const ALL_DAYS = { workingDays: [0, 1, 2, 3, 4, 5, 6], holidays: [] };

describe("絞り込み: 期間・余裕・キーワード・複数選択", () => {
  // a(9/1-9/3) → b(9/4-9/8) → c(9/9-9/18) がクリティカル。e(9/1-9/2) は余裕16日。d は完了済み。
  const a = makeTask({ name: "基礎配筋", wbsCode: "1.1", assignee: "土木課", durationDays: 3 });
  const b = makeTask({ name: "型枠", wbsCode: "1.2", assignee: "土木課", durationDays: 5 });
  const c = makeTask({ name: "配管据付", wbsCode: "2.1", assignee: "配管課", durationDays: 10, notes: "ポンプ廻り" });
  const d = {
    ...makeTask({ name: "測量", wbsCode: "1.1", assignee: "測量班", status: "DONE", progress: 100 }),
    actualStart: "2026-08-20",
    actualFinish: "2026-08-21",
  };
  const e = makeTask({ name: "仮設電源", wbsCode: "3", assignee: "電気課", durationDays: 2 });
  const tasks: Task[] = [a, b, c, d, e];
  const deps = [makeDep(a.id, b.id), makeDep(b.id, c.id)];
  const cpm = computeCpm(tasks, deps, DATA_DATE, ALL_DAYS);
  const names = (filter: GraphFilter, extra: { wbsNames?: Record<string, string> } = {}) => {
    const v = resolveVisibility(tasks, deps, {
      filter,
      me: "配管課",
      cpmByTask: cpm.byTask,
      dataDate: cpm.projectStartDate,
      today: DATA_DATE,
      ...extra,
    });
    return tasks.filter((t) => v.matchSet.has(t.id)).map((t) => t.name);
  };

  it("ルックアヘッドは基準日から N 日の窓に予定がかかる未完了タスク", () => {
    expect(lookaheadWindow(7, DATA_DATE)).toEqual({ from: "2026-09-01", to: "2026-09-07" });
    expect(names({ lookaheadDays: 7 })).toEqual(["基礎配筋", "型枠", "仮設電源"]);
    expect(names({ lookaheadDays: 3 })).toEqual(["基礎配筋", "仮設電源"]);
    expect(names({ lookaheadDays: 21 })).toEqual(["基礎配筋", "型枠", "配管据付", "仮設電源"]);
  });

  it("基準日が今日から7日を超えて古いときのルックアヘッドは今日を起点にする", () => {
    expect(lookaheadStart("2026-01-01", "2026-09-10")).toEqual({ date: "2026-09-10", fromToday: true });
    expect(lookaheadWindow(7, "2026-01-01", "2026-09-10")).toEqual({ from: "2026-09-10", to: "2026-09-16" });
    // 7日以内なら基準日のまま
    expect(lookaheadStart("2026-09-03", "2026-09-10")).toEqual({ date: "2026-09-03", fromToday: false });
    expect(lookaheadWindow(7, "2026-09-03", "2026-09-10")).toEqual({ from: "2026-09-03", to: "2026-09-09" });

    const pick = (today: string) =>
      tasks
        .filter(createFilterPredicate({ lookaheadDays: 7 }, { cpmByTask: cpm.byTask, dataDate: cpm.projectStartDate, today }))
        .map((t) => t.name);
    expect(pick("2026-09-08")).toEqual(["基礎配筋", "型枠", "仮設電源"]); // 基準日から（7日差は古くない）
    expect(pick("2026-09-09")).toEqual(["配管据付"]); // 8日差＝古い → 今日(9/9)から
  });

  it("余裕日数は 0 日も条件として扱い、完了済みは含めない", () => {
    expect(isFilterActive({ floatMaxDays: 0 })).toBe(true);
    expect(names({ floatMaxDays: 0 })).toEqual(["基礎配筋", "型枠", "配管据付"]);
    expect(names({ floatMaxDays: 15 })).toEqual(["基礎配筋", "型枠", "配管据付"]);
    expect(names({ floatMaxDays: 16 })).toEqual(["基礎配筋", "型枠", "配管据付", "仮設電源"]);
  });

  it("日付指定の期間は予定期間が重なるタスク", () => {
    expect(names({ dateRange: { from: "2026-09-04", to: "2026-09-08" } })).toEqual(["型枠"]);
    expect(names({ dateRange: { from: "2026-09-10" } })).toEqual(["配管据付"]);
  });

  it("キーワードは空白区切りの AND で、WBS コード・WBS 名称・担当・メモも対象", () => {
    expect(names({ text: "土木課" })).toEqual(["基礎配筋", "型枠"]);
    expect(names({ text: "ポンプ" })).toEqual(["配管据付"]);
    expect(names({ text: "2.1" })).toEqual(["配管据付"]);
    expect(names({ text: "土木課　型枠" })).toEqual(["型枠"]); // 全角空白でも AND
    expect(names({ text: "基礎工事" }, { wbsNames: { "1": "基礎工事" } })).toEqual([
      "基礎配筋",
      "型枠",
      "測量",
    ]);
  });

  it("担当・WBS は複数選択の OR、条件どうしは AND", () => {
    expect(names({ assignees: ["@me", "電気課"] })).toEqual(["配管据付", "仮設電源"]);
    expect(names({ wbsPrefixes: ["1.2", "3"] })).toEqual(["型枠", "仮設電源"]);
    expect(names({ assignees: ["土木課", "電気課"], lookaheadDays: 3 })).toEqual([
      "基礎配筋",
      "仮設電源",
    ]);
  });

  it("着手可能は未着手かつ先行がすべて完了", () => {
    expect(names({ readyOnly: true })).toEqual(["基礎配筋", "仮設電源"]);
  });
});

describe("絞り込み: 概要の件数と一覧が一致する", () => {
  it("期限超過・ベースライン比遅れ・着手可能が概要（insights）と同じタスクになる", () => {
    const today = "2026-11-19";
    const doc = showcaseDoc(today);
    const cpm = computeCpm(doc.tasks, doc.dependencies, doc.project.dataDate, doc.calendars[0]);
    const insight = deriveInsights(doc.tasks, doc.dependencies, cpm, {
      today,
      dataDate: doc.project.dataDate,
    });
    const match = (filter: GraphFilter) => {
      const v = resolveVisibility(doc.tasks, doc.dependencies, {
        filter,
        cpmByTask: cpm.byTask,
        dataDate: cpm.projectStartDate,
        today,
      });
      return [...v.matchSet].sort();
    };
    const ids = (list: Task[]) => list.map((t) => t.id).sort();
    expect(insight.overdue.length).toBeGreaterThan(0);
    expect(insight.slipped.length).toBeGreaterThan(0);
    expect(match({ overdueOnly: true })).toEqual(ids(insight.overdue));
    expect(match({ slippedOnly: true })).toEqual(ids(insight.slipped.map((s) => s.task)));
    expect(match({ readyOnly: true })).toEqual(ids(insight.ready));
  });

  it("実績不整合は概要のメッセージ対象タスクと一致する（1タスク複数件でも1行）", () => {
    const done = (name: string, actualStart?: string, actualFinish?: string) => ({
      ...makeTask({ name, status: "DONE", progress: 100 }),
      actualStart,
      actualFinish,
    });
    const tasks: Task[] = [
      done("noFinish"),
      done("reversedFuture", "2026-09-20", "2026-09-10"),
      makeTask({ name: "noStart", status: "IN_PROGRESS", progress: 30 }),
      done("ok", "2026-08-20", "2026-08-25"),
    ];
    const cpm = computeCpm(tasks, [], DATA_DATE);
    const insight = deriveInsights(tasks, [], cpm, { dataDate: DATA_DATE });
    expect(insight.dataIssues.filter((i) => i.task.name === "reversedFuture")).toHaveLength(2);
    const v = resolveVisibility(tasks, [], {
      filter: { dataIssuesOnly: true },
      cpmByTask: cpm.byTask,
      dataDate: cpm.projectStartDate,
    });
    expect(tasks.filter((t) => v.matchSet.has(t.id)).map((t) => t.name)).toEqual([
      "noFinish",
      "reversedFuture",
      "noStart",
    ]);
    expect(v.matchSet.size).toBe(new Set(insight.dataIssues.map((i) => i.task.id)).size);
  });
});
