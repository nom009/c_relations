import { describe, it, expect } from 'vitest';
import { wbsGridLayout, wbsGridLayoutEx, type WbsGridItem } from '../../src/layout/wbsGrid';

const OPTS = { cols: 4, cellW: 200, gapY: 20, groupGapY: 10 };
const item = (key: string, h = 50, id = key, parent?: string): WbsGridItem => ({ id, key, w: 150, h, parent });

describe('wbsGridLayout: WBS 順のラン配置', () => {
  it('同じ親の並びは新しい行から始まり、第1階層が変わる所だけ余白が増える', () => {
    const keys = ['1', '2', '3', '4', '5.1', '5.2', '5.3', '6', '7'];
    const pos = wbsGridLayout(keys.map((k) => item(k)), OPTS);
    const step = 50 + OPTS.gapY + OPTS.groupGapY;
    expect(pos['1']).toEqual({ x: 0, y: 0 });
    expect(pos['4']).toEqual({ x: 600, y: 0 });
    expect(pos['5.1']).toEqual({ x: 0, y: step });
    expect(pos['5.3']).toEqual({ x: 400, y: step });
    expect(pos['6']).toEqual({ x: 0, y: 2 * step });
    expect(pos['7']).toEqual({ x: 200, y: 2 * step });
  });

  it('ランが列数を超えたら次の行の左端へ折り返し、折り返しの行間には余白を足さない', () => {
    const keys = ['1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '2.1'];
    const pos = wbsGridLayout(keys.map((k) => item(k)), OPTS);
    expect(pos['1.4']).toEqual({ x: 600, y: 0 });
    expect(pos['1.5']).toEqual({ x: 0, y: 70 });
    expect(pos['1.6']).toEqual({ x: 200, y: 70 });
    expect(pos['2.1']).toEqual({ x: 0, y: 70 + 50 + 20 + 10 });
  });

  it('集約とタスクは自然順（5.10 は 5.9 の後）で混ざり、入力順に依存しない', () => {
    const items = [
      item('5.1', 50, 'wbs::5.1'),
      item('5.2', 50, 'task-a'),
      item('5.9', 50, 'wbs::5.9'),
      item('5.10', 50, 'wbs::5.10'),
      item('5.11', 50, 'task-b'),
    ];
    const pos = wbsGridLayout(items, OPTS);
    expect(pos['wbs::5.1']).toEqual({ x: 0, y: 0 });
    expect(pos['task-a']).toEqual({ x: 200, y: 0 });
    expect(pos['wbs::5.9']).toEqual({ x: 400, y: 0 });
    expect(pos['wbs::5.10']).toEqual({ x: 600, y: 0 });
    expect(pos['task-b']).toEqual({ x: 0, y: 70 });
    expect(wbsGridLayout([...items].reverse(), OPTS)).toEqual(pos);
    expect(wbsGridLayout([items[3], items[0], items[4], items[2], items[1]], OPTS)).toEqual(pos);
  });

  it('parent を指定したタスクは、その WBS の下位カードと同じランに並び、兄弟とは別の行になる', () => {
    const items = [
      item('5.6'),
      item('5.7', 50, 't2', '5.7'),
      item('5.7', 50, 't1', '5.7'),
      item('5.7.1'),
      item('5.8'),
    ];
    const pos = wbsGridLayout(items, OPTS);
    expect(pos['5.6']).toEqual({ x: 0, y: 0 });
    expect(pos['t1']).toEqual({ x: 0, y: 70 });
    expect(pos['t2']).toEqual({ x: 200, y: 70 });
    expect(pos['5.7.1']).toEqual({ x: 400, y: 70 });
    expect(pos['5.8']).toEqual({ x: 0, y: 140 });

    // 同じ WBS のタスクはタスク一覧と同じく名称順（id 順ではない）。
    const named = wbsGridLayout(
      [
        { ...item('5.7', 50, 't1', '5.7'), name: 'Piping' },
        { ...item('5.7', 50, 't2', '5.7'), name: 'Foundation' },
      ],
      OPTS,
    );
    expect(named['t2']).toEqual({ x: 0, y: 0 });
    expect(named['t1']).toEqual({ x: 200, y: 0 });
  });

  it('WBS なし（空キー）は最後の独立した行に id 順で置く', () => {
    const pos = wbsGridLayout([item('', 50, 'z-note'), item('1'), item('', 50, 'a-note'), item('2')], OPTS);
    expect(pos['1']).toEqual({ x: 0, y: 0 });
    expect(pos['2']).toEqual({ x: 200, y: 0 });
    expect(pos['a-note']).toEqual({ x: 0, y: 80 });
    expect(pos['z-note']).toEqual({ x: 200, y: 80 });
  });

  it('行の高さはその行で最大の h になり、列数が 1 未満でも 1 として扱う', () => {
    const pos = wbsGridLayout([item('1.1', 40), item('1.2', 90), item('1.3', 30), item('2', 60)], { ...OPTS, cols: 2 });
    expect(pos['1.3']).toEqual({ x: 0, y: 90 + 20 });
    expect(pos['2']).toEqual({ x: 0, y: 110 + 30 + 20 + 10 });

    const one = wbsGridLayout([item('1'), item('2'), item('3')], { ...OPTS, cols: 0 });
    expect(Object.values(one).map((p) => p.x)).toEqual([0, 0, 0]);
    expect(one['3'].y).toBe(2 * (50 + 20));
  });
});

describe('wbsGridLayoutEx: 第1階層の見出し', () => {
  const HOPTS = { ...OPTS, headerH: 40 };

  it('最初の群の上に見出しの高さを確保し、群の項目はその下から始まる', () => {
    const { pos, headers } = wbsGridLayoutEx([item('1.1'), item('1.2')], { ...HOPTS, headers: new Set(['1']) });
    expect(headers).toEqual([{ key: '1', x: 0, y: 0, w: 350, h: 40 }]);
    expect(pos['1.1']).toEqual({ x: 0, y: 40 });
    expect(pos['1.2']).toEqual({ x: 200, y: 40 });
  });

  it('群の間の見出しは、行間と群の余白を足した位置に置かれ、その群の最初の行より上にある', () => {
    const keys = ['1.1', '1.2', '2.1', '2.2', '2.3'];
    const { pos, headers } = wbsGridLayoutEx(keys.map((k) => item(k)), { ...HOPTS, headers: new Set(['1', '2']) });
    expect(headers.map((h) => [h.key, h.y])).toEqual([
      ['1', 0],
      ['2', 40 + 50 + 20 + 10],
    ]);
    expect(pos['2.1']).toEqual({ x: 0, y: 160 });
    expect(pos['2.3']).toEqual({ x: 400, y: 160 });
    expect(headers[1].w).toBe(550);
  });

  it('headers にない群には見出しも余白も付かない', () => {
    const keys = ['1.1', '2.1'];
    const only2 = wbsGridLayoutEx(keys.map((k) => item(k)), { ...HOPTS, headers: new Set(['2']) });
    expect(only2.headers.map((h) => h.key)).toEqual(['2']);
    expect(only2.pos['1.1']).toEqual({ x: 0, y: 0 });
    expect(only2.headers[0].y).toBe(80);
    expect(only2.pos['2.1']).toEqual({ x: 0, y: 120 });

    const only1 = wbsGridLayoutEx(keys.map((k) => item(k)), { ...HOPTS, headers: new Set(['1']) });
    expect(only1.pos['1.1']).toEqual({ x: 0, y: 40 });
    expect(only1.pos['2.1']).toEqual({ x: 0, y: 120 });
  });

  it('見出しの幅は群の最も右に伸びた行の端で、折り返しの行は見出しの下に続く', () => {
    const keys = ['1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '2.1'];
    const { pos, headers } = wbsGridLayoutEx(keys.map((k) => item(k)), { ...HOPTS, headers: new Set(['1', '2']) });
    expect(headers.map((h) => [h.key, h.w, h.h])).toEqual([
      ['1', 3 * 200 + 150, 40],
      ['2', 150, 40],
    ]);
    expect(pos['1.4']).toEqual({ x: 600, y: 40 });
    expect(pos['1.5']).toEqual({ x: 0, y: 110 });
    expect(headers[1].y).toBe(190);
    expect(pos['2.1']).toEqual({ x: 0, y: 230 });
  });

  it('見出しのある群の行を、見出しのない次の群が共有しない。WBS なしの項目には見出しが付かない', () => {
    const top = wbsGridLayoutEx([item('1'), item('2'), item('3')], { ...HOPTS, headers: new Set(['1', '2']) });
    expect(top.pos['2']).toEqual({ x: 0, y: 160 });
    expect(top.pos['3']).toEqual({ x: 0, y: 240 });

    const { pos, headers } = wbsGridLayoutEx([item('1.1'), item('', 50, 'note')], { ...HOPTS, headers: new Set(['1', '']) });
    expect(headers.map((h) => h.key)).toEqual(['1']);
    expect(pos['note']).toEqual({ x: 0, y: 120 });
  });

  it('headerH が 0・未指定、または headers が空なら wbsGridLayout と同じ座標で見出しは出ない', () => {
    const items = ['1.1', '1.2', '2.1', '5.1', '5.2'].map((k) => item(k));
    const base = wbsGridLayout(items, OPTS);
    expect(base['2.1']).toEqual({ x: 0, y: 80 });
    const tops = new Set(['1', '2', '5']);
    for (const opts of [OPTS, { ...OPTS, headerH: 0, headers: tops }, { ...HOPTS, headers: new Set<string>() }, HOPTS]) {
      const r = wbsGridLayoutEx(items, opts);
      expect(r.pos).toEqual(base);
      expect(r.headers).toEqual([]);
      expect(wbsGridLayout(items, opts)).toEqual(base);
    }
  });

  it('groupDepth=2 なら先頭 2 セグメントで群を分け、見出しは「1.1」「1.2」で付く（既定は第1階層）', () => {
    const keys = ['1.1.1', '1.1.2', '1.2.1', '1.2.2', '1.2.3'];
    const items = keys.map((k) => item(k));
    const { pos, headers } = wbsGridLayoutEx(items, { ...HOPTS, headers: new Set(['1.1', '1.2']), groupDepth: 2 });
    expect(headers.map((h) => [h.key, h.y, h.w])).toEqual([
      ['1.1', 0, 350],
      ['1.2', 40 + 50 + 20 + 10, 550],
    ]);
    expect(pos['1.1.1']).toEqual({ x: 0, y: 40 });
    expect(pos['1.2.1']).toEqual({ x: 0, y: 160 });
    expect(pos['1.2.3']).toEqual({ x: 400, y: 160 });

    // groupDepth 未指定なら従来どおり第1階層（'1'）で 1 群になる
    const def = wbsGridLayoutEx(items, { ...HOPTS, headers: new Set(['1', '1.1']) });
    expect(def.headers.map((h) => h.key)).toEqual(['1']);

    // キーが groupDepth より短い項目は、そのキー全体を群として扱う
    const short = wbsGridLayoutEx([item('1.1'), item('1.2.1')], { ...HOPTS, headers: new Set(['1.1', '1.2']), groupDepth: 2 });
    expect(short.headers.map((h) => h.key)).toEqual(['1.1', '1.2']);
  });
});
