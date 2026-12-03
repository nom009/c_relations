#!/bin/sh
# ============================================================================
# 漏えい防止ガード: 公開リポジトリへ工程データ・業務資料・機密語が入るのを止める（docs/data-protection.md）。
#
#   sh scripts/leak-guard.sh staged      ステージした内容（pre-commit フック）
#   sh scripts/leak-guard.sh msg FILE    コミットメッセージ（commit-msg フック）
#   sh scripts/leak-guard.sh pre-push    送信するコミットと参照名（pre-push フック。標準入力は git が渡す）
#   sh scripts/leak-guard.sh history     HEAD までの全履歴（CI・手動の点検）
#
# 機密語リスト: .git/info/leak-denylist（コミットされない）と環境変数 LEAK_DENYLIST（CI では secret）。
# 1 行 1 語・大文字小文字は区別しない・# で始まる行はコメント。
# 検出時は場所だけを表示し、一致した語や行の内容は表示しない（CI ログからの二次漏えいを防ぐ）。
# ============================================================================
set -u
export LC_ALL=C

MAX_BYTES=${LEAK_MAX_BYTES:-1048576}
# 業務データになりうる種類（工程・XML・表計算・文書・メール・アーカイブ・図面）と、置き場所 private/
BLOCKED_PATH_RE='[.](mpp|mpt|mpx|mpd|xer|pmxml|p6xml|xml|xlsx|xlsm|xlsb|xls|csv|tsv|docx|doc|pptx|ppt|pdf|accdb|mdb|msg|eml|zip|7z|rar|dwg|dxf)$|[.]epcgraph[.]json$|(^|/)private/'
# バイナリは画像・フォントだけを許し、中身の先頭（マジックナンバー）でも種類を確かめる（拡張子の偽装対策）
BINARY_OK_RE='[.](png|jpe?g|gif|webp|woff2?)$'
M_PNG=$(printf '\211PNG')
M_JPG=$(printf '\377\330\377')

tmp=$(mktemp -d) || exit 2
trap 'rm -rf "$tmp"' EXIT
trap 'exit 2' INT TERM
report="$tmp/report"
: > "$report"

deny="$tmp/deny"
local_list=$(git rev-parse --git-path info/leak-denylist)
{
  if [ -f "$local_list" ]; then cat "$local_list"; echo; fi
  printf '%s\n' "${LEAK_DENYLIST:-}"
} | tr -d '\r' | awk '{ sub(/^\357\273\277/, ""); sub(/^[ \t]+/, ""); sub(/[ \t]+$/, "") }
  $0 != "" && substr($0, 1, 1) != "#"' > "$deny"

# 機密語の判定（hit）と伏せ字化（mask）。空の語は読み込まない（空文字はすべてに一致してしまうため）。
AWK_LIB='
BEGIN { while ((getline l < denyfile) > 0) if (l != "") d[++n] = tolower(l) }
function hit(s,    ls, i) { ls = tolower(s); for (i = 1; i <= n; i++) if (index(ls, d[i])) return 1; return 0 }
function mask(s,    ls, i, k) {
  ls = tolower(s)
  for (i = 1; i <= n; i++) {
    if (index(d[i], "*")) continue
    while ((k = index(ls, d[i])) > 0) { s = substr(s, 1, k - 1) "***" substr(s, k + length(d[i])); ls = tolower(s) }
  }
  return s
}
'

# 引数: awk の本体（AWK_LIB の後ろに付ける）と入力ファイル（省略時は標準入力）
awk_deny() {
  prog=$1
  shift
  awk -v denyfile="$deny" "$AWK_LIB$prog" "$@"
}

# 標準入力: パス。業務データになりうる種類・置き場所。
check_paths() {
  awk -v re="$BLOCKED_PATH_RE" 'tolower($0) ~ re { print "持ち込み禁止の種類・置き場所のファイル: " $0 }'
}

# 標準入力: パス。名前に機密語を含むもの。
check_names() {
  awk_deny 'hit($0) { print "ファイル名に機密語: " $0 }'
}

# 標準入力: サイズ<TAB>パス
check_sizes() {
  awk -F '\t' -v max="$MAX_BYTES" '$1 + 0 > max + 0 { print "大きすぎるファイル（" $1 " bytes／上限 " max "）: " $2 }'
}

# 標準入力: リビジョン<TAB>パス（ステージは @INDEX）。git が差分を出せないバイナリの種類を確かめる。
check_binary() {
  tab=$(printf '\t')
  while IFS="$tab" read -r rev path; do
    [ -n "$path" ] || continue
    if [ "$rev" = @INDEX ]; then obj=":$path"; else obj="$rev:$path"; fi
    ok=0
    if printf '%s\n' "$path" | tr 'A-Z' 'a-z' | grep -Eq "$BINARY_OK_RE"; then
      first=$(git cat-file blob "$obj" 2>/dev/null | head -c 12 | tr '\000' '.')
      case $first in
        "$M_PNG"* | "$M_JPG"* | GIF8* | RIFF????WEBP* | wOFF* | wOF2*) ok=1 ;;
      esac
    fi
    [ "$ok" = 1 ] || printf '%s\n' "画像・フォント以外のバイナリ（業務ファイルの可能性）: $path"
  done
}

# 引数: --cached またはコミット。テキストファイルの中身の機密語（場所と行番号のみ表示）。
content_grep() {
  [ -s "$deny" ] || return 0
  git -c core.quotePath=false grep -I -n -i -F -f "$deny" "$1" -- . ':(exclude)*package-lock.json' |
    if [ "$1" = --cached ]; then
      awk -F: '{ print "機密語を含む行: " $1 ":" $2 }'
    else
      awk -F: '{ print "機密語を含む行: " substr($1, 1, 8) " " $2 ":" $3 }'
    fi
}

# 引数: git rev-list に渡す範囲。新しく入るファイル（名前・種類・サイズ・バイナリ）・中身・メッセージを検査する。
scan_commits() {
  git rev-list "$@" > "$tmp/commits" || exit 2
  [ -s "$tmp/commits" ] || return 0
  if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
    echo "履歴が浅いクローンのため全履歴を検査できません（actions/checkout の fetch-depth: 0 が必要）" >> "$report"
  fi
  git -c core.quotePath=false log --no-renames --diff-merges=first-parent --diff-filter=ACMR \
    --format= --name-only "$@" | sort -u > "$tmp/paths"
  check_paths < "$tmp/paths" >> "$report"
  check_names < "$tmp/paths" >> "$report"
  git rev-list --objects "$@" |
    git -c core.quotePath=false cat-file --batch-check='%(objecttype) %(objectsize) %(rest)' |
    awk '$1 == "blob" { s = $2; sub(/^[^ ]+ [^ ]+ ?/, ""); print s "\t" $0 }' | check_sizes >> "$report"
  git -c core.quotePath=false log --no-renames --diff-merges=first-parent --diff-filter=ACMR \
    --numstat --format='@@C %H' "$@" |
    awk -F '\t' '/^@@C / { c = substr($0, 5); next } $1 == "-" && $2 == "-" { print c "\t" $3 }' |
    check_binary >> "$report"
  while read -r c; do content_grep "$c"; done < "$tmp/commits" >> "$report"
  git log --format='@@C %h%n%B' "$@" |
    awk_deny '/^@@C / { c = $2; next } hit($0) { print "コミットメッセージに機密語: " c }' | sort -u >> "$report"
}

mode=${1:-}
case $mode in
  staged)
    staged() { git -c core.quotePath=false diff --cached --no-renames --diff-filter=ACMR "$@"; }
    staged --name-only > "$tmp/paths"
    check_paths < "$tmp/paths" >> "$report"
    check_names < "$tmp/paths" >> "$report"
    staged --raw --no-abbrev | awk -F '\t' '{ split($1, a, " "); if (a[2] != "160000") print a[4] "\t" $2 }' > "$tmp/staged"
    cut -f1 "$tmp/staged" | git cat-file --batch-check='%(objectsize)' > "$tmp/sizes"
    awk -F '\t' 'NR == FNR { s[FNR] = $0; next } { print s[FNR] "\t" $2 }' "$tmp/sizes" "$tmp/staged" | check_sizes >> "$report"
    staged --numstat | awk -F '\t' '$1 == "-" && $2 == "-" { print "@INDEX\t" $3 }' | check_binary >> "$report"
    content_grep --cached >> "$report"
    ;;
  msg)
    [ -n "${2:-}" ] || { echo "usage: leak-guard.sh msg FILE" >&2; exit 2; }
    awk_deny '/^# -+ >8 -+$/ { exit } /^#/ { next } hit($0) { print "コミットメッセージに機密語（" NR " 行目）" }' "$2" >> "$report"
    ;;
  pre-push)
    : > "$tmp/revs"
    while read -r lref lsha rref _rsha; do
      printf '%s\n%s\n' "$lref" "$rref" | awk_deny 'hit($0) { print "ブランチ・タグ名に機密語: " $0 }' >> "$report"
      case $lsha in *[!0]*) printf '%s\n' "$lsha" >> "$tmp/revs" ;; esac
    done
    if [ -s "$tmp/revs" ]; then
      # shellcheck disable=SC2046
      scan_commits $(cat "$tmp/revs") --not --remotes
    fi
    ;;
  history)
    scan_commits HEAD
    ;;
  *)
    echo "usage: leak-guard.sh staged | msg FILE | pre-push | history" >&2
    exit 2
    ;;
esac

if [ ! -s "$deny" ]; then
  if [ "${LEAK_REQUIRE_DENYLIST:-}" = 1 ]; then
    echo "機密語リストが空です（CI は secrets.LEAK_DENYLIST を設定）" >> "$report"
  else
    echo "leak-guard: 注意: 機密語リスト（.git/info/leak-denylist）が未設定のため、機密語の検査を省略しました" >&2
  fi
fi

if [ -s "$report" ]; then
  awk_deny '!seen[$0]++ { print "leak-guard: " mask($0) }' "$report" >&2
  echo "leak-guard: 公開リポジトリに入れてはいけない可能性があるものを検出したため中止しました（docs/data-protection.md）" >&2
  exit 1
fi
exit 0
