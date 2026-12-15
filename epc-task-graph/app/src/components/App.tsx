import { TaskDialog } from "./workspace/TaskDialog";
import { SettingsDialog } from "./workspace/SettingsDialog";
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { useApp, selectReadOnly } from "../store/store";
import { getHistoryEpoch, subscribeHistoryEpoch } from "../store/historyEpoch";
import { API_MODE, DEMO_MODE } from "../storage/mode";
import type { ActiveView } from "../domain";
import { Header } from "./Header";
import { LeftPanel } from "./LeftPanel";
import { RightPanel } from "./RightPanel";
import { SearchPalette, type PaletteCommand } from "./SearchPalette";
import { Overview } from "./workspace/Overview";
import { Icon } from "./workspace/Icon";
import { ThemeToggle } from "./ThemeToggle";
import { useResolvedTheme } from "./useTheme";
import { applyThemeToDocument } from "../theme";
import { VIEW_NAV as views } from "./views";
import { modKey, modShiftKey } from "./keyboard";

// サーバー版専用ダイアログ。ローカル版ビルドでは定数分岐で除去され、チャンクも生成されない。
const ConflictDialog = API_MODE
  ? lazy(() =>
      import("./workspace/ConflictDialog").then((m) => ({
        default: m.ConflictDialog,
      })),
    )
  : null;
const MembersDialog = API_MODE
  ? lazy(() =>
      import("./workspace/MembersDialog").then((m) => ({
        default: m.MembersDialog,
      })),
    )
  : null;

// 作業ビュー（React Flow / dagre / 仮想化テーブル / ガント）は別チャンク。概要画面を先に描画し、
// アイドル時に先読みしておく。
const loadViewShell = () => import("./ViewShell");
const ViewShell = lazy(() => loadViewShell().then((m) => ({ default: m.ViewShell })));

// トーストの「元に戻す」は、表示した時点の直前の操作だけを戻す。その後に別の編集・元に戻す/やり直すが
// あればボタンを消す（押した時に後の操作の方を戻してしまわないように）。
function ToastUndoButton({ id }: { id: string }) {
  const [mark] = useState(getHistoryEpoch);
  const epoch = useSyncExternalStore(subscribeHistoryEpoch, getHistoryEpoch);
  const canUndo = useStore(useApp.temporal, (s) => s.pastStates.length > 0);
  if (epoch !== mark || !canUndo) return null;
  return (
    <button
      type="button"
      className="btn toast-action"
      data-testid="toast-undo"
      onClick={() => {
        const s = useApp.getState();
        s.dismissToast(id);
        s.undo();
      }}
    >
      元に戻す
    </button>
  );
}

export function App() {
  const [overview, setOverview] = useState(true),
    [dialog, setDialog] = useState<
      "task" | "settings" | "project" | "members" | null
    >(null);
  const filters = useApp((s) => s.filterPanelOpen);
  const setFilters = (open: boolean) =>
    useApp.getState().setFilterPanelOpen(open);
  const me = useApp((s) => s.me);
  const readOnly = useApp(selectReadOnly),
    conflict = useApp((s) => s.conflict);
  const activeView = useApp((s) => s.activeView),
    selection = useApp((s) => s.selection.taskId),
    project = useApp((s) => s.project),
    toast = useApp((s) => s.toast);
  // 画面の配色。選択（ライト/ダーク/自動）から実際の配色を決め、<html data-theme> に反映する。
  const resolvedTheme = useResolvedTheme();
  useEffect(() => {
    applyThemeToDocument(resolvedTheme);
  }, [resolvedTheme]);
  const navigate = (v: ActiveView) => {
    useApp.getState().setActiveView(v);
    setOverview(false);
  };
  const create = () => {
    if (useApp.getState().role === "viewer") {
      useApp.getState().showToast("閲覧のみの権限です", true);
      return;
    }
    setDialog("task");
  };
  // クイックアクセス（サイドバー）とコマンドパレットで共有する操作。
  const showMyTasks = () => {
    useApp.getState().quickMyTasks();
    navigate("table");
  };
  const showCritical = () => {
    useApp.getState().quickCriticalOnly();
    navigate("graph");
  };
  const showMilestones = () => {
    const s = useApp.getState();
    s.clearFilter();
    s.setFilter({ milestonesOnly: true });
    s.setDisplayMode("ISOLATE");
    navigate("gantt");
  };
  const commands: PaletteCommand[] = [
    {
      id: "overview",
      label: "プロジェクト概要を開く",
      icon: "overview",
      keywords: "overview home ホーム がいよう",
      run: () => setOverview(true),
    },
    ...views.map(
      (v): PaletteCommand => ({
        id: "view-" + v.id,
        label: `${v.label}を開く`,
        icon: v.icon,
        keys: v.key,
        keywords: v.id + " ビュー 表示",
        run: () => navigate(v.id),
      }),
    ),
    {
      id: "add-task",
      label: "タスクを追加",
      icon: "plus",
      keys: "N",
      keywords: "new add create 作成 新規",
      hidden: readOnly,
      run: create,
    },
    {
      id: "my-tasks",
      label: "自分のタスクだけ表示",
      icon: "folder",
      keywords: "my mine 担当 自分",
      run: showMyTasks,
    },
    {
      id: "critical",
      label: "クリティカルパスだけ表示",
      icon: "alert",
      keywords: "critical cp クリティカル 遅延",
      run: showCritical,
    },
    {
      id: "milestones",
      label: "マイルストーンだけ表示",
      icon: "spark",
      keywords: "milestone ms 節目",
      run: showMilestones,
    },
    {
      id: "filter-open",
      label: "絞り込みパネルを開く",
      icon: "filter",
      keywords: "filter フィルタ 条件",
      run: () => {
        setOverview(false);
        setFilters(true);
      },
    },
    {
      id: "filter-clear",
      label: "絞り込みを解除（すべて表示）",
      icon: "close",
      keywords: "clear reset フィルタ 解除 全件",
      run: () => {
        const s = useApp.getState();
        s.clearFilter();
        s.clearFocus();
      },
    },
    {
      id: "undo",
      label: "元に戻す",
      icon: "undo",
      keys: modKey("Z"),
      keywords: "undo 取り消し",
      hidden: readOnly,
      run: () => useApp.getState().undo(),
    },
    {
      id: "redo",
      label: "やり直す",
      icon: "redo",
      keys: modShiftKey("Z"),
      keywords: "redo 進む",
      hidden: readOnly,
      run: () => useApp.getState().redo(),
    },
    {
      id: "settings",
      label: "ワークスペース設定を開く",
      icon: "settings",
      keywords: "settings 設定 プロジェクト",
      run: () => setDialog("settings"),
    },
    {
      id: "theme-light",
      label: "配色をライトにする",
      icon: "sun",
      keywords: "theme light テーマ 配色 ライト 明るい 昼",
      run: () => useApp.getState().setThemePref("light"),
    },
    {
      id: "theme-dark",
      label: "配色をダークにする",
      icon: "moon",
      keywords: "theme dark テーマ 配色 ダーク 暗い 夜間",
      run: () => useApp.getState().setThemePref("dark"),
    },
    {
      id: "theme-system",
      label: "配色を OS の設定に合わせる",
      icon: "monitor",
      keywords: "theme auto system テーマ 配色 自動 os 設定",
      run: () => useApp.getState().setThemePref("system"),
    },
  ];
  const addTaskButton = readOnly ? null : (
    <button
      aria-label="タスクを追加"
      title="タスクを追加（N）"
      className="btn primary"
      onClick={create}
    >
      <Icon name="plus" />
      <span className="btn-label">タスクを追加</span>
    </button>
  );
  useEffect(() => {
    void loadViewShell();
  }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (
        el.closest?.("input,textarea,select,[contenteditable=true],dialog") ||
        document.querySelector("dialog[open]")
      )
        return;
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && key === "z") {
        e.preventDefault();
        e.stopImmediatePropagation();
        const s = useApp.getState();
        if (e.shiftKey) s.redo();
        else s.undo();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const view = views.find((v) => v.key.toLowerCase() === key);
      if (view) {
        e.preventDefault();
        e.stopImmediatePropagation();
        useApp.getState().setActiveView(view.id);
        setOverview(false);
      }
      if (key === "n") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (useApp.getState().role === "viewer") {
          useApp.getState().showToast("閲覧のみの権限です", true);
          return;
        }
        setDialog("task");
      }
      if (key === "escape") useApp.getState().setFilterPanelOpen(false);
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, []);

  return (
    <div className="app redesigned-app">
      <aside className="workspace-nav">
        <button
          title="プロジェクト概要"
          className="workspace-brand"
          onClick={() => setOverview(true)}
        >
          <span className="brand-symbol">
            <Icon name="graph" size={23} />
          </span>
          <span>
            C-Relations<small aria-hidden="true">PROJECT WORKSPACE</small>
          </span>
        </button>
        <button
          className="nav-search"
          onClick={() =>
            window.dispatchEvent(
              new KeyboardEvent("keydown", { key: "k", metaKey: true }),
            )
          }
        >
          <Icon name="search" />
          <span>検索・操作</span>
          <kbd>{modKey("K")}</kbd>
        </button>
        <div className="nav-section-label">ワークスペース</div>
        <nav aria-label="メインナビゲーション">
          <button
            title="プロジェクト概要"
            aria-label="プロジェクト概要"
            aria-current={overview ? "page" : undefined}
            className={"nav-item " + (overview ? "active" : "")}
            onClick={() => setOverview(true)}
          >
            <Icon name="overview" />
            プロジェクト概要
          </button>
          {views.map((v) => (
            <button
              title={v.label}
              aria-keyshortcuts={v.key}
              aria-current={
                !overview && activeView === v.id ? "page" : undefined
              }
              className={
                "nav-item " +
                (!overview && activeView === v.id ? "active" : "")
              }
              key={v.id}
              onClick={() => navigate(v.id)}
            >
              <Icon name={v.icon} />
              {v.label}
              <kbd aria-hidden="true">{v.key}</kbd>
            </button>
          ))}
        </nav>
        <div className="nav-divider" />
        <div className="nav-section-label">クイックアクセス</div>
        <button
          className="nav-item"
          onClick={showMyTasks}
        >
          <Icon name="folder" />
          自分のタスク
        </button>
        <button
          className="nav-item"
          onClick={showCritical}
        >
          <span className="signal red" />
          クリティカルパス
        </button>
        <button
          className="nav-item"
          onClick={showMilestones}
        >
          <Icon name="spark" />
          マイルストーン
        </button>
        <div className="nav-bottom">
          <ThemeToggle />
          <div className="local-notice">
            <span className="signal green" />
            <span>
              {API_MODE ? (
                <>
                  共有ワークスペース<small>データはサーバーに保存</small>
                </>
              ) : DEMO_MODE ? (
                <>
                  デモ版<small>データはこのブラウザのみに保存・共有不可</small>
                </>
              ) : (
                <>
                  ローカルワークスペース<small>データはこのブラウザに保存</small>
                </>
              )}
            </span>
          </div>
          <div className="nav-user">
            <span className="user-avatar">{me.slice(0, 1)}</span>
            <span>
              {me}
              <small>工程管理</small>
            </span>
            <button
              className="icon-button"
              aria-label="ワークスペース設定"
              onClick={() => setDialog("settings")}
            >
              <Icon name="settings" />
            </button>
          </div>
        </div>
      </aside>
      <main className="workspace-main">
        <Header
          onNewProject={() => setDialog("project")}
          onSettings={() => setDialog("settings")}
          onMembers={() => setDialog("members")}
        />
        {overview ? (
          <div className="workspace-heading">
            <div>
              <div className="workspace-breadcrumb">
                ワークスペース
                <Icon name="chevron" size={12} />
                <span>{project.name}</span>
                {project.description.includes("サンプル") && (
                  <span className="sample-badge">サンプル</span>
                )}
              </div>
              <h1>プロジェクト概要</h1>
              <p>工程の現在地を確認して、次の一手へ。</p>
            </div>
            <div className="heading-actions">{addTaskButton}</div>
          </div>
        ) : (
          // 作業ビューは見出し段を出さず縦の余白を作業領域へ回す（ビュー名はタブが示す）。
          <h1 className="sr-only">
            {views.find((v) => v.id === activeView)?.label}
          </h1>
        )}
        {overview ? (
          <Overview onNavigate={navigate} onCreate={create} />
        ) : (
          <div className="body editor-body">
            {filters && (
              <div className="filter-drawer">
                <div className="drawer-heading">
                  表示する範囲
                  <button
                    className="icon-button"
                    aria-label="絞り込みを閉じる"
                    onClick={() => setFilters(false)}
                  >
                    <Icon name="close" />
                  </button>
                </div>
                <LeftPanel />
              </div>
            )}
            <Suspense fallback={<div className="viewshell" />}>
              <ViewShell
                actions={
                  <>
                    <button
                      aria-label="絞り込み"
                      title="絞り込み"
                      aria-pressed={filters}
                      className={"btn " + (filters ? "on" : "")}
                      onClick={() => setFilters(!filters)}
                    >
                      <Icon name="filter" />
                      <span className="btn-label">絞り込み</span>
                    </button>
                    {addTaskButton}
                  </>
                }
              />
            </Suspense>
            {selection && (
              <div className="inspector">
                <div className="drawer-heading">
                  タスクの詳細
                  <button
                    className="icon-button"
                    aria-label="詳細を閉じる"
                    onClick={() =>
                      useApp.getState().setSelection({ taskId: null })
                    }
                  >
                    <Icon name="close" />
                  </button>
                </div>
                <RightPanel key={selection} />
              </div>
            )}
          </div>
        )}
      </main>
      <div className="toasts" role="status" aria-live="polite">
        {toast.map((t) => (
          <div
            key={t.id}
            className={"toast" + (t.err ? " err" : "") + (t.undo ? " has-action" : "")}
          >
            <span>{t.msg}</span>
            {t.undo ? <ToastUndoButton id={t.id} /> : null}
          </div>
        ))}
      </div>
      <SearchPalette onPick={() => navigate("graph")} commands={commands} />
      {dialog === "task" && (
        <TaskDialog
          onClose={() => setDialog(null)}
          onCreated={() => navigate("table")}
        />
      )}{" "}
      {(dialog === "settings" || dialog === "project") && (
        <SettingsDialog
          key={dialog}
          isNew={dialog === "project"}
          onClose={() => {
            if (dialog === "project") setOverview(true);
            setDialog(null);
          }}
        />
      )}
      {API_MODE && (
        <Suspense fallback={null}>
          {dialog === "members" && MembersDialog && (
            <MembersDialog onClose={() => setDialog(null)} />
          )}
          {conflict && ConflictDialog && <ConflictDialog />}
        </Suspense>
      )}
    </div>
  );
}
