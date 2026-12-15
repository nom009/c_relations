// ============================================================================
// 編集キャンバス（React Flow v12）。§2.6 表示パイプラインの出力のみを描画し、
// onlyRenderVisibleElements + LOD + memo ノードで大規模を捌く。
// domain の deriveVisibleGraph が「何を載せるか」を一元決定する。
// ============================================================================
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  MiniMap,
  Controls,
  ViewportPortal,
  useReactFlow,
  applyNodeChanges,
  applyEdgeChanges,
  type Node,
  type Edge,
  type NodeChange,
  type EdgeChange,
  type Connection,
  type IsValidConnection,
  type AriaLabelConfig,
} from '@xyflow/react';
import {
  canConnect,
  isFilterActive,
  isWbsPrefix,
  naturalWbsCompare,
  wbsDepth,
  wbsLabel,
  wbsPath,
  DISC_COLOR,
  DISC_COLOR_ON,
  type Discipline,
  type DisciplineBreakdown,
  type Position,
  type VisibleAggregateNode,
  type VisibleNode,
} from '../domain';
import { toRFNodes, toRFEdges, emphasizeEdges, type RFNodeData } from '../adapters/reactflow';
import { nodeNameOf, withEdgeAriaLabels } from '../adapters/ariaLabels';
import { dagreLayout, layoutSized } from '../layout/dagreCore';
import { AGG_CARD_W, aggCardHeight } from '../layout/aggCardSize';
import { wbsGridLayoutEx, type WbsGridItem, type WbsGroupHeader } from '../layout/wbsGrid';
import { useApp, explainReject, nameOf, selectGraphLayout, selectReadOnly } from '../store/store';
import { useVisibleGraph } from '../store/hooks';
import { nodeTypes, dominantDiscipline } from './nodes';
import { CircuitConnectionLine, edgeTypes } from './circuitFx';
import { isShortcutBlocked } from './keyboard';
import { motionMs } from './motion';
import { useResolvedTheme } from './useTheme';
import { LS_GRAPH_TIPS_HIDDEN, readPref, writePref } from '../store/prefs';

// React Flow 標準UI（コントロール/ミニマップ/支援技術向け説明）の日本語化。参照を固定するためモジュール定数。
const DIRECTION_LABEL: Record<string, string> = { up: '上', down: '下', left: '左', right: '右' };
const RF_ARIA_LABELS: Partial<AriaLabelConfig> = {
  'node.a11yDescription.default':
    'Enter または Space でタスクを選択。Delete で削除、Escape でキャンセル。',
  'node.a11yDescription.keyboardDisabled':
    'Enter または Space でタスクを選択し、矢印キーで移動。Delete で削除、Escape でキャンセル。',
  'node.a11yDescription.ariaLiveMessage': ({ direction, x, y }) =>
    `選択したタスクを${DIRECTION_LABEL[direction] ?? direction}へ移動しました。新しい位置 x: ${x}, y: ${y}`,
  'edge.a11yDescription.default':
    'Enter または Space で依存関係を選択。Delete で削除、Escape でキャンセル。',
  'controls.ariaLabel': '表示操作',
  'controls.zoomIn.ariaLabel': '拡大',
  'controls.zoomOut.ariaLabel': '縮小',
  'controls.fitView.ariaLabel': '全体を表示',
  'controls.interactive.ariaLabel': '編集ロックの切替',
  'minimap.ariaLabel': 'ミニマップ',
  'handle.ariaLabel': '依存関係をつなぐハンドル',
};

// 俯瞰グリッド整列（§2.10/デザイン刷新）: 表示がすべて集約ノード（＝WBS群の俯瞰）のとき、
// LR依存チェーンだと横長になり fitView が極端に縮小→ノードが判読不能になる。WBS自然順に、
// 同じ親 WBS の直下を 1 つの「ラン」として新しい行から左詰めに敷き詰める（列数で折り返し、
// 第1階層が変わる所は行間を広げる）。読める倍率で全群が一望でき、開いた中身は元のカードの位置にまとまる。
// 集約は非永続の表示専用ノードなので座標を差し替えても実データ（タスク位置）に影響しない。
// タスクを含む表示は、自動配置（下の view）でカードがあるときに同じ WBS 順の配置を使う。
// 列幅は固定、行の高さは名称の行数による各カードの高さ見積り（その行で最大のもの）に合わせて重なりを防ぐ。
const OVR_CW = 208;
const OVR_GAP_Y = 28; // 行間
const OVR_GROUP_GAP_Y = 24; // 第1階層が変わるときに行間へ足す余白
const OVR_HEAD_H = 40; // 第1階層の見出しの高さ（見出しの下に 8 の余白を残して描く）
const DELETE_KEYS = ['Delete', 'Backspace'];

// 第1階層（開いた最上位 WBS）の見出し。color は群の主な部門色。
interface GroupHead {
  key: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

// 表示ノードの見出し群（WBS の先頭 depth セグメント。既定は第1階層。WBS なしは ''）。
// 表示範囲の外とのつながり（ext::）は見出しの対象外（''）。
function topOf(n: VisibleNode, depth = 1): string {
  if (n.kind === 'aggregate' && n.external) return '';
  const code = n.kind === 'aggregate' ? n.prefix : n.task.wbsCode || '';
  return code.split('.').filter(Boolean).slice(0, depth).join('.');
}

// 見出しを付ける群: 表示中の最上位 WBS のうち、その最上位のカード自体が表示されているものは除く。
function headTops(vnodes: VisibleNode[], depth = 1): Set<string> {
  const tops = new Set<string>();
  const cards = new Set<string>();
  for (const n of vnodes) {
    const t = topOf(n, depth);
    if (!t) continue;
    tops.add(t);
    if (n.kind === 'aggregate' && n.prefix === t) cards.add(t);
  }
  for (const t of cards) tops.delete(t);
  return tops;
}

// 配置の見出し枠に、ラベルと部門色（群の集約は構成数、タスクは 1 件ずつ数えて最多の部門）を付ける。
function toGroupHeads(
  vnodes: VisibleNode[],
  raw: WbsGroupHeader[],
  names?: Record<string, string>,
  depth = 1,
): GroupHead[] {
  if (raw.length === 0) return [];
  const sums = new Map<string, DisciplineBreakdown>();
  for (const n of vnodes) {
    const t = topOf(n, depth);
    if (!t) continue;
    let s = sums.get(t);
    if (!s) {
      s = { E: 0, P: 0, C: 0, OTHER: 0 };
      sums.set(t, s);
    }
    if (n.kind === 'aggregate') {
      s.E += n.disc.E;
      s.P += n.disc.P;
      s.C += n.disc.C;
      s.OTHER += n.disc.OTHER;
    } else s[n.task.discipline] += 1;
  }
  return raw.map((h) => ({
    ...h,
    label: wbsLabel(h.key, names),
    color: DISC_COLOR_ON[dominantDiscipline(sums.get(h.key) ?? { E: 0, P: 0, C: 0, OTHER: 0 })],
  }));
}

// 見出しの「たたむ」: その第1階層を 1 枚のカードへたたむ（表示の操作なので閲覧専用でも使える）。
function foldGroup(key: string): void {
  const s = useApp.getState();
  if (!s.viewSpec.collapsedWbs.includes(key)) s.toggleCollapse(key);
}

// 全集約の俯瞰をグリッド整列した表示ノードと見出し。詰められない表示（集約以外を含む・件数が範囲外）は null。
function gridPackOverview(
  vnodes: VisibleNode[],
  names?: Record<string, string>,
  depth = 1,
): { nodes: VisibleNode[]; heads: GroupHead[] } | null {
  if (vnodes.length < 2 || vnodes.length > 400) return null;
  const aggs = vnodes.filter((n): n is VisibleAggregateNode => n.kind === 'aggregate');
  if (aggs.length !== vnodes.length) return null;
  const sorted = aggs.sort((a, b) => naturalWbsCompare(a.prefix, b.prefix));
  const { pos, headers } = wbsGridLayoutEx(
    sorted.map((n) => ({ id: n.id, key: n.prefix, w: AGG_CARD_W, h: aggCardHeight(n.prefix, names) })),
    {
      cols: Math.max(1, Math.round(Math.sqrt(sorted.length * 1.7))), // 横長バイアスで一望しやすく
      cellW: OVR_CW,
      gapY: OVR_GAP_Y,
      groupGapY: OVR_GROUP_GAP_Y,
      headerH: OVR_HEAD_H,
      headers: headTops(sorted, depth),
      groupDepth: depth,
    },
  );
  return {
    nodes: sorted.map((n) => ({ ...n, position: pos[n.id] })),
    heads: toGroupHeads(sorted, headers, names, depth),
  };
}

// 表示専用の自動配置（配置=自動）: 表示中のノードだけを実寸で左→右に並べ直す。保存位置は変えない。
// 400 を超える表示は従来どおり保存位置（dagre 同期計算の負荷と判読性の上限）。
const AUTO_LAYOUT_MAX = 400;
const MANY_NODES_THRESHOLD = 300;
const READABLE_ZOOM = 0.6; // LOD (<0.4) より上で文字が読める倍率
const FIT_MAX_ZOOM = 1; // 少数ノードでも等倍より拡大しない
const FIT_PAD = 40;
const TOP_OVERLAY = 56; // ConnectBar 等の上部オーバーレイ分
const TOP_OVERLAY_SCOPED = 96; // 表示範囲のパンくず（ScopeBar）が加わるとき
const RELAYOUT_WIDTH_RATIO = 0.2; // ウィンドウ幅がこの割合を超えて変わったら自動配置の列数を取り直す
const RELAYOUT_DEBOUNCE_MS = 300;
const CANVAS_TIPS = '空白をダブルクリックで作成 · ハンドルをドラッグで依存関係をつなぐ · キー操作は「？ 使い方」';
const KEEP_PAD = 24; // 隠れた選択タスクを戻すときの縁からの余白
const REVEAL_MAX_AGE_MS = 3000; // 展開から経過したら移動・強調を行わない（保留が残った場合の取りこぼし防止）
// [start, start+size] が [min, max] からはみ出していれば、余白 pad を付けて収める移動量（収まらなければ始端を合わせる）。
function shiftInto(start: number, size: number, min: number, max: number, pad: number): number {
  if (start >= min && start + size <= max) return 0;
  if (size > max - min - 2 * pad || start < min) return min + pad - start;
  return max - pad - (start + size);
}
function autoNodeSize(n: VisibleNode, names?: Record<string, string>): { w: number; h: number } {
  // 集約カードは名称・上位名称が最大2行ずつで高さが変わるため、文字幅から見積もる（layout/aggCardSize.ts）。
  if (n.kind === 'aggregate') return { w: AGG_CARD_W, h: aggCardHeight(n.prefix, names) };
  return n.task.isMilestone ? { w: 160, h: 80 } : { w: 186, h: 72 };
}
// WBS 順配置の項目。タスクは自身の wbsCode 直下に属する（開いた WBS の直下タスクを下位カードと同じランにする）。
function wbsGridItem(n: VisibleNode, names?: Record<string, string>): WbsGridItem {
  const size = autoNodeSize(n, names);
  if (n.kind === 'aggregate') return { id: n.id, key: n.prefix, ...size };
  const code = n.task.wbsCode || '';
  return { id: n.id, key: code, parent: code, name: n.task.name, ...size };
}

interface AutoBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function boundsOf(nodes: VisibleNode[], names?: Record<string, string>): AutoBounds | null {
  if (nodes.length === 0) return null;
  const b: AutoBounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const n of nodes) {
    const s = autoNodeSize(n, names);
    b.minX = Math.min(b.minX, n.position.x);
    b.minY = Math.min(b.minY, n.position.y);
    b.maxX = Math.max(b.maxX, n.position.x + s.w);
    b.maxY = Math.max(b.maxY, n.position.y + s.h);
  }
  return b;
}

// 開いた WBS（prefix）の中身として表示されているノード（配下の集約カードと配下のタスク）の id。
function revealedIds(nodes: VisibleNode[], prefix: string): string[] {
  const ids: string[] = [];
  for (const n of nodes) {
    const under =
      n.kind === 'aggregate' ? n.prefix !== prefix && isWbsPrefix(prefix, n.prefix) : isWbsPrefix(prefix, n.task.wbsCode);
    if (under) ids.push(n.id);
  }
  return ids;
}

// 描画に使う表示ノードと、自動配置の状態（auto=自動配置中 / overLimit=自動を要求したが上限超で保存位置 /
// packed=俯瞰のグリッド整列 / grid=WBS 順グリッドの配置）と、その第1階層の見出し。
interface GraphView {
  nodes: VisibleNode[];
  auto: boolean;
  packed: boolean;
  grid: boolean;
  gen: number;
  overLimit: boolean;
  bounds: AutoBounds | null;
  headers: GroupHead[];
}

// 再生成で React Flow の選択フラグが消えると onSelectionChange({}) が走り、ストアの選択まで
// 解除されるため、id が残る要素の選択状態を引き継ぐ。
function keepSelected<T extends { id: string; selected?: boolean }>(prev: T[], next: T[]): T[] {
  const sel = new Set(prev.filter((x) => x.selected).map((x) => x.id));
  return sel.size ? next.map((x) => (sel.has(x.id) ? { ...x, selected: true } : x)) : next;
}

// ノードは選択状態に加えて React Flow の測定済み寸法(measured)も引き継ぐ。再生成で寸法が消えると
// ノードが未測定扱い(visibility:hidden)になり、ResizeObserver の再通知が render にまとめられて
// 取りこぼされた場合に不可視のまま残るため。
function keepNodeRuntime(prev: Node<RFNodeData>[], next: Node<RFNodeData>[]): Node<RFNodeData>[] {
  const old = new Map(prev.map((n) => [n.id, n]));
  return next.map((n) => {
    const p = old.get(n.id);
    if (!p || (!p.measured && !p.selected)) return n;
    return { ...n, ...(p.measured ? { measured: p.measured } : {}), ...(p.selected ? { selected: true } : {}) };
  });
}

// 展開直後の強調対象に CSS クラスを付ける（それ以外はクラスなし）。
function withFlash(nodes: Node<RFNodeData>[], ids: Set<string> | null): Node<RFNodeData>[] {
  return ids ? nodes.map((n) => (ids.has(n.id) ? { ...n, className: 'just-revealed' } : n)) : nodes;
}

function FocusBar() {
  const focus = useApp((s) => s.viewSpec.focus);
  const name = useApp((s) => (s.viewSpec.focus ? nameOf(s.viewSpec.focus.taskId) : ''));
  const scoped = useApp((s) => !!s.viewSpec.scopeWbs);
  if (!focus) return null;
  const mode = focus.mode || 'isolate';
  const setRange = (up: number, down: number) => useApp.getState().setFocusRange(up, down);
  const stepper = (label: string, val: number, on: (v: number) => void) => (
    <span className="focus-step">
      {label}
      <button className="btn" title="1世代減らす" onClick={() => on(Math.max(0, val - 1))}>
        −
      </button>
      <b>{val}</b>
      <button className="btn" title="1世代増やす" onClick={() => on(val + 1)}>
        ＋
      </button>
      世代
    </span>
  );
  return (
    <div className={'focusbar' + (scoped ? ' below-scope' : '')}>
      <span>
        <b>{name}</b> の関係タスク（{mode === 'highlight' ? 'ハイライト' : '抽出'}）
      </span>
      {stepper('上流', focus.up ?? 2, (v) => setRange(v, focus.down ?? 2))}
      {stepper('下流', focus.down ?? 2, (v) => setRange(focus.up ?? 2, v))}
      <span className="focus-modes">
        <button
          className={'btn' + (mode === 'highlight' ? ' on' : '')}
          title="全体を残して関係タスクを強調"
          onClick={() => useApp.getState().setFocusMode('highlight')}
        >
          ハイライト
        </button>
        <button
          className={'btn' + (mode === 'isolate' ? ' on' : '')}
          title="関係タスクだけを抽出表示"
          onClick={() => {
            useApp.getState().setFocusMode('isolate');
            useApp.getState().fit();
          }}
        >
          抽出
        </button>
      </span>
      <button className="btn" onClick={() => useApp.getState().clearFocus()}>
        解除 (Esc)
      </button>
    </div>
  );
}

// 表示範囲（この工程だけ表示）のパンくず: 全体 › 上位の工程 › いまの工程。上位をクリックするとその工程へ移る。
function ScopeBar() {
  const scope = useApp((s) => s.viewSpec.scopeWbs ?? '');
  const names = useApp((s) => s.project.wbsNames);
  const tasks = useApp((s) => s.tasks);
  const count = useMemo(
    () => (scope ? tasks.filter((t) => isWbsPrefix(scope, t.wbsCode || '')).length : 0),
    [tasks, scope],
  );
  if (!scope) return null;
  const ancestors = wbsPath(scope).slice(0, -1);
  const clear = () => useApp.getState().clearScope();
  return (
    <div className="scopebar" data-testid="scopebar" role="navigation" aria-label="表示範囲">
      <span className="scope-label">表示範囲:</span>
      <button className="scope-crumb" data-testid="scope-crumb-root" onClick={clear}>
        全体
      </button>
      {ancestors.map((p) => (
        <Fragment key={p}>
          <span className="scope-sep" aria-hidden="true">
            ›
          </span>
          <button
            className="scope-crumb"
            data-testid={'scope-crumb-' + p}
            title={wbsLabel(p, names)}
            onClick={() => useApp.getState().enterScope(p)}
          >
            {wbsLabel(p, names)}
          </button>
        </Fragment>
      ))}
      <span className="scope-sep" aria-hidden="true">
        ›
      </span>
      <b className="scope-current" title={wbsLabel(scope, names)}>
        {wbsLabel(scope, names)}
      </b>
      <span className="scope-count">（{count.toLocaleString()} タスク）</span>
      <button className="btn" data-testid="scope-clear" title="表示範囲を解除して全体を表示" onClick={clear}>
        全体に戻る
      </button>
    </div>
  );
}

// つなぐモードのツールバー＋状態ヒント（クリックで接続/切断・電撃演出つき）。
// 配置（自動｜保存）もここに置く＝上部のビュー切替ツールバーを広げない。
function ConnectBar({
  overLimit,
  heads,
  onJump,
}: {
  overLimit?: boolean;
  heads: GroupHead[];
  onJump: (key: string) => void;
}) {
  const connectMode = useApp((s) => s.connectMode);
  const connectSource = useApp((s) => s.connectSource);
  const srcName = useApp((s) => (s.connectSource ? nameOf(s.connectSource) : ''));
  const layoutMode = useApp(selectGraphLayout);
  const scoped = useApp((s) => !!s.viewSpec.scopeWbs);
  return (
    <div className="connectbar">
      <button
        className={'btn' + (connectMode ? ' on' : '')}
        data-testid="connect-toggle"
        onClick={() => useApp.getState().toggleConnectMode()}
        title="クリックで依存関係をつなぐ/切る（トラックパッド向け）"
      >
        🔗 つなぐ
      </button>
      <div className="layout-seg" role="group" aria-label="配置">
        <span className="layout-seg-label">配置</span>
        <button
          className={'btn' + (layoutMode === 'auto' ? ' on' : '')}
          aria-pressed={layoutMode === 'auto'}
          data-testid="layout-auto"
          title={`自動＝表示中のカードだけを見やすく並べ直す（保存位置は変えない）。表示 ${AUTO_LAYOUT_MAX} 件まで`}
          onClick={() => useApp.getState().setGraphLayout('auto')}
        >
          自動
        </button>
        <button
          className={'btn' + (layoutMode === 'saved' ? ' on' : '')}
          aria-pressed={layoutMode === 'saved'}
          data-testid="layout-saved"
          title="保存＝ドラッグや自動整列で保存した位置"
          onClick={() => useApp.getState().setGraphLayout('saved')}
        >
          保存
        </button>
        {layoutMode === 'auto' ? (
          <button
            className="btn layout-relayout"
            data-testid="layout-relayout"
            aria-label="配置をやり直す"
            title="配置をやり直す"
            onClick={() => useApp.getState().relayout()}
          >
            ↻
          </button>
        ) : null}
      </div>
      {heads.length >= 2 ? (
        <select
          className="wbs-jump"
          aria-label="工程へ移動"
          data-testid="wbs-jump"
          title={scoped ? '見出しへ移動' : '第1階層の見出しへ移動'}
          value=""
          onChange={(e) => onJump(e.target.value)}
        >
          <option value="">工程へ移動…</option>
          {heads.map((h) => (
            <option key={h.key} value={h.key}>
              {h.label}
            </option>
          ))}
        </select>
      ) : null}
      {overLimit && layoutMode === 'auto' ? (
        <span
          className="layout-note"
          data-testid="layout-overlimit"
          title={`自動配置は表示 ${AUTO_LAYOUT_MAX} 件まで。絞り込むか WBS でまとめると自動で並びます`}
        >
          {AUTO_LAYOUT_MAX}件超のため保存位置
        </span>
      ) : null}
      {connectMode ? (
        <span className="connect-hint" data-testid="connect-hint">
          {connectSource ? (
            <>
              <b>{srcName}</b> から → <b>終点をクリック</b>（既に依存関係があれば切る）
            </>
          ) : (
            <>始点のタスクをクリック</>
          )}
        </span>
      ) : null}
    </div>
  );
}

// 表示ノードが多すぎるときの案内（グラフ表示）。まとめる/絞り込む/ガントで見る、のどれかへ誘導する。
function ManyNodesBanner({ count, onDismiss }: { count: number; onDismiss: () => void }) {
  // 「一致のみ」＋絞り込み中は折り畳みが効かない（常に全展開）ので、WBS でまとめる案内は出さない。
  const canGroup = useApp((s) => !isFilterActive(s.viewSpec.filter) || s.viewSpec.displayMode === 'DIM');
  const scoped = useApp((s) => !!s.viewSpec.scopeWbs);
  return (
    <div className={'many-nodes-banner' + (scoped ? ' below-scope' : '')} data-testid="many-nodes-banner" role="status">
      <span>
        表示中のカードが <b>{count}</b> 件あります。見やすくするには：
      </span>
      {canGroup ? (
        <button
          className="btn"
          data-testid="many-nodes-group"
          title="WBS の上位階層ごとに集約して表示"
          onClick={() => useApp.getState().collapseAll()}
        >
          WBSでまとめる
        </button>
      ) : null}
      <button
        className="btn"
        data-testid="many-nodes-filter"
        title="絞り込みパネルを開く"
        onClick={() => useApp.getState().setFilterPanelOpen(true)}
      >
        絞り込む
      </button>
      <button
        className="btn"
        data-testid="many-nodes-gantt"
        title="ガントチャートで全体を見る"
        onClick={() => useApp.getState().setActiveView('gantt')}
      >
        ガントで見る
      </button>
      <button className="btn" data-testid="many-nodes-dismiss" aria-label="閉じる" title="閉じる" onClick={onDismiss}>
        ✕
      </button>
    </div>
  );
}

export function CanvasArea() {
  const viewSpec = useApp((s) => s.viewSpec);
  const connectMode = useApp((s) => s.connectMode);
  // 非表示中（他ビュー表示時）に Delete で選択ノードが消えないよう、グラフ表示時だけ有効化。
  const graphActive = useApp((s) => s.activeView === 'graph');
  const readOnly = useApp(selectReadOnly);
  const me = useApp((s) => s.me);
  const resolvedTheme = useResolvedTheme();
  const meHasTasks = useApp((s) => s.tasks.some((t) => t.assignee === s.me));
  const focus = viewSpec.focus;
  const rf = useReactFlow();
  const dragSrc = useRef<string | null>(null);
  // React Flow はマウント直後にも空の選択を通知する。グラフ上で選んだものが外れた時だけ
  // ストアの選択を解除し、他ビュー/概要から来た選択（検索ジャンプ・新規追加）を消さない。
  const rfHasSelection = useRef(false);

  // 表示パイプライン（CPM 注入済み・モジュールキャッシュで左パネルと共有、§2.6/§9.2）。
  const cpHighlight = useApp((s) => s.cpHighlight);
  const derived = useVisibleGraph();
  const lastDerived = useRef(derived);
  lastDerived.current = derived;

  // 俯瞰（全集約）ならグリッド整列した表示用ノードを使う（座標差し替えは集約のみ・非永続）。
  // それ以外で配置=自動のときは、表示中のノードだけを表示専用座標に並べ直す（保存位置は不変）。
  // WBS カード（集約）があり、フォーカス中でなければ WBS 順（開いた中身が元のカードの位置にまとまる）、
  // タスクだけの表示とフォーカス中は dagre による依存の流れに沿った並び。
  // 自動配置はキー（絞り込み/前後/表示モード/フォーカス/折り畳み/やり直し）が変わった時だけ再計算し、
  // 編集や選択では動かさない。ドラッグはこの座標を更新するだけで保存しない。
  const layoutMode = useApp(selectGraphLayout);
  const relayoutNonce = useApp((s) => s.relayoutNonce);
  const projectId = useApp((s) => s.project.id);
  // 集約カードの高さの見積りに使う。名称が変わっても再配置はしない（layoutKey には含めない）。
  const wbsNames = useApp((s) => s.project.wbsNames);
  // 前後の「抽出」中は依存の流れが主題なので WBS 順にしない（「ハイライト」は全体の位置を保つため WBS 順のまま）。
  const isolateFocus = !!focus && (focus.mode ?? 'isolate') === 'isolate';
  // 表示範囲（この工程だけ表示）: 見出しはその 1 つ下の階層でまとめ、上部にパンくずの分の余白を取る。
  const scopeWbs = viewSpec.scopeWbs ?? '';
  const groupDepth = scopeWbs ? wbsDepth(scopeWbs) + 1 : 1;
  const topOverlay = scopeWbs ? TOP_OVERLAY_SCOPED : TOP_OVERLAY;
  // 配置の列数をウィンドウ幅の変化で取り直すための世代（下の resize の effect が上げる）。
  const [widthNonce, setWidthNonce] = useState(0);
  const layoutKey = JSON.stringify({
    p: projectId,
    f: viewSpec.filter,
    me: viewSpec.me,
    bu: viewSpec.boundaryUp,
    bd: viewSpec.boundaryDown,
    dm: viewSpec.displayMode,
    fo: focus ? { t: focus.taskId, m: focus.mode ?? 'isolate', u: focus.up, d: focus.down } : null,
    c: viewSpec.collapsedWbs,
    sc: viewSpec.scopeWbs ?? null,
    n: relayoutNonce,
    w: widthNonce,
  });
  const autoCache = useRef<{
    key: string;
    pos: Map<string, Position>;
    gen: number;
    bounds: AutoBounds;
    heads: WbsGroupHeader[];
    grid: boolean;
  } | null>(null);
  const autoGen = useRef(0);
  // 自動配置を計算した時点のキャンバス幅とウィンドウ幅（幅の変化で取り直すかの判定に使う）。
  const layoutCw = useRef(0);
  const layoutWin = useRef(0);
  // 上限超（自動を要求したが保存位置で表示）でも、キーが変わるたびにフィットするための世代。
  const overCache = useRef<{ key: string; gen: number } | null>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  // 自動配置のノードをドラッグした位置（再配置のたび＝gen が変わるたびに無効）。
  const [moved, setMoved] = useState<{ gen: number; pos: Record<string, Position> } | null>(null);
  const view = useMemo<GraphView>(() => {
    const vnodes = derived.visibleNodes;
    const packed = gridPackOverview(vnodes, wbsNames, groupDepth);
    if (packed) {
      autoCache.current = null;
      return {
        nodes: packed.nodes,
        auto: false,
        packed: true,
        grid: true,
        gen: autoGen.current,
        overLimit: false,
        bounds: null,
        headers: packed.heads,
      };
    }
    if (layoutMode !== 'auto' || vnodes.length < 2) {
      autoCache.current = null;
      return { nodes: vnodes, auto: false, packed: false, grid: false, gen: autoGen.current, overLimit: false, bounds: null, headers: [] };
    }
    if (vnodes.length > AUTO_LAYOUT_MAX) {
      autoCache.current = null;
      if (!overCache.current || overCache.current.key !== layoutKey) {
        autoGen.current += 1;
        overCache.current = { key: layoutKey, gen: autoGen.current };
      }
      return {
        nodes: vnodes,
        auto: false,
        packed: false,
        grid: false,
        gen: overCache.current.gen,
        overLimit: true,
        bounds: null,
        headers: [],
      };
    }
    let cache = autoCache.current;
    if (!cache || cache.key !== layoutKey) {
      // 1 段の目安幅・1 列の目安高さ＝読める倍率で画面に収まる大きさ（画面が見えていないときは既定値）。再配置のキーには含めない。
      const cw = areaRef.current?.clientWidth ?? 0;
      const ch = areaRef.current?.clientHeight ?? 0;
      layoutCw.current = cw;
      layoutWin.current = window.innerWidth;
      const targetWidth = cw < 200 ? 1000 : Math.max(600, (cw - 2 * FIT_PAD) / READABLE_ZOOM);
      const targetHeight = ch < 200 ? 1200 : Math.max(500, (ch - 2 * FIT_PAD - topOverlay) / READABLE_ZOOM);
      // 集約カードがあり、前後の抽出中でなければ WBS 順に並べる（開いた中身が元のカードの位置にまとまる）。
      // カードがない表示（タスクだけ）と抽出中は、従来どおり依存の流れに沿って並べる。
      // 表示範囲の外とのつながり（ext::）は集約でも、これだけの表示では依存の流れに沿った並びにする。
      let pos: Record<string, Position>;
      let heads: WbsGroupHeader[] = [];
      let grid = false;
      if (!isolateFocus && vnodes.some((n) => n.kind === 'aggregate' && !n.external)) {
        const bias = Math.max(4, Math.round(Math.sqrt(vnodes.length * 1.7))); // 俯瞰と同じ横長バイアス
        const g = wbsGridLayoutEx(
          vnodes.map((n) => wbsGridItem(n, wbsNames)),
          {
            cols: Math.max(1, Math.min(Math.floor(targetWidth / OVR_CW), bias)),
            cellW: OVR_CW,
            gapY: OVR_GAP_Y,
            groupGapY: OVR_GROUP_GAP_Y,
            headerH: OVR_HEAD_H,
            headers: headTops(vnodes, groupDepth),
            groupDepth,
          },
        );
        pos = g.pos;
        heads = g.headers;
        grid = true;
      } else {
        pos = layoutSized(
          vnodes.map((n) => ({ id: n.id, ...autoNodeSize(n, wbsNames) })),
          derived.visibleEdges,
          { targetWidth, targetHeight },
        );
      }
      const bounds: AutoBounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (const n of vnodes) {
        const p = pos[n.id];
        if (!p) continue;
        const s = autoNodeSize(n, wbsNames);
        bounds.minX = Math.min(bounds.minX, p.x);
        bounds.minY = Math.min(bounds.minY, p.y);
        bounds.maxX = Math.max(bounds.maxX, p.x + s.w);
        bounds.maxY = Math.max(bounds.maxY, p.y + s.h);
      }
      // 見出しの枠も範囲に含める（最初の見出しまで見える位置へフィットする）。
      for (const h of heads) {
        bounds.minX = Math.min(bounds.minX, h.x);
        bounds.minY = Math.min(bounds.minY, h.y);
        bounds.maxX = Math.max(bounds.maxX, h.x + h.w);
        bounds.maxY = Math.max(bounds.maxY, h.y + h.h);
      }
      autoGen.current += 1;
      cache = { key: layoutKey, pos: new Map(Object.entries(pos)), gen: autoGen.current, bounds, heads, grid };
      autoCache.current = cache;
    }
    const pos = cache.pos;
    const mv = moved && moved.gen === cache.gen ? moved.pos : null;
    const nodes: VisibleNode[] = vnodes.map((n) => {
      const p = mv?.[n.id] ?? pos.get(n.id);
      return p ? { ...n, position: p } : n;
    });
    return {
      nodes,
      auto: true,
      packed: false,
      grid: cache.grid,
      gen: cache.gen,
      overLimit: false,
      bounds: cache.bounds,
      headers: toGroupHeads(vnodes, cache.heads, wbsNames, groupDepth),
    };
  }, [derived, layoutMode, layoutKey, moved, wbsNames, isolateFocus, groupDepth, topOverlay]);
  const displayNodes = view.nodes;
  const autoView = useRef<{
    auto: boolean;
    packed: boolean;
    overLimit: boolean;
    gen: number;
    bounds: AutoBounds | null;
    nodes: VisibleNode[];
    count: number;
    headers: GroupHead[];
  }>({
    auto: false,
    packed: false,
    overLimit: false,
    gen: 0,
    bounds: null,
    nodes: [],
    count: 0,
    headers: [],
  });
  autoView.current = {
    auto: view.auto,
    packed: view.packed,
    overLimit: view.overLimit,
    gen: view.gen,
    bounds: view.bounds,
    nodes: view.nodes,
    count: view.nodes.length,
    headers: view.headers,
  };

  // 通電エフェクト: 直前に接続したエッジを一時的に「energized」にして電撃アニメを走らせる。
  const lastConnected = useApp((s) => s.lastConnected);
  const [energized, setEnergized] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!lastConnected) return;
    setEnergized((prev) => new Set(prev).add(lastConnected.id));
    const t = setTimeout(() => {
      setEnergized((prev) => {
        const n = new Set(prev);
        n.delete(lastConnected.id);
        return n;
      });
    }, 1300);
    return () => clearTimeout(t);
  }, [lastConnected]);

  // 展開直後の強調: 開いた WBS の中身のカードを枠で強調する（CSS の .just-revealed）。
  // 解除（× / Esc）・別の展開や折り畳み・階層変更・絞り込み・プロジェクト切替まで残す。
  // 移動（フィット）は配置ごとの経路（自動配置・俯瞰・保存位置）が revealPending を受け取って行う。
  const lastExpanded = useApp((s) => s.lastExpanded);
  const [reveal, setReveal] = useState<{ prefix: string; ids: Set<string> } | null>(null);
  const showReveal = useCallback((prefix: string, ids: string[]) => setReveal({ prefix, ids: new Set(ids) }), []);
  const clearReveal = useCallback(() => setReveal(null), []);
  // キーボード（Esc）のハンドラは一度だけ登録するため、強調中かどうかは ref 経由で読む。
  const revealRef = useRef(false);
  useEffect(() => {
    revealRef.current = reveal !== null;
  }, [reveal]);
  const revealIds = reveal?.ids ?? null;
  const revealPending = useRef<{ prefix: string; at: number } | null>(null);
  // 見出しの「たたむ」の保留: 再配置後に全体へ戻さず、たたんだカードへ移動する。
  const foldPending = useRef<{ id: string; at: number } | null>(null);
  // 初期値を現在の値にして、マウント時・プロジェクト切替時に過去の展開で発火しないようにする。
  const seenExpandAt = useRef(lastExpanded?.at ?? 0);

  // 選択・ホバー中のカードにつながる依存の線を強調し、それ以外を薄くする（emphasizeEdges）。
  // ホバーは通り過ぎだけで線が点滅しないよう 100ms 遅らせる。前後の強調中はそちらの強調を優先する。
  const selectedNodeId = useApp((s) => s.selection.taskId ?? s.selection.aggId ?? null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onNodeMouseEnter = useCallback((_e: unknown, node: Node) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null;
      setHoverId(node.id);
    }, 100);
  }, []);
  const onNodeMouseLeave = useCallback(() => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    setHoverId(null);
  }, []);
  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    },
    [],
  );
  // 他ビューへ切り替えたあとにホバーが残らないようにする。
  useEffect(() => {
    if (!graphActive) setHoverId(null);
  }, [graphActive]);
  const activeId = useMemo(() => {
    if (focus) return null;
    const shown = (id: string | null) => (id !== null && displayNodes.some((n) => n.id === id) ? id : null);
    return shown(hoverId) ?? shown(selectedNodeId);
  }, [focus, hoverId, selectedNodeId, displayNodes]);
  // 依存関係の線の読み上げ用に、カードの id → 名前を引けるようにする（O(n)。線の数だけ引く）。
  const nodeNames = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of derived.visibleNodes) m.set(n.id, nodeNameOf(n, wbsNames));
    return m;
  }, [derived, wbsNames]);
  const baseEdges = useMemo(
    () => withEdgeAriaLabels(toRFEdges(derived.visibleEdges, energized), (id) => nodeNames.get(id)),
    [derived, energized, nodeNames],
  );

  const [nodes, setNodes] = useState<Node<RFNodeData>[]>(() => toRFNodes(displayNodes, wbsNames));
  const [edges, setEdges] = useState<Edge[]>(() => emphasizeEdges(baseEdges, activeId));
  useEffect(() => {
    setNodes((prev) => keepNodeRuntime(prev, withFlash(toRFNodes(displayNodes, wbsNames), revealIds)));
  }, [displayNodes, revealIds, wbsNames]);
  useEffect(() => {
    setEdges((prev) => keepSelected(prev, emphasizeEdges(baseEdges, activeId)));
  }, [baseEdges, activeId]);

  // フィルタ/前後/表示モードが変わったら、結果へ滑らかに自動フィット（余白に迷子にならない）。
  // タスク編集では発火しない（フィルタ状態のキーだけを監視）。
  const filterKey = JSON.stringify({
    f: viewSpec.filter,
    bu: viewSpec.boundaryUp,
    bd: viewSpec.boundaryDown,
    dm: viewSpec.displayMode,
    fo: viewSpec.focus?.taskId ?? null,
  });
  // 折り畳み・絞り込み・プロジェクトが変わったら強調を解除する（マウント時は何もしない）。
  // 展開で付ける新しい強調は 90ms 後のタイマーで設定されるため、この解除より必ず後になる（競合しない）。
  const revealResetKey = JSON.stringify({ c: viewSpec.collapsedWbs, f: filterKey, p: projectId });
  const prevRevealResetKey = useRef(revealResetKey);
  useEffect(() => {
    if (prevRevealResetKey.current === revealResetKey) return;
    prevRevealResetKey.current = revealResetKey;
    setReveal(null);
  }, [revealResetKey]);
  // 表示中ノードへフィットする。画面に収めると文字が読めない大きさ（< READABLE_ZOOM）になるときは
  // 読める倍率に留め、はみ出す向きは左端・上端を、収まる向きは中央を合わせる。拡大は FIT_MAX_ZOOM まで。
  // 俯瞰のグリッド整列・上限超は全体が見えることを優先して従来どおり fitView する。
  // 「全体を表示」（F・ツールバー）と整列後は常に fitView（明示的な全体表示）。
  // target を渡したときは、配置の種類によらずその範囲へ同じ読める倍率の規則でフィットする（展開後の移動用）。
  const fitReadable = useCallback(
    (duration = 500, target?: AutoBounds) => {
      const v = autoView.current;
      const el = areaRef.current;
      const ms = motionMs(duration);
      const b =
        target ??
        (v.auto ? v.bounds : v.packed || v.overLimit ? null : boundsOf(v.nodes, useApp.getState().project.wbsNames));
      const cw = el?.clientWidth ?? 0;
      const ch = el?.clientHeight ?? 0;
      if (!el || !b || cw < 200 || ch < 200) {
        rf.fitView({ duration: ms, padding: 0.22 });
        return;
      }
      const W = Math.max(1, b.maxX - b.minX);
      const H = Math.max(1, b.maxY - b.minY);
      const overlay = useApp.getState().viewSpec.scopeWbs ? TOP_OVERLAY_SCOPED : TOP_OVERLAY;
      const availW = cw - 2 * FIT_PAD;
      const availH = ch - 2 * FIT_PAD - overlay;
      const zoom = Math.min(FIT_MAX_ZOOM, Math.max(READABLE_ZOOM, Math.min(availW / W, availH / H)));
      const x = FIT_PAD + Math.max(0, (availW - W * zoom) / 2) - b.minX * zoom;
      const y = FIT_PAD + overlay + Math.max(0, (availH - H * zoom) / 2) - b.minY * zoom;
      rf.setViewport({ x, y, zoom }, { duration: ms });
    },
    [rf],
  );

  // 強調中の中身（いま表示されているカード）が画面に入るように移動する。
  const goReveal = useCallback(() => {
    if (!reveal) return;
    const b = boundsOf(
      autoView.current.nodes.filter((n) => reveal.ids.has(n.id)),
      useApp.getState().project.wbsNames,
    );
    if (b) fitReadable(500, b);
  }, [reveal, fitReadable]);

  // 見出し（第1階層、表示範囲の中では 1 つ下の階層）へ移動する: 見出しとその群のカードが画面に入る範囲へ（読める倍率を下回るなら見出し側を上端に合わせる）。
  const jumpTo = useCallback(
    (key: string) => {
      const v = autoView.current;
      const h = v.headers.find((x) => x.key === key);
      if (!h) return;
      const names = useApp.getState().project.wbsNames;
      const scope = useApp.getState().viewSpec.scopeWbs;
      const depth = scope ? wbsDepth(scope) + 1 : 1;
      const b: AutoBounds = { minX: h.x, minY: h.y, maxX: h.x + h.w, maxY: h.y + h.h };
      for (const n of v.nodes) {
        if (topOf(n, depth) !== key) continue;
        const s = autoNodeSize(n, names);
        b.minX = Math.min(b.minX, n.position.x);
        b.minY = Math.min(b.minY, n.position.y);
        b.maxX = Math.max(b.maxX, n.position.x + s.w);
        b.maxY = Math.max(b.maxY, n.position.y + s.h);
      }
      fitReadable(500, b);
    },
    [fitReadable],
  );

  // 保留中の展開（開いた WBS）を取り出して消す。中身が表示されていれば、その id と範囲を返す。
  // 古い保留（他ビュー表示中などで取りこぼしたもの）は無視する。
  const takeReveal = useCallback((): { prefix: string; ids: string[]; bounds: AutoBounds } | null => {
    const r = revealPending.current;
    revealPending.current = null;
    if (!r || Date.now() - r.at > REVEAL_MAX_AGE_MS) return null;
    const all = autoView.current.nodes;
    const ids = revealedIds(all, r.prefix);
    const set = new Set(ids);
    const bounds = boundsOf(
      all.filter((n) => set.has(n.id)),
      useApp.getState().project.wbsNames,
    );
    return bounds ? { prefix: r.prefix, ids, bounds } : null;
  }, []);

  // 保留中の「たたむ」を取り出して消す。たたんだカードが表示されていれば、その範囲を返す。
  const takeFold = useCallback((): AutoBounds | null => {
    const f = foldPending.current;
    foldPending.current = null;
    if (!f || Date.now() - f.at > REVEAL_MAX_AGE_MS) return null;
    return boundsOf(
      autoView.current.nodes.filter((n) => n.id === f.id),
      useApp.getState().project.wbsNames,
    );
  }, []);

  // 展開の検知（マウント・プロジェクト切替では発火しない）。自動配置・上限超・俯瞰では、
  // それぞれのフィット（下）が保留を受け取る。保存位置ではここで開いた中身へ移動して強調する。
  useEffect(() => {
    if (!lastExpanded || lastExpanded.at === seenExpandAt.current) return;
    seenExpandAt.current = lastExpanded.at;
    revealPending.current = { prefix: lastExpanded.prefix, at: lastExpanded.at };
    const v = autoView.current;
    if (v.auto || v.overLimit || v.packed) return;
    const id = setTimeout(() => {
      const r = takeReveal();
      if (!r || useApp.getState().activeView !== 'graph') return;
      fitReadable(500, r.bounds);
      showReveal(r.prefix, r.ids);
    }, 90);
    return () => clearTimeout(id);
  }, [lastExpanded, takeReveal, fitReadable, showReveal]);

  const prevFilterKey = useRef(filterKey);
  useEffect(() => {
    if (prevFilterKey.current === filterKey) return;
    prevFilterKey.current = filterKey;
    // 自動配置中・上限超（保存位置）は、キー変化時の再フィット（下）に任せる（二重フィット防止）。
    // 0 件での fitView は React Flow が次にノードが出るまで保留し、後の自動配置の表示位置を上書きするため呼ばない。
    if (autoView.current.auto || autoView.current.overLimit || autoView.current.count === 0) return;
    const id = setTimeout(() => {
      if (useApp.getState().viewSpec.focus) rf.fitView({ duration: motionMs(500), padding: 0.22 });
      else fitReadable();
    }, 90);
    return () => clearTimeout(id);
  }, [filterKey, rf, fitReadable]);

  // 自動配置の再配置後は結果へフィット（フォーカス中は起点タスクへ）。上限超で保存位置のままでも、
  // キーが変わったら同様にフィットする。他ビュー表示中に再配置された場合は、グラフに戻ったときに行う。
  // 初回表示（fittedGen=-1）は即座に合わせ、既定ビューポートからのアニメーションを見せない。
  const autoOn = view.auto;
  const overLimit = view.overLimit;
  const layoutGen = view.gen;
  const fittedGen = useRef(-1);
  useEffect(() => {
    if (!(autoOn || overLimit) || !graphActive || fittedGen.current === layoutGen) return;
    const first = fittedGen.current < 0;
    const id = setTimeout(() => {
      fittedGen.current = layoutGen;
      const st = useApp.getState();
      // 展開直後は、開いた中身（集約カード・タスク）へ移動して強調する（フォーカスの中央寄せより優先）。
      const r = takeReveal();
      const folded = takeFold();
      if (r) {
        fitReadable(first ? 0 : 500, r.bounds);
        showReveal(r.prefix, r.ids);
      } else if (st.viewSpec.focus) st.runners.centerSelected?.();
      else fitReadable(first ? 0 : 500, folded ?? undefined);
    }, 90);
    return () => clearTimeout(id);
  }, [layoutGen, autoOn, overLimit, graphActive, fitReadable, takeReveal, takeFold, showReveal]);

  // 俯瞰（全集約のグリッド整列）は view.gen が変わらないため、展開・階層変更・再配置のたびにここで全体へフィットし直す。
  // 俯瞰でなくなったら null に戻し、後で俯瞰へ入ったときにもフィットする。グラフ非表示中は表示に戻ったときまで保留する。
  // マウント時の値で初期化し、初回表示のフィット（下の initFitted）と二重にならないようにする。
  const packKey = view.packed ? JSON.stringify({ c: viewSpec.collapsedWbs, n: relayoutNonce }) : null;
  const fittedPack = useRef<string | null>(packKey);
  useEffect(() => {
    if (packKey === null) {
      fittedPack.current = null;
      return;
    }
    if (!graphActive || fittedPack.current === packKey) return;
    const id = setTimeout(() => {
      fittedPack.current = packKey;
      takeFold(); // 俯瞰は全体を見せる（保留だけ消す）
      fitReadable(500);
      // 俯瞰は全カードが見えているので、中身へ寄らず全体を見せたまま強調だけ行う。
      const r = takeReveal();
      if (r) showReveal(r.prefix, r.ids);
    }, 90);
    return () => clearTimeout(id);
  }, [packKey, graphActive, fitReadable, takeReveal, takeFold, showReveal]);

  // 保存位置の初回表示・プロジェクト切替時のフィット（自動配置・上限超は上のフィットが行う）。
  // ReactFlow の fitView プロップは使わず、読める倍率の規則をここでも適用する。
  const hasNodes = displayNodes.length > 0;
  const initFitted = useRef<string | null>(null);
  useEffect(() => {
    if (!graphActive || !hasNodes || initFitted.current === projectId) return;
    if (autoView.current.auto || autoView.current.overLimit) {
      initFitted.current = projectId;
      return;
    }
    const id = setTimeout(() => {
      initFitted.current = projectId;
      const st = useApp.getState();
      if (st.viewSpec.focus) st.runners.centerSelected?.();
      else fitReadable(0);
    }, 90);
    return () => clearTimeout(id);
  }, [graphActive, hasNodes, projectId, fitReadable]);

  // 配置を「保存」へ戻したときは、保存位置へノードが戻るのでフィットし直す。
  const prevLayoutMode = useRef(layoutMode);
  useEffect(() => {
    const was = prevLayoutMode.current;
    prevLayoutMode.current = layoutMode;
    if (was !== 'auto' || layoutMode !== 'saved') return;
    const id = setTimeout(() => fitReadable(), 90);
    return () => clearTimeout(id);
  }, [layoutMode, fitReadable]);

  // 描画域のうち実際に見えている大きさ。狭い画面では詳細パネルがキャンバス右側に重なるため、その分を除く。
  const visibleArea = useCallback(() => {
    const el = areaRef.current;
    if (!el) return null;
    const a = el.getBoundingClientRect();
    let width = a.width;
    const insp = document.querySelector('.inspector');
    if (insp) {
      const r = insp.getBoundingClientRect();
      if (r.width > 0 && r.left > a.left && r.left < a.right - 1 && r.right >= a.right - 1) width = r.left - a.left;
    }
    return { width, height: a.height };
  }, []);

  // 選択タスクが詳細パネルや描画域の端で切れていたら、倍率を保ったまま見えるところまで最小限パンする。
  const ensureVisible = useCallback(
    (id: string) => {
      const v = visibleArea();
      const rn = rf.getNode(id);
      if (!v || !rn || v.width < 120 || v.height < 120) return;
      const { x, y, zoom } = rf.getViewport();
      const dx = shiftInto(rn.position.x * zoom + x, (rn.measured?.width ?? 186) * zoom, 0, v.width, KEEP_PAD);
      const dy = shiftInto(rn.position.y * zoom + y, (rn.measured?.height ?? 80) * zoom, 0, v.height, KEEP_PAD);
      if (dx || dy) rf.setViewport({ x: x + dx, y: y + dy, zoom }, { duration: motionMs(200) });
    },
    [rf, visibleArea],
  );

  // 詳細パネルや絞り込みを開いて描画域が狭まると、React Flow は左上を固定したまま切り詰めるため、
  // 端付近の選択タスクが隠れる。狭まったときに選択タスクを見える位置へ戻す。
  useEffect(() => {
    const el = areaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let prevW = el.clientWidth;
    let prevH = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const shrank = el.clientWidth < prevW || el.clientHeight < prevH;
      prevW = el.clientWidth;
      prevH = el.clientHeight;
      const s = useApp.getState();
      const id = s.selection.taskId ?? s.selection.aggId;
      if (shrank && id && s.activeView === 'graph') ensureVisible(id);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ensureVisible]);

  // ウィンドウ幅が大きく変わったら、自動配置の列数を取り直す（再配置後は上の fitReadable の effect がフィットする）。
  // 判定は window.innerWidth で行う: 詳細パネルや絞り込みの開閉で変わるのはキャンバス幅だけで、カードを動かさない。
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onResize = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const st = useApp.getState();
        const base = layoutWin.current;
        if (!autoCache.current || base <= 0 || selectGraphLayout(st) !== 'auto' || st.activeView !== 'graph') return;
        if (Math.abs(window.innerWidth - base) / base > RELAYOUT_WIDTH_RATIO) setWidthNonce((n) => n + 1);
      }, RELAYOUT_DEBOUNCE_MS);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (timer) clearTimeout(timer);
    };
  }, []);

  // グラフが見えていない間に配置した（キャンバス幅が不明で既定幅のまま）か、見えていない間にウィンドウ幅が大きく変わったときは、
  // 表示に戻ったときに配置を取り直す。マウント直後（最初の描画は幅が不明）もここで取り直す。
  useEffect(() => {
    if (!graphActive || !autoCache.current) return;
    const cw = areaRef.current?.clientWidth ?? 0;
    const base = layoutWin.current;
    const unmeasured = layoutCw.current < 200 && cw >= 200;
    const resized = base > 0 && Math.abs(window.innerWidth - base) / base > RELAYOUT_WIDTH_RATIO;
    if (unmeasured || resized) setWidthNonce((n) => n + 1);
  }, [graphActive]);

  // 1,500ノード超の表示は警告（§2.6 第一の防御）
  const warned = useRef(false);
  useEffect(() => {
    if (derived.stats.visible > 1500 && !warned.current) {
      warned.current = true;
      useApp
        .getState()
        .showToast(
          `この操作で${derived.stats.visible}件のカードが表示されます。絞り込むか、WBSでまとめてから表示してください（動作が重くなることがあります）`,
          true,
        );
    } else if (derived.stats.visible <= 1500) warned.current = false;
  }, [derived]);

  // 表示ノードが多すぎるときの案内。閉じた後は、件数が閾値以下に戻るまで再表示しない。
  const manyCount = derived.stats.visible;
  const [manyDismissed, setManyDismissed] = useState(false);
  useEffect(() => {
    if (manyCount <= MANY_NODES_THRESHOLD) setManyDismissed(false);
  }, [manyCount]);
  const dismissMany = useCallback(() => setManyDismissed(true), []);

  // 操作ヒント（初回向け）。閉じたら端末に記憶して以後は件数だけを出す。キー一覧は「？ 使い方」に集約。
  const [tipsHidden, setTipsHidden] = useState(() => readPref(LS_GRAPH_TIPS_HIDDEN) === '1');
  const hideTips = useCallback(() => {
    setTipsHidden(true);
    writePref(LS_GRAPH_TIPS_HIDDEN, '1');
  }, []);

  const onNodesChange = useCallback((ch: NodeChange<Node<RFNodeData>>[]) => setNodes((nds) => applyNodeChanges(ch, nds)), []);
  const onEdgesChange = useCallback((ch: EdgeChange<Edge>[]) => setEdges((eds) => applyEdgeChanges(ch, eds)), []);
  const onNodeDragStop = useCallback((_e: unknown, node: Node, dragged?: Node[]) => {
    if (autoView.current.auto) {
      // 自動配置の座標は表示専用: 次の再配置まで保持するだけで、保存（setPosition）はしない。
      const gen = autoView.current.gen;
      const upd: Record<string, Position> = {};
      for (const d of dragged && dragged.length ? dragged : [node]) upd[d.id] = { x: d.position.x, y: d.position.y };
      setMoved((prev) => ({ gen, pos: { ...(prev && prev.gen === gen ? prev.pos : {}), ...upd } }));
      return;
    }
    if (!node.id.startsWith('wbs::') && !node.id.startsWith('ext::')) useApp.getState().setPosition(node.id, node.position);
  }, []);

  const isValid = useCallback<IsValidConnection>(({ source, target }) => {
    if (!source || !target) return false;
    if (source.startsWith('wbs::') || target.startsWith('wbs::')) return false;
    if (source.startsWith('ext::') || target.startsWith('ext::')) return false;
    return canConnect(source, target, useApp.getState().dependencies).ok;
  }, []);
  const onConnect = useCallback(({ source, target }: Connection) => {
    if (!source || !target) return;
    if (source.startsWith('wbs::') || target.startsWith('wbs::')) return;
    if (source.startsWith('ext::') || target.startsWith('ext::')) return;
    useApp.getState().addDependencyChecked(source, target);
  }, []);
  const onConnectStart = useCallback((_e: unknown, p: { nodeId: string | null }) => {
    dragSrc.current = p.nodeId;
  }, []);
  const onConnectEnd = useCallback((e: MouseEvent | TouchEvent) => {
    const src = dragSrc.current;
    dragSrc.current = null;
    if (!src) return;
    const pt = 'changedTouches' in e ? e.changedTouches[0] : e;
    const el = document.elementFromPoint(pt.clientX, pt.clientY);
    const nodeEl = el && el.closest ? el.closest('.react-flow__node') : null;
    const tgt = nodeEl && nodeEl.getAttribute('data-id');
    if (!tgt || tgt === src) return;
    if (tgt.startsWith('ext::')) return;
    const s = useApp.getState();
    if (tgt.startsWith('wbs::')) {
      s.expandAggregate(tgt);
      s.showToast('集約カードを展開しました。タスク同士で依存関係をつないでください（集約カードには依存関係をつなげません）');
      return;
    }
    const chk = canConnect(src, tgt, s.dependencies);
    if (!chk.ok) s.showToast(explainReject(chk, s), true);
  }, []);

  const onSelectionChange = useCallback(({ nodes: sn, edges: se }: { nodes: Node[]; edges: Edge[] }) => {
    const empty = (!sn || !sn.length) && (!se || !se.length);
    if (empty) {
      if (rfHasSelection.current) useApp.getState().setSelection({});
      rfHasSelection.current = false;
      return;
    }
    rfHasSelection.current = true;
    if (sn && sn.length === 1) {
      const id = sn[0].id;
      if (id.startsWith('wbs::')) useApp.getState().setSelection({ aggId: id });
      else useApp.getState().setSelection({ taskId: id });
    } else if (se && se.length === 1) {
      useApp.getState().setSelection({ edgeId: se[0].id });
    }
  }, []);
  const onNodesDelete = useCallback((del: Node[]) => {
    const ids = del.filter((n) => !n.id.startsWith('wbs::')).map((n) => n.id);
    if (ids.length) useApp.getState().deleteTasks(ids);
  }, []);
  const onEdgesDelete = useCallback((del: Edge[]) => {
    const ids = del.map((e) => (e.data as { realId?: string } | undefined)?.realId).filter(Boolean) as string[];
    if (ids.length) useApp.getState().deleteDeps(ids);
  }, []);
  const onNodeDoubleClick = useCallback((_e: unknown, node: Node) => {
    if (node.id.startsWith('wbs::')) useApp.getState().expandAggregate(node.id);
    else if (node.id.startsWith('ext::')) {
      // 表示範囲の外とのつながり: その工程へ表示範囲を移す。
      const n = (node.data as RFNodeData).n;
      if (n.kind === 'aggregate' && n.prefix) useApp.getState().enterScope(n.prefix);
    } else useApp.getState().setEditing(node.id);
  }, []);
  // つなぐモード中のノードクリック＝接続/切断（通常の選択より優先）。
  const onNodeClick = useCallback(
    (_e: unknown, node: Node) => {
      if (useApp.getState().connectMode) useApp.getState().connectClick(node.id);
      // 選択で開いた詳細パネルに隠れないよう、描画後に見える位置へ寄せる。
      setTimeout(() => ensureVisible(node.id), 80);
    },
    [ensureVisible],
  );
  const onPaneDbl = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!(target.classList && target.classList.contains('react-flow__pane'))) return;
      const pos = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      useApp.getState().addTask({ position: pos });
    },
    [rf],
  );

  // runners 登録（ツールバー/キーボードから呼ぶ）
  useEffect(() => {
    const s = useApp.getState();
    s.setRunner('fitView', () => rf.fitView({ duration: motionMs(400), padding: 0.2 }));
    s.setRunner('createAtCenter', () => {
      const pos = rf.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
      useApp.getState().addTask({ position: pos });
    });
    // 選択タスクへセンタリング（ビュー間同期・§12.2。fitView はしない＝ズーム保持）。
    // 自動配置では表示座標が保存位置と異なるため、描画中ノードの位置を優先する。
    s.setRunner('centerSelected', () => {
      const st = useApp.getState();
      const id = st.selection.taskId;
      if (!id) return;
      const t = st.tasks.find((x) => x.id === id);
      const rn = rf.getNode(id);
      const pos = rn ? rn.position : t?.position;
      if (!pos) return;
      const w = rn?.measured?.width ?? 186;
      const h = rn?.measured?.height ?? 80;
      const zoom = Math.max(0.85, rf.getZoom());
      // 詳細パネルが重なる狭い画面では、見えている範囲の中央へ寄せる。
      const v = visibleArea();
      const full = areaRef.current?.clientWidth ?? 0;
      if (v && v.width >= 120 && v.width < full - 1) {
        const x = v.width / 2 - (pos.x + w / 2) * zoom;
        const y = v.height / 2 - (pos.y + h / 2) * zoom;
        rf.setViewport({ x, y, zoom }, { duration: motionMs(400) });
      } else rf.setCenter(pos.x + w / 2, pos.y + h / 2, { zoom, duration: motionMs(400) });
    });
    s.setRunner('layoutVisible', () => {
      const der = lastDerived.current;
      const pos = dagreLayout(der.visibleNodes, der.visibleEdges);
      const st = useApp.getState();
      const byId = new Map(st.tasks.map((t) => [t.id, t]));
      const updates: Record<string, { x: number; y: number }> = {};
      for (const vn of der.visibleNodes as VisibleNode[]) {
        const np = pos[vn.id];
        if (!np) continue;
        if (vn.kind === 'task') updates[vn.id] = np;
        else {
          const dx = np.x - vn.position.x;
          const dy = np.y - vn.position.y;
          for (const mid of vn.memberIds) {
            const mt = byId.get(mid);
            if (mt) updates[mid] = { x: mt.position.x + dx, y: mt.position.y + dy };
          }
        }
      }
      st.applyPositions(updates);
      setTimeout(() => rf.fitView({ duration: motionMs(400), padding: 0.2 }), 30);
      st.showToast('表示中のカードを整列しました（' + der.visibleNodes.length + '件）');
    });
  }, [rf, visibleArea]);

  // キーボード（§2.2）。インライン編集中は無効化。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isShortcutBlocked(e)) return;
      const s = useApp.getState();
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
        return;
      }
      if (meta && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        return;
      }
      if (meta) return;
      // 多ビュー: グラフがアクティブな時だけグラフ用ショートカットを処理（§12.2）。
      // Undo/Redo（meta+z）は上で先に処理済みなので全ビュー共通で効く。
      if (useApp.getState().activeView !== 'graph') return;
      switch (e.key) {
        case 'n':
        case 'N':
          e.preventDefault();
          s.runners.createAtCenter?.();
          break;
        case 'Tab':
          if (s.selection.taskId) {
            e.preventDefault();
            s.createSuccessor(s.selection.taskId);
          }
          break;
        case 'Enter':
          if (s.selection.taskId) {
            e.preventDefault();
            s.setEditing(s.selection.taskId);
          }
          break;
        case 'h':
        case 'H':
          if (s.selection.taskId) s.toggleFocus(s.selection.taskId);
          break;
        case 'e':
        case 'E':
          if (s.selection.aggId) s.expandAggregate(s.selection.aggId);
          break;
        case 's':
        case 'S': {
          const aggId = s.selection.aggId;
          if (aggId && aggId.startsWith('wbs::')) {
            e.preventDefault();
            s.enterScope(aggId.slice(5));
          }
          break;
        }
        case '[':
          s.incFocusDepth(-1);
          break;
        case ']':
          s.incFocusDepth(1);
          break;
        case 'f':
        case 'F':
          e.preventDefault();
          rf.fitView({ duration: motionMs(400), padding: 0.2 });
          break;
        case '1':
          s.setExpandLevel(1);
          break;
        case '2':
          s.setExpandLevel(2);
          break;
        case '3':
          s.setExpandLevel(3);
          break;
        case 'Escape':
          if (s.connectMode) s.toggleConnectMode(); // つなぐモードを最優先で終了
          else if (revealRef.current) setReveal(null); // 次に、開いた中身の強調を解除
          else s.escape();
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rf]);

  const st = derived.stats;
  // 強調中の中身のうち、いま表示されているカードの数（表示が変わって 0 になったらチップは出さない）。
  const revealCount = reveal ? displayNodes.reduce((k, n) => k + (reveal.ids.has(n.id) ? 1 : 0), 0) : 0;
  const revealText = reveal ? `「${wbsLabel(reveal.prefix, wbsNames)}」の中身 ${revealCount} 件を枠で表示中` : '';
  const showMany = manyCount > MANY_NODES_THRESHOLD && !manyDismissed && !focus && !connectMode;
  // フィルタで 0 件のとき、空の画面に案内を出す（「自分」で絞って 0 件＝担当部署の設定違いが典型）。
  const showEmpty = isFilterActive(viewSpec.filter) && st.visible === 0 && !focus;
  const usesMe = !!viewSpec.filter.assignees?.includes('@me') && !meHasTasks;
  return (
    <div
      ref={areaRef}
      className={
        'canvas-area' + (connectMode ? ' connect-mode' : '') + (view.grid && !focus ? ' wbs-grid' : '')
      }
      onDoubleClick={onPaneDbl}
    >
      {focus ? <FocusBar /> : null}
      {scopeWbs ? <ScopeBar /> : null}
      {showMany ? <ManyNodesBanner count={manyCount} onDismiss={dismissMany} /> : null}
      <ConnectBar overLimit={view.overLimit} heads={view.headers} onJump={jumpTo} />
      {showEmpty ? (
        <div
          className="graph-empty"
          data-testid="graph-empty"
          role="status"
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <p className="graph-empty-title">条件に一致するタスクはありません</p>
          {usesMe ? (
            <p className="graph-empty-hint">
              「自分（{me}）」が担当のタスクがありません。左パネルの <b>詳細設定 → あなたの担当部署</b>{' '}
              を、取り込んだデータの担当名（例: 部署名）に合わせてください。
            </p>
          ) : null}
          <div className="graph-empty-actions">
            {scopeWbs ? (
              <button
                className="btn"
                data-testid="scope-clear-empty"
                onClick={() => useApp.getState().clearScope()}
              >
                全体に戻る
              </button>
            ) : null}
            <button
              className="btn"
              data-testid="graph-empty-clear"
              onClick={() => {
                const s = useApp.getState();
                s.clearFilter();
                s.clearFocus();
              }}
            >
              すべて表示
            </button>
            <button
              className="btn"
              data-testid="graph-empty-filter"
              onClick={() => useApp.getState().setFilterPanelOpen(true)}
            >
              絞り込みを開く
            </button>
          </div>
        </div>
      ) : null}
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        connectionLineComponent={CircuitConnectionLine}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStop={onNodeDragStop}
        isValidConnection={isValid}
        onConnect={onConnect}
        onConnectStart={onConnectStart}
        onConnectEnd={onConnectEnd}
        onSelectionChange={onSelectionChange}
        onNodesDelete={onNodesDelete}
        onEdgesDelete={onEdgesDelete}
        onNodeClick={onNodeClick}
        onNodeDoubleClick={onNodeDoubleClick}
        onNodeMouseEnter={onNodeMouseEnter}
        onNodeMouseLeave={onNodeMouseLeave}
        onlyRenderVisibleElements
        snapToGrid
        snapGrid={[15, 15]}
        connectionRadius={30}
        deleteKeyCode={graphActive && !readOnly ? DELETE_KEYS : null}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        multiSelectionKeyCode={['Shift']}
        minZoom={0.05}
        maxZoom={2.5}
        proOptions={{ hideAttribution: true }}
        ariaLabelConfig={RF_ARIA_LABELS}
        colorMode={resolvedTheme}
      >
        <Background gap={18} size={1.2} color="var(--canvas-dot)" bgColor="var(--canvas-bg)" />
        <MiniMap
          pannable
          zoomable
          nodeColor={(nd) => {
            const n = (nd.data as RFNodeData)?.n;
            // CP 強調トグル ON の時だけ、CPタスク/CPを含む集約を赤系にする（本体カードと揃える）。
            if (n?.kind === 'task' && n.critical) return 'var(--crit)';
            if (n?.kind === 'aggregate') return cpHighlight && n.hasCritical ? 'var(--crit-soft)' : 'var(--neutral)';
            const disc =
              n?.kind === 'task' ? (n as { task: { discipline: Discipline } }).task.discipline : 'OTHER';
            return DISC_COLOR[disc] || DISC_COLOR.OTHER;
          }}
        />
        <Controls showInteractive={!readOnly} />
        {view.headers.length > 0 ? (
          <ViewportPortal>
            {view.headers.map((h) => {
              const title = `「${h.label}」を 1 枚のカードにたたむ`;
              return (
                <div
                  key={h.key}
                  className="wbs-group-head"
                  data-testid="wbs-group-head"
                  data-key={h.key}
                  style={{ transform: `translate(${h.x}px, ${h.y}px)`, width: h.w, height: h.h - 8 }}
                >
                  <span className="wbs-group-bar" style={{ background: h.color }} />
                  <span className="wbs-group-label" title={h.label}>
                    {h.label}
                  </span>
                  <button
                    type="button"
                    className="wbs-group-fold nodrag nopan"
                    data-testid="wbs-group-fold"
                    title={title}
                    aria-label={title}
                    onClick={(e) => {
                      e.stopPropagation();
                      foldPending.current = { id: `wbs::${h.key}`, at: Date.now() };
                      foldGroup(h.key);
                    }}
                  >
                    たたむ
                  </button>
                  {h.key !== scopeWbs ? (
                    <button
                      type="button"
                      className="wbs-group-scope nodrag nopan"
                      data-testid="wbs-group-scope"
                      title="この工程だけをグラフに表示（S）"
                      aria-label={`「${h.label}」だけをグラフに表示`}
                      onClick={(e) => {
                        e.stopPropagation();
                        useApp.getState().enterScope(h.key);
                      }}
                    >
                      この工程だけ
                    </button>
                  ) : null}
                </div>
              );
            })}
          </ViewportPortal>
        ) : null}
      </ReactFlow>
      <div className="canvas-status" data-testid="canvas-status">
        {reveal && revealCount > 0 ? (
          <span className="canvas-reveal" data-testid="canvas-reveal" role="status">
            <span className="canvas-reveal-text" title={revealText}>
              {revealText}
            </span>
            <button
              type="button"
              className="canvas-reveal-go"
              data-testid="canvas-reveal-go"
              title="開いた中身が画面に入るように移動"
              onClick={goReveal}
            >
              中身へ移動
            </button>
            <button
              type="button"
              className="canvas-tips-close"
              data-testid="canvas-reveal-clear"
              aria-label="強調を解除"
              title="強調を解除（Esc）"
              onClick={clearReveal}
            >
              ×
            </button>
          </span>
        ) : tipsHidden || readOnly ? null : (
          <span className="canvas-tips">
            <span className="canvas-tips-text" title={CANVAS_TIPS}>
              {CANVAS_TIPS}
            </span>
            <button
              type="button"
              className="canvas-tips-close"
              aria-label="操作ヒントを閉じる"
              title="今後は表示しない"
              onClick={hideTips}
            >
              ×
            </button>
          </span>
        )}
        <span className="canvas-count">
          表示 <b>{st.visible.toLocaleString()}</b> / 全 {st.total.toLocaleString()}
        </span>
      </div>
    </div>
  );
}
