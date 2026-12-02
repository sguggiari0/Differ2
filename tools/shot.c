// Dev helper: capture a single top-level window (not the whole screen) to a PNG.
//   shot <title-substring> <out.png> [--list] [--client]
// Instead of a title: "class:<window class>", "pid:<process id>" or "hwnd:<handle>".
// Also supports basic input for UI testing:
//   shot <title> click <x> <y>        (client coords of the window, physical px)
//   shot <title> key <vk> [mods]      (mods: c=ctrl s=shift a=alt)
//   shot <title> text "<string>"
//   shot <title> size <w> <h>
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>
#include <string.h>

typedef struct { UINT32 GdiplusVersion; void* cb; BOOL a; BOOL b; } GdiplusStartupInput;
int __stdcall GdiplusStartup(ULONG_PTR*, const GdiplusStartupInput*, void*);
int __stdcall GdipCreateBitmapFromHBITMAP(HBITMAP, HPALETTE, void**);
int __stdcall GdipSaveImageToFile(void*, const WCHAR*, const CLSID*, const void*);
int __stdcall GdipDisposeImage(void*);

static wchar_t g_needle[512];
static HWND g_found;
static int g_list;

static BOOL CALLBACK enum_proc(HWND h, LPARAM lp) {
  (void)lp;
  if (!IsWindowVisible(h)) return TRUE;
  wchar_t t[512];
  int n = GetWindowTextW(h, t, 511);
  if (n <= 0) return TRUE;
  if (g_list) {
    RECT r; GetWindowRect(h, &r);
    wprintf(L"%p  [%ld,%ld %ldx%ld]  %ls\n", (void*)h, r.left, r.top, r.right - r.left, r.bottom - r.top, t);
    return TRUE;
  }
  wchar_t lt[512];
  wcscpy(lt, t);
  CharLowerW(lt);
  int match;
  if (!wcsncmp(g_needle, L"class:", 6)) {
    // "class:<window class>" selects by class, so look-alike titles of other instances never match
    wchar_t cls[128];
    GetClassNameW(h, cls, 127);
    CharLowerW(cls);
    match = !wcscmp(cls, g_needle + 6);
  } else if (!wcsncmp(g_needle, L"pid:", 4)) {
    // "pid:<process id>" selects a window of one process (a message box of a program the test started)
    DWORD pid = 0;
    GetWindowThreadProcessId(h, &pid);
    match = pid == (DWORD)_wtoi(g_needle + 4);
  } else {
    match = wcsstr(lt, g_needle) != NULL;
  }
  if (match) {
    RECT r; GetWindowRect(h, &r);
    if (r.right - r.left > 100 && r.bottom - r.top > 100) { g_found = h; return FALSE; }
  }
  return TRUE;
}

static HWND deepest_child(HWND top) {
  // Chromium/WebView2 input goes to the deepest "Chrome_RenderWidgetHostHWND" child if present.
  HWND best = NULL;
  HWND c = NULL;
  HWND stack[64]; int sp = 0;
  stack[sp++] = top;
  while (sp) {
    HWND p = stack[--sp];
    c = NULL;
    while ((c = FindWindowExW(p, c, NULL, NULL)) != NULL) {
      wchar_t cls[128]; GetClassNameW(c, cls, 127);
      if (wcsstr(cls, L"Chrome_RenderWidgetHostHWND")) best = c;
      if (sp < 63) stack[sp++] = c;
    }
  }
  return best ? best : top;
}

static DWORD g_popupPid;
static HWND g_popup, g_selfTop;
// Finds a popup (context menu, tooltip...) that belongs to the app's own browser process.
static BOOL CALLBACK popup_proc(HWND w, LPARAM lp) {
  (void)lp;
  if (w == g_selfTop || !IsWindowVisible(w)) return TRUE;
  DWORD pid = 0;
  GetWindowThreadProcessId(w, &pid);
  if (pid != g_popupPid) return TRUE;
  RECT r; GetWindowRect(w, &r);
  if (r.right - r.left < 20 || r.bottom - r.top < 20) return TRUE;
  g_popup = w;
  return FALSE;
}

int wmain(int argc, wchar_t** argv) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (argc >= 2 && !wcscmp(argv[1], L"--list")) { g_list = 1; EnumWindows(enum_proc, 0); return 0; }
  if (argc < 3) { fwprintf(stderr, L"usage: shot <title-substr> <out.png>|click x y|key vk [mods]|text str|size w h\n"); return 2; }
  wcsncpy(g_needle, argv[1], 511);
  CharLowerW(g_needle);
  if (!wcsncmp(g_needle, L"hwnd:", 5)) g_found = (HWND)(ULONG_PTR)wcstoull(g_needle + 5, NULL, 16);   // exact handle from --list
  else EnumWindows(enum_proc, 0);
  if (!g_found) { fwprintf(stderr, L"window not found\n"); return 1; }
  HWND h = g_found;

  if (!wcscmp(argv[2], L"close")) { PostMessageW(h, WM_CLOSE, 0, 0); return 0; }
  if (!wcscmp(argv[2], L"rclick") && argc >= 5) {
    // Right click delivered as window messages to this app only (client coords).
    POINT p = { _wtoi(argv[3]), _wtoi(argv[4]) };
    ClientToScreen(h, &p);
    HWND t = deepest_child(h);
    ScreenToClient(t, &p);
    LPARAM lp = MAKELPARAM(p.x, p.y);
    PostMessageW(t, WM_MOUSEMOVE, 0, lp);
    PostMessageW(t, WM_RBUTTONDOWN, MK_RBUTTON, lp);
    PostMessageW(t, WM_RBUTTONUP, 0, lp);
    return 0;
  }
  if (!wcscmp(argv[2], L"popup") && argc >= 4) {
    // Capture a popup window owned by this app's browser process (never the screen).
    g_selfTop = h;
    GetWindowThreadProcessId(deepest_child(h), &g_popupPid);
    EnumWindows(popup_proc, 0);
    if (!g_popup) { fwprintf(stderr, L"no popup\n"); return 1; }
    h = g_popup;
    argv[2] = argv[3];
  }
  if (!wcscmp(argv[2], L"setpath") && argc >= 4) {
    // Fill the file-name box of a common file dialog and press its default button.
    HWND edit = NULL, stack[256]; int sp = 0;
    stack[sp++] = h;
    while (sp && !edit) {
      HWND p = stack[--sp], c = NULL;
      while ((c = FindWindowExW(p, c, NULL, NULL)) != NULL) {
        wchar_t cls[64]; GetClassNameW(c, cls, 63);
        if (!wcscmp(cls, L"Edit") && IsWindowVisible(c)) { edit = c; break; }
        if (sp < 255) stack[sp++] = c;
      }
    }
    if (!edit) { fwprintf(stderr, L"no edit box\n"); return 1; }
    SendMessageW(edit, WM_SETTEXT, 0, (LPARAM)argv[3]);
    Sleep(150);
    PostMessageW(h, WM_COMMAND, MAKEWPARAM(IDOK, BN_CLICKED), (LPARAM)GetDlgItem(h, IDOK));
    return 0;
  }
  if (!wcscmp(argv[2], L"rect")) {
    RECT wr; GetWindowRect(h, &wr);
    wprintf(L"%ld %ld %ld %ld %ls\n", wr.left, wr.top, wr.right - wr.left, wr.bottom - wr.top, IsZoomed(h) ? L"maximized" : L"normal");
    return 0;
  }
  if ((!wcscmp(argv[2], L"drag") || !wcscmp(argv[2], L"dblclick")) && argc >= 5) {
    // Real mouse input (window-relative coords): press at (x1,y1), move to (x2,y2), release.
    int dbl = !wcscmp(argv[2], L"dblclick");
    RECT wr; GetWindowRect(h, &wr);
    int x1 = wr.left + _wtoi(argv[3]), y1 = wr.top + _wtoi(argv[4]);
    int x2 = dbl ? x1 : wr.left + _wtoi(argv[5]), y2 = dbl ? y1 : wr.top + _wtoi(argv[6]);
    POINT saved; GetCursorPos(&saved);
    SetForegroundWindow(h);
    Sleep(150);
    SetCursorPos(x1, y1);
    Sleep(120);
    INPUT in = { 0 };
    in.type = INPUT_MOUSE;
    if (dbl) {
      for (int i = 0; i < 2; ++i) {
        in.mi.dwFlags = MOUSEEVENTF_LEFTDOWN; SendInput(1, &in, sizeof(in));
        in.mi.dwFlags = MOUSEEVENTF_LEFTUP; SendInput(1, &in, sizeof(in));
        Sleep(60);
      }
    } else {
      in.mi.dwFlags = MOUSEEVENTF_LEFTDOWN; SendInput(1, &in, sizeof(in));
      for (int i = 1; i <= 12; ++i) {
        Sleep(25);
        SetCursorPos(x1 + (x2 - x1) * i / 12, y1 + (y2 - y1) * i / 12);
        in.mi.dwFlags = MOUSEEVENTF_MOVE; in.mi.dx = 0; in.mi.dy = 0; SendInput(1, &in, sizeof(in));
      }
      Sleep(80);
      in.mi.dwFlags = MOUSEEVENTF_LEFTUP; SendInput(1, &in, sizeof(in));
    }
    Sleep(150);
    SetCursorPos(saved.x, saved.y);
    return 0;
  }
  if (!wcscmp(argv[2], L"size") && argc >= 5) {
    SetWindowPos(h, NULL, 0, 0, _wtoi(argv[3]), _wtoi(argv[4]), SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
    return 0;
  }
  if (!wcscmp(argv[2], L"click") && argc >= 5) {
    int x = _wtoi(argv[3]), y = _wtoi(argv[4]);
    POINT p = { x, y };
    ClientToScreen(h, &p);
    HWND t = deepest_child(h);
    ScreenToClient(t, &p);
    LPARAM lp = MAKELPARAM(p.x, p.y);
    PostMessageW(t, WM_MOUSEMOVE, 0, lp);
    PostMessageW(t, WM_LBUTTONDOWN, MK_LBUTTON, lp);
    PostMessageW(t, WM_LBUTTONUP, 0, lp);
    return 0;
  }
  if (!wcscmp(argv[2], L"key") && argc >= 4) {
    HWND t = deepest_child(h);
    UINT vk = (UINT)wcstoul(argv[3], NULL, 0);
    const wchar_t* mods = argc >= 5 ? argv[4] : L"";
    BYTE ks[256]; (void)ks;
    if (wcschr(mods, L'c')) PostMessageW(t, WM_KEYDOWN, VK_CONTROL, 0);
    if (wcschr(mods, L's')) PostMessageW(t, WM_KEYDOWN, VK_SHIFT, 0);
    int reps = argc >= 6 ? _wtoi(argv[5]) : 1;
    for (int i = 0; i < reps; ++i) {
      PostMessageW(t, WM_KEYDOWN, vk, 0);
      PostMessageW(t, WM_KEYUP, vk, 0xC0000001);
      if (i % 50 == 49) Sleep(30);
    }
    if (wcschr(mods, L's')) PostMessageW(t, WM_KEYUP, VK_SHIFT, 0xC0000001);
    if (wcschr(mods, L'c')) PostMessageW(t, WM_KEYUP, VK_CONTROL, 0xC0000001);
    return 0;
  }
  if (!wcscmp(argv[2], L"text") && argc >= 4) {
    HWND t = deepest_child(h);
    for (const wchar_t* p = argv[3]; *p; ++p) PostMessageW(t, WM_CHAR, *p, 0);
    return 0;
  }

  RECT r;
  GetWindowRect(h, &r);
  int w = r.right - r.left, ht = r.bottom - r.top;
  HDC screen = GetDC(NULL);
  HDC mem = CreateCompatibleDC(screen);
  HBITMAP bmp = CreateCompatibleBitmap(screen, w, ht);
  HGDIOBJ old = SelectObject(mem, bmp);
  BOOL ok = PrintWindow(h, mem, 2 /*PW_RENDERFULLCONTENT*/);
  SelectObject(mem, old);
  if (!ok) { fwprintf(stderr, L"PrintWindow failed\n"); return 1; }

  if (!wcscmp(argv[2], L"px")) {
    SelectObject(mem, bmp);
    for (int a = 3; a < argc; ++a) {
      int x = 0, y = 0, rw = 1, rh = 1;
      swscanf(argv[a], L"%d,%d,%d,%d", &x, &y, &rw, &rh);
      // dominant colour + most saturated colour in the region
      unsigned best = 0, bestc = 0, satc = 0; int bestsat = -1;
      static unsigned cols[4096]; static unsigned cnts[4096]; int nc = 0;
      for (int yy = y; yy < y + rh; ++yy) for (int xx = x; xx < x + rw; ++xx) {
        COLORREF c = GetPixel(mem, xx, yy);
        int r_ = GetRValue(c), g_ = GetGValue(c), b_ = GetBValue(c);
        int mx = r_ > g_ ? (r_ > b_ ? r_ : b_) : (g_ > b_ ? g_ : b_);
        int mn = r_ < g_ ? (r_ < b_ ? r_ : b_) : (g_ < b_ ? g_ : b_);
        if (mx - mn > bestsat) { bestsat = mx - mn; satc = c; }
        int i; for (i = 0; i < nc; ++i) if (cols[i] == c) { cnts[i]++; break; }
        if (i == nc && nc < 4096) { cols[nc] = c; cnts[nc++] = 1; }
      }
      for (int i = 0; i < nc; ++i) if (cnts[i] > best) { best = cnts[i]; bestc = cols[i]; }
      wprintf(L"%ls  dominant #%02x%02x%02x  saturated #%02x%02x%02x\n", argv[a], GetRValue(bestc), GetGValue(bestc), GetBValue(bestc), GetRValue(satc), GetGValue(satc), GetBValue(satc));
    }
    return 0;
  }

  ULONG_PTR tok; GdiplusStartupInput in = { 1, NULL, FALSE, FALSE };
  GdiplusStartup(&tok, &in, NULL);
  void* gbmp = NULL;
  GdipCreateBitmapFromHBITMAP(bmp, NULL, &gbmp);
  CLSID png = { 0x557CF406, 0x1A04, 0x11D3, { 0x9A, 0x73, 0x00, 0x00, 0xF8, 0x1E, 0xF3, 0x2E } };
  int st = GdipSaveImageToFile(gbmp, argv[2], &png, NULL);
  GdipDisposeImage(gbmp);
  DeleteObject(bmp); DeleteDC(mem); ReleaseDC(NULL, screen);
  if (st != 0) { fwprintf(stderr, L"save failed %d\n", st); return 1; }
  wprintf(L"saved %ls (%dx%d)\n", argv[2], w, ht);
  return 0;
}
