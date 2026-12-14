// ============================================================================
// MSPDI（MS Project Data Interchange・XML）連携 — §8 / Phase 5。
// UI/DOM 非依存の純関数（テスト環境=node のため DOMParser を使わず軽量パーサで実装）。
// 書出し: タスク（名前・WBS・所要日数・マイルストーン）＋依存（タイプ FS/SS/FF/SF・ラグ）＋
//   進捗（実績開始/完了・進捗率）＋ベースライン0。
// 取込: 上記に加えて MS Project のカレンダー（稼働曜日・休日）・制約・カスタム項目（担当/メモへ）を読み、
//   MS Project と同じ日付になるようラグを換算する（parseMspdi → buildMspdiImport）。
// ============================================================================
import type { Calendar, ConstraintType, Dependency, DependencyType, Discipline, GraphDoc, Status, Task } from './types';
import { computeCpm, type CpmResult } from './cpm';
import { DISCIPLINES } from './constants';
import { makeDep, makeTask } from './factory';
import { buildAdjacency, findCyclePath, topoSort } from './graph';
import { MAX_DAYS, isValidIsoDate } from './schema';
import { WBS_CODE_MAX, WBS_NAME_MAX, WBS_NAMES_MAX, buildWbsTree, naturalWbsCompare, wbsNameOf, type WbsTreeNode } from './wbs';

const MIN_PER_DAY = 480; // 8h/日（MSP 既定）。MSPDI Duration/LinkLag の日換算に使用。
// LinkLag は 0.1 分単位。本アプリのラグは暦日のため、書出しは経過日（LagFormat 8 = 24h/日）で出す。
const ELAPSED_LAG_PER_DAY = 24 * 60 * 10;

// 依存タイプ ↔ MSPDI Type コード（0=FF, 1=FS, 2=SF, 3=SS）。
const TYPE_TO_CODE: Record<DependencyType, number> = { FF: 0, FS: 1, SF: 2, SS: 3 };
const CODE_TO_TYPE: Record<number, DependencyType> = { 0: 'FF', 1: 'FS', 2: 'SF', 3: 'SS' };

const escXml = (s: string): string =>
  (s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const decXml = (s: string): string =>
  (s ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c: string) => c.replace(/&/g, '&amp;'))
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h: string) => codePoint(parseInt(h, 16), m))
    .replace(/&#(\d+);/g, (m, d: string) => codePoint(parseInt(d, 10), m))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
function codePoint(n: number, fallback: string): string {
  try {
    return String.fromCodePoint(n);
  } catch {
    return fallback;
  }
}

// 進捗率（MSPDI PercentComplete）。完了は 100、それ以外は progress を 0..100 の整数に丸める。
const percentOf = (t: Task): number =>
  t.status === 'DONE' ? 100 : Math.max(0, Math.min(100, Math.round(Number(t.progress) || 0)));

// MSPDI の日時（例: 2026-01-05T08:00:00）から日付部分。不正なら null。
const datePart = (s: string): string | null => {
  const d = s.slice(0, 10);
  return isValidIsoDate(d) ? d : null;
};

// 名称の無い WBS を書き出す時の要約タスク名。取込ではこの名前を WBS 名称にしない（往復で名前が増えない）。
const placeholderSummaryName = (code: string): string => `WBS ${code}`;

const MS_UID_RE = /^[1-9]\d{0,8}$/;
// 書出し時のタスク UID。取込時の UID（msUid）が正の整数で重複しなければそのまま使い（再取込で突き合わせられる）、
// それ以外のタスクは、使用済みを飛ばして 1 から連番を振る。
function assignTaskUids(tasks: Task[]): number[] {
  const used = new Set<number>();
  const uids = tasks.map((t) => {
    if (t.msUid === undefined || !MS_UID_RE.test(t.msUid)) return 0;
    const n = Number(t.msUid);
    if (used.has(n)) return 0;
    used.add(n);
    return n;
  });
  let next = 0;
  return uids.map((u) => {
    if (u > 0) return u;
    do {
      next++;
    } while (used.has(next));
    return next;
  });
}

// ---- エクスポート: GraphDoc → MSPDI XML。cpm を渡すと Start/Finish を書き出す ----
// WBS の各階層を要約タスク（Summary=1・名前は WBS 名称）として、配下タスクの直前に
// アウトライン順で書き出す（MS Project で階層表示され、取込で WBS 名称へ戻る）。
export function toMspdi(doc: GraphDoc, cpm?: CpmResult | null): string {
  const taskUids = assignTaskUids(doc.tasks);
  const idToUid = new Map<string, number>();
  doc.tasks.forEach((t, i) => idToUid.set(t.id, taskUids[i]));

  const depsBySucc = new Map<string, Dependency[]>();
  for (const d of doc.dependencies) {
    if (!depsBySucc.has(d.successorId)) depsBySucc.set(d.successorId, []);
    depsBySucc.get(d.successorId)!.push(d);
  }

  const taskXml = (t: Task, uid: number, rowId: number, outlineLevel: number): string => {
    const durHours = (t.isMilestone ? 0 : Math.max(0, t.durationDays)) * (MIN_PER_DAY / 60);
    const dur = `PT${durHours}H0M0S`;
    const links = (depsBySucc.get(t.id) ?? [])
      .filter((d) => idToUid.has(d.predecessorId))
      .map(
        (d) =>
          `\n      <PredecessorLink>\n        <PredecessorUID>${idToUid.get(d.predecessorId)}</PredecessorUID>\n        <Type>${TYPE_TO_CODE[d.type]}</Type>\n        <LinkLag>${Math.round((d.lagDays || 0) * ELAPSED_LAG_PER_DAY)}</LinkLag>\n        <LagFormat>8</LagFormat>\n      </PredecessorLink>`,
      )
      .join('');
    const r = cpm?.byTask.get(t.id);
    // Finish は最終作業日の終業時刻（CPM の finishDate はその日を含む終了日。実績完了があればその日）。
    const hasWork = !t.isMilestone && t.durationDays > 0;
    const finish = r ? (hasWork ? `${r.finishDate}T17:00:00` : `${r.esDate}T08:00:00`) : '';
    const dates = r ? `\n      <Start>${r.esDate}T08:00:00</Start>\n      <Finish>${finish}</Finish>` : '';
    const progress = `\n      <PercentComplete>${percentOf(t)}</PercentComplete>`;
    const actuals =
      (t.actualStart ? `\n      <ActualStart>${t.actualStart.slice(0, 10)}T08:00:00</ActualStart>` : '') +
      (t.actualFinish
        ? `\n      <ActualFinish>${t.actualFinish.slice(0, 10)}T${t.isMilestone ? '08' : '17'}:00:00</ActualFinish>`
        : '');
    const baseline =
      t.baselineStart || t.baselineFinish
        ? `\n      <Baseline>\n        <Number>0</Number>` +
          (t.baselineStart ? `\n        <Start>${t.baselineStart.slice(0, 10)}T08:00:00</Start>` : '') +
          (t.baselineFinish
            ? `\n        <Finish>${t.baselineFinish.slice(0, 10)}T${t.isMilestone ? '08' : '17'}:00:00</Finish>`
            : '') +
          `\n      </Baseline>`
        : '';
    return `\n    <Task>\n      <UID>${uid}</UID>\n      <ID>${rowId}</ID>\n      <Name>${escXml(t.name)}</Name>\n      <WBS>${escXml(t.wbsCode)}</WBS>\n      <OutlineNumber>${escXml(t.wbsCode)}</OutlineNumber>\n      <OutlineLevel>${outlineLevel}</OutlineLevel>\n      <Duration>${dur}</Duration>\n      <DurationFormat>7</DurationFormat>\n      <Milestone>${t.isMilestone ? 1 : 0}</Milestone>\n      <Summary>0</Summary>${dates}${progress}${actuals}${links}${baseline}\n    </Task>`;
  };

  const names = doc.project.wbsNames;
  const summaryXml = (code: string, uid: number, rowId: number, outlineLevel: number): string => {
    const name = wbsNameOf(code, names) || placeholderSummaryName(code);
    return `\n    <Task>\n      <UID>${uid}</UID>\n      <ID>${rowId}</ID>\n      <Name>${escXml(name)}</Name>\n      <WBS>${escXml(code)}</WBS>\n      <OutlineNumber>${escXml(code)}</OutlineNumber>\n      <OutlineLevel>${outlineLevel}</OutlineLevel>\n      <Summary>1</Summary>\n    </Task>`;
  };

  // WBS 木を深さ優先で辿る（各ノード: 直属タスク → 子 WBS を自然順）。タスクの UID は取込時の UID（無ければ
  // 文書順の連番）、要約タスクの UID はその最大値の後ろに振り、ID は出力順の行番号にする。
  const tree = buildWbsTree(
    doc.tasks.map((t, i) => ({ t, uid: taskUids[i] })),
    (x) => x.t.wbsCode,
  );
  const parts: string[] = [];
  let rowId = 0;
  let summaryUid = taskUids.reduce((m, u) => Math.max(m, u), 0);
  const walk = (node: WbsTreeNode<{ t: Task; uid: number }>, depth: number): void => {
    for (const x of node.taskChildren) parts.push(taskXml(x.t, x.uid, ++rowId, depth + 1));
    const children = [...node.wbsChildren].sort((a, b) => naturalWbsCompare(a.prefix, b.prefix));
    for (const child of children) {
      parts.push(summaryXml(child.prefix, ++summaryUid, ++rowId, depth + 1));
      walk(child, depth + 1);
    }
  };
  walk(tree, 0);

  return `<?xml version="1.0" encoding="UTF-8"?>\n<Project xmlns="http://schemas.microsoft.com/project">\n  <Name>${escXml(doc.project.name)}</Name>\n  <Tasks>${parts.join('')}\n  </Tasks>\n</Project>\n`;
}

// ============================================================================
// ---- インポート: MSPDI XML → 解析（parseMspdi）→ 変換（buildMspdiImport）----
// 要約(WBS親)タスクはタスクにせず WBS 名称へ。MS Project の日付を再現するため、カレンダー
// （稼働曜日・休日）を取り込み、稼働日ラグ/期間付きマイルストーンは前後タスクの MS 日付から
// 暦日ラグへ換算する。要約タスクに張られた依存は配下タスクへ展開する。
// ============================================================================

// 経過（24h/日・暦日）と % 指定の LagFormat / DurationFormat（MSPDI 仕様。? 付き＝推定値も含む）。
const ELAPSED_FORMATS = new Set([4, 6, 8, 10, 12, 20, 36, 38, 40, 42, 44, 52]);
const PERCENT_FORMATS = new Set([19, 20, 51, 52]);
const MAX_EXPAND_PAIRS = 2000; // 要約×要約の展開で依存が爆発しないための上限（1リンクあたり）
const DAY_MS = 86400000;

// 開始タグは属性付き（例: <Task xmlns="...">）も許容する。<Tasks> には一致しない。
const reCache = new Map<string, RegExp>();
const cachedRe = (key: string, make: () => RegExp): RegExp => {
  let re = reCache.get(key);
  if (!re) {
    re = make();
    reCache.set(key, re);
  }
  return re;
};
const field = (block: string, tag: string): string => {
  const m = cachedRe('f:' + tag, () => new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`)).exec(block);
  return m ? m[1].trim() : '';
};
const blockRe = (tag: string): RegExp =>
  cachedRe('b:' + tag, () => new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`, 'g'));
const blocksOf = (xml: string, tag: string): string[] => xml.match(blockRe(tag)) ?? [];
const stripBlocks = (xml: string, tag: string): string => xml.replace(blockRe(tag), '');
// 最初の <tag>…</tag> の範囲（入れ子なしの区画用）。無ければ ''。
const section = (xml: string, tag: string): string => {
  const m = cachedRe('s:' + tag, () => new RegExp(`<${tag}(?:\\s[^>]*)?>`)).exec(xml);
  if (!m) return '';
  const end = xml.indexOf(`</${tag}>`, m.index);
  return end < 0 ? xml.slice(m.index) : xml.slice(m.index, end);
};

// 日付は「1970-01-01 からの UTC 日数」で扱う（タイムゾーンの影響を受けない）。
const dayNum = (iso: string): number | null => {
  const d = (iso || '').slice(0, 10);
  return isValidIsoDate(d) ? Math.round(Date.parse(d + 'T00:00:00Z') / DAY_MS) : null;
};
const isoOfDay = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);
const dowOf = (n: number): number => (((n % 7) + 7 + 4) % 7); // 1970-01-01 は木曜(4)

export interface MspdiDateTime {
  day: number; // 1970-01-01 からの日数
  min: number; // その日の 0:00 からの分
}
type DateTime = MspdiDateTime;
const parseDateTime = (s: string): DateTime | null => {
  const day = dayNum(s);
  if (day == null) return null;
  const m = /T(\d{2}):(\d{2})/.exec(s);
  return { day, min: m ? Number(m[1]) * 60 + Number(m[2]) : 0 };
};
// 開始が終業後（17時以降）なら翌日開始、終了が正午以降ならその日まで作業（排他的終端=翌日）。
const startDayOf = (d: DateTime): number => (d.min >= 17 * 60 ? d.day + 1 : d.day);
const finishExOf = (d: DateTime): number => (d.min >= 12 * 60 ? d.day + 1 : d.day);

// ISO8601 期間（例: PT40H0M0S / P2DT4H）→ 時間。D は 24h とみなす。
const parseDurHours = (s: string): number => {
  const m = /^-?P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(s.trim());
  if (!m) return 0;
  return Number(m[1] || 0) * 24 + Number(m[2] || 0) + Number(m[3] || 0) / 60 + Number(m[4] || 0) / 3600;
};

// 稼働カレンダー（cpm.ts の nextWorking/addWorkingDays/subWorkingDays と同じ規則を絶対日で）。
interface WorkCal {
  next(d: number): number;
  prev(d: number): number;
  add(d: number, n: number): number;
  sub(d: number, n: number): number;
  count(from: number, toEx: number): number;
  perWeek: number;
}
function workCal(workingDays: number[], holidays: string[]): WorkCal {
  const wd = new Set(workingDays);
  const hol = new Set<number>();
  for (const h of holidays) {
    const n = dayNum(h);
    if (n != null) hol.add(n);
  }
  const linear = wd.size >= 7 && hol.size === 0;
  const isWork = (d: number): boolean => linear || (wd.has(dowOf(d)) && !hol.has(d));
  const step = (d: number, dir: 1 | -1): number => {
    let o = d;
    let g = 0;
    while (!isWork(o) && g++ < 3660) o += dir;
    return o;
  };
  return {
    next: (d) => step(d, 1),
    prev: (d) => step(d, -1),
    add: (d, n) => {
      if (n <= 0) return d;
      if (linear) return d + n;
      let cur = d;
      let c = 0;
      let g = 0;
      while (c < n && g++ < 200000) {
        if (isWork(cur)) c++;
        cur++;
      }
      return cur;
    },
    sub: (d, n) => {
      if (n <= 0) return d;
      if (linear) return d - n;
      let cur = d;
      let c = 0;
      let g = 0;
      while (c < n && g++ < 200000) {
        cur--;
        if (isWork(cur)) c++;
      }
      return cur;
    },
    count: (from, toEx) => {
      let c = 0;
      for (let d = from; d < toEx && d - from < 200000; d++) if (isWork(d)) c++;
      return c;
    },
    perWeek: wd.size,
  };
}
const shiftWork = (cal: WorkCal, d: number, n: number): number => (n > 0 ? cal.add(d, n) : n < 0 ? cal.sub(d, -n) : d);

// カスタム項目の「ー」「-」だけの値は未入力の印として扱う。
const isPlaceholderValue = (v: string): boolean => /^[\s‐－ー―—-]*$/.test(v);

// WBS 最上位の名称から分野を推定（「建設計画」は「設計」を含むため、調達→施工→設計の順に判定）。
export function guessDiscipline(name: string): Discipline {
  if (/調達|購買|procure|purchas/i.test(name)) return 'P';
  if (/建設|工事|施工|据付|試運転|construct|commission|install|erection/i.test(name)) return 'C';
  if (/設計|エンジニアリング|engineering|design/i.test(name)) return 'E';
  return 'OTHER';
}

export interface MspdiLinkRaw {
  predUid: string;
  type: number; // 0=FF, 1=FS, 2=SF, 3=SS
  raw: number; // LinkLag（0.1分単位。% 指定は % 値）
  format: number; // LagFormat
}
export interface MspdiTaskRaw {
  uid: string;
  name: string;
  wbs: string;
  group: string; // 本アプリの WBS（直近の上位要約タスクの WBS。アウトラインが無ければ自分の WBS）
  level: number; // OutlineLevel（無ければ NaN）
  summary: boolean;
  root: boolean;
  milestone: boolean;
  durHours: number;
  durFormat: number;
  start: DateTime | null;
  finish: DateTime | null;
  links: MspdiLinkRaw[];
  status: Status;
  progress: number;
  actualStart: string | null;
  actualFinish: string | null;
  baselineStart: string | null;
  baselineFinish: string | null;
  constraintType: number;
  constraintDate: DateTime | null;
  notes: string;
  ext: Map<string, string>; // FieldID → 値（未入力の印は除く）
}
export interface MspdiField {
  id: string;
  label: string;
  count: number; // 値を持つ作業タスク数
}
export interface MspdiTopWbs {
  code: string;
  name: string;
  count: number;
  guess: Discipline;
}
export interface MspdiParsed {
  name: string;
  title: string;
  startDate: string | null;
  statusDate: string | null;
  currentDate: string | null;
  minutesPerDay: number;
  hasCalendars: boolean;
  tasks: MspdiTaskRaw[]; // 文書順（要約タスクを含む。非アクティブ/空行は除く）
  leafCount: number;
  skipped: number;
  wbsNames: Record<string, string>;
  calendar: { name: string; workingDays: number[]; holidays: string[] };
  fields: MspdiField[];
  resources: Map<string, string[]>; // タスク UID → 割当リソース名
  topWbs: MspdiTopWbs[];
  hasProgress: boolean;
  warnings: string[];
}

interface CalRaw {
  uid: string;
  name: string;
  baseUid: string;
  days: Map<number, boolean>;
  holidays: Set<string>;
}

// 期間（From〜To の日付）を休日へ展開する（暴走防止に 3660 日まで）。
function addHolidayRange(into: Set<string>, from: string, to: string, period = 1): void {
  const a = dayNum(from);
  const b = dayNum(to || from);
  if (a == null || b == null) return;
  const stepBy = Math.max(1, Math.round(period) || 1);
  for (let d = a; d <= b && d - a <= 3660; d += stepBy) into.add(isoOfDay(d));
}

function parseCalendars(xml: string, projectCalUid: string, warnings: string[]): MspdiParsed['calendar'] | null {
  const sec = section(xml, 'Calendars');
  if (!sec) return null;
  const cals: CalRaw[] = [];
  let workingExceptions = 0;
  let recurring = 0;
  let workWeeks = 0;
  for (const b0 of blocksOf(sec, 'Calendar')) {
    if (/<WorkWeeks[\s>]/.test(b0)) workWeeks++;
    const b = stripBlocks(b0, 'WorkWeeks');
    const cal: CalRaw = {
      uid: field(b, 'UID'),
      name: decXml(field(b, 'Name')),
      baseUid: field(b, 'BaseCalendarUID'),
      days: new Map(),
      holidays: new Set(),
    };
    for (const w of blocksOf(section(b, 'WeekDays'), 'WeekDay')) {
      const dt = Number(field(w, 'DayType'));
      const working = field(w, 'DayWorking') === '1';
      if (dt >= 1 && dt <= 7) cal.days.set(dt - 1, working);
      else if (dt === 0) {
        // 旧形式の例外日（DayType 0 + TimePeriod）
        if (working) workingExceptions++;
        else addHolidayRange(cal.holidays, field(w, 'FromDate'), field(w, 'ToDate'));
      }
    }
    for (const e of blocksOf(section(b, 'Exceptions'), 'Exception')) {
      const type = Number(field(e, 'Type'));
      const occ = Number(field(e, 'Occurrences') || 1);
      if (field(e, 'DayWorking') === '1') {
        workingExceptions++;
        continue;
      }
      if (type === 1 || type === 7) addHolidayRange(cal.holidays, field(e, 'FromDate'), field(e, 'ToDate'), Number(field(e, 'Period') || 1));
      else if (occ <= 1) addHolidayRange(cal.holidays, field(e, 'FromDate'), field(e, 'ToDate'));
      else recurring++;
    }
    cals.push(cal);
  }
  if (!cals.length) return null;
  const byUid = new Map(cals.map((c) => [c.uid, c]));
  const cal = byUid.get(projectCalUid) ?? cals.find((c) => c.days.size > 0) ?? cals[0];
  const base = cal.baseUid && cal.baseUid !== '-1' ? byUid.get(cal.baseUid) : undefined;
  const workingDays: number[] = [];
  for (let dow = 0; dow <= 6; dow++) {
    const w = cal.days.get(dow) ?? base?.days.get(dow) ?? (dow >= 1 && dow <= 5);
    if (w) workingDays.push(dow);
  }
  const holidays = [...new Set([...cal.holidays, ...(base?.holidays ?? [])])].sort();
  if (workingExceptions) warnings.push(`カレンダーの稼働日例外 ${workingExceptions}件は取り込めません（休日のみ反映）`);
  if (recurring) warnings.push(`カレンダーの繰り返し例外 ${recurring}件は取り込めません`);
  if (workWeeks) warnings.push('カレンダーの期間別稼働週（WorkWeeks）は取り込めません（標準の稼働曜日を使用）');
  if (!workingDays.length) {
    warnings.push('カレンダーに稼働曜日が無いため月〜金を稼働日にしました');
    workingDays.push(1, 2, 3, 4, 5);
  }
  return { name: cal.name || base?.name || '標準', workingDays, holidays };
}

/** MSPDI XML を解析する（変換前の中間表現。プレビュー表示と buildMspdiImport の入力）。 */
export function parseMspdi(xml: string): MspdiParsed {
  const warnings: string[] = [];
  const headEnd = /<(?:ExtendedAttributes|Calendars|Tasks|Resources|Assignments)[\s>]/.exec(xml);
  const head = headEnd ? xml.slice(0, headEnd.index) : xml;
  const date = (tag: string): string | null => datePart(field(head, tag));
  const mpdRaw = Number(field(head, 'MinutesPerDay'));
  const minutesPerDay = Number.isFinite(mpdRaw) && mpdRaw > 0 ? mpdRaw : MIN_PER_DAY;

  // カスタム項目（拡張属性）の定義: FieldID → 表示名（別名 > 項目名）。
  const labels = new Map<string, string>();
  for (const b of blocksOf(section(xml, 'ExtendedAttributes'), 'ExtendedAttribute')) {
    const id = field(b, 'FieldID');
    if (id && !labels.has(id)) labels.set(id, decXml(field(b, 'Alias')) || decXml(field(b, 'FieldName')) || `カスタム ${id}`);
  }

  const calendar = parseCalendars(xml, field(head, 'CalendarUID'), warnings);

  const tasks: MspdiTaskRaw[] = [];
  const wbsNames: Record<string, string> = {};
  const summaryNames = new Map<string, string>();
  let nameCount = 0;
  let skipped = 0;
  let dupUid = 0;
  const seenUid = new Set<string>();
  // アウトライン上の祖先の要約タスク（MS Project の作業タスクは自分専用の WBS を持つため、
  // 本アプリでは直近の要約タスクの WBS を所属先にする。本アプリの書き出しは両者が同じ）。
  const outline: { level: number; code: string }[] = [];
  const tasksXml = section(xml, 'Tasks') || xml;
  for (const b0 of blocksOf(tasksXml, 'Task')) {
    const linkBlocks = blocksOf(b0, 'PredecessorLink');
    const extBlocks = blocksOf(b0, 'ExtendedAttribute');
    const baselines = blocksOf(b0, 'Baseline');
    let b = b0;
    for (const tag of ['PredecessorLink', 'ExtendedAttribute', 'Baseline', 'TimephasedData', 'OutlineCode']) {
      if (b.includes('<' + tag)) b = stripBlocks(b, tag);
    }
    const uid = field(b, 'UID');
    if (!uid || field(b, 'IsNull') === '1' || field(b, 'Active') === '0') {
      skipped++;
      continue;
    }
    if (seenUid.has(uid)) {
      dupUid++;
      continue;
    }
    seenUid.add(uid);
    const levelRaw = field(b, 'OutlineLevel');
    const level = levelRaw === '' ? NaN : Number(levelRaw);
    const summary = field(b, 'Summary') === '1' || level === 0;
    const root = summary && (uid === '0' || level === 0);
    const wbs = decXml(field(b, 'WBS') || field(b, 'OutlineNumber')).trim();
    const name = decXml(field(b, 'Name'));
    let group = wbs;
    if (Number.isFinite(level) && !root) {
      while (outline.length && outline[outline.length - 1].level >= level) outline.pop();
      if (summary) outline.push({ level, code: wbs });
      else if (outline.length) group = outline[outline.length - 1].code || wbs;
    }
    if (summary) {
      const code = wbs;
      const nm = name.trim().slice(0, WBS_NAME_MAX);
      // 名前の無い WBS を書き出した時のプレースホルダ名（"WBS 1.2"）は名称にしない。
      if (!root && code && nm && nm !== placeholderSummaryName(code) && !summaryNames.has(code)) summaryNames.set(code, nm);
      if (
        !root &&
        code &&
        nm &&
        nm !== placeholderSummaryName(code) &&
        code !== '__proto__' &&
        code.length <= WBS_CODE_MAX &&
        nameCount < WBS_NAMES_MAX &&
        !Object.prototype.hasOwnProperty.call(wbsNames, code)
      ) {
        wbsNames[code] = nm;
        nameCount++;
      }
    }
    // 進捗: 実績完了（または100%）→完了、実績開始（または進捗あり）→作業中、それ以外は未着手。
    const actualStart = datePart(field(b, 'ActualStart'));
    const actualFinish = datePart(field(b, 'ActualFinish'));
    const pcRaw = Number(field(b, 'PercentComplete'));
    const pc = Number.isFinite(pcRaw) ? Math.max(0, Math.min(100, Math.round(pcRaw))) : 0;
    const status: Status = actualFinish || pc >= 100 ? 'DONE' : actualStart || pc > 0 ? 'IN_PROGRESS' : 'NOT_STARTED';
    // ベースラインは番号0（Number 省略も0扱い）のみ取り込む。
    const base0 = baselines.find((x) => (field(x, 'Number') || '0') === '0');
    const ext = new Map<string, string>();
    for (const e of extBlocks) {
      const id = field(e, 'FieldID');
      const v = decXml(field(e, 'Value')).trim();
      if (id && !isPlaceholderValue(v) && !ext.has(id)) ext.set(id, v);
    }
    const links: MspdiLinkRaw[] = [];
    for (const lb of linkBlocks) {
      if (field(lb, 'CrossProject') === '1') continue;
      const raw = Number(field(lb, 'LinkLag') || 0);
      const format = Number(field(lb, 'LagFormat') || 7);
      links.push({
        predUid: field(lb, 'PredecessorUID'),
        type: Number(field(lb, 'Type') || 1),
        raw: Number.isFinite(raw) ? raw : 0,
        format: Number.isFinite(format) ? format : 7,
      });
    }
    const fmt = Number(field(b, 'DurationFormat') || 7);
    tasks.push({
      uid,
      name,
      wbs,
      group,
      level,
      summary,
      root,
      milestone: field(b, 'Milestone') === '1',
      durHours: parseDurHours(field(b, 'Duration')),
      durFormat: Number.isFinite(fmt) ? fmt : 7,
      start: parseDateTime(field(b, 'Start')),
      finish: parseDateTime(field(b, 'Finish')),
      links,
      status,
      progress: status === 'DONE' ? 100 : pc,
      actualStart,
      actualFinish,
      baselineStart: base0 ? datePart(field(base0, 'Start')) : null,
      baselineFinish: base0 ? datePart(field(base0, 'Finish')) : null,
      constraintType: Number(field(b, 'ConstraintType') || 0) || 0,
      constraintDate: parseDateTime(field(b, 'ConstraintDate')),
      notes: decXml(field(b, 'Notes')).trim(),
      ext,
    });
  }
  if (dupUid) warnings.push(`UID が重複するタスク ${dupUid}件を除外しました`);

  // リソース割当（実在するリソースがある時だけ割当を走査する。UID0/無名/未割当(-65535)は除く）。
  const resources = new Map<string, string[]>();
  const resName = new Map<string, string>();
  for (const r of blocksOf(section(xml, 'Resources'), 'Resource')) {
    const uid = field(r, 'UID');
    const nm = decXml(field(r, 'Name')).trim();
    if (uid && uid !== '0' && uid !== '-65535' && nm) resName.set(uid, nm);
  }
  if (resName.size) {
    for (const a of blocksOf(section(xml, 'Assignments'), 'Assignment')) {
      const nm = resName.get(field(a, 'ResourceUID'));
      if (!nm) continue;
      const tu = field(a, 'TaskUID');
      const list = resources.get(tu) ?? resources.set(tu, []).get(tu)!;
      if (!list.includes(nm)) list.push(nm);
    }
  }

  const leaves = tasks.filter((t) => !t.summary);
  const fieldCount = new Map<string, number>();
  const top = new Map<string, number>();
  for (const t of leaves) {
    for (const id of t.ext.keys()) fieldCount.set(id, (fieldCount.get(id) ?? 0) + 1);
    const code = t.wbs.split('.')[0];
    top.set(code, (top.get(code) ?? 0) + 1);
  }
  const fields: MspdiField[] = [];
  for (const [id, count] of fieldCount) fields.push({ id, label: labels.get(id) ?? `カスタム ${id}`, count });
  const order = [...labels.keys()];
  fields.sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib) || a.id.localeCompare(b.id);
  });
  const topWbs: MspdiTopWbs[] = [...top.entries()]
    .sort((a, b) => naturalWbsCompare(a[0], b[0]))
    .map(([code, count]) => {
      const nm = summaryNames.get(code) ?? '';
      return { code, name: nm, count, guess: guessDiscipline(nm) };
    });

  return {
    name: decXml(field(head, 'Name')),
    title: decXml(field(head, 'Title')),
    startDate: date('StartDate'),
    statusDate: date('StatusDate'),
    currentDate: date('CurrentDate'),
    minutesPerDay,
    hasCalendars: !!calendar,
    tasks,
    leafCount: leaves.length,
    skipped,
    wbsNames,
    calendar: calendar ?? { name: '週休2日', workingDays: [1, 2, 3, 4, 5], holidays: [] },
    fields,
    resources,
    topWbs,
    hasProgress: leaves.some((t) => t.status !== 'NOT_STARTED'),
    warnings,
  };
}

export interface MspdiImportOptions {
  dataDate?: string; // 基準日（yyyy-mm-dd）。既定はプロジェクト開始日
  assigneeField?: string; // 担当者に使う項目: '' なし / 'resource' リソース / カスタム項目の FieldID
  notesFromFields?: boolean; // 担当者以外のカスタム項目を「項目名: 値」でメモへ
  disciplineByTop?: Record<string, Discipline>; // WBS 最上位コード → 分野
}

const localToday = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 取込オプションの既定値（基準日・担当者の項目・分野の推定）。 */
export function mspdiDefaultOptions(p: MspdiParsed): Required<MspdiImportOptions> {
  let earliest: number | null = null;
  for (const t of p.tasks) if (!t.summary && t.start && (earliest == null || t.start.day < earliest)) earliest = t.start.day;
  const dataDate =
    (p.hasProgress ? p.statusDate || p.currentDate || p.startDate : p.startDate) ||
    (earliest != null ? isoOfDay(earliest) : localToday());
  const byLabel = p.fields.find((f) => /担当|部門|部署|responsible|owner|assignee/i.test(f.label));
  const disciplineByTop: Record<string, Discipline> = {};
  for (const t of p.topWbs) if (t.code !== '__proto__') disciplineByTop[t.code] = t.guess;
  return {
    dataDate,
    assigneeField: byLabel ? byLabel.id : p.resources.size ? 'resource' : '',
    notesFromFields: true,
    disciplineByTop,
  };
}

export interface MspdiImportStats {
  tasks: number;
  milestones: number;
  links: Record<DependencyType, number>;
  sourceLinks: number; // 元ファイルの先行リンク数
  expanded: number; // 要約タスクへの依存を展開して作った依存数
  merged: number; // 重複として1本にまとめた数
  dropped: number; // 取り込めなかったリンク数
  start: string | null; // MS Project 上の最早開始
  finish: string | null; // MS Project 上の最遅終了
}
export interface MspdiImportResult {
  tasks: Task[];
  dependencies: Dependency[];
  wbsNames: Record<string, string>;
  calendar: Calendar;
  dataDate: string;
  stats: MspdiImportStats;
  info: string[];
  warnings: string[];
  cycle: string[] | null; // 循環があればその経路（タスク名）。null なら DAG
  expected: Map<string, { start: string; finish: string | null; wbs: string }>; // タスクID → MS Project の日付と WBS
}

interface Leaf {
  raw: MspdiTaskRaw;
  task: Task;
  msDur: number; // MS Project 上の所要（稼働日）。期間付きマイルストーンは > 0
  sDay: number | null;
  fEx: number | null;
  anchored: boolean; // MS の日付をそのまま再現できる（日付あり・未着手・カレンダーあり）
  appES: number;
  appEF: number;
}

/** 解析結果を本アプリのタスク/依存へ変換する（ラグ換算・要約リンク展開・循環検出）。 */
export function buildMspdiImport(parsed: MspdiParsed, options: MspdiImportOptions = {}, by = '私'): MspdiImportResult {
  const def = mspdiDefaultOptions(parsed);
  const o: Required<MspdiImportOptions> = {
    dataDate: options.dataDate && isValidIsoDate(options.dataDate) ? options.dataDate : def.dataDate,
    assigneeField: options.assigneeField ?? def.assigneeField,
    notesFromFields: options.notesFromFields ?? def.notesFromFields,
    disciplineByTop: { ...def.disciplineByTop, ...(options.disciplineByTop ?? {}) },
  };
  const info: string[] = [];
  const warnings: string[] = [...parsed.warnings];
  const cal = workCal(parsed.calendar.workingDays, parsed.calendar.holidays);
  const mpd = parsed.minutesPerDay;
  const hpd = mpd / 60;
  const topGuess = new Map(parsed.topWbs.map((t) => [t.code, t.guess]));
  const disciplineOf = (code: string): Discipline => {
    const v = Object.prototype.hasOwnProperty.call(o.disciplineByTop, code) ? o.disciplineByTop[code] : undefined;
    return v && DISCIPLINES.includes(v) ? v : topGuess.get(code) ?? 'OTHER';
  };

  let fracDur = 0;
  let elapsedDur = 0;
  let msWithDur = 0;
  let ignoredConstraint = 0;
  let approxConstraint = 0;
  const leaves: Leaf[] = [];
  const leafByUid = new Map<string, number>();
  for (const raw of parsed.tasks) {
    if (raw.summary) continue;
    const sDay = raw.start ? startDayOf(raw.start) : null;
    const fEx = raw.finish ? finishExOf(raw.finish) : null;
    let msDur: number;
    if (ELAPSED_FORMATS.has(raw.durFormat)) {
      elapsedDur++;
      msDur = sDay != null && fEx != null ? cal.count(sDay, fEx) : Math.round(raw.durHours / 24);
    } else {
      const exact = raw.durHours / hpd;
      msDur = raw.durHours > 0 ? Math.max(1, Math.round(exact)) : 0;
      if (raw.durHours > 0 && Math.abs(exact - Math.round(exact)) > 1e-6) fracDur++;
    }
    msDur = Math.min(MAX_DAYS, msDur);
    if (raw.milestone && msDur > 0) msWithDur++;
    const dur = raw.milestone ? 0 : msDur;

    const top = raw.wbs.split('.')[0];
    const res = parsed.resources.get(raw.uid) ?? [];
    const assignee =
      o.assigneeField === 'resource' ? res.join('、') : o.assigneeField ? raw.ext.get(o.assigneeField) ?? '' : '';
    const notes: string[] = raw.wbs && raw.wbs !== raw.group ? [`MS Project WBS: ${raw.wbs}`] : [];
    if (raw.notes) notes.push(raw.notes);
    if (o.notesFromFields)
      for (const f of parsed.fields) {
        const v = f.id === o.assigneeField ? '' : raw.ext.get(f.id);
        if (v) notes.push(`${f.label}: ${v}`);
      }
    if (o.assigneeField !== 'resource' && res.length) notes.push(`リソース: ${res.join('、')}`);

    // 制約: SNET/MSO → 開始制約、FNLT/MFO → 終了期限。その他は取り込まない。
    let constraintType: ConstraintType = 'ASAP';
    let constraintDate: string | null = null;
    const cd = raw.constraintDate;
    if (raw.constraintType !== 0) {
      if (cd && (raw.constraintType === 4 || raw.constraintType === 2)) {
        constraintType = 'SNET';
        constraintDate = isoOfDay(startDayOf(cd));
        if (raw.constraintType === 2) approxConstraint++;
      } else if (cd && (raw.constraintType === 7 || raw.constraintType === 3)) {
        constraintType = 'FNLT';
        constraintDate = isoOfDay(finishExOf(cd) - 1);
        if (raw.constraintType === 3) approxConstraint++;
      } else ignoredConstraint++;
    }

    const task = makeTask(
      {
        name: raw.name || '（無題）',
        wbsCode: raw.group,
        discipline: disciplineOf(top),
        durationDays: dur,
        isMilestone: raw.milestone,
        status: raw.status,
        progress: raw.progress,
        assignee,
        constraintType,
        constraintDate,
        notes: notes.join('\n'),
      },
      by,
    );
    // 実績/ベースラインは値があるときだけ付ける（無いタスクは従来どおりの形）。
    if (raw.actualStart) task.actualStart = raw.actualStart;
    if (raw.actualFinish) task.actualFinish = raw.actualFinish;
    if (raw.baselineStart) task.baselineStart = raw.baselineStart;
    if (raw.baselineFinish) task.baselineFinish = raw.baselineFinish;
    // 再取込で突き合わせる MS Project の UID。
    if (raw.uid.length <= 64) task.msUid = raw.uid;

    const anchored = parsed.hasCalendars && sDay != null && fEx != null && raw.status === 'NOT_STARTED';
    const appES = sDay != null ? cal.next(sDay) : 0;
    leafByUid.set(raw.uid, leaves.length);
    leaves.push({ raw, task, msDur, sDay, fEx, anchored, appES, appEF: dur > 0 ? cal.add(appES, dur) : appES });
  }

  // ---- 要約タスク配下の作業タスク（アウトライン階層。無ければ WBS 前方一致）----
  const all = parsed.tasks;
  const allIdx = new Map(all.map((t, i) => [t.uid, i]));
  const levelsOk = all.every((t) => Number.isFinite(t.level));
  const underCache = new Map<number, number[]>();
  const leavesUnder = (i: number): number[] => {
    const hit = underCache.get(i);
    if (hit) return hit;
    const s = all[i];
    const out: number[] = [];
    if (s.root) for (let k = 0; k < leaves.length; k++) out.push(k);
    else if (levelsOk) {
      for (let j = i + 1; j < all.length && all[j].level > s.level; j++) {
        const li = leafByUid.get(all[j].uid);
        if (li != null && !all[j].summary) out.push(li);
      }
    } else if (s.wbs) {
      leaves.forEach((l, k) => {
        if (l.raw.wbs === s.wbs || l.raw.wbs.startsWith(s.wbs + '.')) out.push(k);
      });
    }
    underCache.set(i, out);
    return out;
  };
  const pick = (list: number[], better: (a: Leaf, b: Leaf) => boolean): number[] => {
    let best = -1;
    for (const k of list) if (best < 0 || better(leaves[k], leaves[best])) best = k;
    return best < 0 ? [] : [best];
  };
  const earliestStart = (list: number[]) => pick(list, (a, b) => (a.sDay ?? Infinity) < (b.sDay ?? Infinity));
  const latestFinish = (list: number[]) => pick(list, (a, b) => (a.fEx ?? -Infinity) > (b.fEx ?? -Infinity));

  // ---- ラグ換算: MS Project の先行日付から後続の要求日を求め、本アプリで同じ日になる暦日ラグを選ぶ ----
  let fracLag = 0;
  let approxLag = 0;
  let convertedLag = 0;
  const lagFor = (p: Leaf, s: Leaf, type: DependencyType, link: MspdiLinkRaw): number => {
    const elapsed = ELAPSED_FORMATS.has(link.format);
    const pct = PERCENT_FORMATS.has(link.format);
    let nat = pct ? (p.msDur * link.raw) / 100 : elapsed ? link.raw / ELAPSED_LAG_PER_DAY : link.raw / (mpd * 10);
    if (Math.abs(nat - Math.round(nat)) > 1e-6) fracLag++;
    nat = Math.round(nat);
    const fromStart = type === 'SS' || type === 'SF';
    const toFinish = type === 'FF' || type === 'SF';
    const compensate = toFinish && s.raw.milestone && s.msDur > 0;
    if (!p.anchored) {
      // 日付で合わせられない: カレンダー無し（本アプリの書出し等）はそのまま、稼働日は週の稼働日数で暦日へ近似。
      if (elapsed || !parsed.hasCalendars || nat === 0) return nat;
      approxLag++;
      return Math.round((nat * 7) / Math.max(1, cal.perWeek));
    }
    const msAnchor = fromStart ? p.sDay! : p.fEx!;
    let T = elapsed ? msAnchor + nat : shiftWork(cal, msAnchor, nat);
    if (compensate) T = cal.sub(T, s.msDur); // 期間付きマイルストーンの終了側 → 開始日へ
    const appAnchor = fromStart ? p.appES : p.appEF;
    const lraw = T - appAnchor;
    const target = cal.next(T);
    // 同じ日付になるラグのうち、元の値に最も近いものを選ぶ（非稼働日を跨ぐだけの差は元の値を保つ）。
    let L = lraw;
    if (cal.next(appAnchor + nat) === target) L = nat;
    else {
      const dir = lraw >= nat ? 1 : -1;
      for (let k = 1; k <= Math.abs(lraw - nat); k++) {
        if (cal.next(appAnchor + nat + dir * k) === target) {
          L = nat + dir * k;
          break;
        }
        if (cal.next(appAnchor + nat - dir * k) === target) {
          L = nat - dir * k;
          break;
        }
      }
    }
    if (L !== nat) convertedLag++;
    return L;
  };

  // ---- 依存の組み立て（直接リンク → 要約展開リンクの順に、同じペアは先勝ち）----
  interface Pending {
    p: number;
    s: number;
    type: DependencyType;
    link: MspdiLinkRaw;
  }
  const direct: Pending[] = [];
  const expandedP: Pending[] = [];
  let sourceLinks = 0;
  let dropped = 0;
  let tooMany = 0;
  let summaryLinks = 0;
  all.forEach((sRaw, si) => {
    for (const link of sRaw.links) {
      sourceLinks++;
      const pi = allIdx.get(link.predUid);
      if (!link.predUid || pi == null) {
        dropped++;
        continue;
      }
      const type = CODE_TO_TYPE[link.type] ?? 'FS';
      const pRaw = all[pi];
      const preds = pRaw.summary
        ? type === 'FS' || type === 'FF'
          ? leavesUnder(pi)
          : earliestStart(leavesUnder(pi))
        : [leafByUid.get(pRaw.uid)!];
      const succs = sRaw.summary
        ? type === 'FS' || type === 'SS'
          ? leavesUnder(si)
          : latestFinish(leavesUnder(si))
        : [leafByUid.get(sRaw.uid)!];
      if (!preds.length || !succs.length) {
        dropped++;
        continue;
      }
      if (preds.length * succs.length > MAX_EXPAND_PAIRS) {
        tooMany++;
        continue;
      }
      const isExp = pRaw.summary || sRaw.summary;
      if (isExp) summaryLinks++;
      for (const p of preds) for (const s of succs) (isExp ? expandedP : direct).push({ p, s, type, link });
    }
  });

  const seen = new Set<string>(); // 本アプリは同一の先行→後続ペアを1本に限る（重複は先勝ち）
  let merged = 0;
  const toDeps = (list: Pending[]): Dependency[] => {
    const out: Dependency[] = [];
    for (const x of list) {
      if (x.p === x.s) continue;
      const key = x.p + '>' + x.s;
      if (seen.has(key)) {
        merged++;
        continue;
      }
      seen.add(key);
      const p = leaves[x.p];
      const s = leaves[x.s];
      out.push(makeDep(p.task.id, s.task.id, { type: x.type, lagDays: lagFor(p, s, x.type, x.link) }, by));
    }
    return out;
  };
  const directDeps = toDeps(direct);
  const expDeps = toDeps(expandedP);
  const tasks = leaves.map((l) => l.task);
  const nameOf = new Map(leaves.map((l) => [l.task.id, l.raw.wbs ? `${l.raw.wbs} ${l.task.name}` : l.task.name]));

  // ---- 循環検出: 要約展開で生じた循環は展開側を外して解消し、元から循環していればエラー ----
  let dependencies = [...directDeps, ...expDeps];
  let topo = topoSort(tasks, dependencies);
  let cycleDropped = 0;
  if (topo.hasCycle && expDeps.length && !topoSort(tasks, directDeps).hasCycle) {
    const kept = [...directDeps];
    const { succ } = buildAdjacency(kept);
    for (const d of expDeps) {
      if (findCyclePath(d.predecessorId, d.successorId, succ)) {
        cycleDropped++;
        continue;
      }
      kept.push(d);
      (succ.get(d.predecessorId) ?? succ.set(d.predecessorId, new Set()).get(d.predecessorId)!).add(d.successorId);
    }
    dependencies = kept;
    topo = topoSort(tasks, dependencies);
  }
  let cycle: string[] | null = null;
  if (topo.hasCycle) {
    // 未整列のノードは必ず未整列の先行を持つ → 先行方向へ辿ると必ず環に入る。
    const sorted = new Set(topo.order);
    const { pred } = buildAdjacency(dependencies);
    let cur = tasks.find((t) => !sorted.has(t.id))!.id;
    const at = new Map<string, number>();
    const path: string[] = [];
    while (!at.has(cur)) {
      at.set(cur, path.length);
      path.push(cur);
      cur = [...(pred.get(cur) ?? [])].find((x) => !sorted.has(x))!;
    }
    const loop = path.slice(at.get(cur)).reverse();
    cycle = [...loop, loop[0]].map((id) => nameOf.get(id) ?? id);
  }

  // ---- 期待日付（MS Project の日付）と統計 ----
  const expected = new Map<string, { start: string; finish: string | null; wbs: string }>();
  let minStart: number | null = null;
  let maxFinish: number | null = null;
  for (const l of leaves) {
    if (l.sDay != null && (minStart == null || l.sDay < minStart)) minStart = l.sDay;
    if (l.fEx != null) {
      const fin = Math.max(l.fEx - 1, l.sDay ?? l.fEx - 1);
      if (maxFinish == null || fin > maxFinish) maxFinish = fin;
    }
    if (!l.anchored) continue;
    const zero = l.task.isMilestone || l.task.durationDays === 0;
    expected.set(l.task.id, {
      start: isoOfDay(l.appES),
      finish: zero ? null : isoOfDay(cal.prev(l.appEF - 1)),
      wbs: l.raw.wbs,
    });
  }
  const links: Record<DependencyType, number> = { FS: 0, SS: 0, FF: 0, SF: 0 };
  for (const d of dependencies) links[d.type]++;

  if (convertedLag) info.push(`ラグ ${convertedLag}件を暦日に換算しました（MS Project と同じ日付になるよう前後の日付から算出）`);
  if (msWithDur) info.push(`所要日数付きマイルストーン ${msWithDur}件を0日にしました（後続のラグで日付を補正）`);
  if (summaryLinks)
    info.push(`要約タスクに張られた依存関係 ${summaryLinks}件を配下のタスクへ展開しました（${expDeps.length}件）`);
  if (merged) info.push(`同じタスク間の重複する依存関係 ${merged}件を1件にまとめました`);
  const DOW = '日月火水木金土';
  info.push(
    `カレンダー「${parsed.calendar.name}」: 稼働 ${parsed.calendar.workingDays.map((d) => DOW[d]).join('')}・休日 ${parsed.calendar.holidays.length}日`,
  );
  if (!parsed.hasCalendars) info.push('カレンダーが無いファイルのため、ラグは元の日数のまま取り込みます');
  if (dropped) warnings.push(`先行タスクが見つからない依存関係 ${dropped}件は取り込みません`);
  if (tooMany) warnings.push(`要約タスク同士の依存関係 ${tooMany}件は展開数が多すぎるため取り込みません`);
  if (cycleDropped) warnings.push(`要約タスクの展開で循環になる依存関係 ${cycleDropped}件を除きました`);
  if (fracDur) warnings.push(`1日未満の端数がある所要日数 ${fracDur}件を日単位に丸めました`);
  if (elapsedDur) warnings.push(`経過日数（暦日）指定の所要日数 ${elapsedDur}件を稼働日に換算しました`);
  if (fracLag) warnings.push(`1日未満の端数があるラグ ${fracLag}件を日単位に丸めました`);
  if (approxLag) warnings.push(`日付で合わせられない稼働日ラグ ${approxLag}件を週の稼働日数で暦日に近似しました`);
  if (approxConstraint) warnings.push(`「指定日に開始/終了」制約 ${approxConstraint}件を「以降に開始/までに終了」にしました`);
  if (ignoredConstraint) warnings.push(`対応しない制約（できるだけ遅く・以前に開始・以降に終了など） ${ignoredConstraint}件は取り込みません`);
  if (parsed.skipped) info.push(`空行・非アクティブのタスク ${parsed.skipped}件を除外しました`);

  return {
    tasks,
    dependencies,
    wbsNames: parsed.wbsNames,
    calendar: { id: 'cal-default', name: parsed.calendar.name, workingDays: parsed.calendar.workingDays, holidays: parsed.calendar.holidays },
    dataDate: o.dataDate,
    stats: {
      tasks: tasks.length,
      milestones: tasks.filter((t) => t.isMilestone).length,
      links,
      sourceLinks,
      expanded: expDeps.length,
      merged,
      dropped: dropped + tooMany,
      start: minStart != null ? isoOfDay(minStart) : null,
      finish: maxFinish != null ? isoOfDay(maxFinish) : null,
    },
    info,
    warnings,
    cycle,
    expected,
  };
}

export interface MspdiDateCheck {
  matched: number;
  total: number;
  mismatches: { name: string; wbs: string; msStart: string; msFinish: string | null; appStart: string; appFinish: string }[];
}

/** 取込結果を本アプリの CPM で計算し、MS Project の日付と一致するかを確かめる。 */
export function checkMspdiDates(r: MspdiImportResult, limit = 10): MspdiDateCheck {
  if (r.cycle || r.expected.size === 0) return { matched: 0, total: 0, mismatches: [] };
  const cpm = computeCpm(r.tasks, r.dependencies, r.dataDate, r.calendar);
  let matched = 0;
  const mismatches: MspdiDateCheck['mismatches'] = [];
  for (const t of r.tasks) {
    const e = r.expected.get(t.id);
    const c = cpm.byTask.get(t.id);
    if (!e || !c) continue;
    if (c.esDate === e.start && (e.finish == null || c.finishDate === e.finish)) matched++;
    else if (mismatches.length < limit)
      mismatches.push({ name: t.name, wbs: e.wbs, msStart: e.start, msFinish: e.finish, appStart: c.esDate, appFinish: c.finishDate });
  }
  return { matched, total: r.expected.size, mismatches };
}

// 互換 API: MSPDI XML → { tasks, dependencies, wbsNames }（既定オプションで変換）。
export function fromMspdi(
  xml: string,
  by = '私',
): { tasks: Task[]; dependencies: Dependency[]; wbsNames: Record<string, string> } {
  const r = buildMspdiImport(parseMspdi(xml), {}, by);
  return { tasks: r.tasks, dependencies: r.dependencies, wbsNames: r.wbsNames };
}
