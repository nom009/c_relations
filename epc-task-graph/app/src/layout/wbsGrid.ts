// WBS 順グリッド配置（表示専用・純関数）: 集約カードとタスクを WBS 自然順に並べ、同じ親 WBS の直下を
// 連続する「ラン」として新しい行から左詰めで置く。ランは列数で折り返し、第1階層が変わる所では行間を広げる。
// 開いた WBS の中身が元のカードの位置（兄弟の間）にひとまとまりで現れる。座標のみ返し、保存位置には触れない。
import { naturalWbsCompare } from '../domain/wbs';

export interface WbsGridItem {
  id: string;
  key: string; // WBS コード（'' = WBS なし）
  w: number;
  h: number;
  // 親 WBS。未指定なら key の末尾セグメントを除いたもの。タスクは自身の wbsCode 直下に属するため wbsCode を指定する。
  parent?: string;
  name?: string; // 同じ WBS 内の並び順（名称順）に使う
}

export interface WbsGridOptions {
  cols: number;
  cellW: number;
  gapY: number; // 行間
  groupGapY: number; // 群（既定は第1階層）が変わるランの手前に足す余白
  headerH?: number; // 群の見出しの高さ（0 または未指定なら見出しなし）
  headers?: ReadonlySet<string>; // 見出しを置く群（WBS の先頭 groupDepth セグメント）
  groupDepth?: number; // 群を決めるセグメント数（既定 1＝第1階層。表示範囲中は範囲の1つ下の階層）
}

// 群の見出しの枠（x, y は左上、w は群で最も右に伸びた行の端）
export interface WbsGroupHeader {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const NO_WBS = '\u0000none'; // WBS なしの項目は、どの WBS とも別の独立した群にする

interface Entry {
  item: WbsGridItem;
  parent: string;
  top: string;
  empty: boolean;
}

function toEntry(item: WbsGridItem, depth: number): Entry {
  const segs = item.key.split('.').filter(Boolean);
  if (segs.length === 0) return { item, parent: NO_WBS, top: NO_WBS, empty: true };
  const parent = item.parent !== undefined ? item.parent : segs.slice(0, -1).join('.');
  return { item, parent, top: segs.slice(0, depth).join('.'), empty: false };
}

function compareEntry(a: Entry, b: Entry): number {
  if (a.empty !== b.empty) return a.empty ? 1 : -1;
  const c = a.empty ? 0 : naturalWbsCompare(a.item.key, b.item.key);
  if (c !== 0) return c;
  // 同じ WBS の中はタスク一覧の既定の並び（名称 → id）に合わせる。
  const n = (a.item.name ?? '').localeCompare(b.item.name ?? '');
  if (n !== 0) return n;
  return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
}

export function wbsGridLayoutEx(
  items: WbsGridItem[],
  opts: WbsGridOptions,
): { pos: Record<string, { x: number; y: number }>; headers: WbsGroupHeader[] } {
  const cols = Number.isFinite(opts.cols) ? Math.max(1, Math.floor(opts.cols)) : 1;
  const headerH = opts.headerH !== undefined && Number.isFinite(opts.headerH) ? Math.max(0, opts.headerH) : 0;
  const groupDepth = opts.groupDepth !== undefined && Number.isFinite(opts.groupDepth) ? Math.max(1, Math.floor(opts.groupDepth)) : 1;
  const sorted = items.map((it) => toEntry(it, groupDepth)).sort(compareEntry);
  const pos: Record<string, { x: number; y: number }> = {};
  const headers: WbsGroupHeader[] = [];
  const seen = new Set<string>();
  let cur: WbsGroupHeader | null = null; // 今の群の見出し（見出しなしの群は null）
  let top = 0;
  let col = 0;
  let rowH = 0;
  let prev: Entry | null = null;
  for (const e of sorted) {
    const groupStart = prev === null || e.top !== prev.top;
    // 見出しは群の先頭で 1 度だけ。WBS なし（空キー）の項目には付けない。
    const heading = headerH > 0 && groupStart && !e.empty && opts.headers !== undefined && opts.headers.has(e.top) && !seen.has(e.top);
    if (prev !== null) {
      // 見出しのある群の行を、次の群の項目と共有しない。
      const newRun = e.parent !== prev.parent || heading || (groupStart && cur !== null);
      if (newRun || col >= cols) {
        top += rowH + opts.gapY;
        if (newRun && e.top !== prev.top) top += opts.groupGapY;
        col = 0;
        rowH = 0;
      }
    }
    if (heading) {
      seen.add(e.top);
      cur = { key: e.top, x: 0, y: top, w: 0, h: headerH };
      headers.push(cur);
      top += headerH;
    } else if (groupStart) {
      cur = null;
    }
    pos[e.item.id] = { x: col * opts.cellW, y: top };
    if (cur !== null) cur.w = Math.max(cur.w, col * opts.cellW + e.item.w);
    rowH = Math.max(rowH, e.item.h);
    col++;
    prev = e;
  }
  return { pos, headers };
}

export function wbsGridLayout(items: WbsGridItem[], opts: WbsGridOptions): Record<string, { x: number; y: number }> {
  return wbsGridLayoutEx(items, opts).pos;
}
