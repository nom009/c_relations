// 履歴の世代番号。編集が履歴に積まれた時・元に戻す/やり直す・履歴のクリアで進む。
// 他メンバーの変更を履歴へ重ねる（apiSync の rebase）だけでは進まない。
// トーストの「元に戻す」が、表示後に別の操作が挟まっていないかを判定するのに使う。
let epoch = 0;
const listeners = new Set<() => void>();

export function bumpHistoryEpoch(): void {
  epoch += 1;
  for (const l of listeners) l();
}

export function getHistoryEpoch(): number {
  return epoch;
}

export function subscribeHistoryEpoch(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
