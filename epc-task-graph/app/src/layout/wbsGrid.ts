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
  groupGapY: number; // 第1階層が変わるランの手前に足す余白
}

const NO_WBS = '\u0000none'; // WBS なしの項目は、どの WBS とも別の独立した群にする

interface Entry {
  item: WbsGridItem;
  parent: string;
  top: string;
  empty: boolean;
}

function toEntry(item: WbsGridItem): Entry {
  const segs = item.key.split('.').filter(Boolean);
  if (segs.length === 0) return { item, parent: NO_WBS, top: NO_WBS, empty: true };
  const parent = item.parent !== undefined ? item.parent : segs.slice(0, -1).join('.');
  return { item, parent, top: segs[0], empty: false };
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

export function wbsGridLayout(items: WbsGridItem[], opts: WbsGridOptions): Record<string, { x: number; y: number }> {
  const cols = Number.isFinite(opts.cols) ? Math.max(1, Math.floor(opts.cols)) : 1;
  const sorted = items.map(toEntry).sort(compareEntry);
  const pos: Record<string, { x: number; y: number }> = {};
  let top = 0;
  let col = 0;
  let rowH = 0;
  let prev: Entry | null = null;
  for (const e of sorted) {
    if (prev !== null) {
      const newRun = e.parent !== prev.parent;
      if (newRun || col >= cols) {
        top += rowH + opts.gapY;
        if (newRun && e.top !== prev.top) top += opts.groupGapY;
        col = 0;
        rowH = 0;
      }
    }
    pos[e.item.id] = { x: col * opts.cellW, y: top };
    rowH = Math.max(rowH, e.item.h);
    col++;
    prev = e;
  }
  return pos;
}
