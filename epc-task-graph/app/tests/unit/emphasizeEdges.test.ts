import { describe, it, expect } from 'vitest';
import type { Edge } from '@xyflow/react';
import { emphasizeEdges, toRFEdges } from '../../src/adapters/reactflow';
import type { VisibleEdge } from '../../src/domain';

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

describe('toRFEdges: 強調用の目印', () => {
  it('クリティカルの線には edge-critical と data.critical が付き、energized と併記される', () => {
    const [plain, crit, both] = toRFEdges(
      [vedge('e1', 'a', 'b'), vedge('e2', 'b', 'c', { critical: true, realId: 'd2' }), vedge('e3', 'c', 'd', { critical: true, realId: 'd3' })],
      new Set(['d3']),
    );
    expect(plain.className).toBeUndefined();
    expect((plain.data as { critical: boolean }).critical).toBe(false);
    expect(crit.className).toBe('edge-critical');
    expect((crit.data as { critical: boolean }).critical).toBe(true);
    expect(both.className).toBe('energized edge-critical');
  });
});

describe('emphasizeEdges: 選択・ホバー中のカードの線を強調', () => {
  const base = toRFEdges([
    vedge('e1', 'a', 'b'),
    vedge('e2', 'b', 'c', { critical: true }),
    vedge('e3', 'c', 'd', { aggregate: true, count: 3 }),
    vedge('e4', 'x', 'y'),
  ]);
  const byId = (edges: Edge[], id: string): Edge => edges.find((e) => e.id === id)!;

  it('activeId が無ければ入力と同じ配列をそのまま返す', () => {
    expect(emphasizeEdges(base, null)).toBe(base);
  });

  it('つながる線に edge-active、それ以外に edge-faint が付く（重なり順は変えない）', () => {
    const out = emphasizeEdges(base, 'b');
    expect(out).toHaveLength(base.length);
    expect(byId(out, 'e1').className).toBe('edge-active');
    expect(byId(out, 'e1').zIndex).toBeUndefined();
    expect(byId(out, 'e1').style).toMatchObject({ stroke: 'var(--edge-active)', strokeWidth: 2.4 });
    expect(byId(out, 'e2').className).toContain('edge-active');
    expect(byId(out, 'e3').className).toBe('edge-faint');
    expect(byId(out, 'e3').zIndex).toBeUndefined();
    expect(byId(out, 'e4').className).toBe('edge-faint');
    expect(byId(out, 'e4').style).toEqual(byId(base, 'e4').style);
  });

  it('クリティカルの線は赤のまま太くなる', () => {
    const e = byId(emphasizeEdges(base, 'c'), 'e2');
    expect(e.className).toBe('edge-critical edge-active');
    expect(e.style).toMatchObject({ stroke: 'var(--edge-crit)', strokeWidth: 3.4 });
  });

  it('集約（破線）の線は実線の青になる', () => {
    expect(byId(base, 'e3').style?.strokeDasharray).toBeDefined();
    const e = byId(emphasizeEdges(base, 'd'), 'e3');
    expect(e.style).toMatchObject({ stroke: 'var(--edge-active)', strokeWidth: 2.4 });
    expect(e.style?.strokeDasharray).toBeUndefined();
  });

  it('既存の className（energized）と他のプロパティを残す', () => {
    const hot = toRFEdges([vedge('e5', 'a', 'b', { realId: 'd5' }), vedge('e6', 'c', 'd')], new Set(['d5']));
    const out = emphasizeEdges(hot, 'a');
    expect(out[0].className).toBe('energized edge-active');
    expect(out[0].type).toBe('circuit');
    expect(out[0].data).toEqual(hot[0].data);
    expect(out[1].className).toBe('edge-faint');
    expect(out[1].type).toBe('smoothstep');
    expect(hot[0].className).toBe('energized');
  });
});
