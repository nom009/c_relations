import { describe, it, expect } from 'vitest';
import { cardCountForLevel, initialViewStateFor, LARGE_PROJECT_TASKS, makeTask, wbsCodesWithAncestors, wbsLabel, wbsNameOf } from '../../src/domain';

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
