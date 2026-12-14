// ============================================================================
// MS Project XML 再取込: 現在のプロジェクトに XML の内容を反映する計画を作る（UI非依存の純関数）。
// タスクは MS Project の UID（msUid）で突き合わせる（UID を持たない旧取込のタスクは WBS＋名前）。
// 日程・進捗・依存・基準日・カレンダーは MS Project に合わせ、担当・メモ・工種・配置はアプリの内容を残す。
// XML に無い既存タスクは既定で残す（deleteMissing で削除）。
// ============================================================================
import type { Calendar, Dependency, Task } from './types';
import type { MspdiImportResult } from './mspdi';
import { newId } from './factory';

export interface MspdiMergeSummary {
  added: number;
  updated: number; // 見える変更があるタスク
  unchanged: number;
  // WBS＋名前で対応付け、MS の UID を記録するだけのタスク（見える変更なし）。
  linked: number;
  matchedByUid: number;
  matchedByName: number;
  // XML に無い現在のタスク数と、そのうち削除するもの。
  missing: number;
  deleted: number;
  depsAdded: number;
  depsRemoved: number;
  // depsKept のうち種類・ラグが変わるもの。
  depsUpdated: number;
  depsKept: number;
}

export interface MspdiTaskChange {
  id: string;
  name: string;
  wbsCode: string;
  // 変わった項目のラベル（日本語）。
  fields: string[];
}

export interface MspdiMergePlan {
  tasks: Task[];
  dependencies: Dependency[];
  addedIds: string[];
  // 現在のプロジェクトにあって XML に無いタスク（deleteMissing でなければ tasks に残る）。
  missingTasks: Task[];
  // 実際に削除するタスク（deleteMissing のときだけ missingTasks と同じ）。
  removedTasks: Task[];
  removedDepIds: string[];
  changes: MspdiTaskChange[];
  project: {
    dataDate: string;
    calendar: { name: string; workingDays: number[]; holidays: string[] };
    wbsNames: Record<string, string>;
  };
  projectChanges: {
    // 基準日が変わるときの変更前の値（変わらなければ null）。
    dataDateFrom: string | null;
    calendarChanged: boolean;
    // 追加または名称が変わる WBS コードの数。
    wbsNamesChanged: number;
  };
  summary: MspdiMergeSummary;
}

export interface MspdiMergeCurrent {
  tasks: Task[];
  dependencies: Dependency[];
  dataDate: string;
  calendar?: Calendar | null;
  wbsNames?: Record<string, string>;
}

// MS Project 側が持つ項目（store が既存行へ上書きする対象）。担当・メモは空のときだけ XML の値を入れる。
const MSPDI_TASK_FIELDS = [
  'name',
  'wbsCode',
  'isMilestone',
  'durationDays',
  'status',
  'progress',
  'constraintType',
  'constraintDate',
  'actualStart',
  'actualFinish',
  'baselineStart',
  'baselineFinish',
  'assignee',
  'notes',
  'msUid',
] as const;
type MspdiTaskField = (typeof MSPDI_TASK_FIELDS)[number];

// 再取込が扱う項目が等しいか。ASAP の制約日は意味を持たないので比べない。
export function mspdiFieldsEqual(a: Task, b: Task): boolean {
  return MSPDI_TASK_FIELDS.every((f) => {
    if (f === 'constraintDate' && a.constraintType === 'ASAP' && b.constraintType === 'ASAP') return true;
    return (a[f] ?? null) === (b[f] ?? null);
  });
}

// 再取込が扱う項目だけを取り出す（store が既存行へ上書きする用）。msUid は無ければ含めない。
export function pickMspdiFields(t: Task): Pick<Task, MspdiTaskField> {
  return {
    name: t.name,
    wbsCode: t.wbsCode,
    isMilestone: t.isMilestone,
    durationDays: t.durationDays,
    status: t.status,
    progress: t.progress,
    constraintType: t.constraintType,
    constraintDate: t.constraintDate,
    actualStart: t.actualStart ?? null,
    actualFinish: t.actualFinish ?? null,
    baselineStart: t.baselineStart ?? null,
    baselineFinish: t.baselineFinish ?? null,
    assignee: t.assignee,
    notes: t.notes,
    ...(t.msUid !== undefined ? { msUid: t.msUid } : {}),
  };
}

const sameList = (a: readonly (string | number)[], b: readonly (string | number)[]): boolean =>
  a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');

// カレンダーの名称・稼働曜日・休日が等しいか（並び順は問わない）。
export function sameCalendarContent(
  a: { name: string; workingDays: readonly number[]; holidays: readonly string[] },
  b: { name: string; workingDays: readonly number[]; holidays: readonly string[] },
): boolean {
  return a.name === b.name && sameList(a.workingDays, b.workingDays) && sameList(a.holidays, b.holidays);
}

const hasKey = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

interface Merged {
  task: Task;
  kind: 'updated' | 'linked' | 'unchanged';
  fields: string[];
}

// 一致した現在のタスク cur に XML のタスク imp を反映する。変わらなければ cur をそのまま返す。
function mergeTask(cur: Task, imp: Task): Merged {
  const next: Task = { ...cur };
  next.name = imp.name;
  next.wbsCode = imp.wbsCode;
  next.isMilestone = imp.isMilestone;
  next.durationDays = imp.durationDays;
  next.status = imp.status;
  next.progress = imp.progress;
  next.constraintType = imp.constraintType;
  next.constraintDate = imp.constraintDate;
  next.actualStart = imp.actualStart ?? null;
  next.actualFinish = imp.actualFinish ?? null;
  // ベースラインは XML にあるときだけ上書き（アプリで保存した値を消さない）。
  if (imp.baselineStart != null) next.baselineStart = imp.baselineStart;
  if (imp.baselineFinish != null) next.baselineFinish = imp.baselineFinish;
  // 担当・メモはアプリの内容を残す（空のときだけ XML の値を入れる）。
  if (cur.assignee.trim() === '' && imp.assignee.trim() !== '') next.assignee = imp.assignee;
  if (cur.notes.trim() === '' && imp.notes.trim() !== '') next.notes = imp.notes;
  if (imp.msUid !== undefined) next.msUid = imp.msUid;
  if (next.isMilestone) next.durationDays = 0;

  const differs = (...keys: (keyof Task)[]): boolean => keys.some((k) => (cur[k] ?? null) !== (next[k] ?? null));
  const fields: string[] = [];
  if (differs('name')) fields.push('名前');
  if (differs('wbsCode')) fields.push('WBS');
  if (differs('durationDays')) fields.push('日数');
  if (differs('isMilestone')) fields.push('マイルストーン');
  if (differs('status')) fields.push('状態');
  if (differs('progress')) fields.push('進捗');
  if (
    differs('constraintType') ||
    (differs('constraintDate') && !(cur.constraintType === 'ASAP' && next.constraintType === 'ASAP'))
  )
    fields.push('制約');
  if (differs('actualStart', 'actualFinish')) fields.push('実績日');
  if (differs('baselineStart', 'baselineFinish')) fields.push('ベースライン');
  if (differs('assignee')) fields.push('担当');
  if (differs('notes')) fields.push('メモ');
  if (fields.length) return { task: next, kind: 'updated', fields };
  if (next.msUid !== cur.msUid) return { task: next, kind: 'linked', fields };
  return { task: cur, kind: 'unchanged', fields };
}

const pairKey = (predecessorId: string, successorId: string) => predecessorId + '>' + successorId;

export function planMspdiMerge(
  current: MspdiMergeCurrent,
  imported: MspdiImportResult,
  opts: { deleteMissing?: boolean } = {},
): MspdiMergePlan {
  const deleteMissing = !!opts.deleteMissing;

  // ---- タスクの突き合わせ: MS の UID → 旧取込の WBS＋名前（UID を持たない現在のタスクだけ）----
  const byUid = new Map<string, Task>();
  const legacy = new Map<string, Task[]>();
  for (const t of current.tasks) {
    if (t.msUid) {
      if (!byUid.has(t.msUid)) byUid.set(t.msUid, t);
    } else {
      const k = t.wbsCode + '\u0000' + t.name;
      const q = legacy.get(k);
      if (q) q.push(t);
      else legacy.set(k, [t]);
    }
  }
  const matched = new Set<string>();
  // XML 側の ID → 結果の ID。
  const idMap = new Map<string, string>();
  const msManaged = new Set<string>();
  const tasks: Task[] = [];
  const addedIds: string[] = [];
  const changes: MspdiTaskChange[] = [];
  let updated = 0;
  let linked = 0;
  let unchanged = 0;
  let matchedByUid = 0;
  let matchedByName = 0;
  for (const imp of imported.tasks) {
    let cur = imp.msUid !== undefined ? byUid.get(imp.msUid) : undefined;
    if (cur && matched.has(cur.id)) cur = undefined;
    if (cur) matchedByUid++;
    else {
      cur = legacy.get(imp.wbsCode + '\u0000' + imp.name)?.shift();
      if (cur) matchedByName++;
    }
    if (cur) {
      matched.add(cur.id);
      idMap.set(imp.id, cur.id);
      msManaged.add(cur.id);
      const m = mergeTask(cur, imp);
      if (m.kind === 'updated') {
        updated++;
        changes.push({ id: m.task.id, name: m.task.name, wbsCode: m.task.wbsCode, fields: m.fields });
      } else if (m.kind === 'linked') linked++;
      else unchanged++;
      tasks.push(m.task);
    } else {
      // 一致しないタスクは新しい ID で追加（他プロジェクトの ID と衝突させない）。位置は呼び出し側で整列。
      const id = newId();
      idMap.set(imp.id, id);
      msManaged.add(id);
      addedIds.push(id);
      tasks.push({ ...imp, id, position: { x: 0, y: 0 } });
    }
  }
  const missingTasks = current.tasks.filter((t) => !matched.has(t.id));
  const removedTasks = deleteMissing ? missingTasks : [];
  if (!deleteMissing) tasks.push(...missingTasks);
  const alive = new Set(tasks.map((t) => t.id));

  // ---- 依存: MS Project のタスク同士は XML に合わせ、アプリだけのタスクにつながる依存は残す ----
  const curByPair = new Map<string, Dependency>();
  for (const d of current.dependencies) {
    const k = pairKey(d.predecessorId, d.successorId);
    if (!curByPair.has(k)) curByPair.set(k, d);
  }
  const dependencies: Dependency[] = [];
  const keptCurIds = new Set<string>();
  const msPairs = new Set<string>();
  let depsAdded = 0;
  let depsUpdated = 0;
  let depsKept = 0;
  for (const d of imported.dependencies) {
    const predecessorId = idMap.get(d.predecessorId);
    const successorId = idMap.get(d.successorId);
    if (!predecessorId || !successorId) continue;
    const k = pairKey(predecessorId, successorId);
    if (msPairs.has(k)) continue;
    msPairs.add(k);
    const cur = curByPair.get(k);
    if (cur) {
      keptCurIds.add(cur.id);
      depsKept++;
      if (cur.type === d.type && cur.lagDays === d.lagDays) dependencies.push(cur);
      else {
        depsUpdated++;
        dependencies.push({ ...cur, type: d.type, lagDays: d.lagDays });
      }
    } else {
      depsAdded++;
      dependencies.push({ ...d, id: newId(), predecessorId, successorId });
    }
  }
  for (const d of current.dependencies) {
    if (keptCurIds.has(d.id)) continue;
    // MS Project のタスク同士の依存は XML が正（XML に無ければ削除）。削除するタスクにつながる依存も削除。
    if (msManaged.has(d.predecessorId) && msManaged.has(d.successorId)) continue;
    if (!alive.has(d.predecessorId) || !alive.has(d.successorId)) continue;
    dependencies.push(d);
    depsKept++;
  }
  const resultDepIds = new Set(dependencies.map((d) => d.id));
  const removedDepIds = current.dependencies.filter((d) => !resultDepIds.has(d.id)).map((d) => d.id);

  // ---- 基準日・カレンダー・WBS 名称 ----
  const calendar = {
    name: imported.calendar.name,
    workingDays: [...imported.calendar.workingDays],
    holidays: [...imported.calendar.holidays],
  };
  const wbsNames: Record<string, string> = {};
  for (const [code, name] of Object.entries(current.wbsNames ?? {})) if (code !== '__proto__') wbsNames[code] = name;
  let wbsNamesChanged = 0;
  for (const [code, name] of Object.entries(imported.wbsNames)) {
    if (code === '__proto__') continue;
    if (!hasKey(wbsNames, code) || wbsNames[code] !== name) wbsNamesChanged++;
    wbsNames[code] = name;
  }

  return {
    tasks,
    dependencies,
    addedIds,
    missingTasks,
    removedTasks,
    removedDepIds,
    changes,
    project: { dataDate: imported.dataDate, calendar, wbsNames },
    projectChanges: {
      dataDateFrom: current.dataDate !== imported.dataDate ? current.dataDate : null,
      calendarChanged: !current.calendar || !sameCalendarContent(current.calendar, calendar),
      wbsNamesChanged,
    },
    summary: {
      added: addedIds.length,
      updated,
      unchanged,
      linked,
      matchedByUid,
      matchedByName,
      missing: missingTasks.length,
      deleted: removedTasks.length,
      depsAdded,
      depsRemoved: removedDepIds.length,
      depsUpdated,
      depsKept,
    },
  };
}
