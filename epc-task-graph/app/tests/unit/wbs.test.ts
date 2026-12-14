import { describe, it, expect } from 'vitest';
import { cardCountForLevel, collapsedAfterExpand, collapsedForLevel, currentWbsLevel, initialViewStateFor, LARGE_PROJECT_TASKS, makeTask, wbsCodesWithAncestors, wbsLabel, wbsNameOf, wbsParentPath } from '../../src/domain';

describe('WBS 名称ヘルパー', () => {
  it('wbsLabel: 名称があれば「コード 名称」、無ければコードのみ', () => {
    const names = { '1': '設計', '1.2': '  配管設計 ', '2': '   ' };
    expect(wbsLabel('1.2', names)).toBe('1.2 配管設計');
    expect(wbsLabel('1', names)).toBe('1 設計');
    expect(wbsLabel('2', names)).toBe('2'); // 空白のみは名称なし
    expect(wbsLabel('3', names)).toBe('3');
    expect(wbsLabel('1.2')).toBe('1.2');
  });

  it('wbsNameOf: プロトタイプのキーを名称として拾わない', () => {
    expect(wbsNameOf('constructor', {})).toBe('');
    expect(wbsNameOf('toString', { '1': 'x' })).toBe('');
  });

  it('wbsCodesWithAncestors: 祖先を補い、重複なく自然順（1.10 は 1.9 の後）', () => {
    expect(wbsCodesWithAncestors(['1.2.3', '1.10', '1.9', '', '2', '1.2'])).toEqual([
      '1',
      '1.2',
      '1.2.3',
      '1.9',
      '1.10',
      '2',
    ]);
    expect(wbsCodesWithAncestors([])).toEqual([]);
  });
});

describe('initialViewStateFor: 取込直後の表示階層', () => {
  const tasksOf = (n: number) =>
    Array.from({ length: n }, (_, i) => makeTask({ name: `t${i}`, wbsCode: `${(i % 3) + 1}.${(i % 5) + 1}` }));

  it('大規模は最上位 WBS を畳んだ Lv1、小規模は畳まない Lv2', () => {
    const big = initialViewStateFor(tasksOf(LARGE_PROJECT_TASKS));
    expect(big.expandLevel).toBe(1);
    expect([...big.collapsedWbs].sort()).toEqual(['1', '2', '3']);
    expect(initialViewStateFor(tasksOf(LARGE_PROJECT_TASKS - 1))).toEqual({ collapsedWbs: [], expandLevel: 2 });
  });
});

describe('cardCountForLevel: 表示階層ごとのカード数', () => {
  it('第N階層の WBS を1枚にまとめ、それより浅い WBS 直下と WBS 未設定のタスクは1件ずつ数える', () => {
    const tasks = ['1', '1', '1.1', '1.1', '1.2.1', '1.2.1', '1.2.2', '2.1.1', ''].map((wbsCode) =>
      makeTask({ wbsCode }),
    );
    expect(cardCountForLevel(tasks, 1)).toBe(3); // 1, 2, 未設定
    expect(cardCountForLevel(tasks, 2)).toBe(6); // 1 直下2件, 1.1, 1.2, 2.1, 未設定
    expect(cardCountForLevel(tasks, 3)).toBe(8); // 1 直下2件, 1.1 の2件, 1.2.1, 1.2.2, 2.1.1, 未設定
    expect(cardCountForLevel(tasks, 99)).toBe(tasks.length);
  });
});

describe('currentWbsLevel: いまの折り畳み状態に当たる表示階層', () => {
  const tasks = ['1', '1.1', '1.2.1', '1.2.2', '2.1.1'].map((wbsCode) => makeTask({ wbsCode }));
  it('第1〜3階層の折り畳みと一致すればその階層、何も畳んでいなければ all', () => {
    expect(currentWbsLevel(tasks, collapsedForLevel(tasks, 1))).toBe(1);
    expect(currentWbsLevel(tasks, collapsedForLevel(tasks, 2))).toBe(2);
    expect(currentWbsLevel(tasks, [...collapsedForLevel(tasks, 3)].reverse())).toBe(3); // 順序は問わない
    expect(currentWbsLevel(tasks, [])).toBe('all');
  });
  it('個別に展開・折り畳みした状態はどの階層にも当たらない（null）', () => {
    const lv2 = collapsedForLevel(tasks, 2);
    expect(currentWbsLevel(tasks, lv2.slice(1))).toBeNull();
    expect(currentWbsLevel(tasks, [...lv2, '9'])).toBeNull();
  });
  it('candidates を渡すと、その階層だけを判定する（表示範囲中は範囲の1つ下から）', () => {
    // 範囲 1.2 の配下だけを渡す想定。範囲の深さ d=2 なので候補は [3, 4, 5]
    const inScope = ['1.2.1', '1.2.1.1', '1.2.2.1.1', '1.2.2.1.2'].map((wbsCode) => makeTask({ wbsCode }));
    const candidates = [3, 4, 5];
    expect(currentWbsLevel(inScope, collapsedForLevel(inScope, 3), candidates)).toBe(3);
    expect(currentWbsLevel(inScope, collapsedForLevel(inScope, 4), candidates)).toBe(4);
    expect(currentWbsLevel(inScope, [], candidates)).toBe('all');
    // 候補に含まれない階層（第2階層）の折り畳みは null
    expect(currentWbsLevel(inScope, collapsedForLevel(inScope, 2), candidates)).toBeNull();
    // 既定の候補（1〜3）では第4階層は当たらない
    expect(currentWbsLevel(inScope, collapsedForLevel(inScope, 4))).toBeNull();
  });
});

describe('collapsedAfterExpand: 集約カードを1段だけ開く', () => {
  const tasks = ['5', '5.1', '5.1', '5.2.1', '5.2.2', '6.1.1', '7.1', '7.1'].map((wbsCode) => makeTask({ wbsCode }));
  it('開いた WBS の直下の WBS を畳み、直属のタスクは個別に出す', () => {
    expect(currentWbsLevel(tasks, collapsedAfterExpand(tasks, ['5', '6', '7'], '5'))).toBeNull();
    expect(collapsedAfterExpand(tasks, ['5', '6', '7'], '5')).toEqual(['6', '7', '5.1', '5.2']);
    expect(collapsedAfterExpand(tasks, ['5.1', '5.2'], '5.2')).toEqual(['5.1', '5.2.1', '5.2.2']);
  });
  it('直下が WBS 1つだけのときは見た目が変わらないので、さらに開く', () => {
    expect(collapsedAfterExpand(tasks, ['5', '6', '7'], '6')).toEqual(['5', '7']); // 6 → 6.1 → 6.1.1 のタスク
    expect(collapsedAfterExpand(tasks, ['5', '6', '7'], '7')).toEqual(['5', '6']); // 7 → 7.1 → タスク2件
  });
});

describe('wbsParentPath: 上位 WBS の名称', () => {
  const names = { '5': '詳細設計', '6': '調達', '6.3': '機器' };
  it('上位の名称を上から順に › でつなぐ（名称の無い階層はコード）', () => {
    expect(wbsParentPath('5.6', names)).toBe('詳細設計');
    expect(wbsParentPath('6.3.1', names)).toBe('調達 › 機器');
    expect(wbsParentPath('5.1.2', names)).toBe('詳細設計 › 5.1');
  });
  it('最上位の WBS、または上位に名称が無いときは空', () => {
    expect(wbsParentPath('5', names)).toBe('');
    expect(wbsParentPath('7.1', names)).toBe('');
    expect(wbsParentPath('5.6', undefined)).toBe('');
  });
});
