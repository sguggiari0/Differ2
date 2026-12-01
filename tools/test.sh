#!/usr/bin/env bash
# Runs the engine self-tests inside the real WebView2 runtime and prints the report.
cd "$(dirname "$0")/.."
rm -f build/report.txt
"${DIFFER_EXE:-dist/Differ.exe}" --dev-ui ui --run-tests build/report.txt &
for i in $(seq 1 600); do [ -f build/report.txt ] && break; sleep 0.2; done
sleep 0.3
cat build/report.txt 2>/dev/null || echo "no report produced"
