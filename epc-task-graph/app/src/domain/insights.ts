import type { Task, Dependency } from "./types";
import type { CpmResult } from "./cpm";
import { DISCIPLINES } from "./constants";
import { daysBetween } from "./schedule";
import { dataIssuesOf, isOverdue, readyTaskIds, slipDays } from "./taskSignals";
/** 概要の判定に使う日付。today 省略時は期限超過・基準日の経過日数を出さない（純関数を保つ）。 */
export interface InsightOptions {
  today?: string;
  dataDate?: string;
}
/** 実績入力の不整合（概要に一覧表示する）。 */
export interface DataIssue {
  task: Task;
  message: string;
}
export function weightedProgress(tasks: Task[]): number {
  const work = tasks.filter((t) => !t.isMilestone);
  const total = work.reduce((sum, t) => sum + Math.max(0, t.durationDays), 0);
  if (!total)
    return tasks.length
      ? Math.round(
          tasks.reduce(
            (s, t) => s + (t.status === "DONE" ? 100 : t.progress),
            0,
          ) / tasks.length,
        )
      : 0;
  return Math.round(
    work.reduce(
      (sum, t) =>
        sum +
        Math.max(0, t.durationDays) * (t.status === "DONE" ? 100 : t.progress),
      0,
    ) / total,
  );
}
export function deriveInsights(
  tasks: Task[],
  deps: Dependency[],
  cpm: CpmResult,
  opts: InsightOptions = {},
) {
  const open = tasks.filter((t) => t.status !== "DONE");
  const critical = open
    .filter((t) => cpm.criticalTasks.has(t.id))
    .sort(
      (a, b) =>
        (cpm.byTask.get(a.id)?.es ?? 0) - (cpm.byTask.get(b.id)?.es ?? 0),
    );
  const attention = open.filter(
    (t) =>
      t.status === "ON_HOLD" || (cpm.byTask.get(t.id)?.totalFloat ?? 0) < 0,
  );
  const milestones = tasks
    .filter((t) => t.isMilestone)
    .sort(
      (a, b) =>
        (cpm.byTask.get(a.id)?.ef ?? 0) - (cpm.byTask.get(b.id)?.ef ?? 0),
    );
  const groups = DISCIPLINES
    .map((d) => ({
      discipline: d,
      tasks: tasks.filter((t) => t.discipline === d),
    }))
    .filter((g) => g.tasks.length);
  const readyIds = readyTaskIds(tasks, deps);
  const ready = open.filter((t) => readyIds.has(t.id));
  // 期限超過: 予定終了日が今日より前、または未着手のまま予定開始日を過ぎた未完了タスク。
  const today = opts.today ?? "";
  const overdue = today
    ? open
        .filter((t) => isOverdue(t, cpm.byTask.get(t.id), today))
        .sort((a, b) => {
          const fa = cpm.byTask.get(a.id)?.finishDate ?? "";
          const fb = cpm.byTask.get(b.id)?.finishDate ?? "";
          return fa < fb ? -1 : fa > fb ? 1 : 0;
        })
    : [];
  // ベースライン比の遅れ（暦日・正=遅れ）。大きい順。
  const slipped: { task: Task; days: number }[] = [];
  for (const t of open) {
    const days = slipDays(t, cpm.byTask.get(t.id));
    if (days != null) slipped.push({ task: t, days });
  }
  slipped.sort((a, b) => b.days - a.days);
  const staleDays =
    opts.dataDate && today ? daysBetween(opts.dataDate, today) : null;
  const hasBaseline = tasks.some((t) => !!t.baselineFinish);
  // 実績入力の不整合。基準日は opts.dataDate、無ければ CPM の開始基準日。
  const dataDate = (opts.dataDate || cpm.projectStartDate || "").slice(0, 10);
  const dataIssues: DataIssue[] = [];
  for (const t of tasks)
    for (const message of dataIssuesOf(t, dataDate))
      dataIssues.push({ task: t, message });
  return {
    progress: weightedProgress(tasks),
    done: tasks.filter((t) => t.status === "DONE").length,
    critical,
    attention,
    milestones,
    groups,
    ready,
    overdue,
    slipped,
    staleDays,
    hasBaseline,
    dataIssues,
  };
}
// 日付表記の統一ルール（UI 全体で共通）:
//   文中・ラベル … shortDate: 基準の年（既定=今年）なら「4/1」、それ以外は「2027/3/31」
//   表の日付列 … fullDate: 常に「2026/04/01」（桁を揃えて縦に比較しやすく）
// 入力は ISO（yyyy-mm-dd・時刻つき可）。読めない値はそのまま返す。
function isoParts(iso: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
export function shortDate(iso?: string | null, refYear: number = new Date().getFullYear()): string {
  if (!iso) return "—";
  const p = isoParts(iso);
  if (!p) return iso;
  return p[0] === refYear ? `${p[1]}/${p[2]}` : `${p[0]}/${p[1]}/${p[2]}`;
}
export function fullDate(iso?: string | null): string {
  if (!iso) return "—";
  const p = isoParts(iso);
  return p ? iso.slice(0, 10).replace(/-/g, "/") : iso;
}
