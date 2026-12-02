#!/usr/bin/env bash
# End-to-end test of the application: runs tools/uitest.js inside a dev window
# and prints its report.
#   tools/uitest.sh            everything
#   tools/uitest.sh -v         also list the checks that passed
# The page is reloaded first (so it runs the current ui/ files), the scenario
# runs, the page is reloaded again and the saved session is checked.
#
# Needs a dev window: DIFFER_EXE=<exe> (default dist/Differ.exe), started
# beforehand as "<exe> --dev-ui ui". It uses the separate dev profile and
# removes the tabs, history entries and preference changes it made.
cd "$(dirname "$0")/.."
verbose=0; [ "$1" = "-v" ] && verbose=1
dir=build/uitest
rm -rf "$dir"; mkdir -p "$dir"
cp tools/uitest.js ui/_uitest.js
root="$(pwd -W 2>/dev/null || pwd)"
# one file in the folder for temporary files: what a tool hands over from there must not end up under "recent"
tempfile="$(cygpath -m "${TEMP:-/tmp}" 2>/dev/null || echo "${TEMP:-/tmp}")/differ-uitest-temp.txt"
trap 'rm -f ui/_uitest.js "$tempfile"' EXIT

reload() {
  tools/ev.sh "location.reload(); 1" > /dev/null || { echo "no dev window: start \"\${DIFFER_EXE:-dist/Differ.exe} --dev-ui ui\" first"; exit 1; }
  for i in $(seq 1 100); do
    sleep 0.3
    [ "$(tools/ev.sh "typeof App !== 'undefined' && !!App.view && document.readyState === 'complete'" 2>/dev/null)" = "true" ] && return 0
  done
  echo "the page did not come back after a reload"; exit 1
}
total_fail=0
phase() {
  tools/ev.sh "window.__utDone = null; window.__utDir = '$root/$dir'; window.__utTemp = '$tempfile'; window.__utPhase = $1; var s = document.createElement('script'); s.src = '/_uitest.js?' + Date.now(); document.head.append(s); 1" > /dev/null
  done_=""
  for i in $(seq 1 480); do
    sleep 0.5
    done_=$(tools/ev.sh "window.__utDone || ''" 2>/dev/null)   # no answer while a long comparison keeps the page busy
    case "$done_" in '"'[0-9]*) break ;; esac
  done
  case "$done_" in '"'[0-9]*) ;; *) echo "phase $1 did not finish"; total_fail=$((total_fail + 1)); return ;; esac
  if [ $verbose = 1 ]; then cat "$dir/report-$1.txt"; else grep -v '^ok ' "$dir/report-$1.txt"; fi
  set -- $(tr -d '"' <<< "$done_")
  echo "pass=$1 fail=$2"
  total_fail=$((total_fail + $2))
}
reload
phase 1
reload
phase 2
[ $total_fail -eq 0 ]
