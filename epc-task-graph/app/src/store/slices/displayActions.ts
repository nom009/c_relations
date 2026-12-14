// ============================================================================
// 表示状態アクション（store.ts から分割）: フィルタ・表示モード・折り畳み・フォーカス・クイックビュー・CP強調。
// Undo 対象外。折り畳み（viewState）だけは Dexie へ保存する（scheduleSave）。
// ============================================================================
import {
  allTopPrefixes,
  collapsedAfterExpand,
  collapsedForLevel,
  isWbsPrefix,
  wbsDepth,
  type GraphFilter,
} from "../../domain";
import { scheduleSave } from "../persistenceRuntime";
import type { AppGet, AppSet, AppState, QuickPresetId } from "../storeTypes";
import { noSelection, setCollapsedWbs } from "../storeUtils";

type DisplayActions = Pick<
  AppState,
  | "setFilter"
  | "clearFilter"
  | "setBoundary"
  | "setDisplayMode"
  | "toggleArrayFilter"
  | "setExpandLevel"
  | "collapseAll"
  | "enterScope"
  | "clearScope"
  | "expandAggregate"
  | "toggleCollapse"
  | "toggleFocus"
  | "clearFocus"
  | "incFocusDepth"
  | "setFocusRange"
  | "setFocusMode"
  | "escape"
  | "quickMyTasks"
  | "quickCriticalOnly"
  | "applyQuickPreset"
  | "toggleCpHighlight"
>;

// 左パネルの「よく使う」プリセット。いずれもフィルタを置き換え、一致のみ(ISOLATE)で表示する。
const QUICK_PRESETS: Record<
  QuickPresetId,
  { filter: () => GraphFilter; boundaryUp: number; boundaryDown: number; cpHighlight?: boolean }
> = {
  myTwoWeeks: { filter: () => ({ assignees: ["@me"], lookaheadDays: 14 }), boundaryUp: 1, boundaryDown: 1 },
  lowFloat: { filter: () => ({ floatMaxDays: 5 }), boundaryUp: 0, boundaryDown: 0, cpHighlight: true },
  overdue: { filter: () => ({ overdueOnly: true }), boundaryUp: 0, boundaryDown: 0 },
  milestoneHandoff: { filter: () => ({ milestonesOnly: true }), boundaryUp: 1, boundaryDown: 1 },
};

export function displayActions(set: AppSet, get: AppGet): DisplayActions {
  return {
    setFilter: (patch) =>
      set((s) => {
        Object.assign(s.viewSpec.filter, patch);
      }),
    clearFilter: () =>
      set((s) => {
        s.viewSpec.filter = {};
        s.viewSpec.boundaryUp = 0;
        s.viewSpec.boundaryDown = 0;
      }),
    // 前後の受け渡し世代を設定（0-9でクランプ）。フィルタ有効時に文脈として前後を含める。
    setBoundary: (up, down) =>
      set((s) => {
        s.viewSpec.boundaryUp = Math.max(0, Math.min(9, Math.round(up)));
        s.viewSpec.boundaryDown = Math.max(0, Math.min(9, Math.round(down)));
      }),
    setDisplayMode: (m) => {
      set((s) => {
        s.viewSpec.displayMode = m;
      });
      if (m === "ISOLATE") get().fit();
    },
    toggleArrayFilter: (key, val) =>
      set((s) => {
        const cur = (s.viewSpec.filter[key] as string[] | undefined) || [];
        const next = cur.includes(val)
          ? cur.filter((x) => x !== val)
          : [...cur, val];
        (s.viewSpec.filter as Partial<Record<typeof key, string[]>>)[key] = next;
      }),
    setExpandLevel: (n) => {
      set((s) => {
        // 表示範囲中は範囲より上の階層に畳まない（範囲が1枚のカードに潰れるため）。9=「すべて」はそのまま。
        const d = wbsDepth(s.viewSpec.scopeWbs);
        const level = d > 0 && n <= d ? d + 1 : n;
        s.expandLevel = level;
        setCollapsedWbs(s, collapsedForLevel(s.tasks, level));
        s.viewState.expandLevel = level;
      });
      scheduleSave();
    },
    collapseAll: () => {
      // 表示範囲中は範囲の1つ下の階層でまとめる（範囲自体は畳まない）。
      const d = wbsDepth(get().viewSpec.scopeWbs);
      if (d > 0) {
        get().setExpandLevel(d + 1);
        return;
      }
      set((s) => {
        s.expandLevel = 1;
        setCollapsedWbs(s, allTopPrefixes(s.tasks));
        s.viewState.expandLevel = 1;
      });
      scheduleSave();
    },
    // 「この工程だけ表示」: グラフを prefix 配下に絞って1段開く。初回だけ入る前の折り畳みを控える（全体へ戻す時に復元）。
    enterScope: (prefix) => {
      if (!prefix || !get().tasks.some((t) => isWbsPrefix(prefix, t.wbsCode || ""))) return;
      set((s) => {
        if (!s.viewSpec.scopeWbs) s.scopeReturn = [...s.viewSpec.collapsedWbs];
        s.viewSpec.scopeWbs = prefix;
        s.viewSpec.focus = null;
        s.selection = noSelection();
        s.selectedIds = [];
        // 範囲の祖先（自身含む）が畳まれたままだと範囲が1枚に潰れるので外してから、配下を1段だけ開く。
        const open = s.viewSpec.collapsedWbs.filter((p) => !isWbsPrefix(p, prefix));
        setCollapsedWbs(s, collapsedAfterExpand(s.tasks, open, prefix));
      });
      scheduleSave();
      get().fit();
    },
    clearScope: () => {
      if (!get().viewSpec.scopeWbs) return;
      set((s) => {
        s.viewSpec.scopeWbs = null;
        if (s.scopeReturn) setCollapsedWbs(s, [...s.scopeReturn]);
        s.scopeReturn = null;
      });
      scheduleSave();
      get().fit();
    },
    expandAggregate: (aggId) => {
      set((s) => {
        const prefix = aggId.startsWith("wbs::") ? aggId.slice(5) : aggId;
        // 1段だけ開く（配下を一度に全部並べると、大きな WBS では数百枚になるため）。
        setCollapsedWbs(s, collapsedAfterExpand(s.tasks, s.viewSpec.collapsedWbs, prefix));
        s.selection = noSelection();
        s.selectedIds = [];
        s.lastExpanded = { prefix, at: Date.now() }; // 展開後の移動・強調のトリガ
      });
      scheduleSave();
    },
    toggleCollapse: (prefix) => {
      set((s) => {
        const cur = s.viewSpec.collapsedWbs;
        setCollapsedWbs(
          s,
          cur.includes(prefix) ? cur.filter((p) => p !== prefix) : [...cur, prefix],
        );
      });
      scheduleSave();
    },
    toggleFocus: (taskId) => {
      set((s) => {
        const cur = s.viewSpec.focus;
        if (cur && cur.taskId === taskId) {
          s.viewSpec.focus = null;
        } else {
          // 既定は「関係ハイライト」（全体を残し近傍を強調・§2.9 ユーザー要望2026-07-22）。
          s.viewSpec.focus = { taskId, up: 2, down: 2, mode: "highlight" };
        }
      });
      // ハイライトは文脈を保ちたいので起点センタリングのみ（fitはしない）。
      if (get().viewSpec.focus)
        setTimeout(() => get().runners.centerSelected?.(), 30);
    },
    clearFocus: () =>
      set((s) => {
        s.viewSpec.focus = null;
      }),
    incFocusDepth: (delta) =>
      set((s) => {
        if (!s.viewSpec.focus) return;
        const f = s.viewSpec.focus;
        f.up = Math.max(0, (f.up ?? 2) + delta);
        f.down = Math.max(0, (f.down ?? 2) + delta);
      }),
    setFocusRange: (up, down) =>
      set((s) => {
        if (!s.viewSpec.focus) return;
        s.viewSpec.focus.up = Math.max(0, Math.min(9, Math.round(up)));
        s.viewSpec.focus.down = Math.max(0, Math.min(9, Math.round(down)));
      }),
    setFocusMode: (mode) =>
      set((s) => {
        if (!s.viewSpec.focus) return;
        s.viewSpec.focus.mode = mode;
      }),
    escape: () =>
      set((s) => {
        if (s.viewSpec.focus) {
          s.viewSpec.focus = null;
        } else if (s.selectedIds.length) {
          // 多選択中の Esc は単一（アンカー）へ戻す（選択自体は残す）。
          s.selectedIds = [];
        } else if (
          s.selection.taskId ||
          s.selection.edgeId ||
          s.selection.aggId
        ) {
          s.selection = noSelection();
        }
      }),
    // 「自分のタスク」＝担当で絞る＋前後1世代の受け渡し先を文脈表示（担当＋前後ビューの既定）。
    quickMyTasks: () => {
      set((s) => {
        s.viewSpec.displayMode = "ISOLATE";
        s.viewSpec.focus = null;
        s.viewSpec.filter = { assignees: ["@me"] };
        s.viewSpec.boundaryUp = 1;
        s.viewSpec.boundaryDown = 1;
      });
      get().fit();
    },
    // 「クリティカルパスだけ」組込みビュー（§2.8）: criticalOnly + ISOLATE で背骨チェーンを抽出。
    quickCriticalOnly: () => {
      set((s) => {
        s.viewSpec.displayMode = "ISOLATE";
        s.viewSpec.focus = null;
        s.viewSpec.filter = { criticalOnly: true };
        s.viewSpec.boundaryUp = 0;
        s.viewSpec.boundaryDown = 0;
        s.cpHighlight = true;
      });
      get().fit();
    },
    // よく使う絞り込みのプリセット（左パネルのチップ）。フィルタを置き換え、フォーカスを外して一致のみ表示にする。
    applyQuickPreset: (id) => {
      const p = QUICK_PRESETS[id];
      if (!p) return;
      set((s) => {
        s.viewSpec.displayMode = "ISOLATE";
        s.viewSpec.focus = null;
        s.viewSpec.filter = p.filter();
        s.viewSpec.boundaryUp = p.boundaryUp;
        s.viewSpec.boundaryDown = p.boundaryDown;
        if (p.cpHighlight) s.cpHighlight = true;
      });
      get().fit();
    },
    toggleCpHighlight: () =>
      set((s) => {
        s.cpHighlight = !s.cpHighlight;
      }),
  };
}
