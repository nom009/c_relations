import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { collapsedForLevel, emptyDoc, makeTask } from '../../src/domain';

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

const codes: Record<string, string> = {
  a: '1.1.1',
  b: '1.1.2',
  c: '1.2.1.1',
  d: '1.2.1.2',
  e: '1.2.2',
  f: '2.1.1',
  g: '2.2.1',
};
const tasks = Object.entries(codes).map(([id, wbsCode]) => makeTask({ id, name: id, wbsCode }));
const LV1 = ['1', '2'];

function load() {
  const doc = emptyDoc('scope');
  doc.tasks = tasks;
  doc.viewState = { collapsedWbs: [...LV1], expandLevel: 1 };
  useApp.getState().loadDoc(doc, { persist: false });
}
const st = () => useApp.getState();

beforeEach(() => {
  vi.useFakeTimers();
  mocks.patch.mockReset().mockResolvedValue({ ok: true });
  mocks.save.mockReset().mockResolvedValue(undefined);
  mocks.list.mockReset().mockResolvedValue([]);
  mocks.load.mockReset();
  mocks.duplicate.mockReset();
  load();
});
afterEach(async () => {
  await flushPersistence().catch(() => {});
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('表示範囲（enterScope / clearScope）', () => {
  it('入ると配下を1段だけ開き、全体へ戻ると入る前の折り畳みを正確に復元する', () => {
    st().enterScope('1.2');
    expect(st().viewSpec.scopeWbs).toBe('1.2');
    expect(st().scopeReturn).toEqual(LV1);
    // 範囲の祖先（1）は畳まれず、範囲の1つ下（1.2.1 / 1.2.2）がまとまる。範囲外（2）は触らない
    expect([...st().viewSpec.collapsedWbs].sort()).toEqual(['1.2.1', '1.2.2', '2']);
    expect(st().viewState.collapsedWbs).toEqual(st().viewSpec.collapsedWbs);

    st().clearScope();
    expect(st().viewSpec.scopeWbs).toBeNull();
    expect(st().scopeReturn).toBeNull();
    expect(st().viewSpec.collapsedWbs).toEqual(LV1);
    expect(st().viewState.collapsedWbs).toEqual(LV1);
  });

  it('範囲の中でさらに入っても、最初の折り畳みを控えたままにする（パンくずで下りても戻れる）', () => {
    st().enterScope('1');
    st().enterScope('1.2');
    expect(st().viewSpec.scopeWbs).toBe('1.2');
    expect(st().scopeReturn).toEqual(LV1);
    st().clearScope();
    expect(st().viewSpec.collapsedWbs).toEqual(LV1);
  });

  it('入るとフォーカスと選択を外す。空・該当なしの prefix は無視する', () => {
    st().toggleFocus('a');
    st().enterScope('9.9');
    st().enterScope('');
    expect(st().viewSpec.scopeWbs ?? null).toBeNull();
    expect(st().viewSpec.focus).not.toBeNull();
    st().enterScope('1.1');
    expect(st().viewSpec.focus).toBeNull();
    expect(st().selection.taskId).toBeNull();
  });

  it('範囲は ViewState（永続側）へ持ち込まない', () => {
    st().enterScope('1.2');
    expect(st().viewState).not.toHaveProperty('scopeWbs');
    expect(st().viewState).not.toHaveProperty('scopeReturn');
  });
});

describe('表示範囲中の階層切り替え', () => {
  it('setExpandLevel は範囲より上の階層へ畳まず、範囲の1つ下へ丸める。すべて(9)はそのまま', () => {
    st().enterScope('1.2'); // 深さ 2
    st().setExpandLevel(1);
    expect(st().expandLevel).toBe(3);
    expect(st().viewSpec.collapsedWbs).toEqual(collapsedForLevel(tasks, 3));
    st().setExpandLevel(2);
    expect(st().viewSpec.collapsedWbs).toEqual(collapsedForLevel(tasks, 3));
    st().setExpandLevel(4);
    expect(st().viewSpec.collapsedWbs).toEqual(collapsedForLevel(tasks, 4));
    st().setExpandLevel(9);
    expect(st().viewSpec.collapsedWbs).toEqual([]);
  });

  it('collapseAll は範囲を1枚に畳まず、範囲の1つ下でまとめる（範囲なしは従来どおり第1階層）', () => {
    st().enterScope('1.2');
    st().collapseAll();
    expect(st().viewSpec.collapsedWbs).toEqual(collapsedForLevel(tasks, 3));
    st().clearScope();
    st().setExpandLevel(9);
    st().collapseAll();
    expect(st().viewSpec.collapsedWbs).toEqual(LV1);
  });
});

describe('表示範囲のリセット', () => {
  it('loadDoc（別プロジェクト・全量差替え）で範囲と控えを破棄する', () => {
    st().enterScope('1.2');
    expect(st().scopeReturn).not.toBeNull();
    useApp.getState().loadDoc(emptyDoc('other'), { persist: false });
    expect(st().viewSpec.scopeWbs ?? null).toBeNull();
    expect(st().scopeReturn).toBeNull();
  });

  it('revealTask: 範囲の外のタスクなら範囲を解除して全体へ戻し、折り畳みを復元してから見せる', () => {
    st().enterScope('1.2');
    st().revealTask('f'); // 2.1.1
    expect(st().viewSpec.scopeWbs ?? null).toBeNull();
    expect(st().scopeReturn).toBeNull();
    // 入る前（1, 2）に戻り、f の祖先（2）だけ開く
    expect(st().viewSpec.collapsedWbs).toEqual(['1']);
    expect(st().selection.taskId).toBe('f');
  });

  it('revealTask: 範囲の中のタスクなら範囲を保ったまま、その祖先だけ開く', () => {
    st().enterScope('1.2');
    st().revealTask('c'); // 1.2.1.1 → 1.2.1 が畳まれていれば開く
    expect(st().viewSpec.scopeWbs).toBe('1.2');
    expect(st().viewSpec.collapsedWbs).not.toContain('1.2.1');
    expect(st().selection.taskId).toBe('c');
  });
});
