import { describe, it, expect } from 'vitest';
import { layoutSized } from '../../src/layout/dagreCore';

describe('layoutSized: 表示専用の自動配置', () => {
  const nodes = [
    { id: 'a', w: 186, h: 72 },
    { id: 'b', w: 160, h: 40 },
    { id: 'c', w: 172, h: 120 },
    { id: 'd', w: 186, h: 72 },
  ];

  it('全ノードに座標を返し、存在しない端点の辺は無視する', () => {
    const pos = layoutSized(nodes, [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'ghost' },
      { source: 'ghost', target: 'c' },
    ]);
    expect(Object.keys(pos).sort()).toEqual(['a', 'b', 'c', 'd']);
    for (const p of Object.values(pos)) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it('先行ノードは後続ノードの左側（右端 < 左端）に置かれる', () => {
    const pos = layoutSized(nodes, [
      { source: 'a', target: 'b' },
      { source: 'b', target: 'c' },
    ]);
    expect(pos.a.x + 186).toBeLessThan(pos.b.x);
    expect(pos.b.x + 160).toBeLessThan(pos.c.x);
  });
});
