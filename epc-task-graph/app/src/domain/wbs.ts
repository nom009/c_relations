// ============================================================================
// WBS 階層ヘルパー（§2.7）。wbsCode（例 "1.2.3"）のプレフィックスが木を定義する。
// ============================================================================
import type { Task, ViewState } from './types';
import { LARGE_PROJECT_TASKS } from './constants';

export function isWbsPrefix(prefix: string, code: string): boolean {
  if (!prefix) return false;
  return code === prefix || code.startsWith(prefix + '.');
}

// isWbsPrefix(p, code) が true になる全 p を短い順に返す（生文字列のまま・正規化しない）。
export function wbsPrefixesOf(code: string): string[] {
  const out: string[] = [];
  if (!code) return out;
  for (let i = code.indexOf('.'); i !== -1; i = code.indexOf('.', i + 1)) if (i > 0) out.push(code.slice(0, i));
  out.push(code);
  return out;
}

// 「第 level 階層まで」の折り畳み集合（MS Project のアウトライン レベル表示と同じ意味）。
// 深さ level 以上の WBS は下位の有無にかかわらず level 段でまとめ、それより浅い WBS 直下のタスクは個別に出す。
export function collapsedForLevel(tasks: Task[], level: number): string[] {
  const set = new Set<string>();
  for (const t of tasks) {
    const segs = (t.wbsCode || '').split('.').filter(Boolean);
    if (level >= 1 && segs.length >= level) set.add(segs.slice(0, level).join('.'));
  }
  return [...set];
}

// 「第 level 階層まで」で並ぶカード数（まとめカード＋個別タスク・絞り込み前）。表示階層の選択肢に添える目安。
export function cardCountForLevel(tasks: Task[], level: number): number {
  const set = new Set<string>();
  let singles = 0;
  for (const t of tasks) {
    const segs = (t.wbsCode || '').split('.').filter(Boolean);
    if (level >= 1 && segs.length >= level) set.add(segs.slice(0, level).join('.'));
    else singles++;
  }
  return set.size + singles;
}

// 全トッププレフィックス（collapsedForLevel(tasks, 1) と同じ＝第1階層まで）。
export function allTopPrefixes(tasks: Task[]): string[] {
  const set = new Set<string>();
  for (const t of tasks) {
    const segs = (t.wbsCode || '').split('.').filter(Boolean);
    if (segs.length >= 1) set.add(segs[0]);
  }
  return [...set];
}

// 取込直後の表示階層。大規模案件は最上位 WBS ごとの集約（Lv1）から始め、小規模は従来どおり Lv2 まで展開。
export function initialViewStateFor(tasks: Task[]): ViewState {
  if (tasks.length >= LARGE_PROJECT_TASKS) return { collapsedWbs: allTopPrefixes(tasks), expandLevel: 1 };
  return { collapsedWbs: [], expandLevel: 2 };
}

// パンくず用の累積プレフィックス列（"1", "1.2", "1.2.3"）。
export function wbsPath(code: string): string[] {
  const segs = (code || '').split('.').filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < segs.length; i++) out.push(segs.slice(0, i + 1).join('.'));
  return out;
}

// ---- WBS 名称（ProjectMeta.wbsNames: コード → 表示名）----
export const WBS_NAME_MAX = 200;
// サーバー検証（api validation.ts）と同じ上限。超えるコードには名称を付けない。
export const WBS_CODE_MAX = 100;
export const WBS_NAMES_MAX = 2000;

// 名称を安全に取り出す（プロトタイプのキーを拾わない）。無ければ ''。
export function wbsNameOf(code: string, names?: Record<string, string>): string {
  if (!names || !Object.prototype.hasOwnProperty.call(names, code)) return '';
  const v = names[code];
  return typeof v === 'string' ? v.trim() : '';
}

// 表示ラベル: 名称があれば "1.2 配管設計"、無ければ "1.2"。
export function wbsLabel(code: string, names?: Record<string, string>): string {
  const name = wbsNameOf(code, names);
  return name ? `${code} ${name}` : code;
}

// 各コードと祖先（"1.2.3" → "1","1.2","1.2.3"）を重複なく自然順で返す。空コードは除く。
export function wbsCodesWithAncestors(codes: readonly string[]): string[] {
  const set = new Set<string>();
  for (const c of codes) for (const p of wbsPath(c)) set.add(p);
  return [...set].sort(naturalWbsCompare);
}

// WBSコードの自然順比較（§12.3.1 段5）。セグメントごとに数値比較（"1.10" は "1.9" の後）。
// 数値化できないセグメントは文字列比較にフォールバック。長さが短い方（＝上位/直属）が先。
export function naturalWbsCompare(a: string, b: string): number {
  const sa = (a || '').split('.').filter(Boolean);
  const sb = (b || '').split('.').filter(Boolean);
  const n = Math.min(sa.length, sb.length);
  for (let i = 0; i < n; i++) {
    const na = Number(sa[i]);
    const nb = Number(sb[i]);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      if (na !== nb) return na - nb;
    } else {
      const c = sa[i].localeCompare(sb[i]);
      if (c !== 0) return c;
    }
  }
  return sa.length - sb.length;
}

// ---- WBSツリー構築（§12.3.1 段3）。UI非依存。deriveTableRows から利用する ----
// wbsCode のプレフィックス（"1" → "1.2" → "1.2.3"）ごとに中間 WBS ノードを作り、
// タスクは自身の wbsCode 完全一致ノードの直属子として付く。wbsCode 未設定はルート直下。
// 既存の isWbsPrefix / collapsedForLevel 等は不変（この関数は追加のみ）。
export interface WbsTreeNode<T> {
  prefix: string; // "" はルート
  wbsChildren: WbsTreeNode<T>[];
  taskChildren: T[];
}

export function buildWbsTree<T>(items: T[], codeOf: (item: T) => string): WbsTreeNode<T> {
  const root: WbsTreeNode<T> = { prefix: '', wbsChildren: [], taskChildren: [] };
  const byPrefix = new Map<string, WbsTreeNode<T>>();
  byPrefix.set('', root);

  const ensure = (prefix: string, parent: WbsTreeNode<T>): WbsTreeNode<T> => {
    let node = byPrefix.get(prefix);
    if (!node) {
      node = { prefix, wbsChildren: [], taskChildren: [] };
      byPrefix.set(prefix, node);
      parent.wbsChildren.push(node);
    }
    return node;
  };

  for (const item of items) {
    const code = codeOf(item) || '';
    const segs = code.split('.').filter(Boolean);
    if (segs.length === 0) {
      root.taskChildren.push(item);
      continue;
    }
    let parent = root;
    let acc = '';
    for (let i = 0; i < segs.length; i++) {
      acc = i === 0 ? segs[0] : acc + '.' + segs[i];
      parent = ensure(acc, parent);
    }
    parent.taskChildren.push(item);
  }
  return root;
}
