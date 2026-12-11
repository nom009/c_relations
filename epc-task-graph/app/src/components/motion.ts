// JS 駆動のアニメーション（React Flow のビューポート移動など）の所要時間。
// OS の「視差効果を減らす / アニメーションを減らす」設定が有効なら 0（即時）にする。
export function motionMs(ms: number): number {
  if (typeof window === 'undefined') return ms;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : ms;
}
