// ============================================================================
// フィルタ評価（§2.8）。AND 結合。ISOLATE モードでは描画対象を減らす性能機構を兼ねる。
// 状況（期限超過・遅れ・着手可能・実績不整合）は taskSignals を共有し、概要の件数と一致させる。
// ============================================================================
import type { CpmTaskResult } from './cpm';
import { addCalendarDays } from './cpm';
import type { GraphFilter, Task } from './types';
import { dataIssuesOf, isOverdue, slipDays } from './taskSignals';
import { isStaleDataDate } from './schedule';
import { isWbsPrefix, wbsNameOf, wbsPrefixesOf } from './wbs';

/** フィルタ判定の材料（非永続・導出時に注入）。未提供の材料に依存する条件は「一致なし」になる。 */
export interface FilterContext {
  me?: string;
  criticalTasks?: Set<string> | null;
  cpmByTask?: Map<string, CpmTaskResult> | null;
  dataDate?: string; // 基準日（ルックアヘッドの起点・実績不整合の判定）
  today?: string; // 期限超過の判定日
  wbsNames?: Record<string, string>;
  readyIds?: Set<string> | null; // 着手可能タスク（readyOnly 時に呼び出し側が算出）
}

const hasNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

// フィルタが1つでも指定されているか（＝絞り込みが効いている状態か）。
// deriveVisibleGraph/deriveTableRows が「DIM 淡色 or ISOLATE 除去」を発動するかの判定に使う。
export function isFilterActive(f: GraphFilter | null | undefined): boolean {
  if (!f) return false;
  return !!(
    (f.wbsPrefixes && f.wbsPrefixes.length) ||
    (f.disciplines && f.disciplines.length) ||
    (f.assignees && f.assignees.length) ||
    (f.statuses && f.statuses.length) ||
    f.milestonesOnly ||
    f.criticalOnly ||
    (f.dateRange && (f.dateRange.from || f.dateRange.to)) ||
    (hasNum(f.lookaheadDays) && f.lookaheadDays > 0) ||
    hasNum(f.floatMaxDays) ||
    f.overdueOnly ||
    f.slippedOnly ||
    f.readyOnly ||
    f.dataIssuesOnly ||
    (f.text && f.text.trim())
  );
}

/** 空白（全角含む）区切りの検索語。すべての語を含むタスクに一致する。 */
export function searchTokens(text: string | undefined): string[] {
  return (text || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** ルックアヘッドの起点。基準日（無ければ今日）。基準日が古い（今日から STALE_DATA_DATE_DAYS 日超）なら今日。 */
export function lookaheadStart(dataDate?: string, today?: string): { date: string; fromToday: boolean } {
  const dd = (dataDate || '').slice(0, 10);
  const td = (today || '').slice(0, 10);
  if (dd && td && isStaleDataDate(dd, td)) return { date: td, fromToday: true };
  if (dd) return { date: dd, fromToday: false };
  return { date: td, fromToday: !!td };
}

/** ルックアヘッドの期間 [from, to]（両端含む）。起点は lookaheadStart（基準日／古ければ今日）。 */
export function lookaheadWindow(
  days: number,
  dataDate?: string,
  today?: string,
): { from: string; to: string } | null {
  const from = lookaheadStart(dataDate, today).date;
  if (!from || !(days > 0)) return null;
  return { from, to: addCalendarDays(from, Math.round(days) - 1) };
}

/** 条件を1度だけ解釈し、タスクごとの判定関数を返す（大量タスクでも語分割・期間計算を繰り返さない）。 */
export function createFilterPredicate(
  f: GraphFilter | null | undefined,
  ctx: FilterContext = {},
): (t: Task) => boolean {
  if (!f) return () => true;
  const byTask = ctx.cpmByTask ?? null;
  const wbs = f.wbsPrefixes && f.wbsPrefixes.length ? f.wbsPrefixes : null;
  const disciplines = f.disciplines && f.disciplines.length ? f.disciplines : null;
  // 担当: '@me' は現在ユーザー(me)に展開してから照合（§7.5 部署名マッチ）。
  const assignees =
    f.assignees && f.assignees.length
      ? new Set(f.assignees.map((a) => (a === '@me' ? ctx.me || '' : a)))
      : null;
  const statuses = f.statuses && f.statuses.length ? f.statuses : null;
  const range = f.dateRange && (f.dateRange.from || f.dateRange.to) ? f.dateRange : null;
  const lookDays = hasNum(f.lookaheadDays) && f.lookaheadDays > 0 ? f.lookaheadDays : 0;
  const lookWin = lookDays ? lookaheadWindow(lookDays, ctx.dataDate, ctx.today) : null;
  const floatMax = hasNum(f.floatMaxDays) ? f.floatMaxDays : null;
  const tokens = searchTokens(f.text);
  const today = ctx.today || '';
  const dataDate = (ctx.dataDate || '').slice(0, 10);

  return (t: Task): boolean => {
    // 各条件は AND 結合＝1つでも外れたら即 false。指定なしの条件は素通り。
    // WBS: 指定プレフィックスのいずれかが t の WBS の祖先 or 一致（サブツリー丸ごと該当）。
    if (wbs && !wbs.some((p) => isWbsPrefix(p, t.wbsCode) || t.wbsCode === p)) return false;
    if (disciplines && !disciplines.includes(t.discipline)) return false;
    if (assignees && !assignees.has(t.assignee)) return false;
    if (statuses && !statuses.includes(t.status)) return false;
    if (f.milestonesOnly && !t.isMilestone) return false;
    // criticalOnly: CpmResult の criticalTasks を参照（§9.2）。未提供時は空扱いで除外。
    if (f.criticalOnly && !ctx.criticalTasks?.has(t.id)) return false;
    const r = byTask?.get(t.id);
    const open = t.status !== 'DONE';
    // 期間: 予定期間（開始〜終了）が指定範囲に重なる。完了タスクも対象。
    if (range) {
      if (!r) return false;
      if (range.to && r.esDate > range.to) return false;
      if (range.from && r.finishDate < range.from) return false;
    }
    // ルックアヘッド: 未完了で、予定期間が「基準日〜N日後」に重なる。
    if (lookDays) {
      if (!lookWin || !r || !open) return false;
      if (r.esDate > lookWin.to || r.finishDate < lookWin.from) return false;
    }
    if (floatMax !== null && !(open && r && r.totalFloat <= floatMax)) return false;
    if (f.overdueOnly && !isOverdue(t, r, today)) return false;
    if (f.slippedOnly && slipDays(t, r) == null) return false;
    if (f.readyOnly && !ctx.readyIds?.has(t.id)) return false;
    if (f.dataIssuesOnly && dataIssuesOf(t, dataDate).length === 0) return false;
    // テキスト: 名称・メモ・WBS コード・WBS 名称（祖先含む）・担当の、全語部分一致（大文字小文字無視）。
    if (tokens.length) {
      const parts = [t.name, t.notes, t.wbsCode, t.assignee];
      if (ctx.wbsNames) for (const p of wbsPrefixesOf(t.wbsCode)) parts.push(wbsNameOf(p, ctx.wbsNames));
      const hay = parts.filter(Boolean).join('\n').toLowerCase();
      if (!tokens.every((q) => hay.includes(q))) return false;
    }
    return true;
  };
}

export function matchesFilter(
  t: Task,
  f: GraphFilter | null | undefined,
  ctx: FilterContext = {},
): boolean {
  return createFilterPredicate(f, ctx)(t);
}
