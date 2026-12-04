import { describe, it, expect } from 'vitest';
import { advect, bolt, dashLead, fitNoise, rng, traces, TRACE_H, TRACE_W, type Pt } from '../../src/components/circuitPaths';

// "M1 2L3 4..." → サブパスごとの点列
const subpaths = (d: string): Pt[][] =>
  d
    .split('M')
    .filter(Boolean)
    .map((s) => s.split('L').map((p) => p.trim().split(/\s+/).map(Number) as Pt));

const line = (n: number): Pt[] => Array.from({ length: n + 1 }, (_, i) => [i * 10, 0] as Pt);
const round = (p: Pt): Pt => [+p[0].toFixed(1), +p[1].toFixed(1)];

describe('circuitPaths: 電流の向き（先行→後続）', () => {
  it('起点ノードの配線は内部の端子から出力ハンドル（右端中央）へ集まる', () => {
    for (const t of traces('task-a', 'out')) {
      const [pts] = subpaths(t.d);
      expect(pts[pts.length - 1]).toEqual([TRACE_W, TRACE_H / 2]);
      expect(pts[0][0]).toBeLessThan(TRACE_W);
      expect(round(t.pad)).toEqual(pts[0]);
    }
  });

  it('終点ノードの配線は入力ハンドル（左端中央）から内部の端子へ広がる', () => {
    for (const t of traces('task-b', 'in')) {
      const [pts] = subpaths(t.d);
      expect(pts[0]).toEqual([0, TRACE_H / 2]);
      expect(round(t.pad)).toEqual(pts[pts.length - 1]);
    }
  });

  it('稲妻は電流の先端（reach）までしか伸びず、先端は経路上に収束する', () => {
    const pts = line(20);
    const r = rng('bolt');
    const [main] = subpaths(bolt(pts, fitNoise(undefined, 21, r), 8, 0.5, false, r));
    expect(main).toHaveLength(11);
    expect(main[0]).toEqual([0, 0]);
    expect(main[10]).toEqual([100, 0]);
    expect(bolt(pts, fitNoise(undefined, 21, r), 8, 0, false, r)).toBe('');
  });

  it('稲妻の枝分かれは常に前方（下流側）へ伸びる', () => {
    const pts = line(40);
    const r = rng('branch');
    for (let k = 0; k < 50; k++) {
      const [, ...branches] = subpaths(bolt(pts, fitNoise(undefined, 41, r), 8, 1, true, r));
      expect(branches).toHaveLength(2);
      for (const b of branches) for (let i = 1; i < b.length; i++) expect(b[i][0]).toBeGreaterThan(b[i - 1][0]);
    }
  });

  it('揺らぎは1フレームごとに下流へ1点ずつ送られる', () => {
    const z = [0.1, -0.2, 0.3, -0.4];
    const next = advect(z, rng('adv'));
    expect(next).toHaveLength(4);
    expect(next.slice(1)).toEqual([0.1, -0.2, 0.3]);
    expect(fitNoise(z, 2)).toEqual([0.1, -0.2]);
    expect(fitNoise(z, 6).slice(0, 4)).toEqual(z);
  });

  it('光の先端は計算済みの破線指定から読める（calc() 表記・区切りの違いも吸収）', () => {
    expect(dashLead('0px, 0.5px, 1.5px, 3px', '2px')).toBeCloseTo(0);
    expect(dashLead('0px, 0.5px, 1.5px, 3px', 'calc(1.3px)')).toBeCloseTo(0.7);
    expect(dashLead('0 0.5 1.5 3', '0.7px')).toBeCloseTo(1.3);
    expect(dashLead('none', '0px')).toBeNaN();
  });
});
