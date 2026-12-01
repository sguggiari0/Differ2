#!/usr/bin/env bash
# Runs tools/gitcheck.sh over the history of a git repository: every text file
# that a commit modified gives one pair (the version before, the version after).
#   tools/gitcorpus.sh <repo> [max-pairs]        default 300 pairs
# Pairs on which an algorithm disagrees with git are kept in build/corpus-fail.
# Needs the same dev window as gitcheck.sh.
cd "$(dirname "$0")/.."
repo="$1"; max="${2:-300}"
[ -d "$repo" ] || { echo "usage: tools/gitcorpus.sh <repo> [max-pairs]"; exit 2; }
work=build/corpus-work; fail=build/corpus-fail
rm -rf "$work"; mkdir -p "$work" "$fail"
tag=$(basename "$(dirname "$(cd "$repo" && git rev-parse --absolute-git-dir)")")

# one line per pair: <old blob> <new blob> <path>
git -C "$repo" log --no-merges --diff-filter=M --raw --no-abbrev --format= -n 2000 |
  perl -ne 'print "$1 $2 $3\n" if /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) M\t(.+)$/' | head -n "$max" > "$work/list.txt"

total=0; bad=0; same=0; n=0; args=()
flush() {
  [ ${#args[@]} -eq 0 ] && return
  out=$(bash tools/gitcheck.sh "${args[@]}")
  same=$((same + $(grep -c '^same' <<< "$out")))
  while read -r line; do
    [ -z "$line" ] && continue
    bad=$((bad + 1))
    p=$(sed -E 's/^DIFFER (p[0-9]+)_.*/\1/' <<< "$line"); idx=${p#p}
    src="${args[$(( (idx - 1) * 2 ))]}"
    id=$(basename "$src" _a.txt)
    cp "$work/${id}_a.txt" "$work/${id}_b.txt" "$fail/" 2>/dev/null
    echo "$line   <- $id ($(sed -n "${id##*-}p" "$work/list.txt" | cut -d' ' -f3))"
  done <<< "$(grep '^DIFFER' <<< "$out")"
  grep -q '^same\|^DIFFER' <<< "$out" || echo "$out"
  args=()
}
while read -r old new path; do
  n=$((n + 1)); id="$tag-$n"
  git -C "$repo" cat-file blob "$old" > "$work/${id}_a.txt" 2>/dev/null || continue
  git -C "$repo" cat-file blob "$new" > "$work/${id}_b.txt" 2>/dev/null || continue
  # text only, and not empty
  if [ ! -s "$work/${id}_a.txt" ] || [ ! -s "$work/${id}_b.txt" ] || grep -qP '\x00' "$work/${id}_a.txt" "$work/${id}_b.txt"; then continue; fi
  total=$((total + 1))
  args+=("$work/${id}_a.txt" "$work/${id}_b.txt")
  [ ${#args[@]} -ge 80 ] && flush
done < "$work/list.txt"
flush
echo "$repo: $total pairs, $same comparisons identical to git, $bad different"
[ "$bad" -eq 0 ]
