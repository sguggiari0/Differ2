# Differ

A fast, private text and code comparison and three-way merge tool for Windows.

One executable of about 640 KB. No installer, no account, no telemetry, no
network access. Your files never leave your computer.

**[Download the latest release](https://github.com/sguggiari0/Differ2/releases/latest)** ·
[What it does](#what-it-does) · [Use it from git and other tools](#command-line-and-other-programs) ·
[Building](#building) · [How it works](#notes-on-the-design)

![Two versions of a file side by side, with the changed parts of each line highlighted](docs/split-light.png)

| Unified layout, dark theme | Resolving a merge conflict |
| --- | --- |
| ![Unified layout in the dark theme](docs/unified-dark.png) | ![The three-way merge view with one conflict](docs/merge.png) |

## Getting started

1. Download `Differ.exe` from the [releases page](https://github.com/sguggiari0/Differ2/releases/latest)
   and put it wherever you like. There is nothing to install.
2. Start it, then paste two texts, drop two files on the window, or pass them
   on the command line: `Differ.exe old.txt new.txt`.
3. To use it from git, Fork, Sourcetree or TortoiseGit, open
   **Preferences → Integrations**: it shows the settings to copy, with the path
   of your `Differ.exe` already filled in.

Requires Windows 10 or 11 (x64) with the Microsoft Edge WebView2 Runtime, which
is part of Windows 11 and present on practically every current Windows 10 PC.

Each release lists the SHA-256 of its `Differ.exe`.

### If Windows or your antivirus objects

The executable is not code-signed, and almost nobody has run it yet. That is
all some protection software needs:

- **SmartScreen** ("Windows protected your PC"): choose *More info*, then *Run anyway*.
- **An antivirus removes the file** as a suspected threat with a generic name
  (names ending in `!ml`, "Wacatac", "suspicious", ...). Such names come from a
  statistical guess about small unsigned programs, not from anything found in
  the file. You can restore it from the antivirus' quarantine and allow it,
  report it as a false positive (for Microsoft Defender:
  <https://www.microsoft.com/wdsi/filesubmission>, "Software developer" or
  "Home customer", *incorrectly detected*), or build it yourself, which takes
  one command (see [Building](#building)) and gives a file your machine made.
- Everything the program consists of is in this repository, and the user
  interface is stored in the executable as plain, readable text.

## What it does

**Comparing**
- Side-by-side (split) and unified layouts
- Inline highlighting with three precisions: Smart, Word, Char
- A choice of algorithm:
  - **Smart** (default): anchors on distinctive lines, then lines up edited lines by similarity
  - **Patience**, **Histogram**, **Myers**: the line diffs of `git diff --patience`,
    `--histogram` and plain `git diff`, with the same hunks git reports
  - **Minimal (LCS)**: compares the two texts character by character as a
    whole, line breaks included, and marks the fewest characters that turn one
    into the other (the fewest words with Word precision)
- Edited blocks stay together: lines are matched by similarity, not only by
  exact equality, so a re-indented or lightly edited block lines up with its
  original instead of showing as "removed here, added there"
- Unrelated removed and added lines share rows from the top, so replacing x
  lines with y lines takes max(x, y) rows side by side, not x + y
- Syntax highlighting for 33 languages, detected from the file name or the
  content, or chosen by hand
- Hide unchanged lines (click a fold to open it), hide whitespace changes, line wrap on or off
- Ignore rules: letter case, blank lines, quotation marks, dashes, and your
  own rules (plain text or `/regular expressions/`)
- An overview strip shows where every change is; drag it to scroll
- Find in comparison (Ctrl+F), with match case

**Editing and merging**
- Real-time editor: edit either side and the comparison follows as you type
- Copy any change left-to-right or right-to-left, with undo and redo
- Text transforms on both sides: lower case, upper case, sort lines, join
  lines, trim, remove blank lines, remove duplicate lines, format JSON (keys
  sorted, numbers kept exactly as written)
- Swap sides, copy a side, save a side in its original encoding and line ends

**Three-way merge**
- Started by another program (`git mergetool`, Fork, Sourcetree, ...). Changes
  made on one side only are applied automatically. Each conflict shows both
  versions side by side and takes Local, Remote, Both (in either order) or
  Base; the result can also be edited by hand before saving.
- Closing a merge with decisions made asks first, and the calling program is
  told whether the result was saved (exit code 0) or not (1).

**Files**
- Open, drag and drop, recent files, or paste
- Encodings: UTF-8 with or without BOM, UTF-16 LE/BE, Windows-1252
- Line-end differences (CRLF / LF) are reported, not counted as changes
- Large files are fine: two 120,000-line files compare and show in about 0.2 s

**Export**
- PDF, a self-contained HTML page, a unified patch (`.diff`), and Print
- The patch is exact whatever is ignored on screen: applied to the original
  (`git apply`, `patch`) it gives the changed file byte for byte, CRLF line
  ends and a missing final newline included

**App**
- Tabs, session restore, a history of the last 40 comparisons (kept locally)
- Light, dark or system theme, a colour-blind-friendly palette, font size, tab width
- A second launch hands its files to the window that is already open

## Keyboard

| Action | Keys |
| --- | --- |
| Find difference (from the input view) | Ctrl+Enter |
| Next / previous change | Alt+Down / Alt+Up, or F7 / Shift+F7 |
| Copy change to the right / left | Alt+Right / Alt+Left |
| Undo / redo a merge or transform | Ctrl+Z / Ctrl+Y |
| Find in comparison | Ctrl+F (Enter / Shift+Enter: next / previous match) |
| Deselect a change, close find | Esc |
| Copy a whole side | Ctrl+A, Ctrl+C |
| Edit input | Ctrl+E |
| Export / Print | Ctrl+S / Ctrl+P |
| Save a merge and close | Ctrl+S |
| Open files | Ctrl+O |
| New tab / close tab | Ctrl+T / Ctrl+W |
| Switch tab | Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+1…9 |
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
saved preferences alone. Unknown options and values are ignored.

- A comparison started while Differ is already open becomes a new tab in that
  window, and the launcher returns at once. The files (up to 64 MB each) are
  read before it returns, so callers may delete their temporary files right away.
- A merge always gets its own window. The process exits with code 0 once the
  result has been saved and with 1 if the window is closed without saving, or
  if the merge could not start.

**Git** (in `.gitconfig`; then `git difftool` and `git mergetool`):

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

**Fork** (File → Preferences → Integration, "Custom" for both tools; path = `Differ.exe`):

    Diff arguments:   "$LOCAL" "$REMOTE"
    Merge arguments:  "$BASE" "$REMOTE" "$LOCAL" "$MERGED"

Preferences → Integrations inside the app shows the same with the real path of
the executable filled in, plus Sourcetree and TortoiseGit / TortoiseSVN.

<details>
<summary>Option words of an earlier, command-line only Differ</summary>

They are understood after the two files, so an existing tool entry such as
`"$LOCAL" "$REMOTE" splitview patience collapselines` keeps working:
`splitview`, `unifiedview`, `collapselines`, `expandelines`, `contextsize N`,
`ignorewhitespace`, `ignorecase`, `lcs`, `patience` and `matchlines` (now
Smart). `saveinputs`, `tabstospaces` and `outputpath DIR` are accepted and
ignored: the result opens in the window instead of an HTML file in the browser
(Export → HTML writes one), the history keeps the inputs, and tabs follow the
tab width setting.
</details>

## Privacy and data

- Nothing is sent anywhere. The embedded browser is started with background
  networking, component updates, sync and reputation checks switched off, and
  the page is locked to its own origin by a Content-Security-Policy.
- Settings, the session and the history live in `%LOCALAPPDATA%\Differ`. Delete
  that folder to reset the app; delete the exe to uninstall.
- The executable imports only DLLs that Windows always loads from System32, so
  a DLL placed next to it (in a Downloads folder, say) is not picked up.
- Saving replaces an existing file in one step through a temporary file next
  to it, so a failed write leaves the old content in place.
- All Differ windows normally share one browser profile. A window that cannot
  attach to it (an elevated Differ next to a normal one) falls back to a second
  profile (`WebView2-alt`) and therefore shows default preferences.

## Building

Requires the MSYS2 UCRT64 toolchain (`gcc`, `windres`) in `C:\msys64\ucrt64`.

    bash build.sh          # produces dist/Differ.exe (OUT=path builds elsewhere, e.g. while the app is running)

The version is set in `src/version.h`.

### Tests

All of them run the real thing inside the WebView2 runtime. Except for the
first, they need a development window: start `dist\Differ.exe --dev-ui ui`
(or set `DIFFER_EXE` to another build) and leave it open. They need `perl` and
`git` from Git for Windows.

    bash tools/test.sh                         # engine self-tests (182 checks; no window needed)
    bash tools/uitest.sh                       # the application end to end: open, compare, options, find, merge,
                                               # undo, export, encodings, history, three-way merge, session (194 checks)
    bash tools/clitest.sh                      # the command line: hand-over between windows, --wait, merges and their
                                               # exit codes, real "git difftool" and "git mergetool" (53 checks)

Checks against git as the reference:

    bash tools/gitcheck.sh a.txt b.txt [...]   # Patience, Histogram, Myers and minimal: the same hunks as git diff?
    bash tools/gitcorpus.sh <repo> [pairs]     # the same, for the files modified by the commits of a repository
    bash tools/gitfuzz.sh [pairs] [seed]       # the same, on generated pairs (repetitive, code-like, moved blocks, large)
    bash tools/extcheck.sh <repo>              # exported patches go through "git apply" and must give the new file
                                               # byte for byte; clean three-way merges must equal "git merge-file"

### Layout

| Path | Contents |
| --- | --- |
| `src/main.cpp` | Native host: window, WebView2 bootstrap, file / dialog / PDF services, command line |
| `src/slim.cpp` | Keeps libstdc++'s exception machinery out of the binary |
| `src/version.h`, `src/app.rc`, `src/app.manifest` | Version, resources, manifest |
| `ui/diff.js` | Engine: line diffs, pairing, whole-text LCS, inline diff, patch export, three-way merge, transforms |
| `ui/highlight.js` | Syntax highlighter |
| `ui/editor.js` | Editor component (textarea over a rendered backdrop) |
| `ui/diffview.js` | Diff renderer (lazy chunks, overview strip, find, static export) |
| `ui/merge.js` | Three-way merge view |
| `ui/app.js`, `ui/core.js`, `ui/app.css`, `ui/index.html` | Application shell and styling |
| `ui/tests.js`, `ui/tests.html` | Engine self-tests |
| `tools/` | Build helpers (`pack.c`, `mkicon.c`), the test scripts and their helpers |

Development: `dist\Differ.exe --dev-ui ui` serves the UI from the `ui` folder
(reload with `location.reload()` in DevTools, F12) and uses a separate profile.

## Notes on the design

- The UI is HTML/CSS/JS rendered by the system WebView2, which keeps the
  executable small. The loader normally shipped as `WebView2Loader.dll` is
  implemented in `main.cpp`, so the app really is a single file. The UI files
  are stored in it uncompressed: compressing them saved 280 KB, but a program
  that unpacks an opaque block when it starts is what antivirus heuristics
  take for packed malware.
- Comparisons run in a Web Worker; the window stays responsive on large
  inputs. One comparison runs at a time, the tab in front first.
- Line diff algorithms: Myers' O(ND) in linear space, Patience and Histogram,
  re-implemented in JavaScript after git's xdiff: the same dropping of lines
  that are too common to anchor on, the same cut-off heuristics, the same
  change-block sliding ("indent heuristic"), and Histogram's second look at
  groups that sliding merged. Compared hunk by hunk with
  `git diff --diff-algorithm=...` (git 2.55) the result was identical on every
  pair tried: 830 modified files from the history of jq, Flask and Express and
  420 generated pairs, four algorithms each. (Compare with git at its normal
  context: with `-U0` git first drops the common end of the files, which can
  change what Patience and Histogram anchor on.) The rows show exactly the
  matches the algorithm made: inside a changed block lines are only paired to
  show what was edited.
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
  Where both it and `git merge-file` merge without a conflict, the results
  were identical on every real merge tried.
- A side has one kind of line end, the one it is saved with: a file with
  mixed line ends is saved in the style most of its lines had, and the app
  says so when it does.

## Third-party material

- `third_party/webview2/` - Microsoft WebView2 SDK headers (BSD-3-Clause, see the LICENSE file there)
- Colour values follow the Radix Colors scales (MIT)
- The gear icon is from Feather Icons (MIT)
