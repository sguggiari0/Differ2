// Differ - binary size trims.
//
// The host is built without C++ exceptions. libstdc++ still references its
// exception machinery from operator new and the std::__throw_* helpers, which
// drags the demangler, the unwinder and the pthread glue into a static link
// (roughly 140 KB). Supplying trivial replacements here keeps all of that out.
// Every one of these paths means "out of memory" or "logic error": the right
// response in this app is to stop immediately.
#include <windows.h>
#include <cstdlib>
#include <new>

namespace __gnu_cxx {
void __verbose_terminate_handler() { TerminateProcess(GetCurrentProcess(), 3); }
}

namespace std {
void __throw_bad_alloc() { abort(); }
void __throw_bad_array_new_length() { abort(); }
void __throw_length_error(const char*) { abort(); }
void __throw_logic_error(const char*) { abort(); }
void __throw_out_of_range_fmt(const char*, ...) { abort(); }
void __throw_bad_function_call() { abort(); }
}  // namespace std

void* operator new(size_t n) {
  void* p = malloc(n ? n : 1);
  if (!p) abort();
  return p;
}
void* operator new[](size_t n) { return operator new(n); }
void operator delete(void* p) noexcept { free(p); }
void operator delete[](void* p) noexcept { free(p); }
void operator delete(void* p, size_t) noexcept { free(p); }
void operator delete[](void* p, size_t) noexcept { free(p); }
