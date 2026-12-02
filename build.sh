#!/usr/bin/env bash
# Builds dist/Differ.exe (single self-contained executable).
# Requires the MSYS2 UCRT64 toolchain (gcc, windres) at /c/msys64/ucrt64.
set -euo pipefail
cd "$(dirname "$0")"
export PATH=/c/msys64/ucrt64/bin:$PATH

mkdir -p build dist
OUT="${OUT:-dist/Differ.exe}"   # set OUT to build elsewhere, e.g. while dist/Differ.exe is running

UI_FILES="index.html boot.js app.css diff.js highlight.js core.js editor.js diffview.js merge.js app.js tests.html tests.js"

# --- build helpers
if [ ! -f build/pack.exe ] || [ tools/pack.c -nt build/pack.exe ]; then
  gcc -O2 -o build/pack.exe tools/pack.c -lcabinet
fi
if [ ! -f build/mkicon.exe ] || [ tools/mkicon.c -nt build/mkicon.exe ]; then
  gcc -O2 -o build/mkicon.exe tools/mkicon.c -lgdiplus -lole32 -luuid
fi
if [ ! -f build/app.ico ] || [ build/mkicon.exe -nt build/app.ico ]; then
  build/mkicon.exe build/app.ico build/app-256.png
fi

# --- UI archive + resources
for f in $UI_FILES; do [ -f "ui/$f" ] || { echo "missing ui/$f"; exit 1; }; done
build/pack.exe build/ui.pak ui $UI_FILES
windres -i src/app.rc -o build/app.res.o

# --- host
g++ -std=c++17 -Os -municode -mwindows \
  -fno-exceptions -fno-rtti -fno-threadsafe-statics -ffunction-sections -fdata-sections \
  -Wall -Wextra -Wno-unknown-pragmas -Wno-unused-parameter -Wno-missing-field-initializers \
  -Ithird_party/webview2 \
  src/main.cpp src/slim.cpp build/app.res.o -o "$OUT" \
  -static -s -Wl,--gc-sections \
  -lole32 -loleaut32 -lshell32 -lshlwapi -ladvapi32 -luuid -luser32 -lgdi32

# Only DLLs on Windows' "known DLLs" list (always loaded from System32) may be
# imports: anything else would be looked up next to the exe first. main.cpp
# loads dwmapi.dll and cabinet.dll from System32 by hand for that reason.
if objdump -p "$OUT" | grep "DLL Name" | grep -viE "ADVAPI32|GDI32|KERNEL32|SHELL32|SHLWAPI|USER32|ole32|OLEAUT32|api-ms-win-crt-" ; then
  echo "error: $OUT imports the DLL(s) above, which Windows would load from the folder of the exe"; exit 1
fi

ls -la "$OUT"
