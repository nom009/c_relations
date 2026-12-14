import { useMemo, useState } from "react";
import {
  DISC_LABEL,
  buildMspdiImport,
  checkMspdiDates,
  emptyDoc,
  mspdiDefaultOptions,
  planMspdiMerge,
  validateDoc,
  type Discipline,
  type MspdiImportResult,
  type MspdiMergeCurrent,
  type MspdiParsed,
} from "../../domain";
import { shortDate } from "../../domain/insights";
import { Dialog } from "./Dialog";

const MAX_SHOWN = 10;
const DOW = "日月火水木金土";

const defaultName = (fileName: string, p: MspdiParsed): string =>
  fileName.replace(/(\.mspdi)?\.xml$/i, "").trim() || p.title || p.name || "MS Project取込";

// MS Project XML（MSPDI）を取り込む前の確認ダイアログ。新しいプロジェクトとして追加するか、
// 現在のプロジェクトを更新（再取込）するかを選べる。件数・MS Project の日付との一致・変換内容を示し、
// 基準日/担当者/工種の対応を選べる。
export function MspdiImportDialog({
  fileName,
  parsed,
  by,
  current,
  onApply,
  onUpdate,
  onClose,
}: {
  fileName: string;
  parsed: MspdiParsed;
  by: string;
  // 更新の対象になる現在のプロジェクト（null なら更新はできない）。
  current: (MspdiMergeCurrent & { name: string }) | null;
  onApply: (result: MspdiImportResult, name: string) => void;
  onUpdate: (result: MspdiImportResult, deleteMissing: boolean) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(() => defaultName(fileName, parsed));
  const [opts, setOpts] = useState(() => mspdiDefaultOptions(parsed));
  const result = useMemo(() => buildMspdiImport(parsed, opts, by), [parsed, opts, by]);
  // 既定は、現在のプロジェクトのタスクが MS Project の UID で一致するとき（以前この仕組みで取り込んだ案件）だけ更新。
  const [mode, setMode] = useState<"update" | "new">(() =>
    current && planMspdiMerge(current, result).summary.matchedByUid > 0 ? "update" : "new",
  );
  const [deleteMissing, setDeleteMissing] = useState(false);
  const updateTarget = mode === "update" ? current : null;
  const plan = useMemo(
    () => (updateTarget ? planMspdiMerge(updateTarget, result, { deleteMissing }) : null),
    [updateTarget, result, deleteMissing],
  );
  const planError = useMemo(() => {
    if (!plan) return null;
    const v = validateDoc({ ...emptyDoc(), tasks: plan.tasks, dependencies: plan.dependencies });
    return v.ok ? null : v.errors.slice(0, 2).join(" / ");
  }, [plan]);
  const check = useMemo(() => checkMspdiDates(result, MAX_SHOWN), [result]);
  const s = result.stats;
  const cal = result.calendar;
  const wbsCount = Object.keys(result.wbsNames).length;
  const allMatched = check.total > 0 && check.matched === check.total;
  const ms = plan?.summary;
  const pc = plan?.projectChanges;
  const nothingToDo =
    !!ms &&
    !!pc &&
    ms.added + ms.updated + ms.linked + ms.deleted + ms.depsAdded + ms.depsRemoved + ms.depsUpdated === 0 &&
    pc.dataDateFrom === null &&
    !pc.calendarChanged &&
    pc.wbsNamesChanged === 0;
  const canApply = !result.cycle && s.tasks > 0 && (plan ? !planError && !nothingToDo : name.trim() !== "");
  const setDiscipline = (code: string, d: Discipline) =>
    setOpts((o) => ({ ...o, disciplineByTop: { ...o.disciplineByTop, [code]: d } }));
  const projectNotes = pc
    ? [
        pc.dataDateFrom !== null ? `基準日 ${shortDate(pc.dataDateFrom)} → ${shortDate(result.dataDate)}` : "",
        pc.calendarChanged ? "カレンダーを MS Project に合わせます" : "",
        pc.wbsNamesChanged > 0 ? `WBS名称 ${pc.wbsNamesChanged}件` : "",
      ].filter(Boolean)
    : [];

  return (
    <Dialog
      title="MS Project XMLの取込"
      subtitle={
        plan
          ? `「${fileName}」の内容で現在のプロジェクトを更新します。日程・進捗・依存関係は MS Project に合わせ、担当とメモはアプリの内容を残します。`
          : `「${fileName}」を新しいプロジェクトとして取り込みます。要約タスクは WBS の名称になります。`
      }
      onClose={onClose}
      className="mspdi-import-dialog"
    >
      <div className="dialog-body" data-testid="mspdi-import-dialog">
        {current ? (
          <fieldset className="mspdi-disc mspdi-mode">
            <legend>取り込み方</legend>
            <label>
              <input
                type="radio"
                name="mspdi-mode"
                data-testid="mspdi-mode-update"
                checked={mode === "update"}
                onChange={() => setMode("update")}
              />
              <span>現在のプロジェクト「{current.name}」を更新</span>
            </label>
            <label>
              <input
                type="radio"
                name="mspdi-mode"
                data-testid="mspdi-mode-new"
                checked={mode === "new"}
                onChange={() => setMode("new")}
              />
              <span>新しいプロジェクトとして追加</span>
            </label>
          </fieldset>
        ) : null}
        {plan && ms && updateTarget ? (
          <>
            <dl className="csv-merge-summary">
              <div>
                <dt>追加</dt>
                <dd data-testid="mspdi-merge-added">{ms.added}</dd>
              </div>
              <div>
                <dt>更新</dt>
                <dd data-testid="mspdi-merge-updated">{ms.updated}</dd>
              </div>
              <div>
                <dt>変更なし</dt>
                <dd data-testid="mspdi-merge-unchanged">{ms.unchanged + ms.linked}</dd>
              </div>
              <div className={deleteMissing && ms.missing > 0 ? "is-danger" : undefined}>
                <dt>XMLに無い</dt>
                <dd data-testid="mspdi-merge-missing">{ms.missing}</dd>
              </div>
            </dl>
            <p className="csv-merge-deps">
              依存関係: 追加 {ms.depsAdded}・削除 {ms.depsRemoved}・種類/ラグ変更 {ms.depsUpdated}・そのまま{" "}
              {ms.depsKept - ms.depsUpdated}
            </p>
            {ms.matchedByName > 0 ? (
              <p className="csv-merge-note">
                WBS・タスク名で対応付け: {ms.matchedByName} 件（次回からは MS Project の ID で照合します）
              </p>
            ) : null}
            {ms.matchedByUid + ms.matchedByName === 0 && updateTarget.tasks.length > 0 ? (
              <p className="csv-merge-warn" role="alert">
                現在のプロジェクトのタスクと1件も一致しません（別のプロジェクトのファイルの可能性があります）。
              </p>
            ) : null}
            {plan.changes.length ? (
              <details className="mspdi-notes">
                <summary>更新されるタスク {plan.changes.length}件</summary>
                <ul>
                  {plan.changes.slice(0, MAX_SHOWN).map((c) => (
                    <li key={c.id}>
                      {c.wbsCode ? `${c.wbsCode} ` : ""}
                      {c.name}: {c.fields.join("・")}
                    </li>
                  ))}
                  {plan.changes.length > MAX_SHOWN ? <li>…ほか {plan.changes.length - MAX_SHOWN} 件</li> : null}
                </ul>
              </details>
            ) : null}
            {ms.missing > 0 ? (
              <>
                <div className={deleteMissing ? "csv-merge-warn" : undefined} data-testid="mspdi-merge-missing-list">
                  <p className={deleteMissing ? undefined : "csv-merge-note"}>
                    XMLに無いタスク {ms.missing} 件（アプリで追加したタスクを含みます）
                    {deleteMissing ? "。次のタスクと、その依存関係を削除します（「元に戻す」で戻せます）。" : "。残します。"}
                  </p>
                  <ul>
                    {plan.missingTasks.slice(0, MAX_SHOWN).map((t) => (
                      <li key={t.id}>
                        {t.wbsCode ? `${t.wbsCode} ` : ""}
                        {t.name}
                      </li>
                    ))}
                    {ms.missing > MAX_SHOWN ? <li>…ほか {ms.missing - MAX_SHOWN} 件</li> : null}
                  </ul>
                </div>
                <label className="form-checkbox">
                  <input
                    type="checkbox"
                    data-testid="mspdi-merge-delete-missing"
                    checked={deleteMissing}
                    onChange={(e) => setDeleteMissing(e.target.checked)}
                  />
                  これらのタスクを削除する
                </label>
              </>
            ) : null}
            {projectNotes.length ? (
              <p className="csv-merge-note">
                プロジェクト: {projectNotes.join("・")}
                {pc && (pc.dataDateFrom !== null || pc.calendarChanged)
                  ? "（基準日とカレンダーは「元に戻す」の対象外です）"
                  : ""}
              </p>
            ) : null}
            {planError ? (
              <p className="csv-merge-warn" role="alert" data-testid="mspdi-merge-error">
                反映できません: {planError}
              </p>
            ) : null}
            {nothingToDo ? (
              <p className="csv-merge-note" data-testid="mspdi-merge-nothing">
                現在のプロジェクトと同じです（変更はありません）。
              </p>
            ) : null}
          </>
        ) : (
          <dl className="csv-merge-summary">
            <div>
              <dt>タスク</dt>
              <dd data-testid="mspdi-import-tasks">{s.tasks}</dd>
            </div>
            <div>
              <dt>マイルストーン</dt>
              <dd>{s.milestones}</dd>
            </div>
            <div>
              <dt>依存関係</dt>
              <dd data-testid="mspdi-import-deps">{result.dependencies.length}</dd>
            </div>
            <div>
              <dt>WBS</dt>
              <dd>{wbsCount}</dd>
            </div>
          </dl>
        )}
        <p className="csv-merge-deps">
          {s.start && s.finish ? `日程 ${shortDate(s.start)} 〜 ${shortDate(s.finish)}・` : ""}
          依存関係の内訳 FS {s.links.FS}・SS {s.links.SS}・FF {s.links.FF}・SF {s.links.SF}（元の依存関係 {s.sourceLinks}）
          <br />
          カレンダー「{cal.name}」稼働 {cal.workingDays.map((d) => DOW[d]).join("")}・休日 {cal.holidays.length}日
        </p>
        {result.cycle ? (
          <div className="csv-merge-warn" role="alert" data-testid="mspdi-import-cycle">
            <p>依存関係が循環しているため取り込めません。MS Project 側で次の経路を見直してください。</p>
            <ul>
              {result.cycle.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </div>
        ) : check.total ? (
          <details className={"mspdi-check " + (allMatched ? "is-ok" : "is-warn")}>
            <summary data-testid="mspdi-import-check">
              MS Projectの日付と一致: {check.matched} / {check.total} タスク
            </summary>
            {allMatched ? (
              <p>すべての未着手タスクの開始日・終了日が MS Project と同じになります。</p>
            ) : (
              <>
                <p>
                  一致しないタスク（先頭 {check.mismatches.length} 件）。基準日がプロジェクト開始日と異なる場合や、
                  MS Project 固有の設定（取り込まない制約など）があると日付がずれます。
                </p>
                <ul>
                  {check.mismatches.map((m, i) => (
                    <li key={i}>
                      {m.wbs ? `${m.wbs} ` : ""}
                      {m.name}: MS {shortDate(m.msStart)}〜{shortDate(m.msFinish ?? m.msStart)} → {shortDate(m.appStart)}〜{shortDate(m.appFinish)}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </details>
        ) : null}

        {plan ? null : (
          <label className="form-field">
            プロジェクト名 <span className="required">必須</span>
            <input data-autofocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <div className="form-grid">
          <label className="form-field">
            基準日
            <input
              type="date"
              value={opts.dataDate}
              onChange={(e) => setOpts((o) => ({ ...o, dataDate: e.target.value }))}
            />
            {parsed.startDate ? <small>MS Project の開始日は {shortDate(parsed.startDate)}</small> : null}
          </label>
          <label className="form-field">
            担当者に使う項目
            <select
              value={opts.assigneeField}
              data-testid="mspdi-import-assignee"
              onChange={(e) => setOpts((o) => ({ ...o, assigneeField: e.target.value }))}
            >
              <option value="">なし</option>
              {parsed.resources.size ? <option value="resource">リソース名</option> : null}
              {parsed.fields.map((f) => (
                <option value={f.id} key={f.id}>
                  {f.label}（{f.count}件）
                </option>
              ))}
            </select>
          </label>
        </div>
        {parsed.fields.length ? (
          <label className="form-checkbox">
            <input
              type="checkbox"
              checked={opts.notesFromFields}
              onChange={(e) => setOpts((o) => ({ ...o, notesFromFields: e.target.checked }))}
            />
            その他のカスタム項目（{parsed.fields.length}項目）を「項目名: 値」でメモに入れる
          </label>
        ) : null}
        {parsed.topWbs.length ? (
          <fieldset className="mspdi-disc">
            <legend>工種（WBS の最上位ごと）</legend>
            {parsed.topWbs.map((t) => (
              <label key={t.code}>
                <span>
                  {t.code || "（WBSなし）"} {t.name}
                  <small>{t.count}件</small>
                </span>
                <select
                  value={opts.disciplineByTop[t.code] ?? t.guess}
                  onChange={(e) => setDiscipline(t.code, e.target.value as Discipline)}
                >
                  {Object.entries(DISC_LABEL).map(([v, l]) => (
                    <option value={v} key={v}>
                      {v} · {l}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </fieldset>
        ) : null}
        {plan ? (
          <p className="csv-merge-note">
            担当・メモは追加するタスクと空欄のタスクに、工種は追加するタスクにだけ使います。
          </p>
        ) : null}
        <details className="mspdi-notes">
          <summary>
            変換の内容 {result.info.length}件
            {result.warnings.length ? `・注意 ${result.warnings.length}件` : ""}
          </summary>
          <ul>
            {result.info.map((m, i) => (
              <li key={"i" + i}>{m}</li>
            ))}
            {result.warnings.map((m, i) => (
              <li key={"w" + i} className="is-warn">
                {m}
              </li>
            ))}
          </ul>
        </details>
      </div>
      <div className="dialog-footer">
        <button type="button" className="btn" onClick={onClose}>
          キャンセル
        </button>
        <button
          type="button"
          className="btn primary"
          data-testid="mspdi-import-apply"
          disabled={!canApply}
          onClick={() => (plan ? onUpdate(result, deleteMissing) : onApply(result, name.trim()))}
        >
          {plan ? "反映する" : "取り込む"}
        </button>
      </div>
    </Dialog>
  );
}
