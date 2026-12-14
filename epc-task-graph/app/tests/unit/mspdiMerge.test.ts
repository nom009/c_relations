import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  buildMspdiImport,
  emptyDoc,
  makeDep,
  makeTask,
  parseMspdi,
  planMspdiMerge,
  toMspdi,
  type Dependency,
  type MspdiImportResult,
  type Task,
} from '../../src/domain';
import { MSPDI_SAMPLE } from '../fixtures/mspdiSample';

const mocks = vi.hoisted(() => ({
  patch: vi.fn(),
  save: vi.fn(),
  load: vi.fn(),
  duplicate: vi.fn(),
  list: vi.fn(),
}));
vi.mock('../../src/store/persistence', () => ({
  getRepo: () => ({
    saveGraph: mocks.save,
    loadGraph: mocks.load,
    duplicateProject: mocks.duplicate,
    listProjects: mocks.list,
  }),
  getCurrentProjectId: () => null,
  setCurrentProjectId: vi.fn(),
  persistPatch: mocks.patch,
}));
vi.mock('../../src/layout/layout', () => ({
  runFullLayout: vi.fn(async () => ({})),
}));
import { useApp, flushPersistence } from '../../src/store/store';

const imp = (): MspdiImportResult => buildMspdiImport(parseMspdi(MSPDI_SAMPLE));

// 以前に取り込んだプロジェクト（cur0〜cur3 = 基本設計・詳細設計・機器発注・発注完了）を再現する。
// 工種と配置はアプリ側で編集済み。legacy は UID を記録する前の取込（msUid なし）。
const previous = (legacy = false) => {
  const r = imp();
  const ids = new Map(r.tasks.map((t, i) => [t.id, 'cur' + i]));
  const tasks = r.tasks.map((t, i) => {
    const c: Task = {
      ...t,
      id: 'cur' + i,
      discipline: t.discipline === 'C' ? 'P' : 'C',
      position: { x: 100 * i, y: 40 },
    };
    if (legacy) delete c.msUid;
    return c;
  });
  const dependencies: Dependency[] = r.dependencies.map((d, i) => ({
    ...d,
    id: 'dep' + i,
    predecessorId: ids.get(d.predecessorId)!,
    successorId: ids.get(d.successorId)!,
  }));
  return { tasks, dependencies, dataDate: r.dataDate };
};
const depOf = (deps: Dependency[], p: string, s: string) =>
  deps.find((d) => d.predecessorId === p && d.successorId === s);

describe('MSPDI 取込の msUid', () => {
  it('取り込んだタスクに MS Project の UID を記録する', () => {
    expect(imp().tasks.map((t) => t.msUid)).toEqual(['2', '3', '5', '6']);
  });
});

describe('planMspdiMerge', () => {
  it('UID で突き合わせ、MS Project の項目だけ反映して担当・メモ・工種・配置は残す', () => {
    const cur = previous();
    cur.tasks[0] = { ...cur.tasks[0], assignee: '現場担当', notes: '現場メモ' };
    cur.tasks[1] = { ...cur.tasks[1], assignee: '' };
    const r = imp();
    r.tasks[1] = { ...r.tasks[1], durationDays: 5, status: 'IN_PROGRESS', progress: 40, assignee: '工事部' };
    const plan = planMspdiMerge(cur, r);
    expect(plan.summary).toMatchObject({
      added: 0,
      updated: 1,
      unchanged: 3,
      linked: 0,
      matchedByUid: 4,
      matchedByName: 0,
      missing: 0,
    });
    // 担当・メモがアプリ側にあるタスクは XML の担当で上書きしない（変更なしなら同じ参照）
    expect(plan.tasks[0]).toBe(cur.tasks[0]);
    const t = plan.tasks[1];
    expect([t.id, t.durationDays, t.status, t.progress, t.msUid]).toEqual(['cur1', 5, 'IN_PROGRESS', 40, '3']);
    // 担当が空のタスクだけ XML の値を入れる
    expect(t.assignee).toBe('工事部');
    expect(t.discipline).toBe(cur.tasks[1].discipline);
    expect(t.position).toEqual(cur.tasks[1].position);
    expect(t.rev).toBe(cur.tasks[1].rev);
    expect(plan.changes).toEqual([
      { id: 'cur1', name: t.name, wbsCode: t.wbsCode, fields: ['日数', '状態', '進捗', '担当'] },
    ]);
  });

  it('UID を持たない旧取込のタスクは WBS＋名前で対応付け、UID を記録するだけ（linked）', () => {
    const cur = previous(true);
    const plan = planMspdiMerge(cur, imp());
    expect(plan.summary).toMatchObject({
      added: 0,
      updated: 0,
      linked: 4,
      unchanged: 0,
      matchedByUid: 0,
      matchedByName: 4,
    });
    expect(plan.changes).toEqual([]);
    expect(plan.tasks.map((t) => [t.id, t.msUid])).toEqual([
      ['cur0', '2'],
      ['cur1', '3'],
      ['cur2', '5'],
      ['cur3', '6'],
    ]);
  });

  it('一致しないタスクは新しい ID で追加し、XML に無いタスクは既定で残す（deleteMissing で削除）', () => {
    const cur = previous();
    const app = makeTask({ id: 'app', name: 'アプリで追加', wbsCode: '9' });
    const appDep = makeDep('cur2', 'app', { id: 'appdep' });
    cur.tasks.push(app);
    cur.dependencies.push(appDep);
    const r = imp();
    r.tasks.push(makeTask({ id: 'imp-new', name: '新規', wbsCode: '3', msUid: '99' }));
    r.dependencies.push(makeDep(r.tasks[2].id, 'imp-new'));

    const keep = planMspdiMerge(cur, r);
    expect(keep.summary).toMatchObject({
      added: 1,
      matchedByUid: 4,
      missing: 1,
      deleted: 0,
      depsAdded: 1,
      depsRemoved: 0,
    });
    const addedId = keep.addedIds[0];
    expect(addedId).not.toBe('imp-new');
    expect(keep.tasks.map((t) => t.id)).toEqual(['cur0', 'cur1', 'cur2', 'cur3', addedId, 'app']);
    const added = keep.tasks.find((t) => t.id === addedId)!;
    expect([added.name, added.msUid, added.position]).toEqual(['新規', '99', { x: 0, y: 0 }]);
    expect(keep.missingTasks.map((t) => t.id)).toEqual(['app']);
    expect(keep.removedTasks).toEqual([]);
    expect(keep.dependencies).toContain(appDep);
    expect(depOf(keep.dependencies, 'cur2', addedId)).toBeDefined();

    const del = planMspdiMerge(cur, r, { deleteMissing: true });
    expect(del.tasks.map((t) => t.id)).not.toContain('app');
    expect(del.removedTasks.map((t) => t.id)).toEqual(['app']);
    expect(del.removedDepIds).toEqual(['appdep']);
    expect(del.summary).toMatchObject({ missing: 1, deleted: 1, depsRemoved: 1 });
  });

  it('依存: MS Project のタスク同士は XML に合わせ、アプリだけのタスクにつながる依存は残す', () => {
    const cur = previous();
    // XML にあってアプリに無い依存（追加）／アプリにあって XML に無い依存（削除）／アプリ側のタスクへの依存（保持）。
    const gone = depOf(cur.dependencies, 'cur0', 'cur2')!;
    cur.dependencies = cur.dependencies.filter((d) => d !== gone);
    const stale = makeDep('cur1', 'cur0', { id: 'stale' });
    const appDep = makeDep('cur3', 'app', { id: 'appdep' });
    cur.tasks.push(makeTask({ id: 'app', name: 'アプリで追加', wbsCode: '9' }));
    cur.dependencies.push(stale, appDep);
    // 同じペアで種類・ラグが違う（同じ ID のまま更新）。
    const r = imp();
    const [t0, t1] = [r.tasks[0].id, r.tasks[1].id];
    r.dependencies = r.dependencies.map(
      (d): Dependency => (d.predecessorId === t0 && d.successorId === t1 ? { ...d, type: 'SS', lagDays: 3 } : d),
    );
    const before = depOf(cur.dependencies, 'cur0', 'cur1')!;

    const plan = planMspdiMerge(cur, r);
    expect(plan.summary).toMatchObject({ depsAdded: 1, depsRemoved: 1, depsUpdated: 1, depsKept: 6 });
    expect(plan.removedDepIds).toEqual(['stale']);
    expect(plan.dependencies).toContain(appDep);
    const updated = depOf(plan.dependencies, 'cur0', 'cur1')!;
    expect([updated.id, updated.type, updated.lagDays]).toEqual([before.id, 'SS', 3]);
    const added = depOf(plan.dependencies, 'cur0', 'cur2')!;
    expect(added.id).not.toBe(gone.id);
  });

  it('基準日・カレンダー・WBS 名称の変更を知らせる', () => {
    const cur = { ...previous(), dataDate: '2026-02-02', wbsNames: { '1': '旧設計', '9': '他' } };
    const plan = planMspdiMerge(cur, imp());
    expect(plan.projectChanges).toEqual({ dataDateFrom: '2026-02-02', calendarChanged: true, wbsNamesChanged: 2 });
    expect(plan.project.dataDate).toBe('2026-01-05');
    expect(plan.project.wbsNames).toEqual({ '1': '設計', '2': '調達', '9': '他' });
  });
});

describe('toMspdi の UID（再取込の突き合わせ用）', () => {
  const docWithUids = () => {
    const d = emptyDoc('U');
    d.tasks = [
      makeTask({ id: 'a', name: 'A', wbsCode: '1', msUid: '7' }),
      makeTask({ id: 'b', name: 'B', wbsCode: '1', msUid: '7' }),
      makeTask({ id: 'c', name: 'C', wbsCode: '1' }),
      makeTask({ id: 'd', name: 'D', wbsCode: '1', msUid: 'abc' }),
    ];
    d.dependencies = [makeDep('a', 'c', { id: 'x' })];
    return d;
  };

  it('msUid を UID に使い、重複・不正・無しは使用済みを飛ばした連番にする（要約タスクはその後ろ）', () => {
    const xml = toMspdi(docWithUids());
    const uidOf = (name: string) =>
      new RegExp(`<UID>(\\d+)</UID>\\s*<ID>\\d+</ID>\\s*<Name>${name}</Name>`).exec(xml)![1];
    expect(['A', 'B', 'C', 'D'].map(uidOf)).toEqual(['7', '1', '2', '3']);
    expect(xml).toContain('<UID>8</UID>');
    expect(xml).toContain('<PredecessorUID>7</PredecessorUID>');
  });

  it('書き出して取り込み直すと同じ UID が msUid に戻り、再取込で全タスクが UID 一致になる', () => {
    const r = buildMspdiImport(parseMspdi(toMspdi(docWithUids())));
    expect(new Map(r.tasks.map((t) => [t.name, t.msUid]))).toEqual(
      new Map([
        ['A', '7'],
        ['B', '1'],
        ['C', '2'],
        ['D', '3'],
      ]),
    );

    const cur = previous();
    const doc = emptyDoc('P');
    doc.tasks = cur.tasks;
    doc.dependencies = cur.dependencies;
    const plan = planMspdiMerge(cur, buildMspdiImport(parseMspdi(toMspdi(doc))));
    expect(plan.summary).toMatchObject({ matchedByUid: 4, matchedByName: 0, added: 0, missing: 0 });
  });
});

describe('applyMspdiMerge（store）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.patch.mockReset().mockResolvedValue({ ok: true });
    mocks.save.mockReset().mockResolvedValue(undefined);
    mocks.list.mockReset().mockResolvedValue([]);
    const cur = previous();
    const doc = emptyDoc('mspdi');
    doc.tasks = cur.tasks;
    doc.dependencies = cur.dependencies;
    doc.project.dataDate = '2026-02-02';
    useApp.getState().loadDoc(doc, { persist: false });
    useApp.setState({
      dirty: {
        tasks: new Set<string>(),
        deps: new Set<string>(),
        deletedTasks: new Set<string>(),
        deletedDeps: new Set<string>(),
      },
      saveStatus: 'saved',
    });
  });
  afterEach(async () => {
    useApp.setState({ role: null });
    await flushPersistence().catch(() => {});
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const planFor = (r: MspdiImportResult) => {
    const s = useApp.getState();
    return planMspdiMerge(
      {
        tasks: s.tasks,
        dependencies: s.dependencies,
        dataDate: s.project.dataDate,
        calendar: s.calendars[0],
        wbsNames: s.project.wbsNames,
      },
      r,
    );
  };

  it('1回の操作（1 Undo）でタスクと基準日・カレンダー・WBS 名称を反映し、Undo は基準日とカレンダーを戻さない', () => {
    const s0 = useApp.getState();
    const r = imp();
    r.tasks[1] = { ...r.tasks[1], durationDays: 5 };
    useApp.getState().applyMspdiMerge(planFor(r));
    const s1 = useApp.getState();
    expect(s1.tasks[1].durationDays).toBe(5);
    expect(s1.tasks[1].rev).toBe(s0.tasks[1].rev + 1);
    expect(s1.tasks[0]).toBe(s0.tasks[0]);
    expect([...s1.dirty.tasks]).toEqual(['cur1']);
    expect(s1.project.dataDate).toBe('2026-01-05');
    expect(s1.calendars[0].holidays).toEqual(['2026-01-12']);
    expect(s1.project.wbsNames).toEqual({ '1': '設計', '2': '調達' });
    expect(useApp.temporal.getState().pastStates.length).toBe(1);

    useApp.getState().undo();
    const s2 = useApp.getState();
    expect(s2.tasks[1].durationDays).toBe(s0.tasks[1].durationDays);
    expect(s2.project.wbsNames).toBeUndefined();
    expect(s2.project.dataDate).toBe('2026-01-05');
    expect(s2.calendars[0].holidays).toEqual(['2026-01-12']);
  });

  it('閲覧のみ（viewer）では何も変えない', () => {
    const s0 = useApp.getState();
    const plan = planFor(imp());
    useApp.setState({ role: 'viewer' });
    useApp.getState().applyMspdiMerge(plan);
    expect(useApp.getState().tasks).toBe(s0.tasks);
    expect(useApp.getState().project.dataDate).toBe('2026-02-02');
  });
});
