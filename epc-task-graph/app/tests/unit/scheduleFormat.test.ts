import { describe, it, expect } from 'vitest';
import { dateRange, signedDays, varianceClass, varianceLabel } from '../../src/components/scheduleFormat';
import { fullDate, shortDate } from '../../src/domain/insights';

describe('scheduleFormat', () => {
  it('差異を符号付きで表示する（負号は U+2212）', () => {
    expect(signedDays(3)).toBe('+3');
    expect(signedDays(-2)).toBe('\u22122');
    expect(signedDays(0)).toBe('0');
  });

  it('差異の説明と色分け', () => {
    expect(varianceLabel(3)).toBe('+3日遅れ');
    expect(varianceLabel(-2)).toBe('2日前倒し');
    expect(varianceLabel(0)).toBe('差異なし');
    expect(varianceClass(1)).toBe('var-late');
    expect(varianceClass(-1)).toBe('var-early');
    expect(varianceClass(0)).toBe('');
    expect(varianceClass(null)).toBe('');
  });

  it('日付範囲は統一表記（基準年は年を省く）で、欠けた側を — で示す', () => {
    expect(dateRange('2025-06-02', '2025-06-04', 2025)).toBe('6/2 〜 6/4');
    expect(dateRange('2025-12-22', '2026-01-09', 2025)).toBe('12/22 〜 2026/1/9');
    expect(dateRange('2025-06-02', null, 2025)).toBe('6/2 〜 —');
    expect(dateRange(null, undefined)).toBe('—');
  });

  it('日付表記: 文中は年を必要なときだけ・表は桁揃え', () => {
    expect(shortDate('2026-04-01', 2026)).toBe('4/1');
    expect(shortDate('2027-03-31T17:00:00', 2026)).toBe('2027/3/31');
    expect(shortDate(undefined)).toBe('—');
    expect(fullDate('2026-04-01')).toBe('2026/04/01');
    expect(fullDate('')).toBe('—');
  });
});
