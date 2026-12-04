// ============================================================================
// 接続エフェクト「魔術回路」: 起点ノードの回路が出力ハンドルに集まり → 光（彗星）が接続線を起点→終点へ走り →
// 終点に吸い込まれて終点ノードに回路が広がる。接続線の稲妻は光の届いた所まで伸び、揺らぎも下流へ流れる。
// 電流は常に「先行→後続」の一方向に見せる（幾何は circuitPaths.ts、時間配分は graph-extra.css の --cfx-*）。
// ============================================================================
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import {
  BaseEdge,
  getBezierPath,
  getSmoothStepPath,
  type ConnectionLineComponentProps,
  type EdgeProps,
} from '@xyflow/react';
import { advect, bolt, fitNoise, traces, TRACE_H, TRACE_W, type Pt } from './circuitPaths';

const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// 電流の先端（0..1）。.cfx-reveal の CSS アニメーション（stroke-dashoffset）から読むので、光の走行と常に同期する。
function leadOf(el: SVGPathElement | null | undefined): number {
  if (!el) return 1;
  const cs = getComputedStyle(el);
  const lead = parseFloat(cs.getPropertyValue('--len')) - parseFloat(cs.strokeDashoffset);
  return Number.isFinite(lead) ? lead : 1;
}

// 経路 <path> をサンプリングし、稲妻を一定間隔で作り直して明滅させる。
// 揺らぎは電流の向き（rev なら経路の逆向き）へ流し、leadRef があれば電流の先端より先には描かない。
function useLightning(
  ref: RefObject<SVGPathElement | null>,
  d: string,
  count: number,
  amp: number,
  rev: boolean,
  leadRef?: RefObject<SVGPathElement | null>,
) {
  const [arcs, setArcs] = useState<string[]>([]);
  const noiseRef = useRef<number[][]>([]);
  useEffect(() => {
    const el = ref.current;
    const total = el?.getTotalLength() ?? 0;
    if (!el || !total) return;
    const n = Math.min(90, Math.max(6, Math.round(total / 9)));
    const pts: Pt[] = [];
    for (let i = 0; i <= n; i++) {
      const p = el.getPointAtLength((total * i) / n);
      pts.push([p.x, p.y]);
    }
    if (rev) pts.reverse(); // 点列は常に電流の向き（上流→下流）
    const still = reducedMotion();
    let noise = Array.from({ length: count }, (_, k) => fitNoise(noiseRef.current[k], n + 1));
    const gen = () => {
      noiseRef.current = noise;
      const reach = still || !leadRef ? 1 : leadOf(leadRef.current);
      setArcs(noise.map((z, k) => bolt(pts, z, amp * (k ? 0.55 : 1), reach, k === 0)));
    };
    gen();
    if (still) return;
    const iv = setInterval(() => {
      noise = noise.map((z) => advect(z));
      gen();
    }, 45);
    return () => clearInterval(iv);
  }, [ref, d, count, amp, rev, leadRef]);
  return arcs;
}

// run: 接続直後のエッジ用。起点→終点へ光（彗星: 尾・胴・頭）が1回走り、発光と稲妻はその後ろから伸びる。
// それ以外（ドラッグ中の線）は、先行→後続の向きに粒が流れ続ける（rev で逆向き）。
function Discharge({ d, count, amp, run = false, rev = false }: { d: string; count: number; amp: number; run?: boolean; rev?: boolean }) {
  const ref = useRef<SVGPathElement>(null);
  const leadRef = useRef<SVGPathElement>(null);
  const arcs = useLightning(ref, d, count, amp, rev, run ? leadRef : undefined);
  const reveal = run ? 'cfx-reveal ' : '';
  const len = run ? 1 : undefined;
  return (
    <g className="circuit-fx">
      <path ref={ref} d={d} className="cfx-probe" />
      <path d={d} pathLength={len} className={reveal + 'cfx-glow'} />
      {arcs.map((a, i) => (
        <path key={i} d={a} className={i ? 'cfx-arc thin' : 'cfx-arc'} />
      ))}
      <path ref={leadRef} d={d} pathLength={len} className={reveal + 'cfx-core'} />
      {run ? (
        <>
          <path d={d} pathLength={1} className="cfx-run tail" />
          <path d={d} pathLength={1} className="cfx-run body" />
          <path d={d} pathLength={1} className="cfx-run head" />
        </>
      ) : (
        <path d={d} className={'cfx-flow' + (rev ? ' rev' : '')} />
      )}
    </g>
  );
}

// 接続直後のエッジ（type: 'circuit'）。通常の smoothstep と同じ経路（起点→終点）に放電を重ねる。
export const CircuitEdge = memo(function CircuitEdge(p: EdgeProps) {
  const [d, labelX, labelY] = getSmoothStepPath(p);
  return (
    <>
      <BaseEdge
        id={p.id}
        path={d}
        style={p.style}
        markerEnd={p.markerEnd}
        label={p.label}
        labelX={labelX}
        labelY={labelY}
        interactionWidth={p.interactionWidth}
      />
      <Discharge d={d} count={3} amp={7} run />
    </>
  );
});

// ドラッグ中の接続線。接続可能な相手に重なると放電が強まる。
// 入力側（target）ハンドルから引いたときはポインタ側が先行タスクなので、電流はポインタ→掴んだハンドルへ流す。
export function CircuitConnectionLine({
  fromX,
  fromY,
  toX,
  toY,
  fromPosition,
  toPosition,
  connectionStatus,
  fromHandle,
}: ConnectionLineComponentProps) {
  const [d] = getBezierPath({
    sourceX: fromX,
    sourceY: fromY,
    sourcePosition: fromPosition,
    targetX: toX,
    targetY: toY,
    targetPosition: toPosition,
  });
  const valid = connectionStatus === 'valid';
  const rev = fromHandle?.type === 'target';
  return (
    <g className={'circuit-line' + (valid ? ' valid' : '')}>
      <Discharge d={d} count={valid ? 3 : 2} amp={valid ? 8 : 5} rev={rev} />
    </g>
  );
}

// ---- ノード上を走る回路（基板配線風）。out は出力ハンドルへ集まり、in は入力ハンドルから広がる ----
export const CircuitTrace = memo(function CircuitTrace({ seed, dir }: { seed: string; dir: 'out' | 'in' }) {
  const ts = useMemo(() => traces(seed, dir), [seed, dir]);
  return (
    <svg className={'circuit-trace ' + dir} viewBox={`0 0 ${TRACE_W} ${TRACE_H}`} preserveAspectRatio="none" aria-hidden>
      <rect className="ct-shade" width={TRACE_W} height={TRACE_H} />
      {ts.map((t, i) => {
        const style = { '--d': t.delay + 'ms' } as CSSProperties;
        return (
          <g key={i} style={style}>
            <path d={t.d} pathLength={1} className="ct-line" />
            <circle cx={t.pad[0]} cy={t.pad[1]} r={1.8} className="ct-pad" />
          </g>
        );
      })}
    </svg>
  );
});

export const edgeTypes = { circuit: CircuitEdge };