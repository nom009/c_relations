// ============================================================================
// 実際に使う配色（ライト/ダーク）を返す。選択（ストアの themePref）が「自動」のときは OS の設定を見て、
// OS 側が切り替わったらその場で追従する。
// ============================================================================
import { useSyncExternalStore } from "react";
import { useApp } from "../store/store";
import { DARK_QUERY, resolveTheme, systemPrefersDark, type ResolvedTheme } from "../theme";

function subscribeSystemDark(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const mq = window.matchMedia(DARK_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

export function useResolvedTheme(): ResolvedTheme {
  const pref = useApp((s) => s.themePref);
  const systemDark = useSyncExternalStore(subscribeSystemDark, systemPrefersDark, () => false);
  return resolveTheme(pref, systemDark);
}
