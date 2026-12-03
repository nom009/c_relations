// ============================================================================
// タスクの状況判定（期限超過・ベースライン比の遅れ・着手可能・実績の不整合）。
// 概要（insights）と絞り込み（filter）が同じ判定を共有し、件数と一覧が必ず一致するようにする。
// ============================================================================
import type { CpmTaskResult } from './cpm';
import type { Dependency, Task } from './types';
import { finishVariance } from './schedule';

/** 期限超過: 未完了で、予定終了日が今日より前、または未着手のまま予定開始日を過ぎた。 */
export function isOverdue(t: Task, r: CpmTaskResult | undefined, today: string): boolean {
  if (!today || !r || t.status === 'DONE') return false;
  return r.finishDate < today || (r.state === 'planned' && r.esDate < today);
}

/** ベースライン比の遅れ日数（未完了で遅れている時だけ正の値、それ以外は null）。 */
export function slipDays(t: Task, r: CpmTaskResult | undefined): number | null {
  if (t.status === 'DONE') return null;
  const days = finishVariance(t, r);
  return days != null && days > 0 ? days : null;
}

/** 着手可能: 未着手で、先行タスクがすべて完了（先行なしを含む）。 */
export function readyTaskIds(tasks: Task[], deps: Dependency[]): Set<string> {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const blocked = new Set<string>();
  for (const d of deps) if (byId.get(d.predecessorId)?.status !== 'DONE') blocked.add(d.successorId);
  const out = new Set<string>();
  for (const t of tasks) if (t.status === 'NOT_STARTED' && !blocked.has(t.id)) out.add(t.id);
  return out;
}

/** 実績入力の不整合（基準日 dataDate より後の実績日も検出する）。 */
export function dataIssuesOf(t: Task, dataDate: string): string[] {
  const out: string[] = [];
  const sAct = (t.actualStart || '').slice(0, 10);
  const fAct = (t.actualFinish || '').slice(0, 10);
  if (t.status === 'DONE' && !t.isMilestone && !fAct) out.push('実績完了日が未入力');
  if (sAct && fAct && sAct > fAct) out.push('実績開始日が実績完了日より後');
  if (dataDate && ((sAct && sAct > dataDate) || (fAct && fAct > dataDate)))
    out.push('実績日が基準日より後');
  if (t.status === 'IN_PROGRESS' && !sAct) out.push('実績開始日が未入力');
  return out;
}
