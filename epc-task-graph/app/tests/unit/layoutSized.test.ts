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

  it('横に長い流れは targetWidth で段に折り返す（幅内・順序保持・同じ入力で同じ結果）', () => {
    const chain = Array.from({ length: 12 }, (_, i) => ({ id: 'n' + i, w: 186, h: 72 }));
    const edges = chain.slice(1).map((n, i) => ({ source: 'n' + i, target: n.id }));
    const pos = layoutSized(chain, edges, { targetWidth: 900 });
    for (const n of chain) expect(pos[n.id].x + n.w).toBeLessThanOrEqual(900);
    expect(new Set(chain.map((n) => pos[n.id].y)).size).toBeGreaterThan(1);
    expect(pos.n0.x).toBeLessThan(pos.n1.x);
    expect(layoutSized(chain, edges, { targetWidth: 900 })).toEqual(pos);
  });

  it('つながりのない多数のノードは 1 列に縦積みせず、幅内のグリッドに並べる', () => {
    const singles = Array.from({ length: 30 }, (_, i) => ({ id: 's' + i, w: 186, h: 72 }));
    const pos = layoutSized(singles, [], { targetWidth: 1000 });
    let maxY = 0;
    for (const n of singles) {
      expect(pos[n.id].x + n.w).toBeLessThanOrEqual(1000);
      maxY = Math.max(maxY, pos[n.id].y);
    }
    expect(maxY).toBeLessThan((30 * 72) / 2);
  });

  it('つながりのあるまとまりが先頭に並び、孤立ノードはそれと重ならない位置に置かれる', () => {
    const chain = [
      { id: 'c0', w: 186, h: 72 },
      { id: 'c1', w: 186, h: 72 },
      { id: 'c2', w: 186, h: 72 },
    ];
    const singles = Array.from({ length: 5 }, (_, i) => ({ id: 's' + i, w: 186, h: 72 }));
    const pos = layoutSized(
      [...singles, ...chain],
      [
        { source: 'c0', target: 'c1' },
        { source: 'c1', target: 'c2' },
      ],
      { targetWidth: 2000 },
    );
    expect(Math.min(...chain.map((n) => pos[n.id].y))).toBe(0);
    const chainRight = Math.max(...chain.map((n) => pos[n.id].x + n.w));
    const chainBottom = Math.max(...chain.map((n) => pos[n.id].y + n.h));
    for (const s of singles) {
      expect(Number.isFinite(pos[s.id].x) && Number.isFinite(pos[s.id].y)).toBe(true);
      expect(pos[s.id].x >= chainRight || pos[s.id].y >= chainBottom).toBe(true);
    }
  });

  it('大きな分岐で縦に長くなる成分は、列を上詰めにして targetHeight 以内の複数列に折る', () => {
    const hub = { id: 'h', w: 160, h: 40 };
    const kids = Array.from({ length: 40 }, (_, i) => ({ id: 'k' + i, w: 186, h: 72 }));
    const edges = kids.map((k) => ({ source: 'h', target: k.id }));
    const pos = layoutSized([hub, ...kids], edges, { targetWidth: 5000, targetHeight: 600 });
    expect(pos.h.y).toBe(0);
    for (const k of kids) {
      expect(pos[k.id].y + k.h).toBeLessThanOrEqual(600);
      expect(pos[k.id].x).toBeGreaterThan(pos.h.x + hub.w);
    }
    expect(new Set(kids.map((k) => pos[k.id].x)).size).toBeGreaterThan(1);
  });
});
