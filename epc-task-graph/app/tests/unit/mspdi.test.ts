import { describe, it, expect } from 'vitest';
import {
  toMspdi,
  fromMspdi,
  parseMspdi,
  buildMspdiImport,
  checkMspdiDates,
  guessDiscipline,
  makeTask,
  makeDep,
  emptyDoc,
  computeCpm,
  type GraphDoc,
} from '../../src/domain';
import { MSPDI_SAMPLE } from '../fixtures/mspdiSample';

function docWith(tasks: ReturnType<typeof makeTask>[], deps: ReturnType<typeof makeDep>[]): GraphDoc {
  const d = emptyDoc('T');
  d.tasks = tasks;
  d.dependencies = deps;
  return d;
}

describe('MSPDI 往復（§8 / Phase5 下ごしらえ）', () => {
  const A = makeTask({ id: 'A', name: '設計', wbsCode: '1.1', durationDays: 4 });
  const B = makeTask({ id: 'B', name: '調達', wbsCode: '1.2', durationDays: 3 });
  const M = makeTask({ id: 'M', name: '着工', wbsCode: '1.3', isMilestone: true });
  const deps = [
    makeDep('A', 'B', { id: 'd1', type: 'FS', lagDays: 2 }),
    makeDep('A', 'M', { id: 'd2', type: 'SS', lagDays: 0 }),
  ];
  const doc = docWith([A, B, M], deps);

  it('toMspdi→fromMspdi でタスク（名前/WBS/所要/マイルストーン）が保たれる', () => {
    const r = fromMspdi(toMspdi(doc));
    expect(r.tasks.length).toBe(3);
    const byName = new Map(r.tasks.map((t) => [t.name, t]));
    expect(byName.get('設計')!.wbsCode).toBe('1.1');
    expect(byName.get('設計')!.durationDays).toBe(4);
    expect(byName.get('調達')!.durationDays).toBe(3);
    expect(byName.get('着工')!.isMilestone).toBe(true);
    expect(byName.get('着工')!.durationDays).toBe(0);
  });

  it('依存タイプ・ラグが保たれる（FS+lag2 / SS）', () => {
    const r = fromMspdi(toMspdi(doc));
    const idToName = new Map(r.tasks.map((t) => [t.id, t.name]));
    const named = r.dependencies.map((d) => ({
      p: idToName.get(d.predecessorId),
      s: idToName.get(d.successorId),
      type: d.type,
      lag: d.lagDays,
    }));
    expect(named).toContainEqual({ p: '設計', s: '調達', type: 'FS', lag: 2 });
    expect(named).toContainEqual({ p: '設計', s: '着工', type: 'SS', lag: 0 });
  });

  it('MS Project 由来の要約タスク(Summary=1)はタスクにせず WBS 名称として取り込む・所要はh/8で日換算', () => {
    const xml = `<?xml version="1.0"?><Project><Tasks>
      <Task><UID>0</UID><Name>プロジェクト全体</Name><WBS>0</WBS><Summary>1</Summary><OutlineLevel>0</OutlineLevel></Task>
      <Task><UID>1</UID><Name> 設計 &amp; 調達 </Name><WBS>1</WBS><Summary>1</Summary><OutlineLevel>1</OutlineLevel></Task>
      <Task><UID>3</UID><Name>名前のみ</Name><Summary>1</Summary><OutlineLevel>1</OutlineLevel></Task>
      <Task><UID>2</UID><Name>実作業</Name><WBS>1.1</WBS><Duration>PT16H0M0S</Duration><Milestone>0</Milestone></Task>
    </Tasks></Project>`;
    const r = fromMspdi(xml);
    expect(r.tasks.length).toBe(1);
    expect(r.tasks[0].name).toBe('実作業');
    expect(r.tasks[0].durationDays).toBe(2); // 16h / 8 = 2日
    // プロジェクト要約（UID0）と WBS の無い要約は名称にしない。名前は前後空白を除く。
    expect(r.wbsNames).toEqual({ '1': '設計 & 調達' });
  });

  it('Start/Finish: Finish は最終作業日（CPM の排他的 EF の前日）、マイルストーンは Start と同日', () => {
    const cpm = computeCpm(doc.tasks, doc.dependencies, '2026-01-05', null);
    const xml = toMspdi(doc, cpm);
    const block = (uid: number) => new RegExp(`<UID>${uid}</UID>[\\s\\S]*?</Task>`).exec(xml)![0];
    // A: 4日 → 1/5〜1/8 の最終作業日は 1/8
    expect(block(1)).toContain('<Start>2026-01-05T08:00:00</Start>');
    expect(block(1)).toContain('<Finish>2026-01-08T17:00:00</Finish>');
    // 着工(マイルストーン): Start と同日
    const m = block(3);
    expect(m.match(/<Start>(\d{4}-\d{2}-\d{2})/)![1]).toBe(m.match(/<Finish>(\d{4}-\d{2}-\d{2})/)![1]);
  });

  it('属性付きタグ・CDATA・数値文字参照・同一ペアの重複リンクを取り込める', () => {
    const xml = `<Project><Tasks>
      <Task xmlns="x"><UID>1</UID><Name><![CDATA[A & B]]></Name><Duration>PT8H0M0S</Duration></Task>
      <Task><UID>2</UID><Name>&#x30C6;&#12473;&#12488;</Name><Duration>PT8H0M0S</Duration>
        <PredecessorLink><PredecessorUID>1</PredecessorUID><Type>1</Type></PredecessorLink>
        <PredecessorLink><PredecessorUID>1</PredecessorUID><Type>3</Type></PredecessorLink>
      </Task>
    </Tasks></Project>`;
    const r = fromMspdi(xml);
    expect(r.tasks.map((t) => t.name)).toEqual(['A & B', 'テスト']);
    expect(r.dependencies.length).toBe(1);
    expect(r.dependencies[0].type).toBe('FS');
  });

  it('XMLエスケープ: 名前の & < > が往復で壊れない', () => {
    const t = makeTask({ id: 'X', name: 'A&B <試験>', wbsCode: '2', durationDays: 1 });
    const r = fromMspdi(toMspdi(docWith([t], [])));
    expect(r.tasks[0].name).toBe('A&B <試験>');
  });

  it('WBS 階層を要約タスク(Summary=1)としてアウトライン順に書き出し、名称は往復で保たれる（名前なしは増えない）', () => {
    const R = makeTask({ id: 'R', name: 'ルート', wbsCode: '', durationDays: 1 });
    const C = makeTask({ id: 'C', name: '据付', wbsCode: '1.10', durationDays: 2 });
    const d = docWith([B, A, C, M, R], deps);
    d.project = { ...d.project, wbsNames: { '1': '設計調達', '1.2': '調達パッケージ' } };
    const xml = toMspdi(d);
    const rows = [...xml.matchAll(/<Task>[\s\S]*?<\/Task>/g)].map(([b]) => ({
      name: /<Name>(.*?)<\/Name>/.exec(b)![1],
      id: Number(/<ID>(\d+)<\/ID>/.exec(b)![1]),
      level: Number(/<OutlineLevel>(\d+)<\/OutlineLevel>/.exec(b)![1]),
      summary: b.includes('<Summary>1</Summary>'),
    }));
    expect(rows.map((r) => `${r.level}:${r.name}${r.summary ? '*' : ''}`)).toEqual([
      '1:ルート',
      '1:設計調達*',
      '2:WBS 1.1*',
      '3:設計',
      '2:調達パッケージ*',
      '3:調達',
      '2:WBS 1.3*',
      '3:着工',
      '2:WBS 1.10*',
      '3:据付',
    ]);
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // タスクの UID は文書順（B=1, A=2）のまま。
    expect(/<UID>2<\/UID>[\s\S]*?<\/Task>/.exec(xml)![0]).toContain('<Name>設計</Name>');

    const r = fromMspdi(xml);
    expect(r.tasks.map((t) => t.name).sort()).toEqual(['ルート', '据付', '着工', '設計', '調達'].sort());
    expect(r.dependencies.length).toBe(2);
    expect(r.wbsNames).toEqual({ '1': '設計調達', '1.2': '調達パッケージ' });
  });
});

describe('MSPDI 進捗（実績・進捗率）とベースライン', () => {
  // 実績・ベースラインは makeTask でも渡せるが、明示のため後から展開して付与する。
  const done = {
    ...makeTask({ id: 'A', name: '設計', wbsCode: '1.1', durationDays: 4, status: 'DONE', progress: 100 }),
    actualStart: '2026-01-05',
    actualFinish: '2026-01-09',
    baselineStart: '2026-01-05',
    baselineFinish: '2026-01-08',
  };
  const wip = {
    ...makeTask({ id: 'B', name: '調達', wbsCode: '1.2', durationDays: 5, status: 'IN_PROGRESS', progress: 40 }),
    actualStart: '2026-01-12',
    baselineStart: '2026-01-09',
    baselineFinish: '2026-01-15',
  };
  const todo = makeTask({ id: 'C', name: '工事', wbsCode: '1.3', durationDays: 3 });
  const doc = docWith([done, wip, todo], [makeDep('A', 'B', { id: 'd1' }), makeDep('B', 'C', { id: 'd2' })]);
  const block = (xml: string, uid: number) => new RegExp(`<UID>${uid}</UID>[\\s\\S]*?</Task>`).exec(xml)![0];

  it('実績開始/完了・進捗率・ベースライン0 を書き出す（無いものは出さない）', () => {
    const xml = toMspdi(doc);
    const a = block(xml, 1);
    expect(a).toContain('<PercentComplete>100</PercentComplete>');
    expect(a).toContain('<ActualStart>2026-01-05T08:00:00</ActualStart>');
    expect(a).toContain('<ActualFinish>2026-01-09T17:00:00</ActualFinish>');
    expect(a).toMatch(
      /<Baseline>\s*<Number>0<\/Number>\s*<Start>2026-01-05T08:00:00<\/Start>\s*<Finish>2026-01-08T17:00:00<\/Finish>\s*<\/Baseline>/,
    );
    const b = block(xml, 2);
    expect(b).toContain('<PercentComplete>40</PercentComplete>');
    expect(b).not.toContain('<ActualFinish>');
    const c = block(xml, 3);
    expect(c).toContain('<PercentComplete>0</PercentComplete>');
    expect(c).not.toContain('<ActualStart>');
    expect(c).not.toContain('<Baseline>');
  });

  it('CPM 付き: 完了タスクの Start/Finish は実績、着手済みは残作業の終了日', () => {
    const cpm = computeCpm(doc.tasks, doc.dependencies, '2026-01-12', null);
    const xml = toMspdi(doc, cpm);
    expect(block(xml, 1)).toContain('<Start>2026-01-05T08:00:00</Start>\n      <Finish>2026-01-09T17:00:00</Finish>');
    // 調達: 5日×残60% = 3日 → 1/12〜1/14
    expect(block(xml, 2)).toContain('<Start>2026-01-12T08:00:00</Start>\n      <Finish>2026-01-14T17:00:00</Finish>');
  });

  it('往復で状態・進捗・実績・ベースラインが保たれる', () => {
    const r = fromMspdi(toMspdi(doc));
    const byName = new Map(r.tasks.map((t) => [t.name, t]));
    expect(byName.get('設計')).toMatchObject({
      status: 'DONE',
      progress: 100,
      durationDays: 4,
      actualStart: '2026-01-05',
      actualFinish: '2026-01-09',
      baselineStart: '2026-01-05',
      baselineFinish: '2026-01-08',
    });
    expect(byName.get('調達')).toMatchObject({
      status: 'IN_PROGRESS',
      progress: 40,
      actualStart: '2026-01-12',
      baselineStart: '2026-01-09',
      baselineFinish: '2026-01-15',
    });
    expect(byName.get('調達')!.actualFinish ?? null).toBeNull();
    const c = byName.get('工事')!;
    expect(c).toMatchObject({ status: 'NOT_STARTED', progress: 0 });
    expect(c.actualStart ?? null).toBeNull();
    expect(c.baselineStart ?? null).toBeNull();
  });

  it('MS Project 形式: PercentComplete から状態を決め、Baseline は番号0だけを読む', () => {
    const xml = `<Project><Tasks>
      <Task><UID>1</UID><Name>A</Name><Duration>PT40H0M0S</Duration><PercentComplete>100</PercentComplete>
        <Baseline><Number>1</Number><Start>2025-12-01T08:00:00</Start><Finish>2025-12-05T17:00:00</Finish></Baseline>
        <Baseline><Number>0</Number><Start>2026-01-05T08:00:00</Start><Finish>2026-01-09T17:00:00</Finish></Baseline>
      </Task>
      <Task><UID>2</UID><Name>B</Name><Duration>PT16H0M0S</Duration><PercentComplete>50</PercentComplete></Task>
      <Task><UID>3</UID><Name>C</Name><Duration>PT8H0M0S</Duration><PercentComplete>0</PercentComplete></Task>
    </Tasks></Project>`;
    const [a, b, c] = fromMspdi(xml).tasks;
    expect(a).toMatchObject({
      status: 'DONE',
      progress: 100,
      durationDays: 5,
      baselineStart: '2026-01-05',
      baselineFinish: '2026-01-09',
    });
    expect(b).toMatchObject({ status: 'IN_PROGRESS', progress: 50 });
    expect(b.baselineStart ?? null).toBeNull();
    expect(c).toMatchObject({ status: 'NOT_STARTED', progress: 0 });
  });
});

// MS Project 形式（カレンダー・カスタム項目・要約タスクへの依存）の取込。データは合成。
const weekDays = [1, 2, 3, 4, 5, 6, 7]
  .map((dt) => `<WeekDay><DayType>${dt}</DayType><DayWorking>${dt === 1 || dt === 7 ? 0 : 1}</DayWorking></WeekDay>`)
  .join('');
const leafXml = (uid: number, name: string, start: string, finish: string, hours: number, extra = ''): string =>
  `<Task><UID>${uid}</UID><Name>${name}</Name><WBS>${uid}</WBS><OutlineLevel>1</OutlineLevel><Start>${start}</Start>` +
  `<Finish>${finish}</Finish><Duration>PT${hours}H0M0S</Duration><Summary>0</Summary>${extra}</Task>`;

describe('MSPDI 取込（MS Project 形式: カレンダー・ラグ換算・要約リンク展開）', () => {
  const parsed = parseMspdi(MSPDI_SAMPLE);

  it('解析: カレンダー（休日）・カスタム項目（「ー」は未入力）・WBS最上位', () => {
    expect(parsed.calendar).toEqual({ name: '標準', workingDays: [1, 2, 3, 4, 5], holidays: ['2026-01-12'] });
    expect(parsed.leafCount).toBe(4);
    expect(parsed.fields.map((f) => [f.label, f.count])).toEqual([
      ['担当部門', 1],
      ['フェーズ', 1],
    ]);
    expect(parsed.topWbs.map((t) => [t.code, t.name, t.count, t.guess])).toEqual([
      ['1', '設計', 2, 'E'],
      ['2', '調達', 2, 'P'],
    ]);
    expect(parsed.wbsNames).toEqual({ '1': '設計', '2': '調達' });
  });

  it('変換: 要約タスクへの依存を展開し、稼働日ラグを換算して MS Project と同じ日付になる', () => {
    const r = buildMspdiImport(parsed);
    expect(r.dataDate).toBe('2026-01-05');
    expect(r.calendar).toMatchObject({ workingDays: [1, 2, 3, 4, 5], holidays: ['2026-01-12'] });
    expect(r.stats).toMatchObject({ tasks: 4, milestones: 1, expanded: 4, dropped: 0 });
    expect(r.dependencies).toHaveLength(6);
    expect(r.cycle).toBeNull();
    const by = Object.fromEntries(r.tasks.map((t) => [t.name, t]));
    expect(by['基本設計']).toMatchObject({ assignee: '設計部', discipline: 'E', wbsCode: '1', notes: 'MS Project WBS: 1.1' });
    expect(by['詳細設計'].notes).toBe('MS Project WBS: 1.2\nフェーズ: 基本計画');
    expect(by['機器発注'].discipline).toBe('P');
    const lag = r.dependencies.find(
      (d) => d.predecessorId === by['基本設計'].id && d.successorId === by['詳細設計'].id,
    );
    expect(lag?.lagDays).toBe(2);
    expect(checkMspdiDates(r)).toEqual({ matched: 4, total: 4, mismatches: [] });
    const cpm = computeCpm(r.tasks, r.dependencies, r.dataDate, r.calendar);
    expect(cpm.byTask.get(by['詳細設計'].id)).toMatchObject({ esDate: '2026-01-13', finishDate: '2026-01-14' });
  });

  it('オプション: 担当者の項目と工種を変えられる（担当にしない項目はメモへ）', () => {
    const r = buildMspdiImport(parsed, { assigneeField: '', disciplineByTop: { '1': 'C' } });
    expect(r.tasks.find((t) => t.name === '基本設計')).toMatchObject({
      assignee: '',
      discipline: 'C',
      notes: 'MS Project WBS: 1.1\n担当部門: 設計部',
    });
  });

  it('1日のマイルストーンは0日にし、後続のラグで補正する。経過日ラグは暦日のまま', () => {
    const xml = `<Project><StartDate>2026-01-05T08:00:00</StartDate><CalendarUID>1</CalendarUID>
      <Calendars><Calendar><UID>1</UID><Name>標準</Name><WeekDays>${weekDays}</WeekDays></Calendar></Calendars><Tasks>
      ${leafXml(1, '着手', '2026-01-05T08:00:00', '2026-01-05T17:00:00', 8, '<Milestone>1</Milestone>')}
      ${leafXml(2, '作業', '2026-01-06T08:00:00', '2026-01-07T17:00:00', 16, '<PredecessorLink><PredecessorUID>1</PredecessorUID><Type>1</Type><LinkLag>0</LinkLag><LagFormat>7</LagFormat></PredecessorLink>')}
      ${leafXml(3, '養生', '2026-01-12T08:00:00', '2026-01-12T17:00:00', 8, '<PredecessorLink><PredecessorUID>2</PredecessorUID><Type>1</Type><LinkLag>43200</LinkLag><LagFormat>8</LagFormat></PredecessorLink>')}
    </Tasks></Project>`;
    const r = buildMspdiImport(parseMspdi(xml));
    expect(r.tasks.map((t) => t.durationDays)).toEqual([0, 2, 1]);
    expect(r.dependencies.map((d) => d.lagDays)).toEqual([1, 3]);
    expect(checkMspdiDates(r)).toEqual({ matched: 3, total: 3, mismatches: [] });
    expect(r.info.some((m) => m.includes('マイルストーン 1件'))).toBe(true);
  });

  it('循環する依存は取り込まず経路を返す', () => {
    const xml = `<Project><Tasks>
      <Task><UID>1</UID><Name>甲</Name><WBS>1</WBS><Duration>PT8H0M0S</Duration><PredecessorLink><PredecessorUID>2</PredecessorUID></PredecessorLink></Task>
      <Task><UID>2</UID><Name>乙</Name><WBS>2</WBS><Duration>PT8H0M0S</Duration><PredecessorLink><PredecessorUID>1</PredecessorUID></PredecessorLink></Task>
    </Tasks></Project>`;
    const r = buildMspdiImport(parseMspdi(xml));
    expect(r.cycle).toHaveLength(3);
    expect(r.cycle![0]).toBe(r.cycle![2]);
    expect(new Set(r.cycle)).toEqual(new Set(['1 甲', '2 乙']));
    expect(checkMspdiDates(r).total).toBe(0);
  });

  it('工種の推定は調達→施工→設計の順（「建設計画」は施工）', () => {
    expect(['土木建設計画', '詳細設計', '資材調達', '試運転', '申請手続き'].map((n) => guessDiscipline(n))).toEqual([
      'C',
      'E',
      'P',
      'C',
      'OTHER',
    ]);
  });
});