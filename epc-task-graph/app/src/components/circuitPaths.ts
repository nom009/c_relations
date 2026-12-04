// ============================================================================
// 接続エフェクト「魔術回路」の幾何（React/DOM 非依存の純関数）。
// 電流の向きは常に「先行（起点）→後続（終点）」。逆流に見えないよう、描画・揺らぎ・枝分かれをこの向きに揃える。
// ============================================================================

export type Pt = [number, number];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// シード付き乱数（同じノードには毎回同じ配線を描く）。
export function rng(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

// ---- 稲妻 ------------------------------------------------------------------------------------
// 稲妻の揺らぎ（-1..1）。隣どうしが似た値の滑らかなノイズにして、形が追えるようにする。
const nextNoise = (prev: number, rand: () => number) => clamp(prev * 0.55 + (rand() * 2 - 1) * 0.8, -1, 1);

// 揺らぎを電流の向きへ1点送る（起点側に新しい値を入れる）。毎フレーム作り直しても形が下流へ流れて見える。
export function advect(noise: number[], rand: () => number = Math.random): number[] {
  if (!noise.length) return noise;
  return [nextNoise(noise[0], rand), ...noise.slice(0, -1)];
}

// 長さ len の揺らぎ。prev があれば引き継ぐ（ドラッグ中に経路が伸び縮みしても流れを途切れさせない）。
export function fitNoise(prev: number[] | undefined, len: number, rand: () => number = Math.random): number[] {
  const out = prev ? prev.slice(0, len) : [];
  let v = out.length ? out[out.length - 1] : 0;
  while (out.length < len) out.push((v = nextNoise(v, rand)));
  return out;
}

// 経路 pts（電流の向きに並んだ点列）に沿った稲妻の SVG パス。
// reach（0..1）は電流の先端。そこより先は描かず、先端と両端（ハンドル）では揺れを0に絞る。
// branch の枝分かれは電流の前方へ斜めに伸ばす（後ろ向きの枝は逆流に見えるので作らない）。
export function bolt(
  pts: Pt[],
  noise: number[],
  amp: number,
  reach = 1,
  branch = false,
  rand: () => number = Math.random,
): string {
  const n = pts.length - 1;
  const m = Math.floor(clamp(reach, 0, 1) * n);
  if (n < 1 || m < 1) return '';
  const tangent = (i: number): Pt => {
    const [ax, ay] = pts[Math.max(0, i - 1)];
    const [bx, by] = pts[Math.min(n, i + 1)];
    const l = Math.hypot(bx - ax, by - ay) || 1;
    return [(bx - ax) / l, (by - ay) / l];
  };
  const out: Pt[] = [];
  let d = '';
  for (let i = 0; i <= m; i++) {
    const [x, y] = pts[i];
    const [tx, ty] = tangent(i);
    const env = Math.sin((Math.PI * i) / n) * Math.min(1, (m - i) / 3);
    const o = ((noise[i] ?? 0) + (rand() * 2 - 1) * 0.3) * amp * env;
    const p: Pt = [x - ty * o, y + tx * o];
    out.push(p);
    d += (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
  }
  if (branch && m > 6) {
    for (let k = 0; k < 2; k++) {
      const j = 1 + Math.floor(rand() * (m - 2));
      let [x, y] = out[j];
      const [tx, ty] = tangent(j);
      // 進行方向から ±20°〜55°（揺れ込みでも最大 ±70° 未満）。常に前向きの成分を持つ。
      const a = Math.atan2(ty, tx) + (rand() < 0.5 ? -1 : 1) * (0.35 + rand() * 0.6);
      d += `M${x.toFixed(1)} ${y.toFixed(1)}`;
      for (let s = 0; s < 3; s++) {
        const t = a + (rand() - 0.5) * 0.5;
        x += Math.cos(t) * amp * 1.3;
        y += Math.sin(t) * amp * 1.3;
        d += `L${x.toFixed(1)} ${y.toFixed(1)}`;
      }
    }
  }
  return d;
}

// ---- 光の先端 --------------------------------------------------------------------------------
// 計算済みの stroke-dasharray / stroke-dashoffset（"0px, 0.5px, 1.5px, 3px" / "calc(1.3px)" など）から、
// 光の帯の先端位置を返す。帯は「長さ0の線・隙間・光」の3番目なので、先端 = 最初の3要素の和 − dashoffset。
export function dashLead(dasharray: string, dashoffset: string): number {
  const num = (s: string) => parseFloat(s.trim().replace(/^calc\(/, ''));
  const head = dasharray.split(/[\s,]+/).filter(Boolean).slice(0, 3);
  if (head.length < 3) return NaN;
  return head.reduce((s, v) => s + num(v), 0) - num(dashoffset);
}

// ---- ノード上を走る回路（基板配線風: 水平→45°→水平、終端にパッド）---------------------------
export const TRACE_W = 186;
export const TRACE_H = 64;

export type Trace = { d: string; pad: Pt; delay: number };

// d の始点→終点がそのまま描画（電流）の向き。
//  out（起点）: ノード内部の端子（パッド）から出力ハンドル（右端中央）へ集まる。
//  in （終点）: 入力ハンドル（左端中央）からノード内部の端子（パッド）へ広がる。
// delay は配線ごとの描き始め（ms）。out は光の出発までに描き終わるよう短く揃える。
export function traces(seed: string, dir: 'out' | 'in'): Trace[] {
  const r = rng(seed + dir);
  const sx = dir === 'out' ? -1 : 1; // ハンドルのある辺から内側へ向かって形を決める
  const lanes = [7, 15, 24, 32, 40, 49, 57];
  return lanes.map((lane, i) => {
    let x = dir === 'out' ? TRACE_W : 0;
    let y = TRACE_H / 2;
    const pts: Pt[] = [[x, y]];
    const to = (nx: number, ny: number) => {
      x = clamp(nx, 6, TRACE_W - 6);
      y = clamp(ny, 5, TRACE_H - 5);
      pts.push([x, y]);
    };
    to(x + sx * (5 + r() * 12), y);
    to(x + sx * Math.abs(lane - y), lane);
    to(x + sx * (18 + r() * 70), y);
    if (r() < 0.65) {
      const ny = y + (r() < 0.5 ? -1 : 1) * (4 + r() * 6);
      to(x + sx * Math.abs(ny - y), ny);
      to(x + sx * (8 + r() * 40), y);
    }
    if (dir === 'out') pts.reverse();
    const d = pts.map(([px, py], k) => (k ? 'L' : 'M') + px.toFixed(1) + ' ' + py.toFixed(1)).join('');
    const pad = dir === 'out' ? pts[0] : pts[pts.length - 1];
    const delay = dir === 'out' ? r() * 40 : i * 16 + r() * 30;
    return { d, pad, delay };
  });
}
