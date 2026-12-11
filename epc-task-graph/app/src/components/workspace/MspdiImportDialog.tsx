import { useMemo, useState } from "react";
import {
  DISC_LABEL,
  buildMspdiImport,
  checkMspdiDates,
  mspdiDefaultOptions,
  type Discipline,
  type MspdiImportResult,
  type MspdiParsed,
} from "../../domain";
import { shortDate } from "../../domain/insights";
import { Dialog } from "./Dialog";

const MAX_SHOWN = 10;
const DOW = "日月火水木金土";

const defaultName = (fileName: string, p: MspdiParsed): string =>
  fileName.replace(/(\.mspdi)?\.xml$/i, "").trim() || p.title || p.name || "MS Project取込";

// MS Project XML（MSPDI）を新しいプロジェクトとして取り込む前の確認ダイアログ。
// 件数・MS Project の日付との一致・変換内容を示し、基準日/担当者/工種の対応を選べる。
export function MspdiImportDialog({
  fileName,
  parsed,
  by,
  onApply,
  onClose,
}: {
  fileName: string;
  parsed: MspdiParsed;
  by: string;
  onApply: (result: MspdiImportResult, name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(() => defaultName(fileName, parsed));
  const [opts, setOpts] = useState(() => mspdiDefaultOptions(parsed));
  const result = useMemo(() => buildMspdiImport(parsed, opts, by), [parsed, opts, by]);
  const check = useMemo(() => checkMspdiDates(result, MAX_SHOWN), [result]);
  const s = result.stats;
  const cal = result.calendar;
  const wbsCount = Object.keys(result.wbsNames).length;
  const allMatched = check.total > 0 && check.matched === check.total;
  const canApply = !result.cycle && name.trim() !== "" && s.tasks > 0;
  const setDiscipline = (code: string, d: Discipline) =>
    setOpts((o) => ({ ...o, disciplineByTop: { ...o.disciplineByTop, [code]: d } }));

  return (
    <Dialog
      title="MS Project XMLの取込"
      subtitle={`「${fileName}」を新しいプロジェクトとして取り込みます。要約タスクは WBS の名称になります。`}
      onClose={onClose}
      className="mspdi-import-dialog"
    >
      <div className="dialog-body" data-testid="mspdi-import-dialog">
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

        <label className="form-field">
          プロジェクト名 <span className="required">必須</span>
          <input data-autofocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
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
          onClick={() => onApply(result, name.trim())}
        >
          取り込む
        </button>
      </div>
    </Dialog>
  );
}
