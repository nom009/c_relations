import { Icon } from "./workspace/Icon";
// ============================================================================
// View Shell（§12.2）: グラフ/テーブル/ガント(disabled) のタブ＋器。
// マウント戦略: 非アクティブ側は display:none で常駐（レイアウト計算が止まり最軽量。
//   ビューポート/スクロール位置/選択が保たれる）。復帰時に fitView は呼ばない。
// 選択・フィルタ・折り畳みはストア共有状態なので「同期は基本なにもしない」で成立する。
// ============================================================================
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { useApp } from "../store/store";
import {
  cardCountForLevel,
  DISC_LABEL,
  isFilterActive,
  isWbsPrefix,
  lookaheadWindow,
  STATUS_LABEL,
  todayIso,
  wbsDepth,
  wbsLabel,
  type ActiveView,
  type GraphFilter,
} from "../domain";
import { shortDate } from "../domain/insights";
import { useCpm, useCurrentWbsLevel, useVisibleGraph } from "../store/hooks";
import { CanvasArea } from "./CanvasArea";
import { TableView } from "./table/TableView";
import { GanttView } from "./gantt/GanttView";
import { VIEW_NAV } from "./views";
import { MOD_LABEL } from "./keyboard";

// フィルタ状態バナー（何で絞っているかを一目で・件数つき・ワンクリック解除）。
// 「filter したものだけを分かりやすく」の中核: 今の絞り込みを言語化して常に見せる。
function describeFilter(
  f: GraphFilter,
  opts: { me: string; dataDate?: string; today?: string; wbsNames?: Record<string, string> },
): string[] {
  const parts: string[] = [];
  if (f.assignees?.length)
    parts.push(
      "担当: " +
        f.assignees.map((a) => (a === "@me" ? `自分（${opts.me}）` : a)).join("・"),
    );
  if (f.criticalOnly) parts.push("クリティカルパス");
  if (f.milestonesOnly) parts.push("マイルストーン");
  if (f.disciplines?.length)
    parts.push("工種: " + f.disciplines.map((d) => DISC_LABEL[d] ?? d).join("・"));
  if (f.statuses?.length)
    parts.push("状態: " + f.statuses.map((s) => STATUS_LABEL[s]).join("・"));
  if (f.wbsPrefixes?.length)
    parts.push("WBS: " + f.wbsPrefixes.map((p) => wbsLabel(p, opts.wbsNames)).join("・"));
  if (typeof f.lookaheadDays === "number" && f.lookaheadDays > 0) {
    const n = f.lookaheadDays;
    const span = n % 7 === 0 ? `今後${n / 7}週` : `今後${n}日`;
    const w = lookaheadWindow(n, opts.dataDate, opts.today);
    parts.push(w ? `${span}（${shortDate(w.from)}〜${shortDate(w.to)}）` : span);
  }
  if (f.dateRange?.from || f.dateRange?.to)
    parts.push(
      `期間: ${f.dateRange.from ? shortDate(f.dateRange.from) : ""}〜${f.dateRange.to ? shortDate(f.dateRange.to) : ""}`,
    );
  if (typeof f.floatMaxDays === "number") parts.push(`余裕日数${f.floatMaxDays}日以下`);
  if (f.overdueOnly) parts.push("期限超過");
  if (f.slippedOnly) parts.push("ベースライン比遅れ");
  if (f.readyOnly) parts.push("着手可能");
  if (f.dataIssuesOnly) parts.push("実績不整合");
  if (f.text?.trim()) parts.push(`検索「${f.text.trim()}」`);
  return parts;
}

function FilterBanner() {
  const viewSpec = useApp((s) => s.viewSpec);
  const me = useApp((s) => s.me);
  const wbsNames = useApp((s) => s.project.wbsNames);
  const focus = viewSpec.focus;
  const cpm = useCpm();
  // 件数はキャンバス・左パネルと同じ導出結果を共有する（判定の二重実装をしない）。
  const { stats } = useVisibleGraph();
  const active = isFilterActive(viewSpec.filter);

  if (!active && !focus) return null; // 絞り込みも近傍もなければ非表示

  const parts = active
    ? describeFilter(viewSpec.filter, {
        me,
        dataDate: cpm.projectStartDate,
        today: todayIso(),
        wbsNames,
      })
    : [];
  const bu = viewSpec.boundaryUp || 0;
  const bd = viewSpec.boundaryDown || 0;
  if (active && (bu || bd)) parts.push(`受け渡し 前${bu}/後${bd}`);
  if (focus) parts.push("近傍フォーカス中");

  return (
    <div className="filter-banner" data-testid="filter-banner">
      <span className="fb-dot" />
      <span className="fb-label">絞り込み中</span>
      <span className="fb-desc">{parts.join(" ・ ")}</span>
      {active ? (
        <span className="fb-count" data-testid="filter-count">
          {stats.matched}件
        </span>
      ) : null}
      {active ? (
        <span className="fb-mode" role="group" aria-label="絞り込み外のカードの扱い">
          <button
            type="button"
            className={"fb-mode-btn" + (viewSpec.displayMode === "ISOLATE" ? " on" : "")}
            aria-pressed={viewSpec.displayMode === "ISOLATE"}
            data-testid="banner-mode-isolate"
            title="一致したタスクだけを表示"
            onClick={() => useApp.getState().setDisplayMode("ISOLATE")}
          >
            一致のみ
          </button>
          <button
            type="button"
            className={"fb-mode-btn" + (viewSpec.displayMode === "DIM" ? " on" : "")}
            aria-pressed={viewSpec.displayMode === "DIM"}
            data-testid="banner-mode-dim"
            title="一致しないタスクも薄く残して表示"
            onClick={() => useApp.getState().setDisplayMode("DIM")}
          >
            周囲も薄く
          </button>
        </span>
      ) : null}
      <button
        className="fb-clear"
        data-testid="filter-clear"
        onClick={() => {
          useApp.getState().clearFilter();
          useApp.getState().clearFocus();
        }}
      >
        すべて表示 ✕
      </button>
    </div>
  );
}

// 操作マニュアル（タブ横ヘルプ）。実運用の「まず絞る→それから見る」ワークフローと主要操作を
// その場で確認できる。4,000件を一度に見るのは非現実的なので、絞り込み導線を最上段に置く。
function HelpButton() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node))
        setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div className="help" ref={ref}>
      <button
        className="help-btn"
        data-testid="help-btn"
        title="操作マニュアル"
        onClick={() => setOpen((o) => !o)}
      >
        ？ 使い方
      </button>
      {open ? (
        <div className="help-pop" data-testid="help-pop">
          <h4>まず絞る → それから見る</h4>
          <p className="help-lead">
            4,000件を一度に見るのは非現実的です。
            <b>担当・WBS・クリティカルパスで絞ってから</b>依存関係／ガントチャート
            ／タスク一覧で確認するのが実運用の基本です。
          </p>
          <div className="help-sec">絞り込み（左パネル）</div>
          <ul>
            <li>
              <b>自分のタスク</b> … 自分の部署だけ抽出
            </li>
            <li>
              <b>クリティカルパスだけ</b> … 遅れると全体が遅れる背骨だけ
            </li>
            <li>
              <b>WBSツリー</b> … WBS（枝）をクリックでその範囲だけ
            </li>
            <li>
              <b>保存ビュー ★</b> … よく使う絞り込みを起動時に自動適用
            </li>
          </ul>
          <div className="help-sec">3つのビュー</div>
          <ul>
            <li>
              <b>依存関係（G）</b> … タスクの依存関係を編集。ハンドルからドラッグでつなぐ
            </li>
            <li>
              <b>ガントチャート（Y）</b> … 時間軸。バー右端ドラッグで所要日数を変更
            </li>
            <li>
              <b>タスク一覧（T）</b> … 一覧・並べ替え・一括編集
            </li>
          </ul>
          <div className="help-sec">主なキー操作</div>
          <ul className="help-keys">
            <li>
              <kbd>G</kbd>/<kbd>Y</kbd>/<kbd>T</kbd> ビュー切替
            </li>
            <li>
              <kbd>{MOD_LABEL}</kbd>+<kbd>K</kbd> 検索・操作（タスクへジャンプ／操作名で実行）
            </li>
            <li>
              <kbd>H</kbd> 選択タスクの関係先をハイライト（世代指定可）
            </li>
            <li>
              <kbd>N</kbd> 新規タスク ／ <kbd>Tab</kbd> 後続を作成 ／ 空白をダブルクリックでも作成
            </li>
            <li>
              <kbd>Enter</kbd> 名前を編集 ／ <kbd>F</kbd> 全体を表示 ／ <kbd>1</kbd>〜<kbd>3</kbd> WBSの展開レベル
            </li>
            <li>
              <kbd>E</kbd> 集約を1階層展開 ／ <kbd>S</kbd> 選んだまとめカードの工程だけを表示 ／ <kbd>[</kbd> <kbd>]</kbd> ハイライトの世代を増減
            </li>
            <li>
              <kbd>Delete</kbd> 削除 ／ <kbd>{MOD_LABEL}</kbd>+<kbd>Z</kbd> 元に戻す
              ／ <kbd>{MOD_LABEL}</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> やり直す
            </li>
          </ul>
          <div className="help-sec">進捗と基準日</div>
          <ul>
            <li>
              <b>基準日</b> … 進捗の締め日。完了タスクは実績日で固定、着手済みは残作業を基準日から再計算
            </li>
            <li>
              <b>ステータス変更</b> … 進行中で実績開始日、完了で実績完了日を自動記録（右パネルで修正可）
            </li>
            <li>
              <b>ベースライン</b> … 「操作 ▾」で現在の計画を保存すると、差異（遅れ／前倒し）を表示
            </li>
            <li>基準日が1週間を超えて前のままだと、概要に更新を促す警告が出ます</li>
          </ul>
          <div className="help-sec">データ</div>
          <ul>
            <li>
              <b>データ ▾</b> … JSON / CSV / MS Project(MSPDI) の出力・取込
            </li>
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function Tab({
  view,
  label,
  disabled,
  hint,
}: {
  view: ActiveView;
  label: string;
  disabled?: boolean;
  hint?: string;
}) {
  const active = useApp((s) => s.activeView === view);
  return (
    <button
      aria-pressed={active}
      className={"viewtab" + (active ? " active" : "")}
      disabled={disabled}
      data-testid={"viewtab-" + view}
      onClick={() => !disabled && useApp.getState().setActiveView(view)}
      title={
        disabled ? "近日提供予定" : hint ? `${label}（${hint}）` : label
      }
    >
      {label}
      {hint ? <span className="viewtab-key">{hint}</span> : null}
      {disabled ? <span className="soon">（近日）</span> : null}
    </button>
  );
}

// ツールバー帯の幅がこれ未満なら compact（タブと操作群が重ならないよう操作群を詰める）。
// 絞り込み/タスクを追加も同じ帯に載るため、その分を見込んだ幅。
const COMPACT_BAR_WIDTH = 1040;

// 表示階層（MS Project のアウトライン レベルと同じ意味）。（ ）内は並ぶカード数の目安で、試さずに選べる。
// 表示範囲中は範囲の1つ下から数えた3階層（深さ d の範囲なら 第d+1〜d+3 階層）にする。
// tasks を購読するため ViewShell 本体から分け、編集のたびに各ビューを再描画させない。
function levelOptionsFor(depth: number) {
  return [
    ...[1, 2, 3].map((n) => ({ value: `lv${n + depth}`, label: `第${n + depth}階層まで`, level: n + depth })),
    { value: "all", label: "タスクをすべて展開", level: 99 },
  ];
}

function LevelSelect() {
  const tasks = useApp((s) => s.tasks);
  const scope = useApp((s) => s.viewSpec.scopeWbs ?? "");
  const options = useMemo(() => levelOptionsFor(wbsDepth(scope)), [scope]);
  const counts = useMemo(() => {
    const base = scope ? tasks.filter((t) => isWbsPrefix(scope, t.wbsCode || "")) : tasks;
    return options.map((o) => cardCountForLevel(base, o.level));
  }, [tasks, scope, options]);
  const current = useCurrentWbsLevel();
  // 閉じた状態ではいまの表示階層を出す（個別に展開・折り畳みした後は「表示階層」）。
  const currentLabel = current === "all" ? "すべて展開" : current ? `第${current}階層まで` : "表示階層";
  return (
    <select
      className="graph-density"
      aria-label="工程の表示階層"
      title="いまの表示階層。（ ）内は並ぶカードの数（WBS のまとめ＋個別タスク・絞り込み前）"
      value=""
      onChange={(e) => {
        const o = options.find((x) => x.value === e.target.value);
        if (o) useApp.getState().setExpandLevel(o.level);
      }}
    >
      <option value="" disabled hidden>
        {currentLabel}
      </option>
      {options.map((o, i) => (
        <option key={o.value} value={o.value}>
          {`${o.label}（${counts[i].toLocaleString()}）`}
        </option>
      ))}
    </select>
  );
}

export function ViewShell({ actions }: { actions?: ReactNode } = {}) {
  const activeView = useApp((s) => s.activeView);
  const critical = useApp((s) => s.cpHighlight);

  // 作業領域が狭いとき（絞り込みドロワーを開いた等）は、ツールバーを詰める（クリティカルパスはアイコンのみ）。
  const barRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const el = barRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (typeof w === "number") setCompact(w < COMPACT_BAR_WIDTH);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // グラフへ復帰した時: 選択対象を必ず見せる（祖先WBS展開＋センタリング）。§12.2。
  useEffect(() => {
    if (activeView !== "graph") return;
    const s = useApp.getState();
    if (s.selection.taskId) {
      s.revealTask(s.selection.taskId);
      // 展開反映後にパン（センタリングのみ・fitViewはしない）。
      setTimeout(() => useApp.getState().runners.centerSelected?.(), 60);
    }
  }, [activeView]);

  // テーブルへ復帰した時: 折り畳み中の祖先を展開（スクロール追従は TableView 側）。
  useEffect(() => {
    if (activeView !== "table") return;
    const s = useApp.getState();
    if (s.selection.taskId) s.revealTask(s.selection.taskId);
  }, [activeView]);

  // ビュー切替ショートカット（G/T/Y）は App のグローバルキー処理が一元的に扱う。

  return (
    <div className="viewshell">
      <div ref={barRef} className={"viewtabs-bar" + (compact ? " compact" : "")}>
        <div className="viewtabs">
          {VIEW_NAV.map((v) => (
            <Tab key={v.id} view={v.id} label={v.label} hint={v.key} />
          ))}
        </div>
        <div className="view-toolbar-actions">
          <LevelSelect />
          <button
            className={"btn critical-toggle" + (critical ? " on" : "")}
            aria-pressed={critical}
            aria-label="クリティカルパス"
            title="クリティカルパスを強調（グラフ・表・ガント）"
            data-testid="cp-toggle"
            onClick={() => useApp.getState().toggleCpHighlight()}
          >
            <Icon name="graph" size={15} />
            <span className="ct-label">クリティカルパス</span>
          </button>
          <HelpButton />
          {actions ? <div className="view-primary-actions">{actions}</div> : null}
        </div>
      </div>
      <FilterBanner />
      <div className="viewstack">
        <div
          className="view-pane"
          style={{ display: activeView === "graph" ? "flex" : "none" }}
        >
          <ReactFlowProvider>
            <CanvasArea />
          </ReactFlowProvider>
        </div>
        <div
          className="view-pane"
          style={{ display: activeView === "table" ? "flex" : "none" }}
        >
          <TableView active={activeView === "table"} />
        </div>
        <div
          className="view-pane"
          style={{ display: activeView === "gantt" ? "flex" : "none" }}
        >
          <GanttView active={activeView === "gantt"} />
        </div>
      </div>
    </div>
  );
}
