// ============================================================================
// 一覧・ガントの固定行高（§12.3.3）。表示密度（標準/コンパクト）で切り替わり、
// 一覧の行・ガント左右ペインの行・ガントの依存線の y が同じ値を共有する。
// ============================================================================
import { useApp, type RowDensity } from '../../store/store';

export const ROW_HEIGHTS: Record<RowDensity, number> = {
  comfortable: 44,
  compact: 28,
};

export function useRowHeight(): number {
  return useApp((s) => ROW_HEIGHTS[s.rowDensity]);
}
