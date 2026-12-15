// ============================================================================
// グラフのカードと依存関係の線に付ける、支援技術（スクリーンリーダー）向けの読み上げ文。
// React Flow は既定で英語（"Edge from … to …"）の文を付けるため、見た目の内容に合わせた日本語を渡す。
// 純関数のみ（React 非依存）。用語は docs/design-principles.md §7 に従う（カード／依存関係）。
// ============================================================================
import type { Edge } from '@xyflow/react';
import { DISC_LABEL, STATUS_LABEL, wbsNameOf, type VisibleAggregateNode, type VisibleNode } from '../domain';

export const ROLE_DESC_TASK_CARD = 'タスクカード';
export const ROLE_DESC_AGGREGATE_CARD = '集約カード';
export const ROLE_DESC_EDGE = '依存関係の線';

// 集約カードがまとめている WBS の呼び名。「WBS 1.2 配管設計」。コードが無いとき（範囲外のつながり等）は「WBSなし」。
function groupName(prefix: string, wbsNames?: Record<string, string>): string {
  if (!prefix) return 'WBSなし';
  const name = wbsNameOf(prefix, wbsNames);
  return name ? `WBS ${prefix} ${name}` : `WBS ${prefix}`;
}

function aggregateName(n: VisibleAggregateNode, wbsNames?: Record<string, string>): string {
  const group = groupName(n.prefix, wbsNames);
  if (n.external) return `${n.external === 'up' ? 'この工程の外の先行' : 'この工程の外の後続'}（${group}）`;
  if (n.continuation) return `内部に続く経路（${group}）`;
  return group;
}

// カードを言い表す短い名前。依存関係の線の読み上げで「どのカードからどのカードへ」を示すのにも使う。
export function nodeNameOf(n: VisibleNode, wbsNames?: Record<string, string>): string {
  if (n.kind === 'aggregate') return aggregateName(n, wbsNames);
  return [n.task.wbsCode, n.task.name || '（無題）'].filter(Boolean).join(' ');
}

// カードの見た目（名称・工種・状態・進捗・担当・件数・印）を 1 文で読み上げる。
export function nodeAriaLabel(n: VisibleNode, wbsNames?: Record<string, string>): string {
  if (n.kind === 'task') {
    const t = n.task;
    const parts = [nodeNameOf(n, wbsNames), DISC_LABEL[t.discipline], STATUS_LABEL[t.status], `進捗 ${t.progress}%`];
    if (t.assignee) parts.push(`担当 ${t.assignee}`);
    if (t.isMilestone) parts.push('マイルストーン');
    if (n.critical) parts.push('クリティカルなタスク');
    return parts.join('、');
  }
  if (n.external || n.continuation) return `${aggregateName(n, wbsNames)}、${n.count} タスク`;
  const parts = [`${aggregateName(n, wbsNames)} の集約カード`, `${n.count} タスク`, `進捗 ${n.avgProgress}%`];
  if (n.hasMilestone) parts.push('マイルストーンを含む');
  if (n.hasCritical) parts.push('クリティカルなタスクを含む');
  return parts.join('、');
}

// 依存関係の線へ読み上げ文を付ける（入力は変更せず新しい配列を返す）。
// nameOf は線の両端（カードの id）の名前を返す。見つからない端は「不明」と読む。
// 集約された線（toRFEdges が件数を label に入れる）は「N 件をまとめて表示」を添える。
export function withEdgeAriaLabels(edges: Edge[], nameOf: (id: string) => string | undefined): Edge[] {
  return edges.map((e) => {
    const aggregated = (e.data as { aggregate?: boolean } | undefined)?.aggregate === true;
    const count = typeof e.label === 'string' ? e.label : '';
    const base = `${nameOf(e.source) ?? '不明'} から ${nameOf(e.target) ?? '不明'} への依存関係`;
    return {
      ...e,
      ariaLabel: aggregated && count ? `${base}、${count} 件をまとめて表示` : base,
      domAttributes: { ...e.domAttributes, 'aria-roledescription': ROLE_DESC_EDGE },
    };
  });
}
