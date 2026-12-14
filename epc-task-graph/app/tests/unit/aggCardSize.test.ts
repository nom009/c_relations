import { describe, it, expect } from 'vitest';
import { aggCardHeight, estimateTextLines } from '../../src/layout/aggCardSize';

describe('estimateTextLines: 集約カードの名称の行数見積り', () => {
  it('空・空白のみは 0 行', () => {
    expect(estimateTextLines('', 13)).toBe(0);
    expect(estimateTextLines('   ', 13)).toBe(0);
  });

  it('全角は 1em・半角は 0.6em で見積もる（13px・本文幅150px）', () => {
    expect(estimateTextLines('設計', 13)).toBe(1);
    expect(estimateTextLines('設'.repeat(11), 13)).toBe(1); // 143px
    expect(estimateTextLines('設'.repeat(12), 13)).toBe(2); // 156px
    expect(estimateTextLines('A'.repeat(19), 13)).toBe(1); // 148.2px
    expect(estimateTextLines('A'.repeat(20), 13)).toBe(2); // 156px
    expect(estimateTextLines('A'.repeat(12), 13)).toBeLessThan(estimateTextLines('設'.repeat(12), 13));
  });

  it('半角カナは半角として数える', () => {
    expect(estimateTextLines('ｱ'.repeat(12), 13)).toBe(1); // 93.6px
    expect(estimateTextLines('ア'.repeat(12), 13)).toBe(2); // 156px
  });

  it('極端に長くても最大行数で切り詰める', () => {
    expect(estimateTextLines('設'.repeat(100), 13)).toBe(2);
    expect(estimateTextLines('設'.repeat(100), 13, 150, 3)).toBe(3);
  });
});

describe('aggCardHeight: 集約カードの高さ見積り', () => {
  it('名称なしは 78px', () => {
    expect(aggCardHeight('1.2')).toBe(78);
    expect(aggCardHeight('1.2', { '3': '無関係' })).toBe(78);
  });

  it('名称のみ（1行）＝ 78 + 17.55 + 7', () => {
    expect(aggCardHeight('1', { '1': '設計' })).toBe(103);
  });

  it('上位名称（1行）＋名称（1行）＝ 78 + 14.85 + 2 + 17.55 + 7', () => {
    expect(aggCardHeight('1.2', { '1': '設計', '1.2': '配管' })).toBe(120);
  });

  it('上位名称（2行）＋名称（2行）', () => {
    const names = {
      '1': '詳細設計と調達',
      '1.2': '配管機器の据付',
      '1.2.3': '配管機器の据付工事と試運転の確認',
    };
    expect(aggCardHeight('1.2.3', names)).toBe(152); // 78 + 31.7 + 42.1 = 151.8
  });
});
