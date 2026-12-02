// Differ - lightweight syntax highlighter.
//
// A small table-driven tokenizer: good enough colouring for ~35 languages in
// a few hundred lines, fast enough to run on every rendered line.
//
// Token classes: c comment, s string, k keyword, n number/literal, t type,
// f function, v variable, m meta, g tag, a attribute/property, di/dd diff.
'use strict';

const Highlighter = (() => {
  const kw = (s) => new Set(s.split(/\s+/).filter(Boolean));
  const CBLOCK = { open: '/*', close: '*/', cls: 'c' };
  const DQ = { open: '"', esc: true }, SQ = { open: "'", esc: true }, SQ_RAW = { open: "'", esc: false };
  const TPL = { open: '`', close: '`', cls: 's', esc: true };

  const JS_KW = 'break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new of return static super switch this throw try typeof var void while with yield async await get set from as';
  const JS_TYPES = 'Array Object String Number Boolean Map Set WeakMap WeakSet Promise Date RegExp Error Symbol BigInt JSON Math console window document globalThis process module require exports';
  const C_KW = 'auto break case const continue default do else enum extern for goto if inline register return sizeof static struct switch typedef union volatile while';
  const C_TYPES = 'void char short int long float double signed unsigned bool size_t ssize_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t FILE wchar_t';

  const LANGS = {
    javascript: { name: 'JavaScript', ext: 'js mjs cjs jsx', line: ['//'], blocks: [CBLOCK, TPL], strings: [DQ, SQ], keywords: kw(JS_KW), literals: kw('true false null undefined NaN Infinity'), types: kw(JS_TYPES), regex: true, decor: true },
    typescript: { name: 'TypeScript', ext: 'ts tsx mts cts', line: ['//'], blocks: [CBLOCK, TPL], strings: [DQ, SQ], keywords: kw(JS_KW + ' interface type enum implements namespace declare abstract readonly private protected public is keyof infer satisfies override'), literals: kw('true false null undefined NaN Infinity'), types: kw(JS_TYPES + ' string number boolean any unknown never object void symbol bigint Record Partial Readonly Pick Omit'), regex: true, decor: true },
    json: { name: 'JSON', ext: 'json jsonc json5 map webmanifest', special: 'json' },
    html: { name: 'HTML', ext: 'html htm xhtml vue svelte', special: 'markup', embed: true },
    xml: { name: 'XML', ext: 'xml xsd xsl xslt svg plist csproj vcxproj props targets config resx xaml rbxlx rbxmx', special: 'markup' },
    css: { name: 'CSS', ext: 'css scss sass less', special: 'css' },
    python: { name: 'Python', ext: 'py pyw pyi', line: ['#'], blocks: [{ open: '"""', close: '"""', cls: 's' }, { open: "'''", close: "'''", cls: 's' }], strings: [DQ, SQ], keywords: kw('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case'), literals: kw('True False None'), types: kw('int float str bool list dict set tuple bytes object type self cls print len range enumerate zip map filter open super isinstance'), decor: true },
    java: { name: 'Java', ext: 'java', line: ['//'], blocks: [CBLOCK], strings: [DQ, SQ], keywords: kw('abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try volatile while var record sealed permits yield'), literals: kw('true false null'), types: kw('void boolean byte char short int long float double String Integer Long Double Boolean Object List Map Set ArrayList HashMap Optional'), decor: true },
    c: { name: 'C', ext: 'c h', line: ['//'], blocks: [CBLOCK], strings: [DQ, SQ], keywords: kw(C_KW), literals: kw('true false NULL'), types: kw(C_TYPES), pre: true },
    cpp: { name: 'C++', ext: 'cpp cc cxx hpp hh hxx inl ino', line: ['//'], blocks: [CBLOCK], strings: [DQ, SQ], keywords: kw(C_KW + ' alignas alignof and bitand bitor catch class compl concept const_cast constexpr consteval constinit co_await co_return co_yield decltype delete dynamic_cast explicit export friend mutable namespace new noexcept not operator or private protected public reinterpret_cast requires static_assert static_cast template this thread_local throw try typeid typename using virtual xor override final'), literals: kw('true false nullptr NULL'), types: kw(C_TYPES + ' string vector map set unordered_map unordered_set shared_ptr unique_ptr optional pair tuple array std'), pre: true },
    csharp: { name: 'C#', ext: 'cs csx', line: ['//'], blocks: [CBLOCK], strings: [DQ, SQ], keywords: kw('abstract as base break case catch checked class const continue default delegate do else enum event explicit extern finally fixed for foreach goto if implicit in interface internal is lock namespace new operator out override params private protected public readonly ref return sealed sizeof stackalloc static struct switch this throw try typeof unchecked unsafe using virtual volatile while var async await get set init record partial where yield when nameof dynamic'), literals: kw('true false null'), types: kw('void bool byte sbyte char decimal double float int uint long ulong short ushort object string String Task List Dictionary IEnumerable Action Func Guid DateTime'), pre: true },
    go: { name: 'Go', ext: 'go', line: ['//'], blocks: [CBLOCK, { open: '`', close: '`', cls: 's' }], strings: [DQ, SQ], keywords: kw('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'), literals: kw('true false nil iota'), types: kw('bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any append cap close copy delete len make new panic print println recover') },
    rust: { name: 'Rust', ext: 'rs', line: ['//'], blocks: [CBLOCK], strings: [DQ], keywords: kw('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while'), literals: kw('true false None Some Ok Err'), types: kw('bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64 String Vec Option Result Box Rc Arc HashMap HashSet'), pre: true },
    php: { name: 'PHP', ext: 'php phtml', line: ['//', '#'], blocks: [CBLOCK], strings: [DQ, SQ], keywords: kw('abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield'), literals: kw('true false null TRUE FALSE NULL'), types: kw('int float string bool void mixed object iterable self parent'), vars: /\$[A-Za-z_]\w*/y },
    ruby: { name: 'Ruby', ext: 'rb rake gemspec', line: ['#'], blocks: [], strings: [DQ, SQ], keywords: kw('alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require require_relative include extend attr_reader attr_writer attr_accessor puts raise private public protected'), literals: kw('true false nil'), types: kw(''), vars: /[@$][A-Za-z_]\w*|:[A-Za-z_]\w*/y },
    swift: { name: 'Swift', ext: 'swift', line: ['//'], blocks: [CBLOCK], strings: [DQ], keywords: kw('actor associatedtype async await break case catch class continue default defer deinit do else enum extension fallthrough fileprivate final for func guard if import in indirect init inout internal is lazy let mutating nonisolated open operator override private protocol public repeat rethrows return self Self some static struct subscript super switch throw throws try typealias var where while weak unowned'), literals: kw('true false nil'), types: kw('Int Double Float Bool String Character Array Dictionary Set Optional Any AnyObject Void Data Date URL'), decor: true },
    kotlin: { name: 'Kotlin', ext: 'kt kts', line: ['//'], blocks: [CBLOCK, { open: '"""', close: '"""', cls: 's' }], strings: [DQ, SQ], keywords: kw('abstract annotation as break by catch class companion const constructor continue crossinline data do else enum expect external final finally for fun get if import in infix init inline inner interface internal is lateinit noinline object open operator out override package private protected public reified return sealed set super suspend tailrec this throw try typealias val var vararg when where while'), literals: kw('true false null'), types: kw('Any Unit Nothing Int Long Short Byte Double Float Boolean Char String List Map Set Array MutableList MutableMap'), decor: true },
    scala: { name: 'Scala', ext: 'scala sc', line: ['//'], blocks: [CBLOCK, { open: '"""', close: '"""', cls: 's' }], strings: [DQ, SQ], keywords: kw('abstract case catch class def do else enum export extends final finally for forSome given if implicit import lazy match new object override package private protected return sealed super then this throw trait try type using val var while with yield'), literals: kw('true false null'), types: kw('Any AnyRef Unit Int Long Double Float Boolean String List Map Set Option Some None Seq Vector Future') },
    dart: { name: 'Dart', ext: 'dart', line: ['//'], blocks: [CBLOCK, { open: "'''", close: "'''", cls: 's' }, { open: '"""', close: '"""', cls: 's' }], strings: [DQ, SQ], keywords: kw('abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory final finally for get if implements import in interface is late library mixin new on operator part required rethrow return sealed set show static super switch sync this throw try typedef var void while with yield'), literals: kw('true false null'), types: kw('int double num bool String List Map Set Future Stream Object dynamic'), decor: true },
    sql: { name: 'SQL', ext: 'sql ddl dml', line: ['--'], blocks: [CBLOCK], strings: [SQ_RAW], ci: true, keywords: kw('select from where and or not in is null as on join inner left right full outer cross union all distinct group by order having limit offset insert into values update set delete create alter drop table view index database schema primary key foreign references constraint unique default check if exists begin end commit rollback transaction case when then else with recursive asc desc between like top add column grant revoke trigger procedure function returns return declare exec truncate over partition window using natural except intersect'), literals: kw('true false null'), types: kw('int integer bigint smallint tinyint decimal numeric float real double char varchar nvarchar text date time datetime timestamp boolean bit blob json uuid serial count sum avg min max coalesce cast now') },
    shell: { name: 'Shell', ext: 'sh bash zsh ksh fish', line: ['#'], blocks: [], strings: [DQ, SQ_RAW], keywords: kw('if then else elif fi for while until do done case esac in function select return exit break continue local export readonly declare unset shift source alias set echo cd eval exec trap test time'), literals: kw('true false'), types: kw(''), vars: /\$(?:\{[^}]*\}|[A-Za-z_]\w*|[0-9@#?*!$-])/y, fn: false },
    powershell: { name: 'PowerShell', ext: 'ps1 psm1 psd1', line: ['#'], blocks: [{ open: '<#', close: '#>', cls: 'c' }], strings: [DQ, SQ_RAW], ci: true, keywords: kw('begin break catch class continue data define do dynamicparam else elseif end enum exit filter finally for foreach from function hidden if in param process return static switch throw trap try until using var while'), literals: kw('$true $false $null'), types: kw(''), vars: /\$(?:\{[^}]*\}|[A-Za-z_][\w:]*)/y, cmdlets: true },
    batch: { name: 'Batch', ext: 'bat cmd', line: ['::', 'rem ', 'REM ', 'Rem '], blocks: [], strings: [DQ], ci: true, keywords: kw('echo set if else for in do goto call exit setlocal endlocal not exist defined errorlevel equ neq lss leq gtr geq pause start cd pushd popd del copy move mkdir rmdir shift title off on'), literals: kw(''), types: kw(''), vars: /%[\w~]+%|%%?[A-Za-z~]\w*|![\w]+!/y, fn: false },
    lua: { name: 'Lua / Luau', ext: 'lua luau', line: ['--'], blocks: [{ open: '--[[', close: ']]', cls: 'c' }, { open: '--[=[', close: ']=]', cls: 'c' }, { open: '[[', close: ']]', cls: 's' }, { open: '[=[', close: ']=]', cls: 's' }, TPL], strings: [DQ, SQ], keywords: kw('and break do else elseif end for function goto if in local not or repeat return then until while continue export type typeof'), literals: kw('true false nil'), types: kw('string number boolean table any never unknown thread userdata self print pairs ipairs next require select tostring tonumber setmetatable getmetatable pcall xpcall error assert math os coroutine game workspace script Instance Vector3 Vector2 CFrame Color3 UDim2 Enum task') },
    perl: { name: 'Perl', ext: 'pl pm t', line: ['#'], blocks: [], strings: [DQ, SQ], keywords: kw('my our local sub if elsif else unless while until for foreach do last next redo return use no package require print die warn eval and or not xor'), literals: kw('undef'), types: kw(''), vars: /[$@%][A-Za-z_]\w*/y },
    r: { name: 'R', ext: 'r rmd', line: ['#'], blocks: [], strings: [DQ, SQ], keywords: kw('if else repeat while function for next break in return library require source'), literals: kw('TRUE FALSE NULL NA Inf NaN'), types: kw('c list vector matrix data.frame factor numeric character logical integer') },
    haskell: { name: 'Haskell', ext: 'hs lhs', line: ['--'], blocks: [{ open: '{-', close: '-}', cls: 'c' }], strings: [DQ], keywords: kw('case class data default deriving do else forall if import in infix infixl infixr instance let module newtype of then type where qualified as hiding'), literals: kw('True False Nothing'), types: kw('Int Integer Double Float Bool Char String Maybe Either IO'), fn: false },
    dockerfile: { name: 'Dockerfile', ext: 'dockerfile', line: ['#'], blocks: [], strings: [DQ, SQ], keywords: kw('FROM RUN CMD LABEL MAINTAINER EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS'), literals: kw(''), types: kw(''), vars: /\$(?:\{[^}]*\}|[A-Za-z_]\w*)/y, fn: false },
    makefile: { name: 'Makefile', ext: 'mk mak', line: ['#'], blocks: [], strings: [DQ, SQ], keywords: kw('ifeq ifneq ifdef ifndef else endif include define endef export unexport override vpath .PHONY'), literals: kw(''), types: kw(''), vars: /\$(?:\([^)]*\)|\{[^}]*\}|[@<^?*%+|])/y, fn: false },
    yaml: { name: 'YAML', ext: 'yaml yml', special: 'yaml' },
    toml: { name: 'TOML / INI', ext: 'toml ini cfg conf properties env editorconfig gitconfig', special: 'ini' },
    markdown: { name: 'Markdown', ext: 'md markdown mdx', special: 'markdown' },
    diff: { name: 'Diff / Patch', ext: 'diff patch', special: 'diff' },
  };
  const BY_NAME = { dockerfile: 'dockerfile', makefile: 'makefile', gnumakefile: 'makefile', 'cmakelists.txt': null, '.gitconfig': 'toml', '.env': 'toml', '.bashrc': 'shell', '.zshrc': 'shell' };

  const PLAIN_EXT = new Set(['txt', 'text', 'log', 'csv', 'tsv', 'out', 'err', 'lst']);
  const EXT = new Map();
  for (const id of Object.keys(LANGS)) {
    const L = LANGS[id];
    L.id = id;
    for (const e of L.ext.split(' ')) EXT.set(e, id);
    if (!L.special) {
      // multi-line constructs first, longest opener first, so "--[[" wins over "--"
      L.blocks = (L.blocks || []).slice().sort((a, b) => b.open.length - a.open.length);
    }
  }

  const ID_RE = /[A-Za-z_$][\w$]*/y;
  const NUM_RE = /0[xX][\da-fA-F_]+[a-zA-Z]*|0[bB][01_]+[a-zA-Z]*|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?[a-zA-Z%]*/y;
  const REGEX_PREV = '(,=:[!&|?{};+-*%<>~^';

  function findClose(line, from, to, close, esc) {
    if (!esc) {
      const p = line.indexOf(close, from);
      return p === -1 || p + close.length > to ? -1 : p + close.length;
    }
    for (let i = from; i < to; i++) {
      const c = line.charCodeAt(i);
      if (c === 92) { i++; continue; }
      if (line.startsWith(close, i)) return i + close.length;
    }
    return -1;
  }

  // Tokenizes line[from, to) for a table-driven language. Returns the state
  // at the end of the range (0 = code, k = inside blocks[k-1]).
  function generic(L, line, from, to, state, out) {
    let i = from;
    const push = out ? (s, e, c) => { out.push(s, e, c); } : () => {};
    if (state > 0) {
      const b = L.blocks[state - 1];
      const end = findClose(line, i, to, b.close, b.esc);
      if (end === -1) { if (to > i) push(i, to, b.cls); return state; }
      push(i, end, b.cls);
      i = end;
    }
    let prevSig = '';   // last significant character, for the regex heuristic
    outer:
    while (i < to) {
      const c = line.charCodeAt(i);
      if (c === 32 || c === 9) { i++; continue; }

      for (let k = 0; k < L.blocks.length; k++) {
        const b = L.blocks[k];
        if (c === b.open.charCodeAt(0) && line.startsWith(b.open, i)) {
          const end = findClose(line, i + b.open.length, to, b.close, b.esc);
          if (end === -1) { push(i, to, b.cls); return k + 1; }
          push(i, end, b.cls);
          i = end;
          prevSig = 'x';
          continue outer;
        }
      }
      for (let k = 0; k < L.line.length; k++) {
        const lc = L.line[k];
        if (c === lc.charCodeAt(0) && line.startsWith(lc, i)) { push(i, to, 'c'); return 0; }
      }
      if (L.pre && c === 35 /* # */ && line.slice(from, i).trim() === '') {
        // preprocessor / attribute line
        let e = i + 1;
        while (e < to && /[\w!\[]/.test(line[e])) e++;
        push(i, e, 'm');
        i = e;
        prevSig = 'x';
        continue;
      }
      for (let k = 0; k < L.strings.length; k++) {
        const s = L.strings[k];
        if (c === s.open.charCodeAt(0)) {
          let end = findClose(line, i + 1, to, s.open, s.esc);
          if (end === -1) end = to;
          push(i, end, 's');
          i = end;
          prevSig = 'x';
          continue outer;
        }
      }
      if (L.vars) {
        L.vars.lastIndex = i;
        const m = L.vars.exec(line);
        if (m && m.index === i && i + m[0].length <= to) {
          const word = L.ci ? m[0].toLowerCase() : m[0];
          push(i, i + m[0].length, L.literals.has(word) ? 'n' : 'v');
          i += m[0].length;
          prevSig = 'x';
          continue;
        }
      }
      if (c >= 48 && c <= 57) {
        NUM_RE.lastIndex = i;
        const m = NUM_RE.exec(line);
        const e = Math.min(to, i + (m ? m[0].length : 1));
        push(i, e, 'n');
        i = e;
        prevSig = 'x';
        continue;
      }
      if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c > 127) {
        ID_RE.lastIndex = i;
        const m = ID_RE.exec(line);
        if (!m || m.index !== i) { i++; continue; }
        let e = Math.min(to, i + m[0].length);
        let word = line.slice(i, e);
        if (L.cmdlets && line[e] === '-' && /[A-Za-z]/.test(line[e + 1] || '')) {
          // PowerShell Verb-Noun
          ID_RE.lastIndex = e + 1;
          const m2 = ID_RE.exec(line);
          if (m2 && m2.index === e + 1) { e = Math.min(to, e + 1 + m2[0].length); push(i, e, 'f'); i = e; prevSig = 'x'; continue; }
        }
        const key = L.ci ? word.toLowerCase() : word;
        if (L.keywords.has(key)) { push(i, e, 'k'); prevSig = 'k'; }
        else if (L.literals.has(key)) { push(i, e, 'n'); prevSig = 'x'; }
        else if (L.types.has(key)) { push(i, e, 't'); prevSig = 'x'; }
        else {
          if (L.fn !== false) {
            let p = e;
            while (p < to && line.charCodeAt(p) === 32) p++;
            if (line.charCodeAt(p) === 40) push(i, e, 'f');
          }
          prevSig = 'x';
        }
        i = e;
        continue;
      }
      if (L.decor && c === 64 /* @ */) {
        ID_RE.lastIndex = i + 1;
        const m = ID_RE.exec(line);
        if (m && m.index === i + 1) { const e = Math.min(to, i + 1 + m[0].length); push(i, e, 'm'); i = e; prevSig = 'x'; continue; }
      }
      if (L.regex && c === 47 /* / */ && (prevSig === '' || prevSig === 'k' || REGEX_PREV.includes(prevSig))) {
        // regular expression literal
        let e = i + 1, inClass = false, okEnd = -1;
        for (; e < to; e++) {
          const ch = line.charCodeAt(e);
          if (ch === 92) { e++; continue; }
          if (ch === 91) inClass = true;
          else if (ch === 93) inClass = false;
          else if (ch === 47 && !inClass) { okEnd = e + 1; break; }
        }
        if (okEnd !== -1) {
          while (okEnd < to && /[a-z]/.test(line[okEnd])) okEnd++;
          push(i, okEnd, 's');
          i = okEnd;
          prevSig = 'x';
          continue;
        }
      }
      prevSig = line[i];
      i++;
    }
    return 0;
  }

  // ---- special formats

  function json(line, out) {
    const re = /"(?:[^"\\]|\\.)*"?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b|\/\/.*$/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      const s = m.index, e = s + m[0].length;
      const c = m[0].charCodeAt(0);
      if (c === 34) {
        let p = e;
        while (p < line.length && (line.charCodeAt(p) === 32 || line.charCodeAt(p) === 9)) p++;
        out.push(s, e, line.charCodeAt(p) === 58 ? 'a' : 's');
      } else if (c === 47) out.push(s, e, 'c');
      else if (c === 116 || c === 102 || c === 110) out.push(s, e, 'k');
      else out.push(s, e, 'n');
    }
    return 0;
  }

  function css(line, from, to, state, out) {
    let i = from;
    if (state === 1) {
      const end = findClose(line, i, to, '*/', false);
      if (end === -1) { if (out && to > i) out.push(i, to, 'c'); return 1; }
      if (out) out.push(i, end, 'c');
      i = end;
    }
    const seg = line.slice(0, to);
    // "//" starts a comment (scss, less) unless it is part of a URL
    const re = /\/\*|(?<![:(\w])\/\/.*$|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|@[\w-]+|#[\da-fA-F]{3,8}\b|!important|-?\d*\.?\d+(?:%|[a-zA-Z]+)?|[\w-]+(?=\s*:(?!:))|[\w-]+(?=\()|\$[\w-]+|--[\w-]+/g;
    re.lastIndex = i;
    let m;
    while ((m = re.exec(seg)) !== null) {
      const s = m.index, t = m[0];
      let e = s + t.length;
      if (t === '/*') {
        const end = findClose(line, s + 2, to, '*/', false);
        if (end === -1) { if (out) out.push(s, to, 'c'); return 1; }
        if (out) out.push(s, end, 'c');
        re.lastIndex = end;
        continue;
      }
      if (!out) continue;
      const c = t.charCodeAt(0);
      if (c === 47) out.push(s, e, 'c');
      else if (c === 34 || c === 39) out.push(s, e, 's');
      else if (c === 64 || t === '!important') out.push(s, e, 'k');
      else if (c === 35 || (c >= 48 && c <= 57) || ((c === 45 || c === 46) && /\d/.test(t[1] || ''))) out.push(s, e, 'n');
      else if (c === 36 || t.startsWith('--')) out.push(s, e, 'v');
      else if (seg.charCodeAt(e) === 40) out.push(s, e, 'f');
      else if (!/[{]/.test(seg.slice(e))) out.push(s, e, 'a');   // "name:" in a declaration, not a selector
    }
    return 0;
  }

  // Markup states: 0 text, 1 comment, 2 tag, 3 <script ...>, 4 <style ...>,
  // 5 CDATA, 16+n script body (n = JS state), 32+n style body (n = CSS state).
  const SCRIPT = 16, STYLE = 32;
  function markup(L, line, state, out) {
    const n = line.length;
    let i = 0;
    const push = out ? (s, e, c) => { if (e > s) out.push(s, e, c); } : () => {};
    while (i < n) {
      if (state === 1) {
        const p = line.indexOf('-->', i);
        if (p === -1) { push(i, n, 'c'); return 1; }
        push(i, p + 3, 'c'); i = p + 3; state = 0;
      } else if (state === 5) {
        const p = line.indexOf(']]>', i);
        if (p === -1) { push(i, n, 's'); return 5; }
        push(i, p + 3, 's'); i = p + 3; state = 0;
      } else if (state >= STYLE) {
        const p = line.toLowerCase().indexOf('</style', i);
        const end = p === -1 ? n : p;
        const sub = css(line, i, end, state - STYLE, out);
        if (p === -1) return STYLE + sub;
        i = p; state = 0;
      } else if (state >= SCRIPT) {
        const p = line.toLowerCase().indexOf('</script', i);
        const end = p === -1 ? n : p;
        const sub = generic(LANGS.javascript, line, i, end, state - SCRIPT, out);
        if (p === -1) return SCRIPT + sub;
        i = p; state = 0;
      } else if (state >= 2) {
        // inside a tag: attributes
        const c = line.charCodeAt(i);
        if (c === 62 /* > */) {
          push(i, i + 1, 'g');
          i++;
          state = state === 3 ? SCRIPT : state === 4 ? STYLE : 0;
        } else if (c === 47 && line.charCodeAt(i + 1) === 62) {
          push(i, i + 2, 'g'); i += 2; state = 0;
        } else if (c === 34 || c === 39) {
          let e = line.indexOf(line[i], i + 1);
          e = e === -1 ? n : e + 1;
          push(i, e, 's'); i = e;
        } else if (c === 32 || c === 9 || c === 61) {
          i++;
        } else {
          let e = i;
          while (e < n && !/[\s=>"']/.test(line[e]) && !(line[e] === '/' && line[e + 1] === '>')) e++;
          if (e === i) e++;
          push(i, e, 'a'); i = e;
        }
      } else {
        const p = line.indexOf('<', i);
        if (p === -1) return 0;
        if (line.startsWith('<!--', p)) { i = p; state = 1; continue; }
        if (line.startsWith('<![CDATA[', p)) { push(p, p + 9, 'm'); i = p + 9; state = 5; continue; }
        const m = /^<[\/!?]?[A-Za-z][\w:.-]*/.exec(line.slice(p, p + 80));
        if (!m) { i = p + 1; continue; }
        push(p, p + m[0].length, 'g');
        i = p + m[0].length;
        const name = m[0].replace(/^<[\/!?]?/, '').toLowerCase();
        const closing = m[0][1] === '/';
        state = L.embed && !closing && name === 'script' ? 3 : L.embed && !closing && name === 'style' ? 4 : 2;
      }
    }
    return state;
  }

  function yaml(line, out) {
    const hash = line.search(/(^|\s)#/);
    const end = hash === -1 ? line.length : (line[hash] === '#' ? hash : hash + 1);
    const body = line.slice(0, end);
    if (/^(---|\.\.\.)\s*$/.test(body)) { out.push(0, body.trimEnd().length, 'm'); }
    else {
      const km = /^(\s*(?:-\s+)*)((?:"[^"]*"|'[^']*'|[^\s#:&*!|>'"%@`{}\[\],-][^#:]*?))\s*:(?=\s|$)/.exec(body);
      let p = 0;
      if (km) { out.push(km[1].length, km[1].length + km[2].length, 'a'); p = km[0].length; }
      const re = /"(?:[^"\\]|\\.)*"?|'[^']*'?|[&*][\w-]+|![\w!/-]+|(?<![\w.-])-?\d+(?:\.\d+)?(?![\w.-])|(?<![\w-])(?:true|false|null|yes|no|on|off|~)(?![\w-])/gi;
      re.lastIndex = p;
      let m;
      while ((m = re.exec(body)) !== null) {
        const c = m[0].charCodeAt(0);
        const cls = c === 34 || c === 39 ? 's' : c === 38 || c === 42 || c === 33 ? 'v' : /^[-\d]/.test(m[0]) ? 'n' : 'k';
        out.push(m.index, m.index + m[0].length, cls);
      }
    }
    if (hash !== -1) out.push(end, line.length, 'c');
    return 0;
  }

  function ini(line, out) {
    const t = line.trimStart();
    const off = line.length - t.length;
    if (t[0] === '#' || t[0] === ';') { out.push(off, line.length, 'c'); return 0; }
    if (t[0] === '[') { out.push(off, line.trimEnd().length, 'k'); return 0; }
    const eq = line.search(/[=:]/);
    if (eq === -1) return 0;
    const key = line.slice(0, eq);
    if (key.trim()) out.push(off, off + key.trim().length, 'a');
    const re = /"(?:[^"\\]|\\.)*"?|'[^']*'?|\s#.*$|(?<![\w.-])-?\d+(?:\.\d+)?(?![\w.:-])|\b(?:true|false|yes|no|on|off)\b/gi;
    re.lastIndex = eq + 1;
    let m;
    while ((m = re.exec(line)) !== null) {
      const c = m[0].trimStart().charCodeAt(0);
      out.push(m.index + (m[0].length - m[0].trimStart().length), m.index + m[0].length, c === 34 || c === 39 ? 's' : c === 35 ? 'c' : /^[-\d]/.test(m[0]) ? 'n' : 'k');
    }
    return 0;
  }

  function markdown(line, state, out) {
    const push = out ? (s, e, c) => out.push(s, e, c) : () => {};
    // Fenced code. The state remembers which fence opened it (` or ~, and how
    // long): only one of the same kind, at least as long and with nothing
    // after it, closes it - so a ``` line inside a ~~~~ block is just text.
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (state !== 0) {
      const tilde = (state - 1) % 2 === 1, len = 3 + ((state - 1) >> 1);
      if (fence && (fence[1][0] === '~') === tilde && fence[1].length >= len && !/\S/.test(line.slice(fence[0].length))) { push(0, line.length, 'm'); return 0; }
      if (line.length) push(0, line.length, 's');
      return state;
    }
    if (fence) { push(0, line.length, 'm'); return 1 + (fence[1][0] === '~' ? 1 : 0) + 2 * Math.min(fence[1].length - 3, 100); }
    if (!out) return 0;
    if (/^\s{0,3}#{1,6}\s/.test(line)) { push(0, line.length, 'k'); return 0; }
    if (/^\s*>/.test(line)) { push(0, line.length, 'c'); return 0; }
    const lm = /^\s*(?:[-*+]|\d+[.)])\s/.exec(line);
    if (lm) push(0, lm[0].length, 'k');
    const re = /`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|!?\[[^\]]*\]\([^)]*\)|<https?:[^>]+>|https?:\/\/\S+/g;
    re.lastIndex = lm ? lm[0].length : 0;
    let m;
    while ((m = re.exec(line)) !== null) {
      const c = m[0].charCodeAt(0);
      push(m.index, m.index + m[0].length, c === 96 ? 's' : c === 42 || c === 95 ? 't' : 'v');
    }
    return 0;
  }

  function diffFmt(line, out) {
    if (!line) return 0;
    const c = line.charCodeAt(0);
    if (line.startsWith('@@')) out.push(0, line.length, 'm');
    else if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) out.push(0, line.length, 'k');
    else if (c === 43) out.push(0, line.length, 'di');
    else if (c === 45) out.push(0, line.length, 'dd');
    else if (c === 92) out.push(0, line.length, 'c');
    return 0;
  }

  // ---- public API

  // Returns { tok: [start, end, class, ...], state } for one line.
  function tokens(id, line, state) {
    const L = LANGS[id];
    const tok = [];
    if (!L) return { tok, state: 0 };
    if (line.length > 5000) return { tok, state: state || 0 };   // do not burn time on minified blobs
    let st = 0;
    switch (L.special) {
      case undefined: st = generic(L, line, 0, line.length, state || 0, tok); break;
      case 'json': json(line, tok); break;
      case 'css': st = css(line, 0, line.length, state || 0, tok); break;
      case 'markup': st = markup(L, line, state || 0, tok); break;
      case 'yaml': yaml(line, tok); break;
      case 'ini': ini(line, tok); break;
      case 'markdown': st = markdown(line, state || 0, tok); break;
      case 'diff': diffFmt(line, tok); break;
    }
    return { tok, state: st };
  }

  // Start-of-line states for a whole document, or null when every line starts
  // in the default state (the common case, which then costs nothing).
  function scan(id, lines) {
    const L = LANGS[id];
    if (!L) return null;
    const stateful = L.special ? (L.special === 'css' || L.special === 'markup' || L.special === 'markdown') : L.blocks.length > 0;
    if (!stateful) return null;
    const n = lines.length;
    const states = new Int32Array(n + 1);
    let st = 0, any = false;
    for (let i = 0; i < n; i++) {
      states[i] = st;
      const line = lines[i];
      if (line.length > 5000) continue;
      if (L.special === 'css') st = css(line, 0, line.length, st, null);
      else if (L.special === 'markup') st = markup(L, line, st, null);
      else if (L.special === 'markdown') st = markdown(line, st, null);
      else st = generic(L, line, 0, line.length, st, null);
      if (st) any = true;
    }
    return any ? states : null;
  }

  function byName(filename) {
    if (!filename) return null;
    const base = filename.replace(/^.*[\\/]/, '').toLowerCase();
    if (Object.prototype.hasOwnProperty.call(BY_NAME, base)) return BY_NAME[base];
    if (base.startsWith('dockerfile')) return 'dockerfile';
    const dot = base.lastIndexOf('.');
    if (dot <= 0) return null;
    const ext = base.slice(dot + 1);
    if (PLAIN_EXT.has(ext)) return '';   // known plain text: do not guess from content
    return EXT.get(ext) || null;
  }

  function detect(text) {
    if (!text) return null;
    const head = text.slice(0, 6000);
    const first = head.trimStart();
    if (!first) return null;
    const sh = /^#!.*?\b(python|node|deno|bash|zsh|sh|ruby|perl|lua|pwsh)[\d.]*(?![\w-])/.exec(first);
    if (sh) return { python: 'python', node: 'javascript', deno: 'typescript', bash: 'shell', zsh: 'shell', sh: 'shell', ruby: 'ruby', perl: 'perl', lua: 'lua', pwsh: 'powershell' }[sh[1]];
    if (first.startsWith('<?php')) return 'php';
    if (first.startsWith('<?xml')) return 'xml';
    if (/^<!doctype html|^<html[\s>]/i.test(first)) return 'html';
    if (/^[{\[]/.test(first) && /^[{\[]\s*("|\{|\[|\}|\]|-?\d|true|false|null)/.test(first)) return 'json';
    if (first[0] === '<' && /^<[A-Za-z!][^>]*>/.test(first)) return /<(div|span|p|a|body|head|script|style|table|ul|li|h[1-6]|img|link|meta|button|input|form)\b/i.test(head) ? 'html' : 'xml';
    if (/^(diff --git |Index: |--- \S.*\r?\n\+\+\+ \S|@@ -\d+)/m.test(head)) return 'diff';

    const score = {};
    const add = (id, re, w) => { const m = head.match(re); if (m) score[id] = (score[id] || 0) + m.length * (w || 1); };
    add('python', /^\s*(?:def|class)\s+\w+.*:\s*(?:#.*)?$/gm, 3);
    add('python', /^\s*(?:from\s+[\w.]+\s+)?import\s+[\w.*, ]+$/gm, 2);
    add('python', /\b(?:elif|self\.\w+|None|True|False|__\w+__)\b/g, 1);
    add('javascript', /\b(?:const|let|var)\s+[\w${}\[\], ]+\s*=|=>|\bfunction\s*[\w$]*\s*\(|\bconsole\.\w+\(|\brequire\(|module\.exports|\bexport\s+(?:default|const|function|class)\b|===/g, 2);
    add('typescript', /:\s*(?:string|number|boolean|void|any|unknown)\b|\binterface\s+\w+\s*(?:extends\s+[\w, ]+)?\{|\btype\s+\w+\s*(?:<[^>]*>)?\s*=|\bas\s+(?:const|string|number|any)\b/g, 3);
    add('java', /\b(?:public|private|protected)\s+(?:static\s+)?(?:final\s+)?(?:class|void|int|String|boolean|interface)\b|\bSystem\.out\.|^import\s+java[\w.]*;/gm, 3);
    add('csharp', /^using\s+[\w.]+;|\bnamespace\s+[\w.]+|\b(?:public|private|internal|protected)\s+(?:static\s+|async\s+|override\s+|sealed\s+)*(?:class|void|string|int|bool|Task|var)\b|\bConsole\.Write/gm, 3);
    add('cpp', /#include\s*<\w+>|\bstd::\w+|\btemplate\s*<|\bnullptr\b|\bcout\s*<</g, 3);
    add('c', /#include\s*[<"][\w./]+\.h[>"]|\bprintf\s*\(|\bmalloc\s*\(|\bint\s+main\s*\(|#define\s+\w+/g, 2);
    add('go', /^package\s+\w+\s*$|\bfunc\s+(?:\(\w+\s+\*?\w+\)\s+)?\w+\(|:=|\bfmt\.\w+\(/gm, 3);
    add('rust', /\bfn\s+\w+\s*[<(]|\blet\s+mut\b|\bimpl(?:<[^>]*>)?\s+\w+|\buse\s+\w+::|\bpub\s+(?:fn|struct|enum|mod)\b|println!\(/g, 3);
    add('ruby', /^\s*(?:def|module|class)\s+[\w:.?!]+\s*$|^\s*require\s+['"]|\bputs\s|\.each\s+do\b|^\s*end\s*$/gm, 1.5);
    add('lua', /\blocal\s+(?:function\s+)?[\w, ]+|\bfunction\s+[\w.:]+\s*\(|\bthen\s*$|^\s*end\b|~=|\bnil\b|\b(?:game|script|workspace):/gm, 1.5);
    add('sql', /\b(?:SELECT\s.+\sFROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+(?:TABLE|INDEX|VIEW)|ALTER\s+TABLE|GROUP\s+BY|ORDER\s+BY|LEFT\s+JOIN|INNER\s+JOIN)\b/gi, 4);
    add('shell', /^\s*(?:echo|export|fi|done|esac|sudo|set -[a-z]+)\b|^\s*if\s+\[|\$\{\w+[^}]*\}|\$\(\w+/gm, 2);
    add('powershell', /\$\w+\s*=|\b(?:Get|Set|New|Remove|Write|Add|Invoke|Test|Import|Export)-\w+|\bparam\s*\(|\s-(?:eq|ne|gt|lt|like|match)\s/g, 2);
    add('css', /^\s*[.#]?[\w-][\w\s.#:>,\[\]="'-]*\{\s*$|^\s*[\w-]+\s*:\s*[^;{}]+;\s*$/gm, 1.5);
    add('yaml', /^\s*(?:-\s+)?[\w."'-]+:(?:\s+\S.*)?$|^---\s*$/gm, 1);
    add('markdown', /^#{1,6}\s+\S|^\s*[-*]\s+\S|\[[^\]]+\]\([^)]+\)|^```|\*\*[^*\n]+\*\*/gm, 1.5);
    add('toml', /^\s*\[[\w ."-]+\]\s*$|^\s*[\w.-]+\s*=\s*\S.*$/gm, 1.2);
    add('kotlin', /\bfun\s+(?:<[^>]*>\s*)?[\w.]+\(|\bval\s+\w+\s*[:=]|\bdata\s+class\b/g, 3);
    add('swift', /\bfunc\s+\w+\s*[<(]|\bguard\s+let\b|\bimport\s+(?:Foundation|UIKit|SwiftUI)\b|\b(?:let|var)\s+\w+\s*:\s*[A-Z]\w*/g, 2.5);
    add('php', /\$\w+\s*=|\$this->|->\w+\(|\becho\s/g, 1.5);

    if (score.typescript >= 3 && score.javascript) { score.typescript += score.javascript; delete score.javascript; }
    if (score.cpp && score.c) { score.cpp += score.c; delete score.c; }
    let best = null, bestScore = 0, second = 0;
    for (const id of Object.keys(score)) {
      if (score[id] > bestScore) { second = bestScore; bestScore = score[id]; best = id; }
      else if (score[id] > second) second = score[id];
    }
    const lineCount = (head.match(/\n/g) || []).length + 1;
    if (!best || bestScore < 5 || bestScore < lineCount * 0.12 || bestScore < second * 1.25) return null;
    return best;
  }

  const list = Object.keys(LANGS).map((id) => ({ id, name: LANGS[id].name })).sort((a, b) => a.name.localeCompare(b.name));
  const name = (id) => (LANGS[id] ? LANGS[id].name : '');

  return { list, name, tokens, scan, byName, detect };
})();

// Called by the engine test page.
function runHighlightTests(ok, section, log) {
  section('highlighter');
  const H = Highlighter;
  const classes = (id, line, st) => {
    const r = H.tokens(id, line, st || 0);
    const o = [];
    for (let i = 0; i < r.tok.length; i += 3) o.push(r.tok[i + 2] + ':' + line.slice(r.tok[i], r.tok[i + 1]));
    return o.join(' ');
  };
  ok(classes('javascript', 'const x = 42; // hi') === 'k:const n:42 c:// hi', 'js basic', classes('javascript', 'const x = 42; // hi'));
  ok(classes('javascript', 'return foo("a\\"b", /re[/]x/g);') === 'k:return f:foo s:"a\\"b" s:/re[/]x/g', 'js string + regex', classes('javascript', 'return foo("a\\"b", /re[/]x/g);'));
  ok(H.tokens('javascript', 'a /* open', 0).state === 1 && classes('javascript', 'still */ let y', 1) === 'c:still */ k:let', 'js block comment state');
  ok(classes('python', 'def f(x): # c') === 'k:def f:f c:# c', 'python', classes('python', 'def f(x): # c'));
  ok(H.tokens('python', 'x = """doc', 0).state > 0, 'python triple quote state');
  ok(classes('json', '{"a": "b", "n": 1.5, "t": true}') === 'a:"a" s:"b" a:"n" n:1.5 a:"t" k:true', 'json', classes('json', '{"a": "b", "n": 1.5, "t": true}'));
  ok(classes('html', '<a href="x">t</a>') === 'g:<a a:href s:"x" g:> g:</a g:>', 'html', classes('html', '<a href="x">t</a>'));
  ok(H.tokens('html', '<script>', 0).state === 16 && classes('html', 'let a = 1;</script>', 16).startsWith('k:let n:1'), 'html embedded script', classes('html', 'let a = 1;</script>', 16));
  ok(classes('lua', 'local x = nil -- c') === 'k:local n:nil c:-- c', 'lua', classes('lua', 'local x = nil -- c'));
  ok(H.tokens('lua', '--[[ long', 0).state > 0, 'lua long comment');
  ok(classes('yaml', 'key: "v" # c') === 'a:key s:"v" c:# c', 'yaml', classes('yaml', 'key: "v" # c'));
  ok(classes('sql', 'select * FROM t') === 'k:select k:FROM', 'sql case-insensitive', classes('sql', 'select * FROM t'));
  ok(H.byName('C:\\x\\Foo.TS') === 'typescript' && H.byName('Dockerfile') === 'dockerfile' && H.byName('a.txt') === '' && H.byName('noext') === null, 'byName');
  ok(H.detect('{\n  "a": 1\n}') === 'json', 'detect json');
  ok(H.detect('import os\n\ndef main():\n    print("x")\n\nclass A:\n    pass\n') === 'python', 'detect python', String(H.detect('import os\n\ndef main():\n    print("x")\n\nclass A:\n    pass\n')));
  ok(H.detect('const a = 1;\nfunction f() { return a; }\nconsole.log(f());\n') === 'javascript', 'detect js');
  ok(H.detect('The quick brown fox jumps over the lazy dog.\nNothing to see here, just prose.\n') === null, 'detect prose -> none');
  ok(H.scan('javascript', ['let a = 1;', 'let b = 2;']) === null, 'scan: no multi-line state');
  const st = H.scan('javascript', ['/* a', 'b */ x', 'y']);
  ok(st && st[0] === 0 && st[1] === 1 && st[2] === 0, 'scan states');
}
