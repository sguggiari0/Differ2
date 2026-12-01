#!/usr/bin/env bash
# Compares the line-level algorithms with git, hunk by hunk.
#   tools/gitcheck.sh <fileA> <fileB> [<fileA2> <fileB2> ...]
# For every pair and each of patience, histogram, myers and minimal it runs
# "git diff --no-index --diff-algorithm=..." and our engine, and reports
# whether the two lists of hunks are identical.
#
# Needs git on the PATH and a dev window to run the engine in:
#   DIFFER_EXE=<exe> must name the executable (default dist/Differ.exe), started
#   beforehand as  "<exe> --dev-ui ui".
# The files are copied to build/gitcheck with LF line ends and a final newline,
# so that neither git's CRLF conversion nor a missing last newline (which git
# counts as a difference and Differ does not) gets in the way.
cd "$(dirname "$0")/.."
[ $# -ge 2 ] && [ $(($# % 2)) -eq 0 ] || { echo "usage: tools/gitcheck.sh <fileA> <fileB> [...]"; exit 2; }
dir=build/gitcheck
rm -rf "$dir"; mkdir -p "$dir"
names=""
n=0
while [ $# -ge 2 ]; do
  n=$((n + 1)); name="p$n"
  for side in a b; do
    src="$1"; shift
    perl -pe 's/\r?\n?\z/\n/' "$src" > "$dir/${name}_$side.txt"
  done
  names="$names '$name',"
  for algo in patience histogram myers minimal; do
    # With -U0 git first cuts off the common end of the two files, which changes
    # the result of patience and histogram. So: normal context, and the changed
    # runs are read out of the patch body.
    git -c core.autocrlf=false diff --no-index --no-color -U3 --diff-algorithm=$algo "$dir/${name}_a.txt" "$dir/${name}_b.txt" 2>/dev/null |
      perl -ne 'BEGIN { $in = 0; $n = $m = 0; } sub fl { printf "%d,%d %d,%d\n", $a0, $n, $b0, $m if $n || $m; $n = $m = 0; }
        if (/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/) { fl(); $in = 1; $a = ($2 // 1) ? $1 - 1 : $1; $b = ($4 // 1) ? $3 - 1 : $3; next; }
        next unless $in; next if ord($_) == 92;   # "\ No newline at end of file"
        if (/^ /) { fl(); $a++; $b++; }
        elsif (/^-/) { ($a0, $b0) = ($a, $b) unless $n || $m; $n++; $a++; }
        elsif (/^\+/) { ($a0, $b0) = ($a, $b) unless $n || $m; $m++; $b++; }
        END { fl(); }' > "$dir/git_${name}_$algo.txt"
  done
done

cp tools/gitcheck.js ui/_gitcheck.js
trap 'rm -f ui/_gitcheck.js' EXIT
root="$(pwd -W 2>/dev/null || pwd)"
tools/ev.sh "window.__gcDone = null; window.__gcDir = '$root/$dir'; window.__gcPairs = [$names]; var s = document.createElement('script'); s.src = '/_gitcheck.js?' + Date.now(); document.head.append(s); 1" > /dev/null || { echo "no dev window: start \"\${DIFFER_EXE:-dist/Differ.exe} --dev-ui ui\" first"; exit 1; }
done_=""
for i in $(seq 1 120); do
  sleep 0.5
  done_=$(tools/ev.sh "window.__gcDone || ''")
  [ "$done_" != '""' ] && [ -n "$done_" ] && break
done
[ "$done_" = '"ok"' ] || { echo "the engine run did not finish: $done_"; exit 1; }

fail=0
for f in "$dir"/git_*.txt; do
  o="${f/git_/ours_}"
  if cmp -s "$f" "$o"; then echo "same   $(basename "$f" .txt | sed 's/^git_//')  ($(wc -l < "$f") hunks)"
  else fail=1; echo "DIFFER $(basename "$f" .txt | sed 's/^git_//'): git $(wc -l < "$f") hunks, ours $(wc -l < "$o")"; fi
done
exit $fail
