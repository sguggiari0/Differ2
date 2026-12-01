#!/usr/bin/env bash
# Runs tools/gitcheck.sh on generated file pairs (see tools/gitfuzz.pl).
#   tools/gitfuzz.sh [pairs] [seed]        defaults 200 and 1
# Pairs on which an algorithm disagrees with git are kept in build/fuzz-fail.
# Needs the same dev window as gitcheck.sh.
cd "$(dirname "$0")/.."
count="${1:-200}"; seed="${2:-1}"
work=build/fuzz; fail=build/fuzz-fail
rm -rf "$work"; mkdir -p "$work" "$fail"
perl tools/gitfuzz.pl "$work" "$count" "$seed" || exit 1
same=0; bad=0
for start in $(seq 1 40 "$count"); do
  args=()
  for i in $(seq "$start" $((start + 39))); do [ "$i" -le "$count" ] && args+=("$work/f${i}_a.txt" "$work/f${i}_b.txt"); done
  out=$(bash tools/gitcheck.sh "${args[@]}")
  same=$((same + $(grep -c '^same' <<< "$out")))
  grep -q '^same\|^DIFFER' <<< "$out" || echo "$out"
  while read -r line; do
    [ -z "$line" ] && continue
    bad=$((bad + 1))
    p=$(sed -E 's/^DIFFER p([0-9]+)_.*/\1/' <<< "$line"); i=$((start + p - 1))
    cp "$work/f${i}_a.txt" "$fail/s${seed}_f${i}_a.txt"; cp "$work/f${i}_b.txt" "$fail/s${seed}_f${i}_b.txt"
    echo "$line   <- seed $seed, pair $i"
  done <<< "$(grep '^DIFFER' <<< "$out")"
done
echo "fuzz, seed $seed: $count pairs, $same comparisons identical to git, $bad different"
[ "$bad" -eq 0 ]
