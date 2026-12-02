#!/usr/bin/env bash
# Checks two more things against git, on the history of a git repository:
#   tools/extcheck.sh <repo> [max-pairs] [max-merges]      defaults 120 and 60
#
# 1. Patch export. Every modified file of a commit gives a pair. The patch Differ
#    exports (for several algorithms and ignore options) is applied to the old
#    version with "git apply"; the result must be the new version, byte for byte.
#    The pairs are varied in turn: as they are, without a final newline on one or
#    both sides, with CRLF line ends on both sides, and CRLF on one side only.
# 2. Three-way merge. Every file that both parents of a merge commit changed
#    gives a triple. Where "git merge-file" and Differ both merge it without a
#    conflict, the two results must be the same text; a merge that only Differ
#    finds clean must be one where both sides made the same change.
#
# Needs git and a dev window, as tools/gitcheck.sh does. The work files stay in
# build/extcheck.
cd "$(dirname "$0")/.."
repo="$1"; maxp="${2:-120}"; maxm="${3:-60}"
[ -d "$repo" ] || { echo "usage: tools/extcheck.sh <repo> [max-pairs] [max-merges]"; exit 2; }
dir=build/extcheck
rm -rf "$dir"; mkdir -p "$dir"
G="git -c core.autocrlf=false"
text_ok() { [ -s "$1" ] && ! grep -qP '\x00' "$1"; }

# ---- pairs
pairs=""; n=0
while read -r old new path; do
  n=$((n + 1)); id="p$n"
  git -C "$repo" cat-file blob "$old" > "$dir/${id}_a.txt" 2>/dev/null && git -C "$repo" cat-file blob "$new" > "$dir/${id}_b.txt" 2>/dev/null &&
    text_ok "$dir/${id}_a.txt" && text_ok "$dir/${id}_b.txt" || { rm -f "$dir/${id}"_[ab].txt; continue; }
  case $((n % 6)) in
    1) perl -0pi -e 's/\r?\n\z//' "$dir/${id}_a.txt" ;;
    2) perl -0pi -e 's/\r?\n\z//' "$dir/${id}_b.txt" ;;
    3) perl -0pi -e 's/\r?\n\z//' "$dir/${id}_a.txt" "$dir/${id}_b.txt" ;;
    4) perl -pi -e 'BEGIN { binmode STDOUT } s/\r?\n\z/\r\n/' "$dir/${id}_a.txt" "$dir/${id}_b.txt" ;;
    5) perl -pi -e 'BEGIN { binmode STDOUT } s/\r?\n\z/\r\n/' "$dir/${id}_a.txt" ;;
  esac
  pairs="$pairs '$id',"
done < <(git -C "$repo" log --no-merges --diff-filter=M --raw --no-abbrev --format= -n 2000 |
  perl -ne 'print "$1 $2 $3\n" if /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) M\t(.+)$/' | head -n "$maxp")

# ---- triples
triples=""; t=0
while read -r m p1 p2; do
  [ $t -ge "$maxm" ] && break
  base=$(git -C "$repo" merge-base "$p1" "$p2" 2>/dev/null) || continue
  while read -r path; do
    [ -z "$path" ] && continue
    [ $t -ge "$maxm" ] && break
    t=$((t + 1)); id="m$t"; okk=1
    for side in base:$base local:$p1 remote:$p2; do
      git -C "$repo" cat-file blob "${side#*:}:$path" 2>/dev/null | perl -pe 's/\r?\n?\z/\n/' > "$dir/${id}_${side%%:*}.txt"
      text_ok "$dir/${id}_${side%%:*}.txt" || okk=0
    done
    [ $okk = 1 ] && triples="$triples '$id'," || rm -f "$dir/${id}"_*.txt
  done < <(comm -12 <(git -C "$repo" diff --name-only --diff-filter=M "$base" "$p1" 2>/dev/null | sort) <(git -C "$repo" diff --name-only --diff-filter=M "$base" "$p2" 2>/dev/null | sort))
done < <(git -C "$repo" log --merges --format='%H %P' -n 400 | awk 'NF == 3')

# ---- our side
cp tools/extcheck.js ui/_extcheck.js
trap 'rm -f ui/_extcheck.js' EXIT
root="$(pwd -W 2>/dev/null || pwd)"
tools/ev.sh "window.__xcDone = null; window.__xcDir = '$root/$dir'; window.__xcPairs = [$pairs]; window.__xcTriples = [$triples]; var s = document.createElement('script'); s.src = '/_extcheck.js?' + Date.now(); document.head.append(s); 1" > /dev/null || { echo "no dev window"; exit 1; }
done_=""
for i in $(seq 1 3000); do
  sleep 0.5
  done_=$(tools/ev.sh "window.__xcDone || ''")
  case "$done_" in '"ok"'|'"error'*) break ;; esac   # while a long comparison runs the window does not answer
done
[ "$done_" = '"ok"' ] || { echo "the engine run did not finish: $done_"; exit 1; }

# ---- patches: apply with git
tmp=$(mktemp -d); fail=0; okp=0; badp=0
for d in "$dir"/p*.diff; do
  [ -e "$d" ] || continue
  id=$(basename "$d"); id=${id%%.*}
  cp "$dir/${id}_a.txt" "$tmp/f.txt"
  if [ -s "$d" ]; then
    err=$( (cd "$tmp" && $G apply --whitespace=nowarn "$root/$d") 2>&1 ) || { badp=$((badp + 1)); echo "PATCH  $(basename "$d") (variant $(( ${id#p} % 6 ))): git apply: $(head -1 <<< "$err")"; continue; }
  fi
  if cmp -s "$tmp/f.txt" "$dir/${id}_b.txt"; then okp=$((okp + 1)); else badp=$((badp + 1)); echo "PATCH  $(basename "$d") (variant $(( ${id#p} % 6 ))): applies, but the result is not the new file"; fi
done
rm -rf "$tmp"

# ---- merges: compare with git merge-file
both=0; same=0; diffm=0; onlygit=0; onlyours=0; neither=0; sameboth=0
for b in "$dir"/m*_base.txt; do
  [ -e "$b" ] || continue
  id=$(basename "$b" _base.txt)
  $G merge-file -p "$dir/${id}_local.txt" "$dir/${id}_base.txt" "$dir/${id}_remote.txt" > "$dir/$id.git.txt" 2>/dev/null; gc=$?
  oc=$(tr -d '\r\n' < "$dir/$id.conflicts.txt")
  if [ $gc -eq 0 ] && [ "$oc" = 0 ]; then
    both=$((both + 1))
    if cmp -s "$dir/$id.git.txt" "$dir/$id.merged.txt"; then same=$((same + 1)); else diffm=$((diffm + 1)); echo "MERGE  $id: both merge cleanly, results differ"; fi
  elif [ $gc -eq 0 ]; then onlygit=$((onlygit + 1)); echo "MERGE  $id: git merges cleanly, Differ reports $oc conflict(s)"
  elif [ "$oc" = 0 ]; then
    # git can report a conflict whose two halves are the same text (both sides made
    # the same change). Taking that text must then give our result.
    perl -e 'local $/; $_ = <STDIN>; s/^<<<<<<< [^\n]*\n(.*?)^=======\n\1^>>>>>>> [^\n]*\n/$1/msg; print' < "$dir/$id.git.txt" > "$dir/$id.git-resolved.txt"
    if cmp -s "$dir/$id.git-resolved.txt" "$dir/$id.merged.txt"; then sameboth=$((sameboth + 1)); else onlyours=$((onlyours + 1)); echo "MERGE  $id: Differ merges cleanly, git reports $gc conflict(s)"; fi
  else neither=$((neither + 1)); fi
done
echo "patches: $okp applied and gave the new file, $badp failed"
echo "merges:  $both clean in both ($same identical, $diffm different); clean only in git $onlygit, only in Differ $onlyours; conflicts in both $neither"
echo "         $sameboth more where git's only conflicts were the same change made on both sides, and Differ's result is that change"
[ $badp -eq 0 ] && [ $diffm -eq 0 ] && [ $onlyours -eq 0 ]
