// 集約カード（WBS 群）の表示寸法の推定。DOM 非依存の純関数＝自動配置・俯瞰グリッド・フィット範囲で共用する。
// 名称（.agg-name）と上位名称（.agg-parent）の行数でカードの高さが変わるため、実測せずに文字幅から見積もる。
import { wbsNameOf, wbsParentPath } from '../domain';

export const AGG_CARD_W = 172;

// 本文領域の幅（カード 172px − .agg-body の左右 padding 10px×2 − 枠 1px×2）。
const AGG_TEXT_W = 150;
const AGG_NAME_FONT = 13; // var(--fs-md)
const AGG_PARENT_FONT = 11; // var(--fs-xs)

// 全角・CJK とみなす文字（半角カナ・半角ハングルを除く U+2E80 以上）。
function isWide(cp: number): boolean {
  return cp >= 0x2e80 && !(cp >= 0xff61 && cp <= 0xffdc);
}

// テキストが占める行数（最大 maxLines 行で切り詰め）。幅は全角 1.0em・その他 0.6em で見積もる。
// 実データで行数を少なく見積もらない保守的な値（多めに見積もっても余白が少し増えるだけ）。
export function estimateTextLines(text: string, fontPx: number, availPx = AGG_TEXT_W, maxLines = 2): number {
  if (text.trim() === '') return 0;
  let width = 0;
  for (const ch of text) width += (isWide(ch.codePointAt(0) ?? 0) ? 1 : 0.6) * fontPx;
  return Math.min(maxLines, Math.max(1, Math.ceil(width / availPx)));
}

// 集約カードの高さ。以下の定数は nodes.css の .agg-card / .agg-parent / .agg-name の実測に合わせている
// （名称なしのカード全体＝78px、行の高さ＝フォント×1.35、parent の下余白 2px、name の下余白 7px）。CSS を変えたらここも合わせること。
export function aggCardHeight(prefix: string, names?: Record<string, string>): number {
  const name = wbsNameOf(prefix, names);
  const parentPath = wbsParentPath(prefix, names);
  const pl = estimateTextLines(parentPath ? `${parentPath} ›` : '', AGG_PARENT_FONT);
  const nl = estimateTextLines(name, AGG_NAME_FONT);
  const h = 78 + (pl ? pl * 14.85 + 2 : 0) + (nl ? nl * 17.55 + 7 : 0);
  return Math.ceil(h);
}
