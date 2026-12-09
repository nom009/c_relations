import { Dialog } from "./workspace/Dialog";
// ============================================================================
// 検索・コマンドパレット（§2.6・Phase1 PR5-8）: Cmd/Ctrl+K で開き、
// ・操作（ビュー切替・絞り込み・タスク追加など）を名前で探して実行
// ・名前/WBS/担当でタスクを絞り込み、Enter で「移動」＝revealTask（祖先WBS展開＋選択）
// 全ビュー共通（選択同期でテーブル/ガントも追従、グラフはセンタリング）。4,000件でも O(N) で軽量。
// ============================================================================
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../store/store";
import { DISC_COLOR, wbsLabel, wbsNameOf, wbsPath, type Task } from "../domain";
import { Icon, type IconName } from "./workspace/Icon";

export type PaletteCommand = {
  id: string;
  label: string;
  icon?: IconName;
  keys?: string; // 表示用のショートカット
  keywords?: string; // ラベル以外で当てたい語（英語・読み・同義語）
  hidden?: boolean; // 権限などで今は出さない
  run: () => void;
};

export function SearchPalette({
  onPick,
  commands = [],
}: {
  onPick?: () => void;
  commands?: PaletteCommand[];
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const tasks = useApp((s) => s.tasks);
  const wbsNames = useApp((s) => s.project.wbsNames);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]") && !open) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQ("");
        setActive(0);
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  // WBS 名称（祖先を含む）も検索対象にする。コードごとにキャッシュ。
  const wbsNamesHay = useMemo(() => {
    const cache = new Map<string, string>();
    return (code: string): string => {
      let v = cache.get(code);
      if (v === undefined) {
        v = wbsPath(code)
          .map((p) => wbsNameOf(p, wbsNames))
          .filter(Boolean)
          .join(" ");
        cache.set(code, v);
      }
      return v;
    };
  }, [wbsNames]);

  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return tasks.slice(0, 5);
    const out: Task[] = [];
    for (const t of tasks) {
      const hay = (
        t.name +
        " " +
        t.wbsCode +
        " " +
        wbsNamesHay(t.wbsCode) +
        " " +
        t.assignee
      ).toLowerCase();
      if (hay.includes(s)) {
        out.push(t);
        if (out.length >= 20) break;
      }
    }
    return out;
  }, [q, tasks, wbsNamesHay]);

  // 操作は入力が空なら全件、入力があればラベル/キーワードに含むものだけ（タスクより上に出す）。
  const cmdResults = useMemo(() => {
    const s = q.trim().toLowerCase();
    const visible = commands.filter((c) => !c.hidden);
    if (!s) return visible;
    return visible
      .filter((c) => (c.label + " " + (c.keywords ?? "")).toLowerCase().includes(s))
      .slice(0, 6);
  }, [q, commands]);

  const total = cmdResults.length + results.length;
  const activeId =
    active < cmdResults.length
      ? cmdResults[active]
        ? `cmd-${cmdResults[active].id}`
        : undefined
      : results[active - cmdResults.length]
        ? `search-${results[active - cmdResults.length].id}`
        : undefined;

  // キー移動で選択行が見えるようにスクロールする。
  useEffect(() => {
    if (open && activeId)
      document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [open, activeId]);

  if (!open) return null;

  const runCmd = (c: PaletteCommand) => {
    setOpen(false);
    // パレットのダイアログが閉じてから実行（別ダイアログを開く操作があるため）。
    setTimeout(c.run, 0);
  };

  const pick = (id: string) => {
    const s = useApp.getState();
    s.clearFocus();
    s.clearFilter();
    s.revealTask(id); // 祖先WBS展開＋選択（テーブル/ガントは選択同期で追従）
    setOpen(false);
    onPick?.();
    setTimeout(() => s.runners.centerSelected?.(), 40); // グラフはセンタリング
  };

  const nCmd = cmdResults.length;
  return (
    <Dialog
      title="検索・操作"
      subtitle="タスク名・WBS・担当部署、または操作名（例: ガント、絞り込み）で探す"
      onClose={() => setOpen(false)}
      className="search-dialog"
    >
      <div className="search-box">
        <input
          role="combobox"
          aria-expanded="true"
          aria-controls="task-search-results"
          aria-activedescendant={activeId}
          aria-label="タスクや操作を検索"
          autoComplete="off"
          ref={inputRef}
          className="search-input"
          placeholder="タスクや操作を入力…"
          value={q}
          data-testid="search-input"
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            else if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.max(0, Math.min(total - 1, a + 1)));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (active < nCmd) {
                const c = cmdResults[active];
                if (c) runCmd(c);
              } else {
                const t = results[active - nCmd];
                if (t) pick(t.id);
              }
            }
          }}
        />
        <div
          id="task-search-results"
          role="listbox"
          className="search-results"
          data-testid="search-results"
        >
          {nCmd ? (
            <div role="group" aria-labelledby="search-group-cmd">
              <div id="search-group-cmd" className="search-group" role="presentation">
                操作
              </div>
              {cmdResults.map((c, i) => (
                <div
                  role="option"
                  id={`cmd-${c.id}`}
                  aria-selected={i === active}
                  key={c.id}
                  className={"search-item cmd" + (i === active ? " active" : "")}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => runCmd(c)}
                >
                  <span className="s-icon">
                    <Icon name={c.icon ?? "arrow"} size={15} />
                  </span>
                  <span className="s-name">{c.label}</span>
                  {c.keys ? <kbd className="s-keys">{c.keys}</kbd> : null}
                </div>
              ))}
            </div>
          ) : null}
          {results.length ? (
            <div
              role="group"
              aria-labelledby={nCmd ? "search-group-task" : undefined}
              aria-label={nCmd ? undefined : "タスク"}
            >
              {nCmd ? (
                <div id="search-group-task" className="search-group" role="presentation">
                  {q.trim() ? "タスク" : "タスク（入力で絞り込み）"}
                </div>
              ) : null}
              {results.map((t, j) => {
                const i = nCmd + j;
                return (
                  <div
                    role="option"
                    id={`search-${t.id}`}
                    aria-selected={i === active}
                    key={t.id}
                    className={"search-item" + (i === active ? " active" : "")}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => pick(t.id)}
                  >
                    <span
                      className="disc-dot"
                      style={{ background: DISC_COLOR[t.discipline] }}
                    />
                    <span
                      className="mono"
                      title={
                        wbsNamesHay(t.wbsCode)
                          ? wbsPath(t.wbsCode)
                              .map((p) => wbsLabel(p, wbsNames))
                              .join(" › ")
                          : undefined
                      }
                    >
                      {t.wbsCode || "—"}
                    </span>
                    <span className="s-name">{t.name || "（無題）"}</span>
                    <span className="s-assignee">{t.assignee}</span>
                  </div>
                );
              })}
            </div>
          ) : null}
          {total === 0 ? (
            <div className="search-empty">
              {q ? "該当なし" : "名前・WBS・担当で検索"}
            </div>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
