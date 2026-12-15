// 左パネル（§2.8）: 私は誰・組込みビュー・フィルタ（DIM/ISOLATE）・展開レベル・稼働カレンダー・統計・凡例。
import { useId, useMemo, useState } from "react";
import { useApp, selectActiveCalendar, selectReadOnly, type QuickPresetId } from "../store/store";
import { useAssigneeOptions, useCurrentWbsLevel, useVisibleGraph } from "../store/hooks";
import { HolidayPresets } from "./HolidayPresets";
import { WbsNamesDialog } from "./workspace/WbsNamesDialog";
import { MOD_LABEL } from "./keyboard";
import { shortDate } from "../domain/insights";
import {
  naturalWbsCompare,
  wbsNameOf,
  isValidIsoDate,
  DISCIPLINES,
  STATUSES,
  DISC_COLOR,
  DISC_LABEL,
  STATUS_LABEL,
  isFilterActive,
  lookaheadStart,
  todayIso,
  wbsDepth,
  type GraphFilter,
  type Task,
} from "../domain";

// WBSツリーパネル（§1.3/§2.7）: WBS階層を折り畳み可能なツリーで表示。ラベルクリックでその
// サブツリーに絞り込み（wbsPrefixes フィルタ・トグル）。件数付き。ナビの主役の一つ。
interface WbsNode {
  prefix: string;
  count: number;
  children: WbsNode[];
}
function buildWbsCountTree(tasks: Task[]): WbsNode[] {
  const count = new Map<string, number>();
  const childSet = new Map<string, Set<string>>(); // 親prefix（''=ルート）→子prefix集合
  for (const t of tasks) {
    const segs = (t.wbsCode || "")
      .split(".")
      .map((x) => x.trim())
      .filter(Boolean);
    let path = "";
    let parent = "";
    for (const seg of segs) {
      path = path ? path + "." + seg : seg;
      count.set(path, (count.get(path) ?? 0) + 1);
      if (!childSet.has(parent)) childSet.set(parent, new Set());
      childSet.get(parent)!.add(path);
      parent = path;
    }
  }
  const build = (prefix: string): WbsNode[] =>
    [...(childSet.get(prefix) ?? [])]
      .sort(naturalWbsCompare)
      .map((p) => ({
        prefix: p,
        count: count.get(p) ?? 0,
        children: build(p),
      }));
  return build("");
}

function WbsTreePanel() {
  const tasks = useApp((s) => s.tasks);
  const wbsNames = useApp((s) => s.project.wbsNames);
  const readOnly = useApp(selectReadOnly);
  const activePrefixes = useApp((s) => s.viewSpec.filter.wbsPrefixes);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [namesOpen, setNamesOpen] = useState(false);
  const tree = useMemo(() => buildWbsCountTree(tasks), [tasks]);
  const active = new Set(activePrefixes ?? []);
  const idBase = useId(); // 見出し・下位グループの id の接頭辞（aria-labelledby / aria-controls 用）
  const headId = `${idBase}-wbs-tree-head`;

  const toggle = (p: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });
  // 通常クリック＝そのWBSだけに絞る（再クリックで解除）。Ctrl/⌘＋クリック＝複数選択に追加・除外。
  const clickNode = (p: string, multi: boolean) => {
    const cur = useApp.getState().viewSpec.filter.wbsPrefixes ?? [];
    if (multi) {
      const next = cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p];
      useApp.getState().setFilter({ wbsPrefixes: next.length ? next : undefined });
    } else if (cur.length === 1 && cur[0] === p)
      useApp.getState().setFilter({ wbsPrefixes: undefined });
    else useApp.getState().setFilter({ wbsPrefixes: [p] });
  };
  const renderNode = (node: WbsNode, depth: number): React.ReactNode => {
    const name = wbsNameOf(node.prefix, wbsNames); // WBS 名称（無ければ ''）
    const isOpen = expanded.has(node.prefix);
    const groupId = `${idBase}-g-${node.prefix.replace(/\s+/g, "_")}`;
    return (
      <div key={node.prefix}>
        <div
          className={"wbs-tree-row" + (active.has(node.prefix) ? " active" : "")}
        >
          {node.children.length ? (
            <button
              type="button"
              className="wbs-tree-tog"
              onClick={() => toggle(node.prefix)}
              title={isOpen ? "折り畳み" : "展開"}
              aria-expanded={isOpen}
              aria-controls={isOpen ? groupId : undefined}
              aria-label={`${node.prefix}${name ? " " + name : ""} の下位を${isOpen ? "折り畳む" : "展開"}`}
            >
              {isOpen ? "▾" : "▸"}
            </button>
          ) : (
            <span className="wbs-tree-tog empty" />
          )}
          <button
            type="button"
            className="wbs-tree-label"
            style={{ paddingLeft: depth * 4 }}
            title={
              (name ? `${node.prefix} ${name}：` : "") +
              `このWBSで絞り込み（再クリックで解除・${MOD_LABEL}＋クリックで複数選択）`
            }
            aria-pressed={active.has(node.prefix)}
            data-prefix={node.prefix}
            onClick={(e) => clickNode(node.prefix, e.ctrlKey || e.metaKey)}
          >
            <span className="mono">{node.prefix}</span>{" "}
            {name ? (
              <>
                <span className="wbs-tree-name">{name}</span>{" "}
              </>
            ) : null}
            <span className="muted">({node.count})</span>
          </button>
        </div>
        {isOpen ? (
          <div role="group" id={groupId} aria-label={`${node.prefix} の下位`}>
            {node.children.map((c) => renderNode(c, depth + 1))}
          </div>
        ) : null}
      </div>
    );
  };

  if (!tree.length) return null;
  return (
    <>
      <div className="wbs-tree-head">
        <h3 id={headId}>WBSツリー</h3>
        {!readOnly ? (
          <button
            type="button"
            className="wbs-tree-edit"
            title="WBSコードに名称（例：1.2 → 配管設計）を付ける"
            onClick={() => setNamesOpen(true)}
          >
            名称を編集
          </button>
        ) : null}
      </div>
      <div className="wbs-tree" data-testid="wbs-tree" role="group" aria-labelledby={headId}>
        {tree.map((n) => renderNode(n, 0))}
      </div>
      <div className="filter-hint">{MOD_LABEL}＋クリックで複数の WBS を選べます</div>
      {namesOpen ? <WbsNamesDialog onClose={() => setNamesOpen(false)} /> : null}
    </>
  );
}

// 保存ビュー（§2.8/§12.3.8 PR-T2④）: 現在のフィルタ/表示/折り畳み/テーブル状態を名前付きで保存・適用。
function SavedViews() {
  const views = useApp((s) => s.savedViews);
  const defaultViewId = useApp((s) => s.defaultViewId);
  const [name, setName] = useState("");
  const save = () => {
    useApp.getState().saveCurrentView(name);
    setName("");
  };
  return (
    <>
      <h3>保存した表示</h3>
      <div className="row">
        <input
          aria-label="保存する表示の名前"
          className="sv-input"
          placeholder="現在のビューを保存…"
          value={name}
          data-testid="saveview-name"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
          }}
        />
        <button className="btn" data-testid="saveview-btn" onClick={save}>
          保存
        </button>
      </div>
      {views.length ? (
        <div className="sv-list" data-testid="saveview-list">
          {views.map((v) => (
            <div className="sv-item" key={v.id}>
              {/* ★＝起動時に自動適用する既定ビュー（実用化: 毎回"自分の入口"で開く） */}
              <span
                className={"sv-star" + (defaultViewId === v.id ? " on" : "")}
                title={
                  defaultViewId === v.id
                    ? "既定ビュー（起動時に自動適用）"
                    : "既定ビューにする（起動時に自動適用）"
                }
                onClick={() => useApp.getState().setDefaultView(v.id)}
              >
                {defaultViewId === v.id ? "★" : "☆"}
              </span>
              <span
                className="name"
                title="このビューを適用"
                onClick={() => useApp.getState().applyView(v.id)}
              >
                {v.name}
              </span>
              <span
                className="x"
                title="削除"
                onClick={() => useApp.getState().deleteView(v.id)}
              >
                ×
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="stat">— まだありません</div>
      )}
      {views.length ? (
        <div className="stat" style={{ marginTop: 3 }}>
          ★で「起動時に自動適用」＝毎回この絞り込みで開く
        </div>
      ) : null}
    </>
  );
}

// 稼働カレンダー編集（§9.1/Phase2）: 稼働曜日トグル＋祝日。土日も稼働日に設定できる。
const WD_LABELS = ["日", "月", "火", "水", "木", "金", "土"];
function CalendarEditor() {
  const cal = useApp(selectActiveCalendar);
  if (!cal) return null;
  const wd = new Set(cal.workingDays);
  const toggle = (n: number) => {
    if (wd.has(n) && cal.workingDays.length <= 1) return; // 全非稼働は不可
    const next = wd.has(n)
      ? cal.workingDays.filter((x) => x !== n)
      : [...cal.workingDays, n].sort((a, b) => a - b);
    useApp.getState().updateCalendar({ workingDays: next });
  };
  return (
    <>
      <h3>稼働カレンダー</h3>
      <div className="row wd-row" data-testid="workingdays">
        {WD_LABELS.map((lbl, n) => (
          <button
            key={n}
            className={
              "wd-btn" +
              (wd.has(n) ? " on" : "") +
              (n === 0 || n === 6 ? " weekend" : "")
            }
            title={
              wd.has(n)
                ? "稼働日（クリックで非稼働に）"
                : "非稼働日（クリックで稼働に）"
            }
            onClick={() => toggle(n)}
          >
            {lbl}
          </button>
        ))}
      </div>
      <div className="field">
        <label>祝日（1行1日・yyyy-mm-dd）</label>
        {/* プリセット適用などでストア側が変わったら作り直して表示を同期する */}
        <textarea
          key={cal.holidays.join(",")}
          rows={2}
          defaultValue={cal.holidays.join("\n")}
          placeholder={"2026-05-03\n2026-05-04"}
          onBlur={(e) => {
            const hs = e.target.value
              .split(/[\s,]+/)
              .map((x) => x.trim())
              .filter(isValidIsoDate);
            useApp.getState().updateCalendar({ holidays: hs });
          }}
        />
      </div>
      <HolidayPresets />
    </>
  );
}

// 担当の複数選択（大規模案件では部署・協力会社が数十に及ぶため、検索つきチェックリストにする）。
const ASSIGNEE_SEARCH_MIN = 8;
function AssigneeFilter() {
  const tasks = useApp((s) => s.tasks);
  const me = useApp((s) => s.me);
  const selected = useApp((s) => s.viewSpec.filter.assignees);
  const options = useAssigneeOptions();
  const [q, setQ] = useState("");
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of tasks)
      if (t.assignee) m.set(t.assignee, (m.get(t.assignee) ?? 0) + 1);
    return m;
  }, [tasks]);
  const sel = new Set(selected ?? []);
  const all = [...(me ? ["@me"] : []), ...options];
  for (const a of sel) if (!all.includes(a)) all.push(a); // 保存した表示の担当が今は無い場合も外せるように
  const label = (a: string) => (a === "@me" ? `自分（${me}）` : a);
  const query = q.trim().toLowerCase();
  const shown = query
    ? all.filter((a) => sel.has(a) || label(a).toLowerCase().includes(query))
    : all;
  return (
    <div className="field">
      <div className="filter-label-row">
        <label>担当{sel.size ? `（${sel.size}件選択）` : ""}</label>
        {sel.size ? (
          <button
            type="button"
            className="filter-sub-clear"
            onClick={() => useApp.getState().setFilter({ assignees: undefined })}
          >
            選択を解除
          </button>
        ) : null}
      </div>
      {all.length > ASSIGNEE_SEARCH_MIN ? (
        <input
          aria-label="担当を検索"
          placeholder="担当を検索"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      ) : null}
      {all.length ? (
        <div className="check-list" role="group" aria-label="担当" data-testid="assignee-filter">
          {shown.map((a) => (
            <label className="check-row" key={a}>
              <input
                type="checkbox"
                checked={sel.has(a)}
                onChange={() => useApp.getState().toggleArrayFilter("assignees", a)}
              />
              <span className="check-name">{label(a)}</span>
              <span className="check-count">{counts.get(a === "@me" ? me : a) ?? 0}</span>
            </label>
          ))}
          {!shown.length ? <div className="stat">該当する担当がありません</div> : null}
        </div>
      ) : (
        <div className="stat">担当が設定されたタスクがありません</div>
      )}
    </div>
  );
}

// WBS プレフィックスの直接入力（カンマ区切りで複数）。入力中は下書きを保持し、区切り文字が消えないようにする。
function WbsPrefixInput() {
  const prefixes = useApp((s) => s.viewSpec.filter.wbsPrefixes);
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      aria-label="WBSプレフィックス"
      placeholder="例 1.2, 2.1"
      value={draft ?? (prefixes ?? []).join(", ")}
      onChange={(e) => {
        setDraft(e.target.value);
        const list = [
          ...new Set(
            e.target.value
              .split(/[,、\s]+/)
              .map((x) => x.trim())
              .filter(Boolean),
          ),
        ];
        useApp.getState().setFilter({ wbsPrefixes: list.length ? list : undefined });
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

// 期間（日付指定）: 予定期間が範囲に重なるタスク（完了済みも含む）。月次報告の対象期間など。
function DateRangeFilter() {
  const range = useApp((s) => s.viewSpec.filter.dateRange);
  const update = (k: "from" | "to", v: string) => {
    const next = { ...(range ?? {}), [k]: v || undefined };
    useApp
      .getState()
      .setFilter({ dateRange: next.from || next.to ? next : undefined });
  };
  return (
    <div className="field">
      <label>期間（日付指定）</label>
      <div className="date-range">
        <input
          type="date"
          aria-label="期間の開始日"
          value={range?.from ?? ""}
          onChange={(e) => update("from", e.target.value)}
        />
        <span>から</span>
        <input
          type="date"
          aria-label="期間の終了日"
          value={range?.to ?? ""}
          onChange={(e) => update("to", e.target.value)}
        />
        <span>まで</span>
      </div>
    </div>
  );
}

// ルックアヘッド（基準日から N 週）。週次工程会議の「今後 3 週・6 週」に合わせる。
const LOOKAHEAD_WEEKS = [1, 2, 3, 6];
const FLOAT_OPTIONS = [5, 10, 20, 30];
type SignalKey = "overdueOnly" | "slippedOnly" | "readyOnly" | "dataIssuesOnly";
const SIGNALS: { key: SignalKey; label: string; title: string }[] = [
  {
    key: "overdueOnly",
    label: "期限超過",
    title: "予定終了日を過ぎた、または予定開始日を過ぎても未着手のタスク",
  },
  {
    key: "slippedOnly",
    label: "BL比遅れ",
    title: "保存したベースラインより終了が遅れている未完了タスク",
  },
  {
    key: "readyOnly",
    label: "着手可能",
    title: "未着手で、先行タスクがすべて完了しているタスク",
  },
  {
    key: "dataIssuesOnly",
    label: "実績不整合",
    title: "実績日の未入力・前後関係の誤り・基準日より後の実績日があるタスク",
  },
];

type ArrayFilterKey = "disciplines" | "statuses";

// 「よく使う」プリセット（左パネル）。押下状態は絞り込みの内容がプリセットと一致しているかで判定する。
const QUICK_PRESET_CHIPS: {
  id: QuickPresetId;
  label: string;
  title: string;
  isOn: (f: GraphFilter, up: number, down: number) => boolean;
}[] = [
  {
    id: "myTwoWeeks",
    label: "自分の2週間",
    title: "自分の担当で、今後2週間に予定がかかる未完了タスク（前後1世代の受け渡しも表示）",
    isOn: (f) =>
      f.lookaheadDays === 14 && f.assignees?.length === 1 && f.assignees[0] === "@me",
  },
  {
    id: "lowFloat",
    label: "余裕日数5日以下",
    title: "余裕日数が5日以下の未完了タスク（クリティカルパスも強調）",
    isOn: (f) => f.floatMaxDays === 5,
  },
  {
    id: "overdue",
    label: "期限超過",
    title: "予定終了日を過ぎた、または予定開始日を過ぎても未着手のタスク",
    isOn: (f) => !!f.overdueOnly,
  },
  {
    id: "milestoneHandoff",
    label: "マイルストーン＋受け渡し",
    title: "マイルストーンと、その前後1世代の受け渡し先",
    isOn: (f, up, down) => !!f.milestonesOnly && up === 1 && down === 1,
  },
];

export function LeftPanel() {
  const filter = useApp((s) => s.viewSpec.filter);
  const displayMode = useApp((s) => s.viewSpec.displayMode);
  const currentLevel = useCurrentWbsLevel();
  const scopeDepth = useApp((s) => wbsDepth(s.viewSpec.scopeWbs));
  const me = useApp((s) => s.me);
  const viewSpec = useApp((s) => s.viewSpec);
  const dataDate = useApp((s) => s.project.dataDate);
  const lookFrom = lookaheadStart(dataDate, todayIso());
  // 詳細設定（私は誰/表示モード/展開/検索/カレンダー/統計/凡例）は既定で折り畳む（§大胆に隠す）。
  const [showDetails, setShowDetails] = useState(false);

  const { stats } = useVisibleGraph();
  const filtering = isFilterActive(filter);
  const floatOptions =
    typeof filter.floatMaxDays === "number" && !FLOAT_OPTIONS.includes(filter.floatMaxDays)
      ? [...FLOAT_OPTIONS, filter.floatMaxDays].sort((a, b) => a - b)
      : FLOAT_OPTIONS;

  const chip = (key: ArrayFilterKey, val: string, label: string) => (
    <button
      type="button"
      aria-pressed={((filter[key] as string[] | undefined) || []).includes(val)}
      key={val}
      className={
        "chip" +
        (((filter[key] as string[] | undefined) || []).includes(val)
          ? " on"
          : "")
      }
      onClick={() => useApp.getState().toggleArrayFilter(key, val)}
    >
      {label}
    </button>
  );

  return (
    <div className="panel">
      <h3 className="panel-title">絞り込み</h3>
      <div className="row">
        <button
          className="btn"
          onClick={() => useApp.getState().quickMyTasks()}
        >
          自分のタスク
        </button>
        <button
          className={"btn" + (viewSpec.filter.criticalOnly ? " on" : "")}
          aria-pressed={!!viewSpec.filter.criticalOnly}
          onClick={() => useApp.getState().quickCriticalOnly()}
          title="クリティカルパス上のタスクだけを表示"
        >
          クリティカルパスだけ
        </button>
        <button
          className={"btn" + (filter.milestonesOnly ? " on" : "")}
          aria-pressed={!!filter.milestonesOnly}
          onClick={() =>
            useApp
              .getState()
              .setFilter({
                milestonesOnly: !filter.milestonesOnly,
              } as Partial<GraphFilter>)
          }
        >
          マイルストーン
        </button>
      </div>
      <div className="field">
        <label id="preset-label">よく使う</label>
        <div className="row" role="group" aria-labelledby="preset-label">
          {QUICK_PRESET_CHIPS.map((p) => {
            const on = p.isOn(filter, viewSpec.boundaryUp || 0, viewSpec.boundaryDown || 0);
            return (
              <button
                type="button"
                key={p.id}
                className={"chip" + (on ? " on" : "")}
                aria-pressed={on}
                data-testid={`preset-${p.id}`}
                title={p.title}
                onClick={() => useApp.getState().applyQuickPreset(p.id)}
              >
                {p.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 前後の受け渡しを何世代まで文脈に含めるか（担当＋前後ビューの深さ調節・§2.9拡張） */}
      <div
        className="boundary"
        data-testid="boundary"
        title="絞り込んだタスクの前後（受け渡し先）を何世代まで一緒に表示するか"
      >
        <span className="boundary-label">受け渡しも表示</span>
        <span className="boundary-step">
          前
          <button
            className="stepbtn"
            aria-label="前の世代を減らす"
            onClick={() =>
              useApp
                .getState()
                .setBoundary(
                  (viewSpec.boundaryUp || 0) - 1,
                  viewSpec.boundaryDown || 0,
                )
            }
          >
            −
          </button>
          <b data-testid="boundary-up">{viewSpec.boundaryUp || 0}</b>
          <button
            className="stepbtn"
            aria-label="前の世代を増やす"
            onClick={() =>
              useApp
                .getState()
                .setBoundary(
                  (viewSpec.boundaryUp || 0) + 1,
                  viewSpec.boundaryDown || 0,
                )
            }
          >
            ＋
          </button>
        </span>
        <span className="boundary-step">
          後
          <button
            className="stepbtn"
            aria-label="後の世代を減らす"
            onClick={() =>
              useApp
                .getState()
                .setBoundary(
                  viewSpec.boundaryUp || 0,
                  (viewSpec.boundaryDown || 0) - 1,
                )
            }
          >
            −
          </button>
          <b data-testid="boundary-down">{viewSpec.boundaryDown || 0}</b>
          <button
            className="stepbtn"
            aria-label="後の世代を増やす"
            onClick={() =>
              useApp
                .getState()
                .setBoundary(
                  viewSpec.boundaryUp || 0,
                  (viewSpec.boundaryDown || 0) + 1,
                )
            }
          >
            ＋
          </button>
        </span>
      </div>

      {/* 主要フィルタは常時表示。条件はすべて AND で掛け合わさる（大量タスクを段階的に絞る）。 */}
      <div className="field">
        <label htmlFor="filter-text">キーワード</label>
        <input
          id="filter-text"
          data-testid="filter-text"
          type="search"
          placeholder="名称・WBS・担当・メモ"
          title="空白で区切ると、すべての語を含むタスクに絞ります"
          value={filter.text || ""}
          onChange={(e) =>
            useApp.getState().setFilter({ text: e.target.value || undefined })
          }
        />
      </div>
      <div className="field">
        <label id="lookahead-label">
          {lookFrom.fromToday
            ? `期間（今日 ${shortDate(lookFrom.date)} から${dataDate ? "・基準日が古いため" : ""}）`
            : `期間（基準日 ${shortDate(lookFrom.date)} から）`}
        </label>
        <div className="row" role="group" aria-labelledby="lookahead-label">
          {LOOKAHEAD_WEEKS.map((w) => {
            const on = filter.lookaheadDays === w * 7;
            return (
              <button
                type="button"
                key={w}
                className={"chip" + (on ? " on" : "")}
                aria-pressed={on}
                data-testid={`lookahead-${w}w`}
                title={`${lookFrom.fromToday ? "今日" : "基準日"}から ${w} 週間以内に予定がかかる未完了タスク`}
                onClick={() =>
                  useApp
                    .getState()
                    .setFilter({ lookaheadDays: on ? undefined : w * 7 })
                }
              >
                {w}週
              </button>
            );
          })}
        </div>
      </div>
      <div className="field">
        <label id="signal-label">工程の状況</label>
        <div className="row" role="group" aria-labelledby="signal-label">
          {SIGNALS.map((s) => {
            const on = !!filter[s.key];
            return (
              <button
                type="button"
                key={s.key}
                className={"chip" + (on ? " on" : "")}
                aria-pressed={on}
                data-testid={`signal-${s.key}`}
                title={s.title}
                onClick={() => {
                  const patch: Partial<GraphFilter> = {};
                  patch[s.key] = on ? undefined : true;
                  useApp.getState().setFilter(patch);
                }}
              >
                {s.label}
              </button>
            );
          })}
        </div>
        <select
          aria-label="余裕日数で絞り込み"
          data-testid="float-max"
          value={filter.floatMaxDays ?? ""}
          onChange={(e) =>
            useApp.getState().setFilter({
              floatMaxDays: e.target.value === "" ? undefined : Number(e.target.value),
            })
          }
        >
          <option value="">余裕日数：すべて</option>
          {floatOptions.map((n) => (
            <option key={n} value={n}>
              余裕日数 {n} 日以下
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label>工種</label>
        <div className="row">
          {DISCIPLINES.map((d) => chip("disciplines", d, DISC_LABEL[d]))}
        </div>
      </div>
      <div className="field">
        <label>ステータス</label>
        <div className="row">
          {STATUSES.map((s) => chip("statuses", s, STATUS_LABEL[s]))}
        </div>
      </div>
      <AssigneeFilter />
      <div className="row">
        <button className="btn" onClick={() => useApp.getState().clearFilter()}>
          絞り込みを解除
        </button>
        {filtering ? (
          <span className="stat" aria-live="polite">
            一致 <b>{stats.matched}</b> / {stats.total} 件
          </span>
        ) : null}
      </div>

      <WbsTreePanel />

      <SavedViews />

      {/* ▼ 詳細設定（既定で折り畳み）: 普段は触らない項目をまとめて隠す（大胆に隠す） */}
      <button
        className="details-toggle"
        data-testid="details-toggle"
        onClick={() => setShowDetails((v) => !v)}
      >
        {showDetails ? "▾" : "▸"} 詳細設定
      </button>
      {showDetails ? (
        <div className="details-body" data-testid="details-body">
          <h3>あなたの担当部署</h3>
          <input
            value={me}
            onChange={(e) => useApp.getState().setMe(e.target.value)}
            style={{ width: "100%", padding: "4px 6px" }}
          />

          <h3>詳細な絞り込み</h3>
          <div className="field">
            <label>WBSプレフィックス（カンマ区切りで複数）</label>
            <WbsPrefixInput />
          </div>
          <DateRangeFilter />
          <div className="row">
            <span>表示モード:</span>
            <button
              className={"btn" + (displayMode === "DIM" ? " on" : "")}
              onClick={() => useApp.getState().setDisplayMode("DIM")}
            >
              周囲を薄く表示
            </button>
            <button
              className={"btn" + (displayMode === "ISOLATE" ? " on" : "")}
              onClick={() => useApp.getState().setDisplayMode("ISOLATE")}
            >
              一致するものだけ
            </button>
          </div>

          <h3>WBSの表示階層</h3>
          <div className="row">
            {[1, 2, 3].map((i) => {
              // 表示範囲中は範囲の1つ下から数える（setExpandLevel も同じ基準でそろえる）。
              const n = i + scopeDepth;
              return (
                <button
                  key={n}
                  className={"btn" + (currentLevel === n ? " on" : "")}
                  onClick={() => useApp.getState().setExpandLevel(n)}
                >
                  Lv{n}
                </button>
              );
            })}
          </div>

          <CalendarEditor />

          <h3>表示統計</h3>
          <div className="stat">
            全タスク: <b>{stats.total}</b>
          </div>
          <div className="stat" data-testid="visible-count">
            表示中のカード: <b>{stats.visible}</b>（集約 {stats.aggregates}）
          </div>
          <div className="stat">
            表示中の依存関係: <b>{stats.edges}</b>
          </div>
          <div className="stat">
            マッチ: <b>{stats.matched}</b>
          </div>

          <h3>凡例</h3>
          <div className="legend">
            <span>
              <i style={{ background: DISC_COLOR.E }} />
              設計E
            </span>
            <span>
              <i style={{ background: DISC_COLOR.P }} />
              調達P
            </span>
            <span>
              <i style={{ background: DISC_COLOR.C }} />
              施工C
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
