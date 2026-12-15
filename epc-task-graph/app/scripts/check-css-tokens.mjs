// CSS デザイントークン検査（docs/design-principles.md「トークンの定義元は base.css の :root 1か所のみ」）。
// src/ 配下の全 .css を走査し、次の違反を `パス:行: [規則] 説明` で出力する（違反があれば終了コード 1）。
//   COLOR  : 16進色・rgb()/rgba()/hsl()/hsla() 等は src/styles/base.css の :root（:root[data-theme=…] を含む）内でのみ使える
//   RADIUS : border-radius は var(...) / 0 / 50% / 999px / 1〜3px のみ
//   Z      : z-index が 10 以上なら var(--z-*) を使う（-1〜9 は局所的な積み順として生値可）
//   FONT   : font-size / font に px を書かない（var(--fs-*) を使う）
// 逃げ道: 宣言と同じ行に `/* token-ok: 理由 */` を書くと、その宣言は検査しない（理由は必須。原則使わない）。
// 依存なし・Node 22 / ESM。使い方: node scripts/check-css-tokens.mjs [検査するディレクトリ]
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const appRoot = fileURLToPath(new URL('../', import.meta.url));
const srcDir = resolve(process.argv[2] ?? join(appRoot, 'src'));
const baseCss = join(srcDir, 'styles', 'base.css');

const HEX_COLOR = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})(?![\w-])/gi;
const COLOR_FUNCTION = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;
const RADIUS_PROPERTY = /^border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius$/;
const RADIUS_KEYWORDS = new Set(['0', '50%', '999px', 'inherit', 'initial', 'unset', 'revert']);
const PX_NUMBER = /(?<![\w.-])(?:\d+\.?\d*|\.\d+)px(?![\w-])/i;
const ESCAPE_COMMENT = /\/\*\s*token-ok\s*:(.*?)\*\//;

function collectCssFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectCssFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.css')) files.push(full);
  }
  return files.sort();
}

// コメントと文字列の中身を空白に置き換える（長さと改行は保つので行番号は変わらない）。
function maskCommentsAndStrings(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    let stop = -1;
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      stop = end === -1 ? text.length : end + 2;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      stop = Math.min(j + 1, text.length);
    }
    if (stop === -1) {
      out += c;
      i += 1;
    } else {
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    }
  }
  return out;
}

// url(...) の中身（#id 参照や data URI）を色として誤検知しないよう空白にする。
function maskUrls(text) {
  return text.replace(/url\([^)]*\)/gi, (m) => m.replace(/[^\n]/g, ' '));
}

// 括弧の外の空白と "/" で値を分ける（border-radius の各成分を取り出す用）。
function splitComponents(value) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of value) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === '/' || /\s/.test(ch))) {
      if (current) parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function isAllowedRadius(component) {
  const c = component.toLowerCase();
  if (c.includes('var(') || RADIUS_KEYWORDS.has(c)) return true;
  const px = /^(\d*\.?\d+)px$/.exec(c);
  if (!px) return false;
  const n = Number(px[1]);
  return n === 0 || (n >= 1 && n <= 3);
}

// 宣言（プロパティ: 値）を { prop, value, valueStart, start, end, inRoot } の配列にする。セレクタは対象外。
function collectDeclarations(masked, isBase) {
  const declarations = [];
  const blocks = [];
  let depth = 0;
  let segmentStart = 0;
  const push = (end) => {
    if (blocks.length === 0) return;
    const raw = masked.slice(segmentStart, end);
    const colon = raw.indexOf(':');
    if (colon === -1) return;
    const prop = raw.slice(0, colon).trim();
    if (!prop) return;
    declarations.push({
      prop: prop.startsWith('--') ? prop : prop.toLowerCase(),
      value: raw.slice(colon + 1),
      valueStart: segmentStart + colon + 1,
      start: segmentStart + (raw.length - raw.trimStart().length),
      end,
      inRoot: isBase && blocks.some((b) => b.startsWith(':root')),
    });
  };
  for (let i = 0; i < masked.length; i += 1) {
    const c = masked[i];
    if (c === '(') depth += 1;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth > 0) continue;
    else if (c === '{') {
      blocks.push(masked.slice(segmentStart, i).replace(/\s+/g, ' ').trim());
      segmentStart = i + 1;
    } else if (c === ';' || c === '}') {
      push(i);
      if (c === '}') blocks.pop();
      segmentStart = i + 1;
    }
  }
  return declarations;
}

const files = collectCssFiles(srcDir);
const violations = [];
let escapeCount = 0;

for (const file of files) {
  const label = relative(appRoot, file).split(sep).join('/');
  const text = readFileSync(file, 'utf8');
  const lineStarts = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') lineStarts.push(i + 1);
  const lineAt = (index) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  const escapedLines = new Set();
  text.split('\n').forEach((line, i) => {
    const m = ESCAPE_COMMENT.exec(line);
    if (!m) return;
    if (m[1].trim() === '') violations.push(`${label}:${i + 1}: [ESCAPE] token-ok には理由が必要です（/* token-ok: 理由 */）`);
    else escapedLines.add(i + 1);
  });

  const masked = maskUrls(maskCommentsAndStrings(text));
  for (const decl of collectDeclarations(masked, resolve(file) === baseCss)) {
    const found = [];
    const report = (rule, message, offset = 0) =>
      found.push(`${label}:${lineAt(decl.valueStart + offset)}: [${rule}] ${message}`);
    const value = decl.value.replace(/!\s*important\s*$/i, '').trim();

    if (!decl.inRoot) {
      for (const re of [HEX_COLOR, COLOR_FUNCTION]) {
        for (const m of decl.value.matchAll(re)) {
          const literal = m[0].endsWith('(') ? `${m[0]}…)` : m[0];
          report(
            'COLOR',
            `生の色 ${literal} は base.css の :root 以外では使えません（${decl.prop}）。トークン var(--…) か color-mix(in srgb, var(--…) N%, transparent) を使い、足りなければ :root に追加してください`,
            m.index,
          );
        }
      }
    }

    if (RADIUS_PROPERTY.test(decl.prop)) {
      for (const component of splitComponents(value)) {
        if (!isAllowedRadius(component)) {
          report('RADIUS', `${decl.prop} の ${component} は使えません。var(--radius*) か 0 / 50% / 999px / 1〜3px にしてください`);
        }
      }
    }

    if (decl.prop === 'z-index' && /^-?\d+$/.test(value) && Number(value) >= 10) {
      report('Z', `z-index: ${value} は 10 以上です。var(--z-*) を使ってください（-1〜9 は生値可）`);
    }

    if (decl.prop === 'font-size' || decl.prop === 'font') {
      const px = PX_NUMBER.exec(value);
      if (px) report('FONT', `${decl.prop} に px 指定 ${px[0]} は使えません。var(--fs-*) を使ってください`);
    }

    if (found.length === 0) continue;
    const firstLine = lineAt(decl.start);
    const lastLine = lineAt(Math.max(decl.start, decl.end - 1));
    let escaped = false;
    for (let line = firstLine; line <= lastLine; line += 1) if (escapedLines.has(line)) escaped = true;
    if (escaped) escapeCount += 1;
    else violations.push(...found);
  }
}

for (const violation of violations) process.stdout.write(`${violation}\n`);
const escapeNote = escapeCount > 0 ? `（token-ok で除外した宣言 ${escapeCount} 件）` : '';
if (violations.length > 0) {
  process.stdout.write(`\nCSS トークン検査: ${violations.length} 件の違反${escapeNote}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`CSS トークン検査: OK（${files.length} ファイル）${escapeNote}\n`);
}
