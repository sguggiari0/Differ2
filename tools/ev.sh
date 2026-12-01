#!/usr/bin/env bash
# Dev helper: run JS in the running dev instance and print the JSON result.
#   tools/ev.sh "<js expression>"
# DIFFER_EXE picks the executable (default dist/Differ.exe); DIFFER_TOOL=1
# addresses a standalone tool window (--wait / --merge) instead of the main one.
cd "$(dirname "$0")/.."
rm -f build/eval.txt
"${DIFFER_EXE:-dist/Differ.exe}" ${DIFFER_TOOL:+--tool} --eval "$1" --out build/eval.txt || { echo "eval send failed ($?)"; exit 1; }
for i in $(seq 1 100); do [ -f build/eval.txt ] && break; sleep 0.1; done
cat build/eval.txt 2>/dev/null; echo
