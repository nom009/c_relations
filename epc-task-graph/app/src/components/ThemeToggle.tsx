// ============================================================================
// 画面の配色（ライト／ダーク／自動）の切替。サイドバー下部に置く3択。
// 状態はストアの themePref（localStorage 記憶・Undo 対象外）。「自動」は OS の設定に合わせる。
// ============================================================================
import { useApp } from "../store/store";
import type { ThemePref } from "../theme";

const OPTIONS: { value: ThemePref; label: string; title: string }[] = [
  { value: "light", label: "ライト", title: "明るい配色" },
  { value: "dark", label: "ダーク", title: "暗い配色" },
  { value: "system", label: "自動", title: "OS の設定に合わせる" },
];

export function ThemeToggle() {
  const pref = useApp((s) => s.themePref);
  return (
    <div className="theme-seg" role="group" aria-label="画面の配色" data-testid="theme-seg">
      {OPTIONS.map((o) => (
        <button
          key={o.value}
          type="button"
          className={"btn" + (pref === o.value ? " on" : "")}
          aria-pressed={pref === o.value}
          title={o.title}
          data-testid={`theme-${o.value}`}
          onClick={() => useApp.getState().setThemePref(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
