// ============================================================================
// 表示密度（標準／コンパクト）の切替。一覧の「列 ▾」メニューとガントのツールバーが共有する。
// 状態はストアの rowDensity（localStorage 記憶・Undo 対象外）。ビューごとに testid が重ならないよう
// 接頭辞を受け取る（一覧=なし／ガント='gantt-'。両ビューは常にマウントされているため）。
// ============================================================================
import { useApp, type RowDensity } from '../../store/store';

const OPTIONS: { value: RowDensity; label: string; title: string }[] = [
  { value: 'comfortable', label: '標準', title: '行をゆったり表示（標準）' },
  { value: 'compact', label: 'コンパクト', title: '行を詰めて多く表示（コンパクト）' },
];

export function DensityToggle({ testIdPrefix = '' }: { testIdPrefix?: string }) {
  const density = useApp((s) => s.rowDensity);
  return (
    <div className="density-seg" role="group" aria-label="表示密度">
      <span className="density-seg-label">表示密度</span>
      {OPTIONS.map((o) => (
        <button
          key={o.value}
          type="button"
          className={'btn' + (density === o.value ? ' on' : '')}
          aria-pressed={density === o.value}
          title={o.title}
          data-testid={`${testIdPrefix}density-${o.value}`}
          onClick={() => useApp.getState().setRowDensity(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
