// 左→右 DAG の dagre レイアウト本体（§2.5）。DOM 非依存＝メインスレッドと Worker で共用。
import * as dagreNS from '@dagrejs/dagre';
import type { VisibleNode, VisibleEdge } from '../domain';

const dagre: typeof import('@dagrejs/dagre') = (dagreNS as { default?: typeof import('@dagrejs/dagre') }).default || dagreNS;

const NODE_W = 186;
const NODE_H = 64;

export type PosMap = Record<string, { x: number; y: number }>;

export function layoutPositions(nodeIds: Iterable<string>, edges: Iterable<readonly [string, string]>): PosMap {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', ranksep: 80, nodesep: 40 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const id of nodeIds) g.setNode(id, { width: NODE_W, height: NODE_H });
  for (const [a, b] of edges) if (g.hasNode(a) && g.hasNode(b)) g.setEdge(a, b);
  dagre.layout(g);
  const pos: PosMap = {};
  for (const id of g.nodes()) {
    const nn = g.node(id);
    pos[id] = { x: nn.x - NODE_W / 2, y: nn.y - NODE_H / 2 };
  }
  return pos;
}

// 表示中サブグラフ（数百）をメインスレッド同期で整列。
export function dagreLayout(nodes: VisibleNode[], edges: VisibleEdge[]): PosMap {
  return layoutPositions(
    nodes.map((n) => n.id),
    edges.map((e) => [e.source, e.target] as const),
  );
}

export interface SizedNode {
  id: string;
  w: number;
  h: number;
}

export interface SizedLayoutOptions {
  // 1 段の目安幅(px)。有限値のとき、横に長い流れは段に折り返し、孤立ノードや成分は棚詰めでこの幅に収める。
  targetWidth?: number;
  // 1 列の目安の高さ(px)。有限値のとき、これより縦に長い成分は列を上詰めにし、長い列は複数列に折る。
  targetHeight?: number;
}

const RANK_GAP = 80; // ランク列どうしの横間隔（dagre の ranksep と同じ）
const NODE_GAP = 40; // 同じ列のノードの縦間隔（dagre の nodesep と同じ）
const SUBCOL_GAP = 40; // 長い列を折った列どうしの横間隔
const BAND_GAP = 100; // 折り返した段どうしの縦間隔
const COMP_GAP = 80; // つながりのまとまり（成分）どうしの間隔
const SINGLE_GAP_X = 40; // 孤立ノードのセル間隔（横）
const SINGLE_GAP_Y = 30; // 孤立ノードのセル間隔（縦）
const SHELF_ASPECT = 1.6; // 幅指定なしのとき、全体を横長（約 1.6:1）に近づける係数

interface Placed {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

// 配置済みの塊（原点 0,0 起点）。棚詰めの単位。
interface Block {
  items: Placed[];
  w: number;
  h: number;
  count: number;
  order: number;
}

function bboxOf(items: readonly Placed[]): { w: number; h: number } {
  let w = 0;
  let h = 0;
  for (const it of items) {
    w = Math.max(w, it.x + it.w);
    h = Math.max(h, it.y + it.h);
  }
  return { w, h };
}

// 1 つのつながり（成分）を dagre で左→右に並べ、左上を (0,0) に正規化する。
function layoutComponent(members: readonly SizedNode[], edges: readonly { source: string; target: string }[]): Placed[] {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', ranksep: 80, nodesep: 40 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of members) g.setNode(n.id, { width: n.w, height: n.h });
  for (const e of edges) g.setEdge(e.source, e.target);
  dagre.layout(g);
  const items = members.map((n) => {
    const nn = g.node(n.id);
    return { id: n.id, w: n.w, h: n.h, x: nn.x - n.w / 2, y: nn.y - n.h / 2 };
  });
  let minX = Infinity;
  let minY = Infinity;
  for (const it of items) {
    minX = Math.min(minX, it.x);
    minY = Math.min(minY, it.y);
  }
  for (const it of items) {
    it.x -= minX;
    it.y -= minY;
  }
  return items;
}

interface Band {
  items: Placed[];
  left: number;
  right: number;
  top: number;
  bottom: number;
}

// 配置済みノードをランク列（左→右）に分ける。
function rankColumns(items: readonly Placed[]): Placed[][] {
  const colMap = new Map<number, Placed[]>();
  for (const it of items) {
    const key = Math.round(it.x + it.w / 2); // LR では同じ段のノードは中心 x が揃う
    const col = colMap.get(key);
    if (col) col.push(it);
    else colMap.set(key, [it]);
  }
  return [...colMap.entries()].sort((a, b) => a[0] - b[0]).map(([, col]) => col);
}

// 縦に長い成分（大きな分岐・合流）は、dagre の縦位置揃えで空白だらけの長い列になるため、
// 列の順序（交差を減らした並び）を保ったまま上詰めにし、height を超える列は複数列に折る。
function compactColumns(items: Placed[], height: number): void {
  let x = 0;
  for (const col of rankColumns(items)) {
    col.sort((a, b) => a.y - b.y);
    let total = -NODE_GAP;
    for (const it of col) total += it.h + NODE_GAP;
    const per = Math.ceil(col.length / Math.max(1, Math.ceil(total / height)));
    for (let s = 0; s < col.length; s += per) {
      const chunk = col.slice(s, s + per);
      let cw = 0;
      for (const it of chunk) cw = Math.max(cw, it.w);
      let y = 0;
      for (const it of chunk) {
        it.x = x + (cw - it.w) / 2;
        it.y = y;
        y += it.h + NODE_GAP;
      }
      x += cw + SUBCOL_GAP;
    }
    x += RANK_GAP - SUBCOL_GAP;
  }
}

// 横に長い成分を、同じ段（ランク列）の集まりごとに width 以内へ折り返して縦に積む。
function wrapBands(items: Placed[], width: number): void {
  const bands: Band[] = [];
  let cur: Band | undefined;
  for (const col of rankColumns(items)) {
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (const it of col) {
      left = Math.min(left, it.x);
      right = Math.max(right, it.x + it.w);
      top = Math.min(top, it.y);
      bottom = Math.max(bottom, it.y + it.h);
    }
    if (cur && Math.max(cur.right, right) - Math.min(cur.left, left) <= width) {
      cur.items.push(...col);
      cur.left = Math.min(cur.left, left);
      cur.right = Math.max(cur.right, right);
      cur.top = Math.min(cur.top, top);
      cur.bottom = Math.max(cur.bottom, bottom);
    } else {
      cur = { items: [...col], left, right, top, bottom };
      bands.push(cur);
    }
  }
  let yOff = 0;
  for (const band of bands) {
    for (const it of band.items) {
      it.x -= band.left;
      it.y = it.y - band.top + yOff;
    }
    yOff += band.bottom - band.top + BAND_GAP;
  }
}

// 孤立ノード（辺なし）をグリッドに詰める。dagre に任せると 1 列に縦積みされて極端に縦長になるため。
function packSingletons(singles: readonly SizedNode[], width: number | undefined, order: number): Block {
  const n = singles.length;
  let maxW = 0;
  let maxH = 0;
  for (const s of singles) {
    maxW = Math.max(maxW, s.w);
    maxH = Math.max(maxH, s.h);
  }
  const cellW = maxW + SINGLE_GAP_X;
  const cellH = maxH + SINGLE_GAP_Y;
  const cols = Math.min(
    n,
    width !== undefined
      ? Math.max(1, Math.floor((width + SINGLE_GAP_X) / cellW))
      : Math.max(1, Math.ceil(Math.sqrt((SHELF_ASPECT * n * cellH) / cellW))),
  );
  const items = singles.map((s, i) => ({
    id: s.id,
    w: s.w,
    h: s.h,
    x: (i % cols) * cellW,
    y: Math.floor(i / cols) * cellH,
  }));
  const rows = Math.ceil(n / cols);
  return { items, w: cols * cellW - SINGLE_GAP_X, h: rows * cellH - SINGLE_GAP_Y, count: n, order };
}

// 表示専用の自動配置: ノードごとの実寸で並べる（保存位置は使わない・返り値は React Flow の左上座標）。
// つながり（成分）ごとに左→右へ並べ、孤立ノードはグリッドにまとめ、成分は棚詰めで targetWidth 付近に収める。
export function layoutSized(
  nodes: readonly SizedNode[],
  edges: readonly { source: string; target: string }[],
  opts?: SizedLayoutOptions,
): PosMap {
  const pos: PosMap = {};
  if (nodes.length === 0) return pos;
  const rawW = opts?.targetWidth;
  const T = typeof rawW === 'number' && Number.isFinite(rawW) ? rawW : undefined;
  const rawH = opts?.targetHeight;
  const TH = typeof rawH === 'number' && Number.isFinite(rawH) && rawH > 0 ? rawH : undefined;

  const index = new Map<string, number>();
  nodes.forEach((n, i) => {
    if (!index.has(n.id)) index.set(n.id, i);
  });
  // 存在しない端点・自己ループの辺は無視（弱連結成分は Union-Find で求める。根は常に最小添字）
  const links: { a: number; b: number; e: { source: string; target: string } }[] = [];
  for (const e of edges) {
    const a = index.get(e.source);
    const b = index.get(e.target);
    if (a !== undefined && b !== undefined && a !== b) links.push({ a, b, e });
  }
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (const { a, b } of links) {
    const ra = find(a);
    const rb = find(b);
    if (ra < rb) parent[rb] = ra;
    else if (rb < ra) parent[ra] = rb;
  }
  const groups = new Map<number, number[]>();
  nodes.forEach((_, i) => {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(i);
    else groups.set(r, [i]);
  });
  const groupEdges = new Map<number, { source: string; target: string }[]>();
  for (const { a, e } of links) {
    const r = find(a);
    const g = groupEdges.get(r);
    if (g) g.push(e);
    else groupEdges.set(r, [e]);
  }

  const blocks: Block[] = [];
  const singles: SizedNode[] = [];
  for (const [root, members] of groups) {
    if (members.length === 1) {
      singles.push(nodes[members[0]]);
      continue;
    }
    const items = layoutComponent(
      members.map((i) => nodes[i]),
      groupEdges.get(root) ?? [],
    );
    let box = bboxOf(items);
    if (TH !== undefined && box.h > TH) {
      compactColumns(items, TH);
      box = bboxOf(items);
    }
    if (T !== undefined && box.w > T) {
      wrapBands(items, T);
      box = bboxOf(items);
    }
    blocks.push({ items, w: box.w, h: box.h, count: members.length, order: root });
  }
  blocks.sort((a, b) => b.count - a.count || a.order - b.order);
  if (singles.length) blocks.push(packSingletons(singles, T, nodes.length));

  // 棚詰め: 大きい成分から左→右へ並べ、幅を超えたら次の段へ。孤立ノードのブロックは最後。
  let widest = 0;
  let area = 0;
  for (const b of blocks) {
    widest = Math.max(widest, b.w);
    area += (b.w + COMP_GAP) * (b.h + COMP_GAP) * SHELF_ASPECT;
  }
  const shelfW = T !== undefined ? Math.max(T, widest) : Math.max(widest, Math.sqrt(area));
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const b of blocks) {
    if (x > 0 && x + b.w > shelfW) {
      x = 0;
      y += rowH + COMP_GAP;
      rowH = 0;
    }
    for (const it of b.items) pos[it.id] = { x: it.x + x, y: it.y + y };
    x += b.w + COMP_GAP;
    rowH = Math.max(rowH, b.h);
  }
  return pos;
}

