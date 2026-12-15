// ============================================================================
// 画面の配色（ライト／ダーク／自動）の純関数。React・ストアには依存しない（node のテストからも読める）。
// 選んだ値（ThemePref）は端末ごとに localStorage へ記憶し（store/prefs.ts）、実際に使う配色（ResolvedTheme）を
// <html data-theme> に書く。色の中身は styles/base.css の :root[data-theme='dark'] が持つ。
// ============================================================================

export type ThemePref = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

// OS の配色設定（自動のときに見る）。
export const DARK_QUERY = '(prefers-color-scheme: dark)';

// 保存値の読み取り。無い・壊れているときはライト（従来の見た目）にする。
export function parseThemePref(v: string | null | undefined): ThemePref {
  return v === 'dark' || v === 'system' ? v : 'light';
}

export function resolveTheme(pref: ThemePref, systemDark: boolean): ResolvedTheme {
  if (pref === 'system') return systemDark ? 'dark' : 'light';
  return pref;
}

export function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(DARK_QUERY).matches;
}

export function applyThemeToDocument(t: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = t;
}
