# Changes

## 1.3.1

- Some antivirus programs removed `Differ.exe` as a suspected threat. The user
  interface is now stored in the executable as plain text instead of a
  compressed block that was unpacked at start-up (the look of a packed
  program), the decompression library is no longer loaded, and the file
  carries complete version information. The executable is 640 KB instead of 320 KB.

## 1.3.0

Tests
- End-to-end test of the application (`tools/uitest.sh`) and of the command
  line, including real `git difftool` and `git mergetool` runs (`tools/clitest.sh`).
- Engine properties checked over every algorithm, ignore option and precision.

Fixed
- Saving could still truncate the old file when the disk was full, and cut
  hard links. It now never touches the old file before the new content is
  safely written, and writes linked files in place.
- Very large changed regions: lines past the first hundred of a block were no
  longer paired with their counterparts.
- A comparison in one tab could wait for a long one in another tab; closing a
  tab did not stop its comparison.
- Undo could put one file's text under another file's name.
- A merge with an unreadable input looked like "everything was deleted".
- Edits to files over 3 MB were lost on restart.
- Format JSON rounded large numbers.
- Launches handed over while the window was closing were lost.
- Restored windows grew or shrank on monitors with different scaling.
- The editors spell-checked code.

Changed
- Closing a merge with decisions made asks first.
- Dialogs take the keyboard focus.
- Saving says when it had to unify mixed line ends or switch to UTF-8.
- Preferences changed in one window reach the others.
- Files from the temp folder are not listed as recent.
- The executable imports only DLLs that Windows loads from System32.
- The window recovers by itself when its browser process dies.
- The session stores one text per side and rewrites only what changed.

## 1.2.2

- Files from several launches in quick succession are no longer dropped.
- An incomplete merge command line reports failure.
- Inline highlighting no longer marks the unchanged rest of a line.
- Comparisons of different tabs no longer cancel each other.
- Find follows a new result; a long selection survives scrolling.

## 1.2.1

- Patience, Histogram and Myers give the same hunks as git; Minimal (LCS)
  compares the whole text character by character.
- Exported patches are exact, including CRLF line ends and a missing final newline.
- Options on the command line for one comparison.
