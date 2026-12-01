# Differ

A fast, private text and code comparison tool for Windows. One small executable
(about 300 KB), no installer, no account, no telemetry, no network access.

    dist\Differ.exe

## What it does

**Comparing**
- Side-by-side (split) and unified layouts
- Inline highlighting with three precisions: Smart, Word, Char
- Choice of algorithm in the side panel:
  - **Smart** (default): anchors on distinctive lines, then lines up edited lines by similarity
  - **Patience**, **Histogram**, **Myers**: the line diffs of `git diff --patience`,
    `--histogram` and plain `git diff`, with the same hunks git reports
  - **Minimal (LCS)**: compares the two texts character by character as a
    whole, line breaks included, and marks the fewest characters that turn one
    into the other (the fewest words with Word precision)
- Edited blocks stay together: lines are matched by similarity, not only by
  exact equality, so a re-indented or lightly edited block lines up with its
  original instead of showing as "removed here, added there" - with or
  without "Hide whitespace changes"
- Unrelated removed and added lines share rows from the top, so replacing x
  lines with y lines takes max(x, y) rows side by side, not x + y
- Syntax highlighting for ~35 languages, auto-detected from the file name or content
- Hide unchanged lines (click a fold to expand it), hide whitespace changes, line wrap on/off
- Ignore rules: letter case, blank lines, quotation marks, dashes, and custom
  rules (plain text or `/regular expressions/`)
- Overview strip showing where every change is; drag it to scroll
- Find in comparison (Ctrl+F)

**Editing and merging**
- Real-time editor: edit either side and the diff follows as you type
- Merge any change left-to-right or right-to-left, with undo / redo
- Text transforms on both sides: lowercase, sort lines, join lines, trim,
  remove blank lines, remove duplicate lines, format JSON (sorted keys)
- Swap sides, copy a side, save a side (original encoding and line endings are kept)

**Three-way merge**
- Started by an external tool (git mergetool, Fork, Sourcetree, ...): changes made
  on one side only are applied automatically, each conflict shows both versions
  side by side and takes Local, Remote, Both or Base; the result can also be
  edited by hand before saving

**Files**
- Open, drag and drop, recent files, or paste
- Encoding detection: UTF-8 (with or without BOM), UTF-16 LE/BE, Windows-1252
- Line-ending differences (CRLF / LF) are reported but not counted as changes
- Large files are fine: two 150,000-line (13 MB) files diff in well under a second

**Export**
- PDF, self-contained HTML, unified patch (`.diff`, works with `git apply` / `patch`), and Print
- The patch is exact whatever is ignored on screen: applied to the original it
  gives the changed file byte for byte, CRLF line ends and a missing final
  newline included

**App**
- Tabs, session restore, comparison history (stored locally)
- Light / dark / system theme, colour-blind-friendly palette, font size, tab width
- Opens files from the command line; a second launch hands its files to the running window
- Preferences -> Integrations lists ready-to-copy settings for Fork, Git, Sourcetree and TortoiseGit/SVN

## Keyboard

| Action | Keys |
| --- | --- |
| Find difference | Ctrl+Enter |
| Next / previous change | Alt+Down / Alt+Up (or F7 / Shift+F7) |
| Merge change to the right / left | Alt+Right / Alt+Left |
| Undo / redo merge or transform | Ctrl+Z / Ctrl+Y |
| Find in comparison | Ctrl+F |
| Edit input | Ctrl+E |
| Export / Print | Ctrl+S / Ctrl+P |
| Open files | Ctrl+O |
| New tab / close tab / switch tab | Ctrl+T / Ctrl+W / Ctrl+Tab |
| Text size | Ctrl+Plus / Ctrl+Minus / Ctrl+0 |
| Preferences | Ctrl+, |

## Command line and other programs

    Differ.exe [original] [changed]                       compare two files
    Differ.exe --merge --base B --local L --remote R --output M
    Differ.exe BASE REMOTE LOCAL MERGED                    the same, in the order p4merge takes its files

| Option | Meaning |
| --- | --- |
| `--wait` | Open in a window of its own; the process ends when that window is closed. For callers that wait for the tool. |
| `--title "text"` | Name shown on the tab |
| `--merge`, `--base`, `--local`, `--remote`, `--output` | Resolve a three-way merge and write the result to the output file |
| `--split`, `--unified` | Layout of the comparison being opened |
| `--collapse`, `--expand` | Hide or show unchanged lines |
| `--context N` | Unchanged lines kept around each change when they are hidden |
| `--ignore-whitespace`, `--ignore-case` | Ignore options |
| `--algorithm NAME` | `smart`, `patience`, `histogram`, `myers` or `lcs` |
| `--precision NAME` | `smart`, `word` or `char` |

The last six rows apply to the comparison that the launch opens and leave the
saved preferences alone. The option words of the earlier command-line Differ
are understood after the two files too, so an existing tool entry such as
`"$LOCAL" "$REMOTE" splitview patience collapselines` keeps working:
`splitview`, `unifiedview`, `collapselines`, `expandelines`, `contextsize N`,
`ignorewhitespace`, `ignorecase`, `lcs`, `patience` and `matchlines` (now
Smart). `saveinputs`, `tabstospaces` and `outputpath DIR` are accepted and
ignored: the result opens in the window instead of an HTML file in the browser
(Export -> HTML writes one), history keeps the inputs, and tabs follow the tab
width setting.

- A comparison started while Differ is already open becomes a new tab in that
  window, and the launcher returns at once. The files are read before it
  returns, so callers may delete their temporary files immediately.
- A merge always gets its own window. The process exits with code 0 once the
  result has been saved and with 1 if the window is closed without saving.

**Fork** (File -> Preferences -> Integration, "Custom" for both tools; path = `Differ.exe`):

    Diff arguments:   "$LOCAL" "$REMOTE"
    Merge arguments:  "$BASE" "$REMOTE" "$LOCAL" "$MERGED"

**Git** (in `.gitconfig`):

    [diff]
        tool = differ
    [difftool]
        prompt = false
    [difftool "differ"]
        cmd = \"C:/Tools/Differ.exe\" \"$LOCAL\" \"$REMOTE\"
    [merge]
        tool = differ
    [mergetool "differ"]
        cmd = \"C:/Tools/Differ.exe\" --merge --base \"$BASE\" --local \"$LOCAL\" --remote \"$REMOTE\" --output \"$MERGED\"
        trustExitCode = true

Preferences -> Integrations inside the app shows the same with the real path of
the executable filled in, plus Sourcetree and TortoiseGit / TortoiseSVN.

## Requirements and data

- Windows 10 or 11 (x64) with the Microsoft Edge WebView2 Runtime. It is part of
  Windows 11 and is installed on virtually every current Windows 10 machine.
- Settings, session and history live in `%LOCALAPPDATA%\Differ`. Delete that
  folder to reset the app; delete the exe to uninstall.
- All Differ windows normally share one browser profile. If a window cannot
  attach to it (seen when a tool window is started from a different context
  than the window that is already open), it falls back to a second profile
  (`WebView2-alt`) and therefore shows default preferences.
- The embedded browser is started with background networking, component
  updates, sync and reputation checks switched off, and the page is locked to
  its own origin by a Content-Security-Policy.

## Building

Requires the MSYS2 UCRT64 toolchain (`gcc`, `windres`) in `C:\msys64\ucrt64`.

    bash build.sh          # produces dist/Differ.exe (OUT=path builds elsewhere, e.g. while the app is running)
    bash tools/test.sh     # runs the engine self-tests inside the WebView2 runtime

Checks against git (they need git, and a window started with `--dev-ui ui`):

    bash tools/gitcheck.sh a.txt b.txt [...]   # Patience, Histogram, Myers and minimal: the same hunks as git diff?
    bash tools/gitcorpus.sh <repo> [pairs]     # the same, for every file a commit of that repository modified
    bash tools/gitfuzz.sh [pairs] [seed]       # the same, on generated pairs (repetitive, code-like, moved blocks, large)
    bash tools/extcheck.sh <repo>              # exported patches go through "git apply" and must give the new file
                                               # byte for byte; clean three-way merges must equal "git merge-file"

Layout:

| Path | Contents |
| --- | --- |
| `src/main.cpp` | Native host: window, WebView2 bootstrap, file / dialog / PDF services |
| `src/slim.cpp` | Keeps libstdc++'s exception machinery out of the binary |
| `ui/diff.js` | Diff engine (line diffs, pairing, whole-text LCS, inline diff, patch export, transforms) |
| `ui/highlight.js` | Syntax highlighter |
| `ui/editor.js` | Editor component (textarea + rendered backdrop) |
| `ui/diffview.js` | Diff renderer (lazy chunks, overview strip, find, static export) |
| `ui/merge.js` | Three-way merge view |
| `ui/app.js`, `ui/core.js`, `ui/app.css` | Application shell and styling |
| `ui/tests.js` | Self-tests (optimality against brute-force LCS, patch round trips, performance) |
| `tools/` | Build helpers (`pack.c`, `mkicon.c`) and development helpers |

Development: `dist\Differ.exe --dev-ui ui` serves the UI from the `ui` folder
(reload with `location.reload()` in DevTools, F12) and uses a separate profile.

## Notes on the design

- The UI is HTML/CSS/JS rendered by the system WebView2, which keeps the
  executable tiny. The loader normally shipped as `WebView2Loader.dll` is
  implemented in `main.cpp`, so the app really is a single file.
- Diffs run in a Web Worker; the window stays responsive on large inputs.
- Line diff algorithms: Myers' O(ND) in linear space, Patience and Histogram,
  re-implemented in JavaScript after git's xdiff: the same dropping of lines
  that are too common to anchor on, the same cut-off heuristics, the same
  change-block sliding ("indent heuristic"), and Histogram's second look at
  groups that sliding merged. `tools/gitcheck.sh` compares the result with
  `git diff --diff-algorithm=...` hunk by hunk. With git 2.55 it is identical
  on every pair tried: 750 modified files from the history of jq, Flask and
  Express and 350 generated pairs, four algorithms each. (Compare with git at
  its normal context: with `-U0` git first drops the common end of the files,
  which can change what Patience and Histogram anchor on.) The rows show exactly the matches the algorithm made:
  inside a changed block lines are only paired to show what was edited.
- Minimal (LCS) does not stop at lines. Each text is one sequence of
  characters (or words), line breaks included; an exact shortest edit script
  between the two is found with Myers' algorithm, checked against a
  brute-force LCS in the self-tests. Among the many alignments that change
  equally little, the one whose changes fall on line and word boundaries is
  chosen, so a new line shows as a new line. Rows are then read off the
  alignment: two lines share a row when they have the most unchanged text in
  common, and a line that was split or joined shows the changed line break.
  The exact search costs about (text length + changed characters squared).
  When the texts differ too much for that, identical lines are kept as anchors
  and the text between them is compared the same way; the result view says so.
- "Smart", the default, starts from Patience and then decides which lines
  really face each other. Exact matches on blank lines, lone braces or heavily
  repeated lines are not trusted as anchors - not even at the edge of a solid
  run of matches. Each region between trusted anchors is aligned by line
  similarity, where a line that only changed its whitespace counts almost like
  an identical one and a line that gained or lost a part still counts as its
  old self. Regions up to about 1000 x 1000 lines are aligned optimally; larger
  ones are re-diffed with looser keys (ignoring whitespace and case, then
  punctuation, then numbers) and finally aligned within a band around that
  result.
- The three-way merge matches base against each side with Histogram, takes
  one-sided changes automatically and trims conflicts to the lines in dispute.

## Third-party material

- `third_party/webview2/` - Microsoft WebView2 SDK headers (BSD-3-Clause, see the LICENSE file there)
- Colour values follow the Radix Colors scales (MIT)
- The gear icon is from Feather Icons (MIT)
