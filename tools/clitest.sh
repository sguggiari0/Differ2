#!/usr/bin/env bash
# The command line and the windows, end to end: starts the real executable the
# way git, Fork and others do and checks what opens, what gets written and
# which exit code comes back.
#   tools/clitest.sh [-v]
#
# Needs a dev window: DIFFER_EXE=<exe> (default dist/Differ.exe), started
# beforehand as "<exe> --dev-ui ui". Comparisons are handed to that window;
# merges and --wait open tool windows of their own, which the test closes.
# Uses gcc once to build tools/shot.exe (it closes the message box of the one
# test that expects an error dialog, selected by process id).
cd "$(dirname "$0")/.."
verbose=0; [ "$1" = "-v" ] && verbose=1
exe="${DIFFER_EXE:-dist/Differ.exe}"
dir=build/clitest
rm -rf "$dir"; mkdir -p "$dir"
root="$(pwd -W 2>/dev/null || pwd)"
if [ ! -f tools/shot.exe ] || [ tools/shot.c -nt tools/shot.exe ]; then
  PATH=/c/msys64/ucrt64/bin:$PATH gcc -O2 -municode -o tools/shot.exe tools/shot.c -lgdiplus -lgdi32 -luser32 -lole32 2>/dev/null || { echo "could not build tools/shot.exe"; exit 1; }
fi

pass=0; fail=0
ok() {   # ok <condition as 0/1 or two strings to compare> <name>
  if [ "$1" = "$2" ]; then pass=$((pass + 1)); [ $verbose = 1 ] && echo "ok    $3"
  else fail=$((fail + 1)); echo "FAIL  $3  [got $1, expected $2]"; fi
}
main() { tools/ev.sh "$1" 2>/dev/null; }                 # asks the main dev window
tool() { DIFFER_TOOL=1 tools/ev.sh "$1" 2>/dev/null; }   # asks the tool window (--wait, merge)
waitfor() {   # waitfor <main|tool> <js> <expected> : polls for up to 20 s
  for i in $(seq 1 80); do [ "$($1 "$2")" = "$3" ] && return 0; sleep 0.25; done
  return 1
}
exitcode() {   # exitcode <pid> : waits (at most 15 s) for a started program; its exit code is then in $code
  for i in $(seq 1 60); do kill -0 "$1" 2>/dev/null || break; sleep 0.25; done
  if kill -0 "$1" 2>/dev/null; then code="still running"; else wait "$1"; code=$?; fi
}
[ "$(main "1+1")" = "2" ] || { echo "no dev window: start \"$exe --dev-ui ui\" first"; exit 1; }

printf 'one\ntwo\nthree\n' > "$dir/a.txt"
printf 'one\n2\nthree\nfour\n' > "$dir/b.txt"
printf 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n' > "$dir/base.txt"
printf 'one\nTWO local\nthree\nfour\nFIVE local\nsix\nseven\neight\nnine\nten\n' > "$dir/local.txt"
printf 'one\ntwo\nthree\nfour\nFIVE remote\nsix\nseven\neight\nNINE remote\nten\n' > "$dir/remote.txt"
n0=$(main "App.tabs.length")
state="(() => { const t = App.active, o = t.opts; return [t.left.name, t.right.name, t.view, o.layout, o.hideUnchanged, o.context, o.ignoreWhitespace, o.ignoreCase, o.algorithm, o.precision, t.label || ''].join('|'); })()"
# a launch opens a new tab, unless the tab in front is still empty: then it uses that one
expected_tabs() { main "App.tabs.length + (App.active.kind === 'diff' && !App.active.left.text && !App.active.right.text ? 0 : 1)"; }
newtab() { waitfor main "App.tabs.length" "$1" && waitfor main "!!App.active.res && !App.active.computing" "true"; }
pick() { echo "Array.from(document.querySelectorAll('.mg-chunk.conflict .seg button')).find((b) => b.textContent === '$1').click(); 1"; }

# ---- a comparison goes to the window that is already open, with its options
want=$(expected_tabs)
"$exe" --dev-ui ui "$dir/a.txt" "$dir/b.txt" --unified --collapse --context 2 --ignore-whitespace --ignore-case --algorithm histogram --precision char --title "cli title"
ok $? 0 "a second launch returns at once with exit code 0"
newtab $want; ok $? 0 "its files open as a new tab in the running window"
ok "$(main "$state")" '"a.txt|b.txt|result|unified|true|2|true|true|histogram|char|cli title"' "--unified --collapse --context --ignore-* --algorithm --precision --title apply to that tab"

# ---- the option words of the earlier command-line Differ
want=$(expected_tabs)
"$exe" --dev-ui ui "$dir/a.txt" "$dir/b.txt" splitview expandelines contextsize 4 ignorewhitespace ignorecase patience saveinputs tabstospaces outputpath "$dir"
newtab $want; ok $? 0 "old-style option words: a new tab"
ok "$(main "$state")" '"a.txt|b.txt|result|split|false|4|true|true|patience|'"$(main "Prefs.data.precision" | tr -d '"')"'|"' "old-style option words are understood, the ones without a meaning are ignored"
want=$(expected_tabs)
"$exe" --dev-ui ui "$dir/a.txt" "$dir/b.txt" lcs unifiedview collapselines
newtab $want; ok "$(main "[App.active.opts.algorithm, App.active.opts.layout, App.active.opts.hideUnchanged].join('|')")" '"lcs|unified|true"' "lcs unifiedview collapselines"
want=$(expected_tabs)
"$exe" --dev-ui ui "$dir/a.txt" "$dir/b.txt" --algorithm nonsense --frobnicate --context
newtab $want; ok "$(main "App.active.opts.algorithm === Prefs.data.algorithm && App.active.opts.context === null && App.active.view")" '"result"' "unknown options and values are ignored, the comparison still opens"

# ---- callers may delete their files as soon as the launcher returns
cp "$dir/a.txt" "$dir/tmp-left.txt"; cp "$dir/b.txt" "$dir/tmp-right.txt"
want=$(expected_tabs)
"$exe" --dev-ui ui "$dir/tmp-left.txt" "$dir/tmp-right.txt"; rm -f "$dir/tmp-left.txt" "$dir/tmp-right.txt"
newtab $want; ok "$(main "App.active.left.text + '#' + App.active.right.text")" '"one\ntwo\nthree\n#one\n2\nthree\nfour\n"' "files deleted right after the launch were read in time"

# ---- one file; a file that does not exist
want=$(expected_tabs)
"$exe" --dev-ui ui "$dir/a.txt"
waitfor main "App.tabs.length" $want; ok "$(main "[App.active.view, App.active.left.name, App.active.right.text].join('|')")" '"input|a.txt|"' "a single file opens on the left, ready for the other side"
want=$(expected_tabs)
"$exe" --dev-ui ui "$dir/a.txt" "$dir/does-not-exist.txt"
ok $? 0 "a missing file does not fail the launch"
waitfor main "Array.from(document.querySelectorAll('.toast')).some((t) => t.textContent.includes('does-not-exist.txt'))" "true"; ok $? 0 "the window says which file is missing"

# ---- --wait: a window of its own, the caller waits for it
main_tabs=$(main "App.tabs.length")
"$exe" --dev-ui ui --wait "$dir/a.txt" "$dir/b.txt" & p=$!
waitfor tool "!!App.active && App.active.view === 'result' && !!App.active.res" "true"; ok $? 0 "--wait opens the comparison in a window of its own"
ok "$(tool "App.info.transient")" "true" "which knows it was opened for a caller"
ok "$(main "App.tabs.length")" "$main_tabs" "the main window is left alone"
kill -0 $p 2>/dev/null; ok $? 0 "the launcher is still running while the window is open"
tool "Host.post('close'); 1" > /dev/null
exitcode $p; ok "$code" 0 "closing the window ends the launcher with exit code 0"

# ---- merge: resolve, save -> the output file and exit code 0
"$exe" --dev-ui ui --merge --base "$dir/base.txt" --local "$dir/local.txt" --remote "$dir/remote.txt" --output "$dir/merged.txt" & p=$!
waitfor tool "!!App.active && App.active.kind === 'merge'" "true"; ok $? 0 "--merge opens the merge view in a window of its own"
ok "$(tool "JSON.stringify(App.view.counts())")" '"{\"conflicts\":1,\"open\":1,\"local\":1,\"remote\":1}"' "one conflict, one automatic change from each side"
tool "$(pick Local)" > /dev/null
tool "App.view.save(); 1" > /dev/null
exitcode $p; ok "$code" 0 "saving the result ends the launcher with exit code 0"
ok "$(cat "$dir/merged.txt" 2>/dev/null)" "$(printf 'one\nTWO local\nthree\nfour\nFIVE local\nsix\nseven\neight\nNINE remote\nten')" "the output file holds the merged text"

# ---- merge: cancel -> exit code 1, nothing written
rm -f "$dir/merged.txt"
"$exe" --dev-ui ui --merge --base "$dir/base.txt" --local "$dir/local.txt" --remote "$dir/remote.txt" --output "$dir/merged.txt" & p=$!
waitfor tool "!!App.active && App.active.kind === 'merge'" "true"
tool "App.view.cancel(); 1" > /dev/null
exitcode $p; ok "$code" 1 "Cancel ends the launcher with exit code 1"
[ -e "$dir/merged.txt" ]; ok $? 1 "and writes nothing"

# ---- merge: closing the window with a decision made asks first
"$exe" --dev-ui ui --merge --base "$dir/base.txt" --local "$dir/local.txt" --remote "$dir/remote.txt" --output "$dir/merged.txt" & p=$!
waitfor tool "!!App.active && App.active.kind === 'merge'" "true"
tool "$(pick Remote)" > /dev/null
tool "Host.post('close'); 1" > /dev/null
waitfor tool "!!document.querySelector('.overlay .modal')" "true"; ok $? 0 "closing a merge with decisions made asks before discarding them"
sleep 2
kill -0 $p 2>/dev/null; ok $? 0 "and the window stays open while the question is up"
tool "Array.from(document.querySelectorAll('.overlay .modal-foot button')).find((b) => /keep/i.test(b.textContent)).click(); 1" > /dev/null
sleep 0.5
ok "$(tool "!document.querySelector('.overlay') && App.active.kind === 'merge' && App.view.counts().open")" "0" "\"Keep working\" returns to the merge with the decision intact"
tool "Host.post('close'); 1" > /dev/null
waitfor tool "!!document.querySelector('.overlay .modal')" "true"
tool "Array.from(document.querySelectorAll('.overlay .modal-foot button')).find((b) => /discard/i.test(b.textContent)).click(); 1" > /dev/null
exitcode $p; ok "$code" 1 "\"Discard\" closes it with exit code 1"
[ -e "$dir/merged.txt" ]; ok $? 1 "and writes nothing"

# ---- merge: four plain paths are BASE REMOTE LOCAL MERGED (p4merge order)
"$exe" --dev-ui ui "$dir/base.txt" "$dir/remote.txt" "$dir/local.txt" "$dir/merged4.txt" & p=$!
waitfor tool "!!App.active && App.active.kind === 'merge'" "true"; ok $? 0 "four plain paths open a merge"
ok "$(tool "[App.active.merge.base.name, App.active.merge.local.name, App.active.merge.remote.name, App.active.merge.name].join('|')")" '"base.txt|local.txt|remote.txt|merged4.txt"' "read as BASE REMOTE LOCAL MERGED"
tool "App.view.cancel(); 1" > /dev/null
exitcode $p; ok "$code" 1 "cancelled: exit code 1"

# ---- merge without a base, and --merge with three plain paths LOCAL REMOTE MERGED
"$exe" --dev-ui ui --merge "$dir/local.txt" "$dir/remote.txt" "$dir/merged3.txt" & p=$!
waitfor tool "!!App.active && App.active.kind === 'merge'" "true"; ok $? 0 "--merge LOCAL REMOTE MERGED opens a merge without a base"
ok "$(tool "[App.active.merge.base.text, App.active.merge.local.name, App.active.merge.remote.name, App.active.merge.name].join('|')")" '"|local.txt|remote.txt|merged3.txt"' "with the right roles"
tool "App.view.cancel(); 1" > /dev/null
exitcode $p; ok "$code" 1 "cancelled: exit code 1"

# ---- a merge that cannot start must not report success
"$exe" --dev-ui ui --merge --local "$dir/local.txt" --output "$dir/merged.txt" & p=$!
sleep 1.5
kill -0 $p 2>/dev/null; ok $? 0 "an incomplete merge command line shows an error and waits"
tools/shot.exe "pid:$(cat /proc/$p/winpid 2>/dev/null)" close 2>/dev/null
exitcode $p; ok "$code" 1 "and ends with exit code 1"

# ---- an unreadable file is an error in the merge view, and the launcher reports failure
"$exe" --dev-ui ui --merge --base "$dir/base.txt" --local "$dir/gone.txt" --remote "$dir/remote.txt" --output "$dir/merged-bad.txt" & p=$!
waitfor tool "!!App.active && App.active.kind === 'merge'" "true"
ok "$(tool "!!App.active.merge.failed && App.view.saveBtn.disabled")" "true" "a version that cannot be read stops the merge"
tool "App.view.cancel(); 1" > /dev/null
exitcode $p; ok "$code" 1 "and the launcher ends with exit code 1"
[ -e "$dir/merged-bad.txt" ]; ok $? 1 "without writing anything"

# ---- preferences changed in one window reach the other
"$exe" --dev-ui ui --wait "$dir/a.txt" "$dir/b.txt" & p=$!
waitfor tool "!!App.active && !!App.active.res" "true"
orig=$(main "Prefs.data.tabSize")
new=$([ "$orig" = 3 ] && echo 5 || echo 3)
main "Prefs.set('tabSize', $new); 1" > /dev/null
waitfor tool "Prefs.data.tabSize" "$new"; ok $? 0 "a preference changed in the main window arrives in a tool window"
tool "Prefs.set('recent', Prefs.data.recent.slice()); Prefs.set('sidebarMin', !Prefs.data.sidebarMin); Prefs.set('sidebarMin', !Prefs.data.sidebarMin); 1" > /dev/null
sleep 0.5
ok "$(main "Prefs.data.tabSize")" "$new" "and a later write from the tool window does not put the old value back"
main "Prefs.set('tabSize', $orig); 1" > /dev/null
tool "Host.post('close'); 1" > /dev/null
exitcode $p

# ---- saving keeps hard links (the file is written in place, not replaced)
printf 'linked\n' > "$dir/link-a.txt"
if cmd //c mklink //H "$(cygpath -w "$dir/link-b.txt")" "$(cygpath -w "$dir/link-a.txt")" > /dev/null 2>&1; then
  main "(async () => { const p = '$root/$dir/link-a.txt'; await Host.json('dev-grant', { path: p }); await Files.write(p, new TextEncoder().encode('changed\n')); window.__w = 'done'; })(); 1" > /dev/null
  waitfor main "window.__w" '"done"'
  ok "$(cat "$dir/link-b.txt")" "changed" "saving a file that has a second name (hard link) updates both"
fi
# ---- and a plain file is replaced in one step, leaving no temporary file behind
printf 'old\n' > "$dir/plain.txt"
main "(async () => { const p = '$root/$dir/plain.txt'; await Host.json('dev-grant', { path: p }); await Files.write(p, new TextEncoder().encode('new\n')); window.__w = 'done2'; })(); 1" > /dev/null
waitfor main "window.__w" '"done2"'
ok "$(cat "$dir/plain.txt")|$(ls "$dir" | grep -c differ-tmp)" "new|0" "saving a plain file: new content, no temporary file left"

# ---- the real thing: git difftool and git mergetool
if command -v git > /dev/null; then
  case "$exe" in /*|?:*) exeabs="$exe" ;; *) exeabs="$root/$exe" ;; esac
  G="git -c core.autocrlf=false -c user.name=test -c user.email=test@example.invalid -c init.defaultBranch=main"
  repo="$dir/repo"; mkdir -p "$repo"
  ( cd "$repo" && $G init -q && printf 'one\ntwo\nthree\nfour\nfive\n' > file.txt && $G add file.txt && $G commit -q -m base &&
    $G checkout -q -b other && printf 'one\ntwo\nTHREE other\nfour\nfive\n' > file.txt && $G commit -q -am other &&
    $G checkout -q main && printf 'one\ntwo\nTHREE main\nfour\nfive\nsix\n' > file.txt && $G commit -q -am main ) > /dev/null 2>&1
  # difftool: the working file against the last commit
  printf 'one\ntwo\nTHREE main\nfour\nFIVE edited\nsix\n' > "$repo/file.txt"
  want=$(expected_tabs)
  ( cd "$repo" && $G -c diff.tool=differ -c difftool.prompt=false -c "difftool.differ.cmd=\"$exeabs\" --dev-ui \"$root/ui\" \"\$LOCAL\" \"\$REMOTE\"" difftool ) > /dev/null 2>&1
  ok $? 0 "git difftool returns"
  newtab $want; ok $? 0 "git difftool: the comparison opens in the running window"
  ok "$(main "App.active.left.text + '#' + App.active.right.text + '#' + App.active.right.name")" '"one\ntwo\nTHREE main\nfour\nfive\nsix\n#one\ntwo\nTHREE main\nfour\nFIVE edited\nsix\n#file.txt"' "git difftool: the committed version on the left, the working file on the right"
  ok "$(main "Prefs.data.recent.some((p) => /repo.file\\.txt\$/.test(p)) && !Prefs.data.recent.some((p) => p.toLowerCase().startsWith(App.info.temp[0].toLowerCase()))")" "true" "the working file is listed as recent, git's temporary copy is not"
  main "App.closeTab(App.active); 1" > /dev/null
  ( cd "$repo" && $G checkout -q file.txt )
  # mergetool: a conflict, resolved in Differ
  ( cd "$repo" && $G merge other ) > /dev/null 2>&1
  mt() { ( cd "$repo" && $G -c merge.tool=differ -c mergetool.prompt=false -c mergetool.keepBackup=false -c mergetool.differ.trustExitCode=true \
    -c "mergetool.differ.cmd=\"$exeabs\" --dev-ui \"$root/ui\" --merge --base \"\$BASE\" --local \"\$LOCAL\" --remote \"\$REMOTE\" --output \"\$MERGED\"" mergetool ) > /dev/null 2>&1; }
  mt & p=$!
  waitfor tool "!!App.active && App.active.kind === 'merge'" "true"; ok $? 0 "git mergetool opens the merge"
  ok "$(tool "[App.view.counts().conflicts, App.active.merge.name].join('|')")" '"1|file.txt"' "with the conflict git reported, for the right file"
  tool "App.view.cancel(); 1" > /dev/null
  exitcode $p
  ok "$( cd "$repo" && $G status --porcelain | cut -c1-2 )" "UU" "cancelled in Differ: git still has the file as unmerged"
  mt & p=$!
  waitfor tool "!!App.active && App.active.kind === 'merge'" "true"
  tool "$(pick Remote)" > /dev/null
  tool "App.view.save(); 1" > /dev/null
  exitcode $p; ok "$code" 0 "saved in Differ: git mergetool succeeds"
  ok "$( cd "$repo" && $G status --porcelain | cut -c1-2 )|$(cat "$repo/file.txt" | tr '\n' ' ')" "M |one two THREE other four five six " "git has the file as resolved, with the chosen side and the other side's own change"
fi

# ---- the browser process behind the window dies: the window comes back by itself
if [ "$(main "typeof App.info.browserPid")" = '"number"' ]; then
  main "(async () => { const t = App.addTab(null, true); t.left.text = 'survives a crash\n'; t.right.text = 'x\n'; findDifference(t); await Session.saveNow(); window.__w = 'saved'; })(); 1" > /dev/null
  waitfor main "window.__w" '"saved"'
  bpid=$(main "App.info.browserPid")
  taskkill //F //PID "$bpid" > /dev/null 2>&1
  sleep 3
  waitfor main "typeof App !== 'undefined' && !!App.view && App.info.browserPid !== $bpid" "true"; ok $? 0 "after its browser process was ended, the window starts a new one"
  ok "$(main "App.tabs.some((t) => t.kind === 'diff' && t.left.text === 'survives a crash\n')")" "true" "and the session is back"
  main "(() => { for (const t of App.tabs.slice()) if (t.kind === 'diff' && t.left.text === 'survives a crash\n') App.closeTab(t); return 1; })()" > /dev/null
fi

# ---- clean up: the tabs this test opened in the main window
main "(() => { for (const t of App.tabs.slice()) if (t.kind === 'diff' && /clitest/.test(t.left.path + t.right.path)) App.closeTab(t); return 1; })()" > /dev/null
echo "pass=$pass fail=$fail"
[ $fail -eq 0 ]
