// ============================================================================
// 導出値フック: 全ビュー共通の参照経路（CPM・テーブル行・選択タスク・担当候補）を1か所に集約。
// ============================================================================
import { useMemo } from 'react';
import { useApp, selectActiveCalendar } from './store';
import {
  selectAssigneeOptions,
  selectCpm,
  selectTableRows,
  selectTaskIndex,
  selectVisibleGraph,
} from './selectors';
import {
  currentWbsLevel,
  isWbsPrefix,
  todayIso,
  wbsDepth,
  type CpmResult,
  type DeriveResult,
  type TableResult,
  type Task,
} from '../domain';

export function useCpm(): CpmResult {
  const tasks = useApp((s) => s.tasks);
  const deps = useApp((s) => s.dependencies);
  const dataDate = useApp((s) => s.project.dataDate);
  const calendar = useApp(selectActiveCalendar);
  return selectCpm(tasks, deps, dataDate, calendar);
}

// いまの表示階層（第N階層・すべて展開・個別に変更済み=null）。表示階層の選択欄と左パネルで共有する。
// 表示範囲中は、範囲配下だけを対象に、範囲の1つ下から数えた3階層を候補にする。
export function useCurrentWbsLevel(): number | 'all' | null {
  const tasks = useApp((s) => s.tasks);
  const collapsed = useApp((s) => s.viewSpec.collapsedWbs);
  const scope = useApp((s) => s.viewSpec.scopeWbs ?? '');
  return useMemo(() => {
    if (!scope) return currentWbsLevel(tasks, collapsed);
    const d = wbsDepth(scope);
    return currentWbsLevel(
      tasks.filter((t) => isWbsPrefix(scope, t.wbsCode || '')),
      collapsed.filter((p) => isWbsPrefix(scope, p) && p !== scope),
      [d + 1, d + 2, d + 3],
    );
  }, [tasks, collapsed, scope]);
}

// キャンバスと左パネル統計が同じ表示グラフを共有する（§2.6）。
export function useVisibleGraph(): DeriveResult {
  const tasks = useApp((s) => s.tasks);
  const deps = useApp((s) => s.dependencies);
  const viewSpec = useApp((s) => s.viewSpec);
  const cpHighlight = useApp((s) => s.cpHighlight);
  const wbsNames = useApp((s) => s.project.wbsNames);
  const cpm = useCpm();
  return selectVisibleGraph(tasks, deps, viewSpec, cpHighlight, cpm, todayIso(), wbsNames);
}

// テーブルとガントが同じ行集合を共有する（§12.3.1）。
export function useTableRows(): TableResult {
  const tasks = useApp((s) => s.tasks);
  const deps = useApp((s) => s.dependencies);
  const viewSpec = useApp((s) => s.viewSpec);
  const sort = useApp((s) => s.tableSort);
  const wbsNames = useApp((s) => s.project.wbsNames);
  const cpm = useCpm();
  return selectTableRows(tasks, deps, viewSpec, sort, cpm, todayIso(), wbsNames);
}

export function useSelectedTask(): Task | undefined {
  return useApp((s) => (s.selection.taskId ? selectTaskIndex(s.tasks).get(s.selection.taskId) : undefined));
}

export function useAssigneeOptions(): string[] {
  return selectAssigneeOptions(useApp((s) => s.tasks));
}
