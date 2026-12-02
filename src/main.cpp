// Differ - native host.
//
// A small Win32 window that hosts the system WebView2 runtime and serves the
// embedded UI from memory. No network access, no telemetry, no installer.
//
// The page talks to the host in two ways:
//   * fetch("https://differ.localhost/api/...")  - request/response calls
//   * chrome.webview.postMessage("verb[:arg]")   - fire-and-forget commands

#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <windowsx.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <shlwapi.h>
#include <dwmapi.h>
#include <objbase.h>
#include <compressapi.h>

#include <functional>
#include <string>
#include <vector>

#include "WebView2.h"

#include "version.h"

namespace {

const wchar_t kAppName[] = L"Differ";
const wchar_t kOrigin[] = L"https://differ.localhost";
const wchar_t kWebViewGuid[] = L"{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

enum : UINT { WM_APP_TASK = WM_APP + 1 };
enum : ULONG_PTR { COPYDATA_OPEN = 0x4F50454E, COPYDATA_EVAL = 0x4556414C };
enum : UINT_PTR { TIMER_CLOSE = 1, TIMER_CACHE = 2 };

// ---------------------------------------------------------------- utilities

template <class T>
class Ptr {
 public:
  Ptr() = default;
  Ptr(T* p) : p_(p) { if (p_) p_->AddRef(); }
  Ptr(const Ptr& o) : p_(o.p_) { if (p_) p_->AddRef(); }
  Ptr(Ptr&& o) noexcept : p_(o.p_) { o.p_ = nullptr; }
  ~Ptr() { reset(); }
  Ptr& operator=(const Ptr& o) {
    if (o.p_) o.p_->AddRef();
    reset();
    p_ = o.p_;
    return *this;
  }
  Ptr& operator=(Ptr&& o) noexcept {
    if (this != &o) { reset(); p_ = o.p_; o.p_ = nullptr; }
    return *this;
  }
  static Ptr attach(T* p) { Ptr r; r.p_ = p; return r; }
  T* operator->() const { return p_; }
  T* get() const { return p_; }
  T** put() { reset(); return &p_; }
  void reset() { if (p_) { p_->Release(); p_ = nullptr; } }
  explicit operator bool() const { return p_ != nullptr; }
  template <class U>
  Ptr<U> as(REFIID iid) const {
    Ptr<U> r;
    if (p_) p_->QueryInterface(iid, reinterpret_cast<void**>(r.put()));
    return r;
  }

 private:
  T* p_ = nullptr;
};

// Generic COM callback: implements any WebView2 "Invoke(args...)" handler.
template <class I, class... A>
class Callback final : public I {
 public:
  using Fn = std::function<HRESULT(A...)>;
  Callback(REFIID iid, Fn fn) : iid_(iid), fn_(std::move(fn)) {}
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, iid_)) {
      *ppv = static_cast<I*>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&rc_); }
  ULONG STDMETHODCALLTYPE Release() override {
    ULONG r = InterlockedDecrement(&rc_);
    if (!r) delete this;
    return r;
  }
  HRESULT STDMETHODCALLTYPE Invoke(A... a) override { return fn_(a...); }

 private:
  virtual ~Callback() = default;
  IID iid_;
  Fn fn_;
  LONG rc_ = 1;
};

template <class I, class... A>
Ptr<I> cb(REFIID iid, typename Callback<I, A...>::Fn fn) {
  return Ptr<I>::attach(new Callback<I, A...>(iid, std::move(fn)));
}

struct CoStr {
  LPWSTR p = nullptr;
  ~CoStr() { if (p) CoTaskMemFree(p); }
  LPWSTR* operator&() { return &p; }
  std::wstring str() const { return p ? std::wstring(p) : std::wstring(); }
};

std::wstring widen(const char* s, int n = -1) {
  if (!s || n == 0) return {};
  int len = MultiByteToWideChar(CP_UTF8, 0, s, n, nullptr, 0);
  if (len <= 0) return {};
  std::wstring w(static_cast<size_t>(len), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s, n, &w[0], len);
  if (n == -1 && !w.empty() && w.back() == L'\0') w.pop_back();
  return w;
}

std::string narrow(const std::wstring& w) {
  if (w.empty()) return {};
  int len = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
  std::string s(static_cast<size_t>(len), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), &s[0], len, nullptr, nullptr);
  return s;
}

bool startsWith(const std::wstring& s, const wchar_t* prefix) {
  size_t n = wcslen(prefix);
  return s.size() >= n && s.compare(0, n, prefix) == 0;
}

std::wstring jsonStr(const std::wstring& s) {
  std::wstring o;
  o.reserve(s.size() + 2);
  o.push_back(L'"');
  for (wchar_t c : s) {
    switch (c) {
      case L'"': o += L"\\\""; break;
      case L'\\': o += L"\\\\"; break;
      case L'\n': o += L"\\n"; break;
      case L'\r': o += L"\\r"; break;
      case L'\t': o += L"\\t"; break;
      default:
        if (c < 0x20) {
          wchar_t buf[8];
          wsprintfW(buf, L"\\u%04x", static_cast<unsigned>(c));
          o += buf;
        } else {
          o.push_back(c);
        }
    }
  }
  o.push_back(L'"');
  return o;
}

std::wstring jsonArray(const std::vector<std::wstring>& items) {
  std::wstring o = L"[";
  for (size_t i = 0; i < items.size(); ++i) {
    if (i) o.push_back(L',');
    o += jsonStr(items[i]);
  }
  o.push_back(L']');
  return o;
}

int hexVal(wchar_t c) {
  if (c >= L'0' && c <= L'9') return c - L'0';
  if (c >= L'a' && c <= L'f') return c - L'a' + 10;
  if (c >= L'A' && c <= L'F') return c - L'A' + 10;
  return -1;
}

std::wstring urlDecode(const std::wstring& s) {
  std::string bytes;
  bytes.reserve(s.size());
  for (size_t i = 0; i < s.size(); ++i) {
    wchar_t c = s[i];
    if (c == L'%' && i + 2 < s.size() + 0 && hexVal(s[i + 1]) >= 0 && hexVal(s[i + 2]) >= 0) {
      bytes.push_back(static_cast<char>(hexVal(s[i + 1]) * 16 + hexVal(s[i + 2])));
      i += 2;
    } else if (c < 0x80) {
      bytes.push_back(static_cast<char>(c));
    } else {
      bytes += narrow(std::wstring(1, c));
    }
  }
  return widen(bytes.data(), static_cast<int>(bytes.size()));
}

std::wstring queryParam(const std::wstring& query, const wchar_t* key) {
  size_t klen = wcslen(key);
  size_t pos = 0;
  while (pos < query.size()) {
    size_t amp = query.find(L'&', pos);
    if (amp == std::wstring::npos) amp = query.size();
    if (amp - pos > klen && query.compare(pos, klen, key) == 0 && query[pos + klen] == L'=')
      return urlDecode(query.substr(pos + klen + 1, amp - pos - klen - 1));
    pos = amp + 1;
  }
  return {};
}

std::wstring lower(std::wstring s) {
  if (!s.empty()) CharLowerBuffW(&s[0], static_cast<DWORD>(s.size()));
  return s;
}

// System DLLs that are not on Windows' list of "known DLLs" would, as ordinary
// imports, be looked for next to Differ.exe first - where anybody can put a
// file of that name (think of a Downloads folder). They are loaded from
// System32 by name instead, and the program imports nothing of theirs.
template <typename Fn>
Fn sysProc(const wchar_t* dll, const char* name) {
  HMODULE mod = LoadLibraryExW(dll, nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
  return mod ? reinterpret_cast<Fn>(reinterpret_cast<void*>(GetProcAddress(mod, name))) : nullptr;
}

// Dark or light window frame (title bar buttons, border) to go with the theme.
void setDarkFrame(HWND hwnd, BOOL dark) {
  using Fn = HRESULT(WINAPI*)(HWND, DWORD, LPCVOID, DWORD);
  static Fn fn = sysProc<Fn>(L"dwmapi.dll", "DwmSetWindowAttribute");
  if (fn) fn(hwnd, 20 /*DWMWA_USE_IMMERSIVE_DARK_MODE*/, &dark, sizeof(dark));
}

std::wstring fullPath(const std::wstring& p) {
  wchar_t buf[MAX_PATH * 4];
  DWORD n = GetFullPathNameW(p.c_str(), ARRAYSIZE(buf), buf, nullptr);
  if (n == 0 || n >= ARRAYSIZE(buf)) return p;
  return std::wstring(buf, n);
}

// Prefix long absolute paths so Win32 file APIs accept them.
std::wstring apiPath(const std::wstring& p) {
  if (p.size() < MAX_PATH - 12 || startsWith(p, L"\\\\?\\")) return p;
  if (startsWith(p, L"\\\\")) return L"\\\\?\\UNC\\" + p.substr(2);
  return L"\\\\?\\" + p;
}

std::wstring appDataDir() {
  static std::wstring dir;
  if (dir.empty()) {
    PWSTR base = nullptr;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_CREATE, nullptr, &base))) {
      dir = std::wstring(base) + L"\\Differ";
      CoTaskMemFree(base);
    } else {
      wchar_t tmp[MAX_PATH];
      GetTempPathW(MAX_PATH, tmp);
      dir = std::wstring(tmp) + L"Differ";
    }
    CreateDirectoryW(dir.c_str(), nullptr);
  }
  return dir;
}

bool readFile(const std::wstring& path, std::vector<BYTE>& out, ULONGLONG maxSize, DWORD* err) {
  HANDLE h = CreateFileW(apiPath(path).c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                         nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
  if (h == INVALID_HANDLE_VALUE) { if (err) *err = GetLastError(); return false; }
  LARGE_INTEGER size;
  if (!GetFileSizeEx(h, &size)) { if (err) *err = GetLastError(); CloseHandle(h); return false; }
  if (static_cast<ULONGLONG>(size.QuadPart) > maxSize) { if (err) *err = ERROR_FILE_TOO_LARGE; CloseHandle(h); return false; }
  out.resize(static_cast<size_t>(size.QuadPart));
  size_t done = 0;
  while (done < out.size()) {
    DWORD chunk = static_cast<DWORD>(std::min<size_t>(out.size() - done, 16u << 20));
    DWORD got = 0;
    if (!ReadFile(h, out.data() + done, chunk, &got, nullptr)) { if (err) *err = GetLastError(); CloseHandle(h); return false; }
    if (got == 0) break;
    done += got;
  }
  out.resize(done);
  CloseHandle(h);
  return true;
}

enum class Written { Ok, CannotCreate, Failed };

// attrs: CREATE_ALWAYS wants the hidden / system attributes of an existing file repeated.
Written writeRaw(const std::wstring& target, const BYTE* data, size_t size, DWORD attrs, bool flush, DWORD* err) {
  HANDLE h = CreateFileW(target.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, attrs, nullptr);
  if (h == INVALID_HANDLE_VALUE) { if (err) *err = GetLastError(); return Written::CannotCreate; }
  size_t done = 0;
  bool ok = true;
  while (done < size) {
    DWORD chunk = static_cast<DWORD>(std::min<size_t>(size - done, 16u << 20));
    DWORD wrote = 0;
    if (!WriteFile(h, data + done, chunk, &wrote, nullptr)) { if (err) *err = GetLastError(); ok = false; break; }
    done += wrote;
  }
  if (ok && flush && !FlushFileBuffers(h)) { if (err) *err = GetLastError(); ok = false; }
  CloseHandle(h);
  return ok ? Written::Ok : Written::Failed;
}

// How many names (hard links) a file has; 1 when that cannot be told.
DWORD linkCount(const std::wstring& target) {
  HANDLE h = CreateFileW(target.c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
                         FILE_FLAG_BACKUP_SEMANTICS, nullptr);
  if (h == INVALID_HANDLE_VALUE) return 1;
  BY_HANDLE_FILE_INFORMATION info{};
  DWORD n = GetFileInformationByHandle(h, &info) ? info.nNumberOfLinks : 1;
  CloseHandle(h);
  return n;
}

// Saves a file. An existing one is replaced in one step, through a temporary
// file next to it: a write that fails half way (disk full, share gone) leaves
// the old content as it was. A file that is more than a plain file - a link
// to another one, or one of several hard links - is written in place instead,
// because replacing it would cut the link.
bool writeFile(const std::wstring& path, const BYTE* data, size_t size, DWORD* err) {
  std::wstring target = apiPath(path);
  DWORD attrs = GetFileAttributesW(target.c_str());
  if (attrs == INVALID_FILE_ATTRIBUTES || (attrs & FILE_ATTRIBUTE_DIRECTORY)) {
    return writeRaw(target, data, size, FILE_ATTRIBUTE_NORMAL, false, err) == Written::Ok;
  }
  DWORD keep = attrs & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM);
  DWORD inPlace = keep ? keep : FILE_ATTRIBUTE_NORMAL;
  if ((attrs & FILE_ATTRIBUTE_REPARSE_POINT) || linkCount(target) > 1) {
    return writeRaw(target, data, size, inPlace, false, err) == Written::Ok;
  }
  std::wstring tmp = target + L".differ-tmp";
  Written w = writeRaw(tmp, data, size, FILE_ATTRIBUTE_NORMAL, true, err);
  if (w == Written::Failed) { DeleteFileW(tmp.c_str()); return false; }   // the old file has not been touched
  if (w == Written::CannotCreate) {
    // no temporary file possible here (folder not writable, name taken): write in place
    return writeRaw(target, data, size, inPlace, false, err) == Written::Ok;
  }
  if (ReplaceFileW(target.c_str(), tmp.c_str(), nullptr, REPLACEFILE_IGNORE_MERGE_ERRORS, nullptr, nullptr)) return true;
  DWORD e = GetLastError();
  if (e == ERROR_UNABLE_TO_MOVE_REPLACEMENT || e == ERROR_UNABLE_TO_MOVE_REPLACEMENT_2) {
    // the old file is already out of the way: finish the job
    if (MoveFileExW(tmp.c_str(), target.c_str(), MOVEFILE_REPLACE_EXISTING)) return true;
    if (err) *err = GetLastError();
    return false;   // the new content stays in "<name>.differ-tmp"
  }
  // The old file is still in place (it is open in another program, or files
  // cannot be replaced on this volume): drop the temporary file and write in place.
  DeleteFileW(tmp.c_str());
  return writeRaw(target, data, size, inPlace, false, err) == Written::Ok;
}

std::wstring errorText(DWORD code) {
  wchar_t buf[512];
  DWORD n = FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, nullptr, code, 0, buf, ARRAYSIZE(buf), nullptr);
  while (n && (buf[n - 1] == L'\r' || buf[n - 1] == L'\n' || buf[n - 1] == L' ' || buf[n - 1] == L'.')) --n;
  if (!n) { wsprintfW(buf, L"error %lu", code); return buf; }
  return std::wstring(buf, n);
}

// ------------------------------------------------------------------- state

HWND g_hwnd;
HINSTANCE g_inst;
Ptr<ICoreWebView2Environment> g_env;
Ptr<ICoreWebView2Controller> g_ctrl;
Ptr<ICoreWebView2> g_wv;

bool g_dev = false;            // --dev-ui / --devtools: enables DevTools + eval channel
std::wstring g_devUiDir;       // serve UI from this folder instead of the embedded archive
std::wstring g_reportPath;     // --run-tests <file>
std::wstring g_startPage = L"/index.html";
std::vector<std::wstring> g_startFiles;
std::wstring g_title;         // --title: label for the comparison opened from the command line
std::wstring g_openOpts;      // display and diff options given on the command line, as the inside of a JSON object

// Adds "key":value to a JSON object under construction.
void addOpt(std::wstring& o, const wchar_t* key, const std::wstring& jsonValue) {
  if (!o.empty()) o.push_back(L',');
  o += L"\"";
  o += key;
  o += L"\":";
  o += jsonValue;
}

// Merge request from an external tool (git mergetool, Fork, ...).
struct MergeArgs {
  bool on = false;
  std::wstring base, local, remote, output;
} g_merge;
bool g_transient = false;     // window opened on behalf of a caller that waits for it: no session, no forwarding
int g_exitCode = 0;           // what the caller gets back (a merge reports 0 only once the result was saved)

// Files handed over by a caller are read right away: tools such as git or
// Fork delete their temporary files as soon as the process they started returns.
// The copy is handed out once, to the read that follows; one that is never
// asked for is dropped after a while.
struct CachedFile {
  std::wstring key;
  std::vector<BYTE> data;
  ULONGLONG born;
};
std::vector<CachedFile> g_fileCache;
const ULONGLONG kCacheLifeMs = 120000;
std::vector<std::wstring> g_granted;  // paths the user picked (lower-case)

bool g_pageReady = false;
std::vector<std::wstring> g_pendingOpen;   // "open" messages from other launches that arrived before the page was ready
bool g_closeConfirmed = false;
bool g_closing = false;       // the page has been asked to wrap up: the window is about to go
bool g_dark = false;
COLORREF g_bg = RGB(0xee, 0xf1, 0xf0);
bool g_lastMaximized = false;
bool g_restoring = false;     // the saved window placement is being applied
// The browser profile is normally shared by every Differ window. Attaching to
// it fails when the process that owns it runs in a different security context
// (for instance an elevated Differ next to a normal one); such a window then
// gets a profile of its own instead of an error.
bool g_altProfile = false;
void startWebView();
void restartWebView();

std::vector<std::function<void()>> g_tasks;

void postTask(std::function<void()> fn) {
  g_tasks.push_back(std::move(fn));
  PostMessageW(g_hwnd, WM_APP_TASK, 0, 0);
}

void grant(const std::wstring& path) {
  std::wstring l = lower(fullPath(path));
  for (auto& g : g_granted) if (g == l) return;
  g_granted.push_back(l);
}

bool isGranted(const std::wstring& path) {
  std::wstring l = lower(fullPath(path));
  for (auto& g : g_granted) if (g == l) return true;
  return false;
}

void postJson(const std::wstring& json) {
  if (g_wv && g_pageReady) g_wv->PostWebMessageAsJson(json.c_str());
}

// active: 1 / 0 when the caller knows (WM_ACTIVATE says so before the foreground window has changed), -1 to look it up.
void sendWindowState(int active = -1) {
  if (active < 0) active = GetForegroundWindow() == g_hwnd;
  std::wstring j = L"{\"type\":\"win\",\"maximized\":";
  j += IsZoomed(g_hwnd) ? L"true" : L"false";
  j += L",\"active\":";
  j += active ? L"true" : L"false";
  j += L"}";
  postJson(j);
}

// ------------------------------------------------------- embedded UI archive

struct Asset {
  std::string name;  // e.g. "index.html"
  const BYTE* data;
  size_t size;
};
std::vector<Asset> g_assets;
std::vector<BYTE> g_assetBlob;

// Archive layout: "DPK1" u32 rawSize, then LZMS-compressed payload:
//   u32 count, then per entry: u16 nameLen, name bytes, u32 size, data bytes.
void loadAssets() {
  HRSRC res = FindResourceW(g_inst, MAKEINTRESOURCEW(1), RT_RCDATA);
  if (!res) return;
  HGLOBAL hg = LoadResource(g_inst, res);
  const BYTE* p = static_cast<const BYTE*>(LockResource(hg));
  DWORD size = SizeofResource(g_inst, res);
  if (!p || size < 8 || memcmp(p, "DPK1", 4) != 0) return;
  DWORD rawSize;
  memcpy(&rawSize, p + 4, 4);
  g_assetBlob.resize(rawSize);
  using CreateFn = BOOL(WINAPI*)(DWORD, void*, DECOMPRESSOR_HANDLE*);
  using DecompressFn = BOOL(WINAPI*)(DECOMPRESSOR_HANDLE, LPCVOID, SIZE_T, PVOID, SIZE_T, PSIZE_T);
  using CloseFn = BOOL(WINAPI*)(DECOMPRESSOR_HANDLE);
  auto createDecompressor = sysProc<CreateFn>(L"cabinet.dll", "CreateDecompressor");
  auto decompress = sysProc<DecompressFn>(L"cabinet.dll", "Decompress");
  auto closeDecompressor = sysProc<CloseFn>(L"cabinet.dll", "CloseDecompressor");
  if (!createDecompressor || !decompress || !closeDecompressor) return;
  DECOMPRESSOR_HANDLE dh = nullptr;
  if (!createDecompressor(COMPRESS_ALGORITHM_LZMS, nullptr, &dh)) return;
  SIZE_T got = 0;
  BOOL ok = decompress(dh, p + 8, size - 8, g_assetBlob.data(), rawSize, &got);
  closeDecompressor(dh);
  if (!ok || got != rawSize) { g_assetBlob.clear(); return; }

  const BYTE* q = g_assetBlob.data();
  const BYTE* end = q + rawSize;
  DWORD count;
  memcpy(&count, q, 4);
  q += 4;
  for (DWORD i = 0; i < count && q + 2 <= end; ++i) {
    WORD nlen;
    memcpy(&nlen, q, 2);
    q += 2;
    if (q + nlen + 4 > end) break;
    Asset a;
    a.name.assign(reinterpret_cast<const char*>(q), nlen);
    q += nlen;
    DWORD dsize;
    memcpy(&dsize, q, 4);
    q += 4;
    if (q + dsize > end) break;
    a.data = q;
    a.size = dsize;
    q += dsize;
    g_assets.push_back(std::move(a));
  }
}

const wchar_t* mimeFor(const std::wstring& path) {
  size_t dot = path.find_last_of(L'.');
  std::wstring ext = dot == std::wstring::npos ? L"" : lower(path.substr(dot + 1));
  if (ext == L"html") return L"text/html; charset=utf-8";
  if (ext == L"js") return L"text/javascript; charset=utf-8";
  if (ext == L"css") return L"text/css; charset=utf-8";
  if (ext == L"svg") return L"image/svg+xml";
  if (ext == L"json") return L"application/json; charset=utf-8";
  if (ext == L"png") return L"image/png";
  if (ext == L"ico") return L"image/x-icon";
  return L"application/octet-stream";
}

// ------------------------------------------------------------ HTTP responses

using ReqArgs = ICoreWebView2WebResourceRequestedEventArgs;

void respond(ReqArgs* args, int status, const wchar_t* reason, const std::wstring& headers, const void* data, size_t size) {
  if (!g_env) return;   // the window is being torn down (a dialog can still be returning)
  Ptr<IStream> stream;
  if (size) stream = Ptr<IStream>::attach(SHCreateMemStream(static_cast<const BYTE*>(data), static_cast<UINT>(size)));
  Ptr<ICoreWebView2WebResourceResponse> resp;
  if (SUCCEEDED(g_env->CreateWebResourceResponse(stream.get(), status, reason, headers.c_str(), resp.put())))
    args->put_Response(resp.get());
}

void respondJson(ReqArgs* args, const std::wstring& json, int status = 200) {
  std::string body = narrow(json);
  respond(args, status, status == 200 ? L"OK" : L"Error",
          L"Content-Type: application/json; charset=utf-8\r\nCache-Control: no-store", body.data(), body.size());
}

void respondError(ReqArgs* args, int status, const std::wstring& message) {
  respondJson(args, L"{\"ok\":false,\"error\":" + jsonStr(message) + L"}", status);
}

// A request whose answer is produced later (after a dialog, a print job...).
struct Deferred {
  Ptr<ReqArgs> args;
  Ptr<ICoreWebView2Deferral> deferral;
  void json(const std::wstring& j, int status = 200) {
    respondJson(args.get(), j, status);
    if (deferral.get()) deferral->Complete();
  }
  void error(int status, const std::wstring& m) {
    respondError(args.get(), status, m);
    if (deferral.get()) deferral->Complete();
  }
};

Deferred defer(ReqArgs* args) {
  Deferred d;
  d.args = args;
  args->GetDeferral(d.deferral.put());
  return d;
}

std::vector<BYTE> readBody(ICoreWebView2WebResourceRequest* req) {
  std::vector<BYTE> body;
  Ptr<IStream> content;
  if (FAILED(req->get_Content(content.put())) || !content) return body;
  BYTE buf[65536];
  for (;;) {
    ULONG got = 0;
    HRESULT hr = content->Read(buf, sizeof(buf), &got);
    if (FAILED(hr) || got == 0) break;
    body.insert(body.end(), buf, buf + got);
  }
  return body;
}

// ----------------------------------------------------------------- dialogs

// "Label|*.a;*.b|Label 2|*.c" -> COMDLG_FILTERSPEC list
void parseFilters(const std::wstring& spec, std::vector<std::wstring>& store, std::vector<COMDLG_FILTERSPEC>& out) {
  size_t pos = 0;
  while (pos <= spec.size()) {
    size_t bar = spec.find(L'|', pos);
    if (bar == std::wstring::npos) bar = spec.size();
    store.push_back(spec.substr(pos, bar - pos));
    pos = bar + 1;
    if (bar == spec.size()) break;
  }
  for (size_t i = 0; i + 1 < store.size(); i += 2) out.push_back({store[i].c_str(), store[i + 1].c_str()});
}

std::vector<std::wstring> showOpenDialog(bool multi, const std::wstring& title) {
  std::vector<std::wstring> paths;
  Ptr<IFileOpenDialog> dlg;
  if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_IFileOpenDialog,
                              reinterpret_cast<void**>(dlg.put()))))
    return paths;
  DWORD opts = 0;
  dlg->GetOptions(&opts);
  dlg->SetOptions(opts | FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST | (multi ? static_cast<DWORD>(FOS_ALLOWMULTISELECT) : 0u));
  if (!title.empty()) dlg->SetTitle(title.c_str());
  COMDLG_FILTERSPEC all[] = {{L"All files", L"*.*"}};
  dlg->SetFileTypes(1, all);
  if (FAILED(dlg->Show(g_hwnd))) return paths;
  Ptr<IShellItemArray> items;
  if (FAILED(dlg->GetResults(items.put())) || !items) return paths;
  DWORD count = 0;
  items->GetCount(&count);
  for (DWORD i = 0; i < count; ++i) {
    Ptr<IShellItem> item;
    if (FAILED(items->GetItemAt(i, item.put()))) continue;
    CoStr name;
    if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &name)) && name.p) paths.push_back(name.str());
  }
  return paths;
}

std::wstring showSaveDialog(const std::wstring& title, const std::wstring& name, const std::wstring& filters, const std::wstring& ext) {
  Ptr<IFileSaveDialog> dlg;
  if (FAILED(CoCreateInstance(CLSID_FileSaveDialog, nullptr, CLSCTX_INPROC_SERVER, IID_IFileSaveDialog,
                              reinterpret_cast<void**>(dlg.put()))))
    return {};
  DWORD opts = 0;
  dlg->GetOptions(&opts);
  dlg->SetOptions(opts | FOS_FORCEFILESYSTEM | FOS_OVERWRITEPROMPT | FOS_PATHMUSTEXIST);
  if (!title.empty()) dlg->SetTitle(title.c_str());
  if (!name.empty()) dlg->SetFileName(name.c_str());
  std::vector<std::wstring> store;
  std::vector<COMDLG_FILTERSPEC> specs;
  parseFilters(filters, store, specs);
  if (!specs.empty()) dlg->SetFileTypes(static_cast<UINT>(specs.size()), specs.data());
  if (!ext.empty()) dlg->SetDefaultExtension(ext.c_str());
  if (FAILED(dlg->Show(g_hwnd))) return {};
  Ptr<IShellItem> item;
  if (FAILED(dlg->GetResult(item.put())) || !item) return {};
  CoStr path;
  if (FAILED(item->GetDisplayName(SIGDN_FILESYSPATH, &path)) || !path.p) return {};
  return path.str();
}

// --------------------------------------------------------------- API routes

void purgeFileCache() {
  ULONGLONG now = GetTickCount64();
  for (size_t i = g_fileCache.size(); i-- > 0;) {
    if (now - g_fileCache[i].born >= kCacheLifeMs) g_fileCache.erase(g_fileCache.begin() + static_cast<std::ptrdiff_t>(i));
  }
  if (g_fileCache.empty()) KillTimer(g_hwnd, TIMER_CACHE);
}

// (Files above 64 MB are not copied: they are read when the page asks for them.)
void cacheFile(const std::wstring& path) {
  purgeFileCache();
  CachedFile f;
  f.key = lower(fullPath(path));
  f.born = GetTickCount64();
  if (!readFile(path, f.data, 64ull << 20, nullptr)) return;
  SetTimer(g_hwnd, TIMER_CACHE, static_cast<UINT>(kCacheLifeMs), nullptr);
  for (auto& c : g_fileCache) {
    if (c.key == f.key) { c.data.swap(f.data); c.born = f.born; return; }
  }
  g_fileCache.push_back(std::move(f));
}

void apiRead(ReqArgs* args, const std::wstring& query) {
  std::wstring path = queryParam(query, L"path");
  if (path.empty()) return respondError(args, 400, L"Missing path");
  std::wstring key = lower(fullPath(path));
  for (size_t i = 0; i < g_fileCache.size(); ++i) {
    if (g_fileCache[i].key != key) continue;
    respond(args, 200, L"OK", L"Content-Type: application/octet-stream\r\nCache-Control: no-store", g_fileCache[i].data.data(), g_fileCache[i].data.size());
    g_fileCache.erase(g_fileCache.begin() + static_cast<std::ptrdiff_t>(i));
    return;
  }
  DWORD attrs = GetFileAttributesW(apiPath(path).c_str());
  if (attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_DIRECTORY))
    return respondError(args, 400, L"That is a folder, not a file");
  std::vector<BYTE> data;
  DWORD err = 0;
  if (!readFile(path, data, 512ull << 20, &err)) {
    if (err == ERROR_FILE_TOO_LARGE) return respondError(args, 413, L"File is larger than 512 MB");
    return respondError(args, err == ERROR_FILE_NOT_FOUND || err == ERROR_PATH_NOT_FOUND ? 404 : 500, errorText(err));
  }
  respond(args, 200, L"OK", L"Content-Type: application/octet-stream\r\nCache-Control: no-store", data.data(), data.size());
}

void apiWrite(ReqArgs* args, ICoreWebView2WebResourceRequest* req, const std::wstring& query) {
  std::wstring path = queryParam(query, L"path");
  if (path.empty()) return respondError(args, 400, L"Missing path");
  if (!isGranted(path)) return respondError(args, 403, L"Path was not chosen by the user");
  std::vector<BYTE> body = readBody(req);
  DWORD err = 0;
  if (!writeFile(path, body.data(), body.size(), &err)) return respondError(args, 500, errorText(err));
  respondJson(args, L"{\"ok\":true}");
}

void apiStartup(ReqArgs* args) {
  CoStr ver;
  if (g_env) g_env->get_BrowserVersionString(&ver);
  std::wstring j = L"{\"files\":" + jsonArray(g_startFiles) + L",\"dev\":" + (g_dev ? L"true" : L"false") +
                   L",\"version\":" + jsonStr(widen(APP_VERSION)) + L",\"runtime\":" + jsonStr(ver.str()) +
                   L",\"maximized\":" + (IsZoomed(g_hwnd) ? L"true" : L"false") +
                   L",\"transient\":" + (g_transient ? L"true" : L"false") +
                   L",\"opts\":{" + g_openOpts + L"}";
  g_openOpts.clear();
  wchar_t exe[MAX_PATH * 2];
  DWORD exeLen = GetModuleFileNameW(nullptr, exe, ARRAYSIZE(exe));
  j += L",\"exe\":" + jsonStr(std::wstring(exe, exeLen));
  // the folder for temporary files: what tools hand over from there is not worth remembering as "recent"
  // (in both spellings: the environment often has the short 8.3 form, callers may pass either)
  wchar_t tmp[MAX_PATH + 2], tmpLong[MAX_PATH * 2];
  DWORD tmpLen = GetTempPathW(ARRAYSIZE(tmp), tmp);
  std::vector<std::wstring> temps;
  if (tmpLen && tmpLen < ARRAYSIZE(tmp)) {
    temps.push_back(std::wstring(tmp, tmpLen));
    DWORD longLen = GetLongPathNameW(tmp, tmpLong, ARRAYSIZE(tmpLong));
    if (longLen && longLen < ARRAYSIZE(tmpLong) && temps[0] != tmpLong) temps.push_back(std::wstring(tmpLong, longLen));
  }
  j += L",\"temp\":" + jsonArray(temps);
  UINT32 browserPid = 0;
  if (g_dev && g_wv && SUCCEEDED(g_wv->get_BrowserProcessId(&browserPid))) j += L",\"browserPid\":" + std::to_wstring(browserPid);
  if (g_merge.on) {
    j += L",\"merge\":{\"base\":" + jsonStr(g_merge.base) + L",\"local\":" + jsonStr(g_merge.local) +
         L",\"remote\":" + jsonStr(g_merge.remote) + L",\"output\":" + jsonStr(g_merge.output) + L"}";
    // (kept for the life of the window: if the page has to be reloaded - its
    // process died - the merge starts over instead of leaving an empty window)
  }
  j += L"}";
  g_startFiles.clear();
  respondJson(args, j);
}

void apiOpenDialog(ReqArgs* args, const std::wstring& query) {
  Deferred d = defer(args);
  bool multi = queryParam(query, L"multi") == L"1";
  std::wstring title = queryParam(query, L"title");
  postTask([d, multi, title]() mutable {
    std::vector<std::wstring> paths = showOpenDialog(multi, title);
    for (auto& p : paths) grant(p);
    d.json(L"{\"paths\":" + jsonArray(paths) + L"}");
  });
}

void apiSaveDialog(ReqArgs* args, const std::wstring& query) {
  Deferred d = defer(args);
  std::wstring title = queryParam(query, L"title"), name = queryParam(query, L"name");
  std::wstring filters = queryParam(query, L"filters"), ext = queryParam(query, L"ext");
  postTask([d, title, name, filters, ext]() mutable {
    std::wstring path = showSaveDialog(title, name, filters, ext);
    if (path.empty()) return d.json(L"{\"path\":null}");
    grant(path);
    d.json(L"{\"path\":" + jsonStr(path) + L"}");
  });
}

void applyTheme(bool dark, COLORREF bg);

void apiPdf(ReqArgs* args, const std::wstring& query) {
  std::wstring path = queryParam(query, L"path");
  if (!isGranted(path)) return respondError(args, 403, L"Path was not chosen by the user");
  bool landscape = queryParam(query, L"landscape") == L"1";
  Deferred d = defer(args);
  postTask([d, path, landscape]() mutable {
    Ptr<ICoreWebView2_7> wv7 = g_wv.as<ICoreWebView2_7>(IID_ICoreWebView2_7);
    Ptr<ICoreWebView2Environment6> env6 = g_env.as<ICoreWebView2Environment6>(IID_ICoreWebView2Environment6);
    if (!wv7 || !env6) return d.error(501, L"PDF export needs a newer WebView2 runtime");
    Ptr<ICoreWebView2PrintSettings> ps;
    env6->CreatePrintSettings(ps.put());
    if (ps) {
      ps->put_Orientation(landscape ? COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE : COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT);
      ps->put_ShouldPrintBackgrounds(TRUE);
      ps->put_ShouldPrintHeaderAndFooter(FALSE);
      ps->put_MarginTop(0.4); ps->put_MarginBottom(0.4);
      ps->put_MarginLeft(0.35); ps->put_MarginRight(0.35);
    }
    auto done = cb<ICoreWebView2PrintToPdfCompletedHandler, HRESULT, BOOL>(
        IID_ICoreWebView2PrintToPdfCompletedHandler, [d](HRESULT hr, BOOL ok) mutable -> HRESULT {
          if (SUCCEEDED(hr) && ok) d.json(L"{\"ok\":true}");
          else d.error(500, L"Could not write the PDF file");
          return S_OK;
        });
    if (FAILED(wv7->PrintToPdf(path.c_str(), ps.get(), done.get()))) d.error(500, L"Could not start PDF export");
  });
}

void apiReveal(ReqArgs* args, const std::wstring& query) {
  std::wstring path = queryParam(query, L"path");
  PIDLIST_ABSOLUTE pidl = ILCreateFromPathW(path.c_str());
  if (pidl) {
    SHOpenFolderAndSelectItems(pidl, 0, nullptr, 0);
    ILFree(pidl);
  }
  respondJson(args, L"{\"ok\":true}");
}

void apiTestReport(ReqArgs* args, ICoreWebView2WebResourceRequest* req) {
  if (g_reportPath.empty()) return respondError(args, 403, L"Not in test mode");
  std::vector<BYTE> body = readBody(req);
  writeFile(g_reportPath, body.data(), body.size(), nullptr);
  respondJson(args, L"{\"ok\":true}");
  postTask([] { DestroyWindow(g_hwnd); });
}

void serveStatic(ReqArgs* args, const std::wstring& path) {
  std::wstring rel = path.size() > 1 ? path.substr(1) : L"index.html";
  if (rel.find(L"..") != std::wstring::npos) return respond(args, 404, L"Not Found", L"", nullptr, 0);
  std::wstring headers = std::wstring(L"Content-Type: ") + mimeFor(rel) + L"\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff";
  if (wcsncmp(mimeFor(rel), L"text/html", 9) == 0)
    headers += L"\r\nContent-Security-Policy: default-src 'self'; script-src 'self' blob:; worker-src 'self' blob:; "
               L"style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; "
               L"object-src 'none'; base-uri 'none'; form-action 'none'";

  if (!g_devUiDir.empty()) {
    std::wstring file = g_devUiDir + L"\\" + rel;
    for (auto& c : file) if (c == L'/') c = L'\\';
    std::vector<BYTE> data;
    if (readFile(file, data, 64ull << 20, nullptr)) return respond(args, 200, L"OK", headers, data.data(), data.size());
    return respond(args, 404, L"Not Found", L"", nullptr, 0);
  }
  std::string name = narrow(rel);
  for (auto& a : g_assets)
    if (a.name == name) return respond(args, 200, L"OK", headers, a.data, a.size);
  respond(args, 404, L"Not Found", L"", nullptr, 0);
}

HRESULT onResourceRequested(ICoreWebView2*, ReqArgs* args) {
  Ptr<ICoreWebView2WebResourceRequest> req;
  if (FAILED(args->get_Request(req.put())) || !req) return S_OK;
  CoStr uriRaw, methodRaw;
  req->get_Uri(&uriRaw);
  req->get_Method(&methodRaw);
  std::wstring uri = uriRaw.str();
  if (!startsWith(uri, kOrigin)) return S_OK;
  std::wstring rest = uri.substr(wcslen(kOrigin));
  size_t hash = rest.find(L'#');
  if (hash != std::wstring::npos) rest.resize(hash);
  size_t q = rest.find(L'?');
  std::wstring path = q == std::wstring::npos ? rest : rest.substr(0, q);
  std::wstring query = q == std::wstring::npos ? L"" : rest.substr(q + 1);
  if (path.empty()) path = L"/";

  if (!startsWith(path, L"/api/")) { serveStatic(args, path == L"/" ? L"/index.html" : path); return S_OK; }

  if (path == L"/api/read") apiRead(args, query);
  else if (path == L"/api/write" && methodRaw.str() == L"POST") apiWrite(args, req.get(), query);
  else if (path == L"/api/startup") apiStartup(args);
  else if (path == L"/api/dialog/open") apiOpenDialog(args, query);
  else if (path == L"/api/dialog/save") apiSaveDialog(args, query);
  else if (path == L"/api/pdf") apiPdf(args, query);
  else if (path == L"/api/reveal") apiReveal(args, query);
  else if (path == L"/api/test-report") apiTestReport(args, req.get());
  else if (path == L"/api/dev-grant" && g_dev) { grant(queryParam(query, L"path")); respondJson(args, L"{\"ok\":true}"); }
  else respondError(args, 404, L"Unknown API");
  return S_OK;
}

// ------------------------------------------------------- messages from page

void applyTheme(bool dark, COLORREF bg) {
  g_dark = dark;
  g_bg = bg;
  BOOL v = dark ? TRUE : FALSE;
  setDarkFrame(g_hwnd, v);
  Ptr<ICoreWebView2Controller2> c2 = g_ctrl.as<ICoreWebView2Controller2>(IID_ICoreWebView2Controller2);
  if (c2) {
    COREWEBVIEW2_COLOR c{255, GetRValue(bg), GetGValue(bg), GetBValue(bg)};
    c2->put_DefaultBackgroundColor(c);
  }
  InvalidateRect(g_hwnd, nullptr, TRUE);
}

HRESULT onWebMessage(ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) {
  CoStr raw;
  if (FAILED(args->TryGetWebMessageAsString(&raw)) || !raw.p) return S_OK;
  std::wstring m = raw.str();

  if (m == L"ready") {
    g_pageReady = true;
    sendWindowState();
    for (auto& msg : g_pendingOpen) postJson(msg);
    g_pendingOpen.clear();
  } else if (m == L"min") {
    ShowWindow(g_hwnd, SW_MINIMIZE);
  } else if (m == L"max") {
    ShowWindow(g_hwnd, IsZoomed(g_hwnd) ? SW_RESTORE : SW_MAXIMIZE);
  } else if (m == L"close") {
    PostMessageW(g_hwnd, WM_CLOSE, 0, 0);
  } else if (startsWith(m, L"exit:")) {
    // the page is done on behalf of an external caller: report the outcome and leave
    g_exitCode = _wtoi(m.c_str() + 5);
    g_closeConfirmed = true;
    PostMessageW(g_hwnd, WM_CLOSE, 0, 0);
  } else if (m == L"destroy") {
    g_closeConfirmed = true;
    PostMessageW(g_hwnd, WM_CLOSE, 0, 0);
  } else if (m == L"hold") {
    // the page is dealing with the close request (a question to the user, a long save): do not force it
    KillTimer(g_hwnd, TIMER_CLOSE);
    g_closing = false;
  } else if (m == L"drag") {
    ReleaseCapture();
    PostMessageW(g_hwnd, WM_NCLBUTTONDOWN, HTCAPTION, 0);
  } else if (startsWith(m, L"rs:")) {
    int ht = _wtoi(m.c_str() + 3);
    if (ht >= HTLEFT && ht <= HTBOTTOMRIGHT && !IsZoomed(g_hwnd)) {
      POINT pt;
      GetCursorPos(&pt);
      ReleaseCapture();
      PostMessageW(g_hwnd, WM_NCLBUTTONDOWN, static_cast<WPARAM>(ht), MAKELPARAM(pt.x, pt.y));
    }
  } else if (startsWith(m, L"title:")) {
    std::wstring t = m.substr(6);
    SetWindowTextW(g_hwnd, t.empty() ? kAppName : (t + L" - " + kAppName).c_str());
  } else if (startsWith(m, L"theme:")) {
    // theme:dark:#rrggbb
    bool dark = startsWith(m, L"theme:dark");
    COLORREF bg = dark ? RGB(0x20, 0x22, 0x21) : RGB(0xee, 0xf1, 0xf0);
    size_t h = m.find(L'#');
    if (h != std::wstring::npos && m.size() >= h + 7) {
      unsigned v = wcstoul(m.substr(h + 1, 6).c_str(), nullptr, 16);
      bg = RGB((v >> 16) & 255, (v >> 8) & 255, v & 255);
    }
    applyTheme(dark, bg);
  } else if (m == L"printbg:1") {
    // Page margins of a print job are painted with the control's background colour.
    if (auto c2 = g_ctrl.as<ICoreWebView2Controller2>(IID_ICoreWebView2Controller2)) {
      COREWEBVIEW2_COLOR white{255, 255, 255, 255};
      c2->put_DefaultBackgroundColor(white);
    }
  } else if (m == L"printbg:0") {
    applyTheme(g_dark, g_bg);
  } else if (m == L"devtools") {
    if (g_dev) g_wv->OpenDevToolsWindow();
  } else if (startsWith(m, L"drop:")) {
    // Files dropped on the page: resolve their real paths.
    std::vector<std::wstring> paths;
    Ptr<ICoreWebView2WebMessageReceivedEventArgs2> a2;
    args->QueryInterface(IID_ICoreWebView2WebMessageReceivedEventArgs2, reinterpret_cast<void**>(a2.put()));
    Ptr<ICoreWebView2ObjectCollectionView> objs;
    if (a2 && SUCCEEDED(a2->get_AdditionalObjects(objs.put())) && objs) {
      UINT32 n = 0;
      objs->get_Count(&n);
      for (UINT32 i = 0; i < n; ++i) {
        Ptr<IUnknown> unk;
        if (FAILED(objs->GetValueAtIndex(i, unk.put())) || !unk) continue;
        Ptr<ICoreWebView2File> file = unk.as<ICoreWebView2File>(IID_ICoreWebView2File);
        CoStr p;
        if (file && SUCCEEDED(file->get_Path(&p)) && p.p) {
          paths.push_back(p.str());
          grant(p.str());
        }
      }
    }
    postJson(L"{\"type\":\"drop\",\"token\":" + jsonStr(m.substr(5)) + L",\"paths\":" + jsonArray(paths) + L"}");
  }
  return S_OK;
}

// ------------------------------------------------------ WebView2 bootstrap

class EnvOptions final : public ICoreWebView2EnvironmentOptions {
 public:
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
    if (!ppv) return E_POINTER;
    if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_ICoreWebView2EnvironmentOptions)) {
      *ppv = static_cast<ICoreWebView2EnvironmentOptions*>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&rc_); }
  ULONG STDMETHODCALLTYPE Release() override {
    ULONG r = InterlockedDecrement(&rc_);
    if (!r) delete this;
    return r;
  }
  HRESULT STDMETHODCALLTYPE get_AdditionalBrowserArguments(LPWSTR* v) override {
    // Nothing in this app needs the network; switch off the features that would use it.
    return dup(L"--disable-features=msSmartScreenProtection,msEdgeTranslate,Translate,OptimizationHints,MediaRouter "
               L"--disable-background-networking --disable-component-update --disable-sync --no-pings --disable-domain-reliability",
               v);
  }
  HRESULT STDMETHODCALLTYPE put_AdditionalBrowserArguments(LPCWSTR) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE get_Language(LPWSTR* v) override { return dup(L"", v); }
  HRESULT STDMETHODCALLTYPE put_Language(LPCWSTR) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE get_TargetCompatibleBrowserVersion(LPWSTR* v) override { return dup(L"109.0.1518.46", v); }
  HRESULT STDMETHODCALLTYPE put_TargetCompatibleBrowserVersion(LPCWSTR) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE get_AllowSingleSignOnUsingOSPrimaryAccount(BOOL* v) override { *v = FALSE; return S_OK; }
  HRESULT STDMETHODCALLTYPE put_AllowSingleSignOnUsingOSPrimaryAccount(BOOL) override { return S_OK; }

 private:
  virtual ~EnvOptions() = default;
  static HRESULT dup(const wchar_t* s, LPWSTR* out) {
    if (!out) return E_POINTER;
    size_t bytes = (wcslen(s) + 1) * sizeof(wchar_t);
    *out = static_cast<LPWSTR>(CoTaskMemAlloc(bytes));
    if (!*out) return E_OUTOFMEMORY;
    memcpy(*out, s, bytes);
    return S_OK;
  }
  LONG rc_ = 1;
};

// Locate the installed (evergreen) WebView2 runtime and return the path of its
// client DLL. This replaces WebView2Loader.dll so the app stays a single file.
bool findRuntimeDll(std::wstring& dll) {
  std::wstring sub = std::wstring(L"SOFTWARE\\Microsoft\\EdgeUpdate\\ClientState\\") + kWebViewGuid;
  const HKEY roots[] = {HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER};
#if defined(_M_ARM64) || defined(__aarch64__)
  const wchar_t* arch = L"arm64";
#elif defined(_WIN64)
  const wchar_t* arch = L"x64";
#else
  const wchar_t* arch = L"x86";
#endif
  for (HKEY root : roots) {
    HKEY key;
    if (RegOpenKeyExW(root, sub.c_str(), 0, KEY_READ | KEY_WOW64_32KEY, &key) != ERROR_SUCCESS) continue;
    wchar_t buf[MAX_PATH * 2];
    DWORD size = sizeof(buf) - sizeof(wchar_t), type = 0;
    LSTATUS st = RegQueryValueExW(key, L"EBWebView", nullptr, &type, reinterpret_cast<BYTE*>(buf), &size);
    RegCloseKey(key);
    if (st != ERROR_SUCCESS || type != REG_SZ) continue;
    buf[size / sizeof(wchar_t)] = 0;
    std::wstring base = buf;
    while (!base.empty() && (base.back() == L'\\' || base.back() == L'\0')) base.pop_back();
    std::wstring candidate = base + L"\\EBWebView\\" + arch + L"\\EmbeddedBrowserWebView.dll";
    if (GetFileAttributesW(candidate.c_str()) != INVALID_FILE_ATTRIBUTES) { dll = candidate; return true; }
  }
  return false;
}

// Error text with the failing HRESULT appended: it is what tells a missing runtime from a locked profile.
std::wstring withCode(const wchar_t* text, HRESULT hr) {
  wchar_t buf[32];
  wsprintfW(buf, L"  (0x%08lX)", static_cast<unsigned long>(hr));
  return std::wstring(text) + buf;
}

void fatal(const wchar_t* text) {
  if (g_exitCode == 0) g_exitCode = 1;
  MessageBoxW(g_hwnd, text, kAppName, MB_OK | MB_ICONERROR);
  if (g_hwnd) DestroyWindow(g_hwnd);
  else ExitProcess(1);
}

void resizeWebView() {
  if (!g_ctrl) return;
  RECT rc;
  GetClientRect(g_hwnd, &rc);
  g_ctrl->put_Bounds(rc);
}

void filterContextMenu(ICoreWebView2ContextMenuRequestedEventArgs* args) {
  Ptr<ICoreWebView2ContextMenuItemCollection> items;
  if (FAILED(args->get_MenuItems(items.put())) || !items) return;
  static const wchar_t* keep[] = {L"cut", L"copy", L"paste", L"selectAll", L"undo", L"redo"};
  UINT32 count = 0;
  items->get_Count(&count);
  for (UINT32 i = count; i-- > 0;) {
    Ptr<ICoreWebView2ContextMenuItem> item;
    if (FAILED(items->GetValueAtIndex(i, item.put())) || !item) continue;
    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND;
    item->get_Kind(&kind);
    if (kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR) continue;
    CoStr name;
    item->get_Name(&name);
    bool ok = false;
    for (auto k : keep) if (name.p && !wcscmp(name.p, k)) ok = true;
    if (g_dev && name.p && !wcscmp(name.p, L"inspectElement")) ok = true;
    if (!ok) items->RemoveValueAtIndex(i);
  }
  // Drop separators that ended up leading, trailing or doubled.
  items->get_Count(&count);
  bool prevSep = true;
  for (UINT32 i = 0; i < count;) {
    Ptr<ICoreWebView2ContextMenuItem> item;
    items->GetValueAtIndex(i, item.put());
    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND;
    if (item) item->get_Kind(&kind);
    bool sep = kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR;
    if (sep && (prevSep || i == count - 1)) {
      items->RemoveValueAtIndex(i);
      --count;
      if (i == count && i > 0) { --i; prevSep = true; }  // re-check new last item
      continue;
    }
    prevSep = sep;
    ++i;
  }
  if (count == 0) args->put_Handled(TRUE);
}

HRESULT onControllerCreated(HRESULT hr, ICoreWebView2Controller* ctrl) {
  if (FAILED(hr) || !ctrl) {
    if (!g_altProfile) {
      g_altProfile = true;
      g_env.reset();
      postTask([] { startWebView(); });
      return S_OK;
    }
    fatal(withCode(L"Could not start the WebView2 browser control.", hr).c_str());
    return S_OK;
  }
  g_ctrl = ctrl;
  ctrl->get_CoreWebView2(g_wv.put());
  if (!g_wv) { fatal(L"Could not start the WebView2 browser control."); return S_OK; }

  Ptr<ICoreWebView2Settings> s;
  g_wv->get_Settings(s.put());
  if (s) {
    s->put_IsStatusBarEnabled(FALSE);
    s->put_AreDevToolsEnabled(g_dev ? TRUE : FALSE);
    s->put_AreDefaultContextMenusEnabled(TRUE);
    s->put_AreHostObjectsAllowed(FALSE);
    s->put_IsZoomControlEnabled(FALSE);
    s->put_IsBuiltInErrorPageEnabled(FALSE);
    if (auto s3 = s.as<ICoreWebView2Settings3>(IID_ICoreWebView2Settings3)) s3->put_AreBrowserAcceleratorKeysEnabled(FALSE);
    if (auto s4 = s.as<ICoreWebView2Settings4>(IID_ICoreWebView2Settings4)) {
      s4->put_IsPasswordAutosaveEnabled(FALSE);
      s4->put_IsGeneralAutofillEnabled(FALSE);
    }
    if (auto s5 = s.as<ICoreWebView2Settings5>(IID_ICoreWebView2Settings5)) s5->put_IsPinchZoomEnabled(FALSE);
    if (auto s6 = s.as<ICoreWebView2Settings6>(IID_ICoreWebView2Settings6)) s6->put_IsSwipeNavigationEnabled(FALSE);
    if (auto s8 = s.as<ICoreWebView2Settings8>(IID_ICoreWebView2Settings8)) s8->put_IsReputationCheckingRequired(FALSE);
    if (auto s9 = s.as<ICoreWebView2Settings9>(IID_ICoreWebView2Settings9)) s9->put_IsNonClientRegionSupportEnabled(TRUE);
  }
  applyTheme(g_dark, g_bg);

  EventRegistrationToken tok;
  g_wv->AddWebResourceRequestedFilter((std::wstring(kOrigin) + L"/*").c_str(), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
  g_wv->add_WebResourceRequested(
      cb<ICoreWebView2WebResourceRequestedEventHandler, ICoreWebView2*, ReqArgs*>(
          IID_ICoreWebView2WebResourceRequestedEventHandler, onResourceRequested).get(), &tok);
  g_wv->add_WebMessageReceived(
      cb<ICoreWebView2WebMessageReceivedEventHandler, ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs*>(
          IID_ICoreWebView2WebMessageReceivedEventHandler, onWebMessage).get(), &tok);

  // The app only ever shows its own page. Anything else is refused.
  g_wv->add_NavigationStarting(
      cb<ICoreWebView2NavigationStartingEventHandler, ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs*>(
          IID_ICoreWebView2NavigationStartingEventHandler,
          [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* a) -> HRESULT {
            CoStr uri;
            a->get_Uri(&uri);
            std::wstring u = uri.str();
            if (!startsWith(u, (std::wstring(kOrigin) + L"/").c_str())) a->put_Cancel(TRUE);
            else g_pageReady = false;
            return S_OK;
          }).get(), &tok);
  g_wv->add_NewWindowRequested(
      cb<ICoreWebView2NewWindowRequestedEventHandler, ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs*>(
          IID_ICoreWebView2NewWindowRequestedEventHandler,
          [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* a) -> HRESULT {
            a->put_Handled(TRUE);
            return S_OK;
          }).get(), &tok);
  g_wv->add_PermissionRequested(
      cb<ICoreWebView2PermissionRequestedEventHandler, ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs*>(
          IID_ICoreWebView2PermissionRequestedEventHandler,
          [](ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs* a) -> HRESULT {
            COREWEBVIEW2_PERMISSION_KIND kind;
            CoStr uri;
            a->get_PermissionKind(&kind);
            a->get_Uri(&uri);
            bool ours = startsWith(uri.str(), (std::wstring(kOrigin) + L"/").c_str());
            a->put_State(ours && kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ ? COREWEBVIEW2_PERMISSION_STATE_ALLOW
                                                                                     : COREWEBVIEW2_PERMISSION_STATE_DENY);
            return S_OK;
          }).get(), &tok);
  g_wv->add_ProcessFailed(
      cb<ICoreWebView2ProcessFailedEventHandler, ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs*>(
          IID_ICoreWebView2ProcessFailedEventHandler,
          [](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* a) -> HRESULT {
            COREWEBVIEW2_PROCESS_FAILED_KIND kind;
            a->get_ProcessFailedKind(&kind);
            if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED) postTask([] { if (g_wv) g_wv->Reload(); });
            else if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED) postTask(restartWebView);
            return S_OK;
          }).get(), &tok);
  if (auto wv11 = g_wv.as<ICoreWebView2_11>(IID_ICoreWebView2_11)) {
    wv11->add_ContextMenuRequested(
        cb<ICoreWebView2ContextMenuRequestedEventHandler, ICoreWebView2*, ICoreWebView2ContextMenuRequestedEventArgs*>(
            IID_ICoreWebView2ContextMenuRequestedEventHandler,
            [](ICoreWebView2*, ICoreWebView2ContextMenuRequestedEventArgs* a) -> HRESULT {
              filterContextMenu(a);
              return S_OK;
            }).get(), &tok);
  }

  resizeWebView();
  ctrl->put_IsVisible(TRUE);
  g_wv->Navigate((std::wstring(kOrigin) + g_startPage).c_str());
  if (GetForegroundWindow() == g_hwnd) ctrl->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
  return S_OK;
}

// The browser process behind the window is gone (it crashed or was ended): the
// page cannot come back by itself. Start over with a fresh one; a main window
// then restores its session, a merge starts again.
void restartWebView() {
  static int restarts = 0;
  g_pageReady = false;
  if (g_ctrl) g_ctrl->Close();
  g_wv.reset();
  g_ctrl.reset();
  g_env.reset();
  if (++restarts > 3) { fatal(L"The WebView2 Runtime keeps stopping, so Differ cannot continue."); return; }
  startWebView();
}

void startWebView() {
  std::wstring dll;
  if (!findRuntimeDll(dll)) {
    fatal(L"Differ needs the Microsoft Edge WebView2 Runtime, which was not found on this PC.\n\n"
          L"It ships with Windows 11 and current Windows 10. You can install it from:\n"
          L"https://developer.microsoft.com/microsoft-edge/webview2/");
    return;
  }
  // by full path; what it needs itself comes from its own folder or System32
  HMODULE mod = LoadLibraryExW(dll.c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
  using CreateFn = HRESULT(STDAPICALLTYPE*)(bool, int, PCWSTR, IUnknown*, ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler*);
  CreateFn create = mod ? reinterpret_cast<CreateFn>(reinterpret_cast<void*>(GetProcAddress(mod, "CreateWebViewEnvironmentWithOptionsInternal"))) : nullptr;
  if (!create) { fatal(L"The installed WebView2 Runtime could not be loaded."); return; }

  std::wstring userData = appDataDir() + (g_dev ? L"\\WebView2-dev" : L"\\WebView2");
  if (g_altProfile) userData += L"-alt";
  auto onEnv = cb<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, HRESULT, ICoreWebView2Environment*>(
      IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler,
      [](HRESULT hr, ICoreWebView2Environment* env) -> HRESULT {
        if (FAILED(hr) || !env) {
          if (!g_altProfile) {
            g_altProfile = true;
            postTask([] { startWebView(); });
            return S_OK;
          }
          fatal(withCode(L"Could not initialise the WebView2 Runtime.", hr).c_str());
          return S_OK;
        }
        g_env = env;
        env->CreateCoreWebView2Controller(
            g_hwnd, cb<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, HRESULT, ICoreWebView2Controller*>(
                        IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, onControllerCreated).get());
        return S_OK;
      });
  Ptr<EnvOptions> opts = Ptr<EnvOptions>::attach(new EnvOptions());
  HRESULT hr = create(true, 0, userData.c_str(), opts.get(), onEnv.get());
  if (FAILED(hr)) hr = create(true, 0, userData.c_str(), nullptr, onEnv.get());
  if (FAILED(hr)) fatal(withCode(L"Could not initialise the WebView2 Runtime.", hr).c_str());
}

// ------------------------------------------------------------------ window

struct SavedState {
  DWORD magic;
  WINDOWPLACEMENT wp;
  DWORD dark;
  DWORD bg;
};
const DWORD kStateMagic = 0x44494631;

std::wstring statePath() { return appDataDir() + (g_dev ? L"\\window-dev.dat" : L"\\window.dat"); }

void saveState() {
  SavedState st{};
  st.magic = kStateMagic;
  st.wp.length = sizeof(WINDOWPLACEMENT);
  if (!GetWindowPlacement(g_hwnd, &st.wp)) return;
  if (st.wp.showCmd == SW_SHOWMINIMIZED) st.wp.showCmd = (st.wp.flags & WPF_RESTORETOMAXIMIZED) ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL;
  st.dark = g_dark;
  st.bg = g_bg;
  writeFile(statePath(), reinterpret_cast<const BYTE*>(&st), sizeof(st), nullptr);
}

bool loadState(SavedState& st) {
  std::vector<BYTE> data;
  if (!readFile(statePath(), data, 4096, nullptr) || data.size() != sizeof(SavedState)) return false;
  memcpy(&st, data.data(), sizeof(st));
  if (st.magic != kStateMagic || st.wp.length != sizeof(WINDOWPLACEMENT)) return false;
  // Ignore positions that are no longer on any monitor.
  RECT r = st.wp.rcNormalPosition;
  if (r.right - r.left < 200 || r.bottom - r.top < 150) return false;
  return MonitorFromRect(&r, MONITOR_DEFAULTTONULL) != nullptr;
}

// `opts` is the inside of a JSON object with the options that came with the files.
void openFilesInPage(const std::vector<std::wstring>& files, const std::wstring& opts) {
  if (files.empty()) return;
  for (auto& f : files) grant(f);
  // Every launch is its own comparison. Until the page is up they wait in a
  // queue (several can arrive: "git difftool" starts one launch per file).
  std::wstring msg = L"{\"type\":\"open\",\"files\":" + jsonArray(files) + L",\"opts\":{" + opts + L"}}";
  if (g_pageReady) postJson(msg);
  else g_pendingOpen.push_back(msg);
}

LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  switch (msg) {
    case WM_NCCALCSIZE:
      if (wp) {
        // Keep the standard resize borders but give the caption area to the page.
        auto* p = reinterpret_cast<NCCALCSIZE_PARAMS*>(lp);
        LONG top = p->rgrc[0].top;
        DefWindowProcW(hwnd, msg, wp, lp);
        if (IsZoomed(hwnd)) {
          UINT dpi = GetDpiForWindow(hwnd);
          top += GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
        }
        p->rgrc[0].top = top;
        if (IsZoomed(hwnd)) {
          // A window that covers its whole monitor counts as full screen, and an
          // auto-hide taskbar then stays hidden: leave it a strip to slide in from.
          APPBARDATA abd{};
          abd.cbSize = sizeof(abd);
          MONITORINFO mi{sizeof(mi)};
          if ((SHAppBarMessage(ABM_GETSTATE, &abd) & ABS_AUTOHIDE) &&
              GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mi)) {
            for (UINT edge : {ABE_LEFT, ABE_TOP, ABE_RIGHT, ABE_BOTTOM}) {
              APPBARDATA bar{};
              bar.cbSize = sizeof(bar);
              bar.uEdge = edge;
              bar.rc = mi.rcMonitor;
              if (!SHAppBarMessage(ABM_GETAUTOHIDEBAREX, &bar)) continue;
              if (edge == ABE_LEFT) p->rgrc[0].left += 2;
              else if (edge == ABE_TOP) p->rgrc[0].top += 2;
              else if (edge == ABE_RIGHT) p->rgrc[0].right -= 2;
              else p->rgrc[0].bottom -= 2;
            }
          }
        }
        return 0;
      }
      break;

    case WM_SIZE:
      resizeWebView();
      if (wp != SIZE_MINIMIZED) {
        bool maxed = wp == SIZE_MAXIMIZED;
        if (maxed != g_lastMaximized) { g_lastMaximized = maxed; sendWindowState(); }
      }
      return 0;

    case WM_MOVE:
    case WM_MOVING:
      if (g_ctrl) g_ctrl->NotifyParentWindowPositionChanged();
      break;

    case WM_ACTIVATE:
      sendWindowState(LOWORD(wp) != WA_INACTIVE);
      if (LOWORD(wp) != WA_INACTIVE && g_ctrl) g_ctrl->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
      break;

    case WM_SETFOCUS:
      if (g_ctrl) g_ctrl->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
      return 0;

    case WM_GETMINMAXINFO: {
      auto* mmi = reinterpret_cast<MINMAXINFO*>(lp);
      UINT dpi = GetDpiForWindow(hwnd);
      mmi->ptMinTrackSize.x = MulDiv(760, dpi, 96);
      mmi->ptMinTrackSize.y = MulDiv(480, dpi, 96);
      return 0;
    }

    case WM_DPICHANGED: {
      // While the saved placement is restored the window lands on its monitor
      // with the size it had there: scaling it again would grow or shrink it on every start.
      if (g_restoring) return 0;
      auto* r = reinterpret_cast<RECT*>(lp);
      SetWindowPos(hwnd, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
      return 0;
    }

    case WM_ERASEBKGND: {
      RECT rc;
      GetClientRect(hwnd, &rc);
      HBRUSH br = CreateSolidBrush(g_bg);
      FillRect(reinterpret_cast<HDC>(wp), &rc, br);
      DeleteObject(br);
      return 1;
    }

    case WM_APP_TASK: {
      std::vector<std::function<void()>> tasks;
      tasks.swap(g_tasks);
      for (auto& t : tasks) t();
      return 0;
    }

    case WM_COPYDATA: {
      auto* cds = reinterpret_cast<COPYDATASTRUCT*>(lp);
      if (!cds || !cds->lpData || cds->cbData < sizeof(wchar_t)) return FALSE;
      std::wstring payload(static_cast<const wchar_t*>(cds->lpData), cds->cbData / sizeof(wchar_t));
      while (!payload.empty() && payload.back() == L'\0') payload.pop_back();
      if (cds->dwData == COPYDATA_OPEN) {
        // On the way out: the launcher must open a window of its own, or its files would be lost with this one.
        if (g_closing) return FALSE;
        // One path per line; a line starting with '?' carries the options of that launch.
        std::vector<std::wstring> files;
        std::wstring opts;
        size_t pos = 0;
        while (pos < payload.size()) {
          size_t nl = payload.find(L'\n', pos);
          if (nl == std::wstring::npos) nl = payload.size();
          if (nl > pos) {
            if (payload[pos] == L'?') opts = payload.substr(pos + 1, nl - pos - 1);
            else files.push_back(payload.substr(pos, nl - pos));
          }
          pos = nl + 1;
        }
        if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
        SetForegroundWindow(hwnd);
        for (size_t i = 0; i < files.size() && i < 2; ++i) cacheFile(files[i]);   // a comparison is two files: the page opens no more
        openFilesInPage(files, opts);
        return TRUE;
      }
      if (cds->dwData == COPYDATA_EVAL && g_dev && g_wv) {
        // Development aid: run a script in the page and write its result to a file.
        size_t nl = payload.find(L'\n');
        if (nl == std::wstring::npos) return FALSE;
        std::wstring out = payload.substr(0, nl), js = payload.substr(nl + 1);
        g_wv->ExecuteScript(js.c_str(),
                            cb<ICoreWebView2ExecuteScriptCompletedHandler, HRESULT, LPCWSTR>(
                                IID_ICoreWebView2ExecuteScriptCompletedHandler,
                                [out](HRESULT hr, LPCWSTR result) -> HRESULT {
                                  std::string body = FAILED(hr) ? std::string("<error>") : narrow(result ? result : L"");
                                  writeFile(out, reinterpret_cast<const BYTE*>(body.data()), body.size(), nullptr);
                                  return S_OK;
                                }).get());
        return TRUE;
      }
      return FALSE;
    }

    case WM_CLOSE:
      // The page goes first: it saves its session, or asks whether an unsaved
      // merge may be discarded. It answers "destroy" (go ahead), or "hold"
      // (busy with it, do not force the close). A page that does not answer
      // at all - hung, crashed - is not waited for.
      if (g_pageReady && !g_closeConfirmed) {
        g_closing = true;
        postJson(L"{\"type\":\"closing\"}");
        SetTimer(hwnd, TIMER_CLOSE, 1500, nullptr);
        return 0;
      }
      DestroyWindow(hwnd);
      return 0;

    case WM_TIMER:
      if (wp == TIMER_CLOSE) {
        KillTimer(hwnd, TIMER_CLOSE);
        DestroyWindow(hwnd);
        return 0;
      }
      if (wp == TIMER_CACHE) { purgeFileCache(); return 0; }
      break;

    case WM_DESTROY:
      if (!g_transient) saveState();
      if (g_ctrl) g_ctrl->Close();
      g_wv.reset();
      g_ctrl.reset();
      g_env.reset();
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wp, lp);
}

// Option words of the earlier, command-line only Differ ("a.txt b.txt splitview patience ...").
// Returns true when `word` is one of them; `i` is advanced past the word's argument, if it has one.
bool legacyWord(const std::wstring& word, const wchar_t* next, int& i) {
  auto is = [&](const wchar_t* w) { return lstrcmpiW(word.c_str(), w) == 0; };
  if (is(L"splitview")) addOpt(g_openOpts, L"layout", L"\"split\"");
  else if (is(L"unifiedview")) addOpt(g_openOpts, L"layout", L"\"unified\"");
  else if (is(L"collapselines")) addOpt(g_openOpts, L"hideUnchanged", L"true");
  else if (is(L"expandelines") || is(L"expandlines")) addOpt(g_openOpts, L"hideUnchanged", L"false");
  else if (is(L"ignorewhitespace")) addOpt(g_openOpts, L"ignoreWhitespace", L"true");
  else if (is(L"ignorecase")) addOpt(g_openOpts, L"ignoreCase", L"true");
  else if (is(L"lcs")) addOpt(g_openOpts, L"algorithm", L"\"lcs\"");
  else if (is(L"patience")) addOpt(g_openOpts, L"algorithm", L"\"patience\"");
  else if (is(L"matchlines")) addOpt(g_openOpts, L"algorithm", L"\"smart\"");
  else if (is(L"contextsize")) { if (next) { addOpt(g_openOpts, L"context", std::to_wstring(std::max(0, _wtoi(next)))); ++i; } }
  else if (is(L"outputpath")) { if (next) ++i; }           // the result is shown in the window, not written to a folder
  else if (is(L"saveinputs") || is(L"tabstospaces")) {}    // nothing to do: history keeps the inputs, tabs follow the tab width setting
  else return false;
  return true;
}

bool sendCopyData(HWND target, ULONG_PTR kind, const std::wstring& payload) {
  COPYDATASTRUCT cds{};
  cds.dwData = kind;
  cds.cbData = static_cast<DWORD>((payload.size() + 1) * sizeof(wchar_t));
  cds.lpData = const_cast<wchar_t*>(payload.c_str());
  DWORD_PTR result = 0;
  // (the receiver reads the files before it answers, which can take a moment on a slow share)
  return SendMessageTimeoutW(target, WM_COPYDATA, 0, reinterpret_cast<LPARAM>(&cds), SMTO_ABORTIFHUNG, 15000, &result) && result;
}

}  // namespace

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE, PWSTR, int showCmd) {
  g_inst = inst;

  // ---- command line
  //   Differ.exe [original] [changed]                    compare two files
  //   Differ.exe --merge --base B --local L --remote R --output M
  //   Differ.exe BASE REMOTE LOCAL MERGED                the same, in the order p4merge takes them
  //   --wait        own window; the process ends when it is closed (for callers that wait)
  //   --title TEXT  name shown for the comparison
  // Options for the comparison being opened (they do not change the saved preferences):
  //   --split | --unified            layout
  //   --collapse | --expand          hide or show unchanged lines
  //   --context N                    unchanged lines kept around each change when hiding
  //   --ignore-whitespace, --ignore-case
  //   --algorithm NAME               smart | patience | histogram | myers | lcs
  //   --precision NAME               smart | word | char
  // The option words of the earlier command-line Differ are understood after the
  // two files as well: splitview, unifiedview, collapselines, expandelines,
  // contextsize N, ignorewhitespace, ignorecase, lcs, patience, matchlines
  // (saveinputs, tabstospaces and outputpath DIR are accepted and ignored).
  std::wstring evalJs, evalOut;
  bool newInstance = false, mergeFlag = false, evalTool = false;
  int argc = 0;
  LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  for (int i = 1; argv && i < argc; ++i) {
    std::wstring a = argv[i];
    if (a == L"--dev-ui" && i + 1 < argc) { g_devUiDir = fullPath(argv[++i]); g_dev = true; }
    else if (a == L"--devtools") g_dev = true;
    else if (a == L"--run-tests" && i + 1 < argc) { g_reportPath = fullPath(argv[++i]); g_startPage = L"/tests.html"; g_dev = true; newInstance = true; }
    else if (a == L"--eval" && i + 1 < argc) evalJs = argv[++i];
    else if (a == L"--out" && i + 1 < argc) evalOut = fullPath(argv[++i]);
    else if (a == L"--new-instance" || a == L"--wait") { newInstance = true; g_transient = true; }
    else if (a == L"--merge") mergeFlag = true;
    else if (a == L"--tool") evalTool = true;   // with --eval: address a tool window
    else if (a == L"--base" && i + 1 < argc) { g_merge.base = fullPath(argv[++i]); mergeFlag = true; }
    else if (a == L"--local" && i + 1 < argc) { g_merge.local = fullPath(argv[++i]); mergeFlag = true; }
    else if (a == L"--remote" && i + 1 < argc) { g_merge.remote = fullPath(argv[++i]); mergeFlag = true; }
    else if ((a == L"--output" || a == L"--merged" || a == L"-o") && i + 1 < argc) { g_merge.output = fullPath(argv[++i]); mergeFlag = true; }
    else if (a == L"--title" && i + 1 < argc) g_title = argv[++i];
    else if (a == L"--split") addOpt(g_openOpts, L"layout", L"\"split\"");
    else if (a == L"--unified") addOpt(g_openOpts, L"layout", L"\"unified\"");
    else if (a == L"--collapse") addOpt(g_openOpts, L"hideUnchanged", L"true");
    else if (a == L"--expand") addOpt(g_openOpts, L"hideUnchanged", L"false");
    else if (a == L"--ignore-whitespace") addOpt(g_openOpts, L"ignoreWhitespace", L"true");
    else if (a == L"--ignore-case") addOpt(g_openOpts, L"ignoreCase", L"true");
    else if (a == L"--context" && i + 1 < argc) addOpt(g_openOpts, L"context", std::to_wstring(std::max(0, _wtoi(argv[++i]))));
    else if (a == L"--algorithm" && i + 1 < argc) addOpt(g_openOpts, L"algorithm", jsonStr(argv[++i]));
    else if (a == L"--precision" && i + 1 < argc) addOpt(g_openOpts, L"precision", jsonStr(argv[++i]));
    else if (startsWith(a, L"--")) continue;   // unknown option: ignore it
    else if (g_startFiles.size() >= 2 && legacyWord(a, i + 1 < argc ? argv[i + 1] : nullptr, i)) continue;
    else g_startFiles.push_back(fullPath(a));
  }
  if (argv) LocalFree(argv);
  if (!g_title.empty()) addOpt(g_openOpts, L"title", jsonStr(g_title));

  if (mergeFlag || g_startFiles.size() >= 4) {
    // Positional forms: BASE REMOTE LOCAL MERGED, or with --merge: LOCAL REMOTE MERGED.
    auto& f = g_startFiles;
    auto take = [](std::wstring& slot, const std::wstring& v) { if (slot.empty()) slot = v; };
    if (f.size() >= 4) { take(g_merge.base, f[0]); take(g_merge.remote, f[1]); take(g_merge.local, f[2]); take(g_merge.output, f[3]); }
    else if (f.size() == 3) { take(g_merge.local, f[0]); take(g_merge.remote, f[1]); take(g_merge.output, f[2]); }
    else if (f.size() == 2) { take(g_merge.local, f[0]); take(g_merge.remote, f[1]); }
    g_merge.on = !g_merge.local.empty() && !g_merge.remote.empty();
    if (g_merge.on) {
      g_startFiles.clear();
      newInstance = true;
      g_transient = true;
      g_exitCode = 1;   // until the merged result has been saved
    } else if (mergeFlag) {
      // Never report success for a merge that could not even start.
      MessageBoxW(nullptr, L"A merge needs at least the local and the remote file:\n\n"
                           L"Differ.exe --merge --base BASE --local LOCAL --remote REMOTE --output MERGED", kAppName, MB_OK | MB_ICONERROR);
      return 1;
    }
  }

  // Windows opened for a waiting caller get their own class, so that a later launch never hands its files to one of them.
  const bool devClass = g_dev || !evalJs.empty();
  const wchar_t* cls = g_transient || evalTool ? (devClass ? L"DifferToolWindowDev" : L"DifferToolWindow")
                                               : (devClass ? L"DifferMainWindowDev" : L"DifferMainWindow");

  if (!evalJs.empty()) {
    HWND other = FindWindowW(cls, nullptr);
    if (!other) return 2;
    DeleteFileW(evalOut.c_str());
    return sendCopyData(other, COPYDATA_EVAL, evalOut + L"\n" + evalJs) ? 0 : 1;
  }

  // ---- single instance: hand our files to the window that is already open
  // (Windows of their own - a merge, --wait - stay out of this: holding the mutex
  // would make a normal launch wait for a main window that is not coming.)
  HANDLE mutex = newInstance ? nullptr : CreateMutexW(nullptr, FALSE, g_dev ? L"Local\\DifferSingleInstanceDev" : L"Local\\DifferSingleInstance");
  if (mutex && GetLastError() == ERROR_ALREADY_EXISTS) {
    HWND other = nullptr;
    for (int i = 0; i < 50 && !(other = FindWindowW(cls, nullptr)); ++i) Sleep(100);
    if (other) {
      DWORD pid = 0;
      GetWindowThreadProcessId(other, &pid);
      AllowSetForegroundWindow(pid);
      std::wstring payload;
      for (auto& f : g_startFiles) { payload += f; payload += L'\n'; }
      if (!g_openOpts.empty() && !g_startFiles.empty()) { payload += L'?'; payload += g_openOpts; payload += L'\n'; }
      if (payload.empty()) payload = L"\n";
      if (sendCopyData(other, COPYDATA_OPEN, payload)) return 0;
    }
  }

  if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) return 1;
  loadAssets();

  SavedState st{};
  bool haveState = loadState(st);
  if (haveState) { g_dark = st.dark != 0; g_bg = st.bg; }

  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(wc);
  wc.lpfnWndProc = WndProc;
  wc.hInstance = inst;
  wc.hIcon = LoadIconW(inst, MAKEINTRESOURCEW(1));
  wc.hIconSm = wc.hIcon;
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.lpszClassName = cls;
  RegisterClassExW(&wc);

  // With a saved placement the window is created where it was: it then starts
  // with the scaling of that monitor instead of being moved (and rescaled) there.
  const RECT& nr = st.wp.rcNormalPosition;
  g_hwnd = CreateWindowExW(0, cls, kAppName, WS_OVERLAPPEDWINDOW,
                           haveState ? nr.left : CW_USEDEFAULT, haveState ? nr.top : CW_USEDEFAULT,
                           haveState ? nr.right - nr.left : 1280, haveState ? nr.bottom - nr.top : 860,
                           nullptr, nullptr, inst, nullptr);
  if (!g_hwnd) return 1;
  setDarkFrame(g_hwnd, g_dark);

  if (haveState) {
    if (showCmd != SW_SHOWNORMAL && showCmd != SW_SHOWDEFAULT) st.wp.showCmd = static_cast<UINT>(showCmd);
    g_restoring = true;
    SetWindowPlacement(g_hwnd, &st.wp);
    g_restoring = false;
  } else {
    // First run: a comfortable size, centred on the current monitor.
    UINT dpi = GetDpiForWindow(g_hwnd);
    MONITORINFO mi{sizeof(mi)};
    GetMonitorInfoW(MonitorFromWindow(g_hwnd, MONITOR_DEFAULTTONEAREST), &mi);
    int ww = std::min<int>(MulDiv(1280, dpi, 96), mi.rcWork.right - mi.rcWork.left - 40);
    int wh = std::min<int>(MulDiv(860, dpi, 96), mi.rcWork.bottom - mi.rcWork.top - 40);
    SetWindowPos(g_hwnd, nullptr, mi.rcWork.left + (mi.rcWork.right - mi.rcWork.left - ww) / 2,
                 mi.rcWork.top + (mi.rcWork.bottom - mi.rcWork.top - wh) / 2, ww, wh, SWP_NOZORDER | SWP_NOACTIVATE);
    ShowWindow(g_hwnd, showCmd);
  }
  SetWindowPos(g_hwnd, nullptr, 0, 0, 0, 0, SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
  g_lastMaximized = IsZoomed(g_hwnd) != 0;
  UpdateWindow(g_hwnd);

  for (size_t i = 0; i < g_startFiles.size(); ++i) { grant(g_startFiles[i]); if (i < 2) cacheFile(g_startFiles[i]); }
  if (g_merge.on) {
    for (auto* p : {&g_merge.base, &g_merge.local, &g_merge.remote}) {
      if (!p->empty()) { grant(*p); cacheFile(*p); }
    }
    if (!g_merge.output.empty()) grant(g_merge.output);
  }
  startWebView();

  MSG msg;
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }
  if (mutex) CloseHandle(mutex);
  CoUninitialize();
  return g_exitCode;
}
