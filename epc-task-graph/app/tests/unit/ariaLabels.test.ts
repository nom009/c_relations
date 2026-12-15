import { describe, it, expect } from 'vitest';
import { nodeAriaLabel, nodeNameOf, withEdgeAriaLabels } from '../../src/adapters/ariaLabels';
import { toRFEdges, toRFNodes } from '../../src/adapters/reactflow';
import {
  makeTask,
  type Task,
  type VisibleAggregateNode,
  type VisibleEdge,
  type VisibleTaskNode,
} from '../../src/domain';

const taskNode = (over: Partial<Task> = {}, node: Partial<VisibleTaskNode> = {}): VisibleTaskNode => {
  const task = makeTask({
    id: 't1',
    name: '配管設計',
    wbsCode: '1.2.3',
    discipline: 'E',
    status: 'IN_PROGRESS',
    progress: 40,
    ...over,
  });
  return {
    kind: 'task',
    id: task.id,
    task,
    position: { x: 0, y: 0 },
    dim: false,
    outside: false,
    isOrigin: false,
    directPred: false,
    directSucc: false,
    critical: false,
    ...node,
  };
};

const aggNode = (over: Partial<VisibleAggregateNode> = {}): VisibleAggregateNode => ({
  kind: 'aggregate',
  id: 'wbs::1.2',
  prefix: '1.2',
  memberIds: ['a', 'b'],
  position: { x: 0, y: 0 },
  count: 12,
  disc: { E: 12, P: 0, C: 0, OTHER: 0 },
  avgProgress: 35,
  hasMilestone: false,
  hasCritical: false,
  dim: false,
  ...over,
});

const vedge = (id: string, source: string, target: string, over: Partial<VisibleEdge> = {}): VisibleEdge => ({
  id,
  source,
  target,
  aggregate: false,
  count: 1,
  highlight: false,
  critical: false,
  ...over,
});

describe('nodeAriaLabel: タスクカード', () => {
  it('WBS コード・名称・工種・状態・進捗を読み上げる', () => {
    expect(nodeAriaLabel(taskNode())).toBe('1.2.3 配管設計、設計、進行中、進捗 40%');
  });

  it('担当・マイルストーン・クリティカルなタスクは該当するときだけ添える', () => {
    const label = nodeAriaLabel(
      taskNode({ assignee: '山田', isMilestone: true }, { critical: true }),
    );
    expect(label).toBe('1.2.3 配管設計、設計、進行中、進捗 40%、担当 山田、マイルストーン、クリティカルなタスク');
    expect(nodeAriaLabel(taskNode())).not.toContain('担当');
    expect(nodeAriaLabel(taskNode())).not.toContain('マイルストーン');
    expect(nodeAriaLabel(taskNode())).not.toContain('クリティカル');
  });

  it('名称が空なら「（無題）」、WBS コードが空なら名称だけで始める', () => {
    expect(nodeAriaLabel(taskNode({ name: '' }))).toMatch(/^1\.2\.3 （無題）、/);
    expect(nodeAriaLabel(taskNode({ wbsCode: '', discipline: 'OTHER', status: 'DONE', progress: 100 }))).toBe(
      '配管設計、その他、完了、進捗 100%',
    );
  });
});

describe('nodeAriaLabel: 集約カード', () => {
  it('WBS 名称があれば添え、件数と進捗を読み上げる', () => {
    expect(nodeAriaLabel(aggNode(), { '1.2': '配管設計' })).toBe('WBS 1.2 配管設計 の集約カード、12 タスク、進捗 35%');
    expect(nodeAriaLabel(aggNode())).toBe('WBS 1.2 の集約カード、12 タスク、進捗 35%');
  });

  it('マイルストーン・クリティカルなタスクを含むときだけ添える', () => {
    expect(nodeAriaLabel(aggNode({ hasMilestone: true, hasCritical: true }))).toBe(
      'WBS 1.2 の集約カード、12 タスク、進捗 35%、マイルストーンを含む、クリティカルなタスクを含む',
    );
  });

  it('範囲の外の先行・後続のカードは見た目の文言（この工程の外の先行／後続）に合わせる', () => {
    expect(nodeAriaLabel(aggNode({ external: 'up', prefix: '3', count: 4 }), { '3': '調達' })).toBe(
      'この工程の外の先行（WBS 3 調達）、4 タスク',
    );
    expect(nodeAriaLabel(aggNode({ external: 'down', prefix: '', count: 2 }))).toBe(
      'この工程の外の後続（WBSなし）、2 タスク',
    );
  });

  it('内部に続く経路のカード', () => {
    expect(nodeAriaLabel(aggNode({ continuation: true, prefix: '2.1', count: 3 }))).toBe(
      '内部に続く経路（WBS 2.1）、3 タスク',
    );
  });
});

describe('nodeNameOf', () => {
  it('タスクはコード付きの名称、集約は WBS の呼び名', () => {
    expect(nodeNameOf(taskNode())).toBe('1.2.3 配管設計');
    expect(nodeNameOf(aggNode(), { '1.2': '配管設計' })).toBe('WBS 1.2 配管設計');
  });
});

describe('toRFNodes: 読み上げ属性', () => {
  it('カードごとに ariaLabel と日本語の roledescription を付ける', () => {
    const names = { '1.2': '配管設計' };
    const [task, agg] = toRFNodes([taskNode(), aggNode()], names);
    expect(task.ariaLabel).toBe(nodeAriaLabel(taskNode(), names));
    expect(task.domAttributes?.['aria-roledescription']).toBe('タスクカード');
    expect(agg.ariaLabel).toBe(nodeAriaLabel(aggNode(), names));
    expect(agg.domAttributes?.['aria-roledescription']).toBe('集約カード');
  });
});

describe('withEdgeAriaLabels: 依存関係の線', () => {
  const names = new Map([
    ['a', '1 設計'],
    ['b', '2 施工'],
  ]);
  const nameOf = (id: string) => names.get(id);

  it('両端のカードの名前を使い、見つからない端は「不明」と読む', () => {
    const [ok, unknown] = withEdgeAriaLabels(toRFEdges([vedge('e1', 'a', 'b'), vedge('e2', 'a', 'zzz')]), nameOf);
    expect(ok.ariaLabel).toBe('1 設計 から 2 施工 への依存関係');
    expect(unknown.ariaLabel).toBe('1 設計 から 不明 への依存関係');
    expect(ok.domAttributes?.['aria-roledescription']).toBe('依存関係の線');
  });

  it('集約された線（件数のラベルがあるもの）だけ「N 件をまとめて表示」を添える', () => {
    const [many, single] = withEdgeAriaLabels(
      toRFEdges([vedge('e1', 'a', 'b', { aggregate: true, count: 3 }), vedge('e2', 'a', 'b', { aggregate: true, count: 1 })]),
      nameOf,
    );
    expect(many.ariaLabel).toBe('1 設計 から 2 施工 への依存関係、3 件をまとめて表示');
    expect(single.ariaLabel).toBe('1 設計 から 2 施工 への依存関係');
  });

  it('入力の線は変更せず、新しい線を返す', () => {
    const input = toRFEdges([vedge('e1', 'a', 'b')]);
    const out = withEdgeAriaLabels(input, nameOf);
    expect(out).not.toBe(input);
    expect(out[0]).not.toBe(input[0]);
    expect(input[0].ariaLabel).toBeUndefined();
    expect(input[0].domAttributes).toBeUndefined();
    expect(out[0].id).toBe('e1');
  });
});
