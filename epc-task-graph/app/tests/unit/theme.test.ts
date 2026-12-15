import { describe, it, expect } from 'vitest';
import {
  applyThemeToDocument,
  parseThemePref,
  resolveTheme,
  systemPrefersDark,
  type ThemePref,
} from '../../src/theme';

describe('parseThemePref: 保存値の読み取り', () => {
  it('light / dark / system はそのまま返す', () => {
    expect(parseThemePref('light')).toBe('light');
    expect(parseThemePref('dark')).toBe('dark');
    expect(parseThemePref('system')).toBe('system');
  });

  it('無い・空・壊れた値はライト（従来の見た目）にする', () => {
    expect(parseThemePref(null)).toBe('light');
    expect(parseThemePref(undefined)).toBe('light');
    expect(parseThemePref('')).toBe('light');
    expect(parseThemePref('garbage')).toBe('light');
    expect(parseThemePref('DARK')).toBe('light');
  });
});

describe('resolveTheme: 実際に使う配色', () => {
  it('ライト／ダークは OS の設定にかかわらず固定', () => {
    for (const systemDark of [true, false]) {
      expect(resolveTheme('light', systemDark)).toBe('light');
      expect(resolveTheme('dark', systemDark)).toBe('dark');
    }
  });

  it('自動は OS の設定に従う', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('保存値を読み取った結果をそのまま解決できる', () => {
    const pref: ThemePref = parseThemePref('system');
    expect(resolveTheme(pref, true)).toBe('dark');
  });
});

describe('ブラウザ外（node）での安全性', () => {
  it('systemPrefersDark は window が無ければ false', () => {
    expect(systemPrefersDark()).toBe(false);
  });

  it('applyThemeToDocument は document が無くても例外を出さない', () => {
    expect(() => applyThemeToDocument('dark')).not.toThrow();
    expect(() => applyThemeToDocument('light')).not.toThrow();
  });
});
