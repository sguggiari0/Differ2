// Build helper: bundle the UI files into one LZMS-compressed archive that the
// host embeds as a resource.
//   pack <out.pak> <ui-dir> <file> [file...]
// Layout: "DPK1" u32 rawSize, then compressed { u32 count, { u16 nameLen, name, u32 size, data }* }
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <compressapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned char* slurp(const char* path, size_t* size) {
  FILE* f = fopen(path, "rb");
  if (!f) return NULL;
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  unsigned char* buf = (unsigned char*)malloc(n ? n : 1);
  if (fread(buf, 1, n, f) != (size_t)n) { fclose(f); free(buf); return NULL; }
  fclose(f);
  *size = (size_t)n;
  return buf;
}

int main(int argc, char** argv) {
  if (argc < 4) { fprintf(stderr, "usage: pack <out.pak> <ui-dir> <file> [file...]\n"); return 2; }
  size_t cap = 1 << 20, len = 0;
  unsigned char* raw = (unsigned char*)malloc(cap);
  unsigned count = (unsigned)(argc - 3);
  memcpy(raw, &count, 4);
  len = 4;
  for (int i = 3; i < argc; ++i) {
    char path[1024];
    snprintf(path, sizeof(path), "%s/%s", argv[2], argv[i]);
    size_t size = 0;
    unsigned char* data = slurp(path, &size);
    if (!data) { fprintf(stderr, "pack: cannot read %s\n", path); return 1; }
    unsigned short nlen = (unsigned short)strlen(argv[i]);
    while (len + 2 + nlen + 4 + size > cap) { cap *= 2; raw = (unsigned char*)realloc(raw, cap); }
    memcpy(raw + len, &nlen, 2); len += 2;
    memcpy(raw + len, argv[i], nlen); len += nlen;
    unsigned dsize = (unsigned)size;
    memcpy(raw + len, &dsize, 4); len += 4;
    memcpy(raw + len, data, size); len += size;
    free(data);
  }

  COMPRESSOR_HANDLE ch = NULL;
  if (!CreateCompressor(COMPRESS_ALGORITHM_LZMS, NULL, &ch)) { fprintf(stderr, "pack: CreateCompressor failed\n"); return 1; }
  SIZE_T outCap = len + 65536, outLen = 0;
  unsigned char* out = (unsigned char*)malloc(outCap);
  if (!Compress(ch, raw, len, out, outCap, &outLen)) { fprintf(stderr, "pack: Compress failed (%lu)\n", GetLastError()); return 1; }
  CloseCompressor(ch);

  FILE* f = fopen(argv[1], "wb");
  if (!f) { fprintf(stderr, "pack: cannot write %s\n", argv[1]); return 1; }
  unsigned rawSize = (unsigned)len;
  fwrite("DPK1", 1, 4, f);
  fwrite(&rawSize, 4, 1, f);
  fwrite(out, 1, outLen, f);
  fclose(f);
  printf("pack: %u files, %u -> %u bytes\n", count, rawSize, (unsigned)outLen + 8);
  return 0;
}
