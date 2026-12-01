// Build helper: draw the Differ app icon and write a multi-resolution .ico.
//   mkicon <out.ico> [preview.png]
//
// The mark: two overlapping rounded squares, one upright and one slightly
// slanted. Where they overlap the icon is white and carries a delta
// (triangle); the part only the slanted square covers (left and bottom) is
// red, the part only the upright one covers (top and right) is green -
// what was removed and what was added. No outline.
// Keep in sync with LOGO_SVG in ui/core.js (same geometry, 24-unit grid).
#define WIN32_LEAN_AND_MEAN
#define COBJMACROS
#include <windows.h>
#include <objbase.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { UINT32 GdiplusVersion; void* cb; BOOL a; BOOL b; } GdiplusStartupInput;
int __stdcall GdiplusStartup(ULONG_PTR*, const GdiplusStartupInput*, void*);
int __stdcall GdipCreateBitmapFromScan0(int, int, int, int, BYTE*, void**);
int __stdcall GdipGetImageGraphicsContext(void*, void**);
int __stdcall GdipSetSmoothingMode(void*, int);
int __stdcall GdipSetPixelOffsetMode(void*, int);
int __stdcall GdipGraphicsClear(void*, unsigned);
int __stdcall GdipCreatePath(int, void**);
int __stdcall GdipAddPathArc(void*, float, float, float, float, float, float);
int __stdcall GdipAddPathLine(void*, float, float, float, float);
int __stdcall GdipClosePathFigure(void*);
int __stdcall GdipCreateSolidFill(unsigned, void**);
int __stdcall GdipCreatePen1(unsigned, float, int, void**);
int __stdcall GdipSetPenLineJoin(void*, int);
int __stdcall GdipFillPath(void*, void*, void*);
int __stdcall GdipDrawPath(void*, void*, void*);
int __stdcall GdipDeletePath(void*);
int __stdcall GdipDeleteBrush(void*);
int __stdcall GdipDeletePen(void*);
int __stdcall GdipDeleteGraphics(void*);
int __stdcall GdipDisposeImage(void*);
int __stdcall GdipScaleWorldTransform(void*, float, float, int);
int __stdcall GdipTranslateWorldTransform(void*, float, float, int);
int __stdcall GdipRotateWorldTransform(void*, float, int);
int __stdcall GdipResetWorldTransform(void*);
int __stdcall GdipSaveImageToStream(void*, IStream*, const CLSID*, const void*);
int __stdcall GdipBitmapGetPixel(void*, int, int, unsigned*);
int __stdcall GdipBitmapSetPixel(void*, int, int, unsigned);

#define RED   0x00E54D2E   /* removed: the slanted square, visible at the left and bottom */
#define GREEN 0x0012A594   /* added: the upright square, visible at the top and right */
#define PAPER 0x00FFFFFF   /* where both overlap */
#define INK   0xFF1A211E

// geometry on a 24-unit grid
#define SQ 16.4f          // side of both squares
#define RAD 4.0f          // corner radius
#define FRONT_X 5.7f      // upright square (upper right)
#define FRONT_Y 1.6f
#define BACK_CX 11.2f     // centre of the slanted square (lower left)
#define BACK_CY 12.5f
#define SLANT (-7.0f)     // degrees
#define DELTA_CX 12.55f   // the delta sits in the middle of the overlap
#define DELTA_TOP 7.3f
#define DELTA_BASE 14.8f
#define DELTA_HALF 4.3f
#define DELTA_STROKE 2.0f

static void* round_rect_path(float x, float y, float w, float h, float r) {
  void* path = NULL;
  float d = r * 2;
  GdipCreatePath(0, &path);
  GdipAddPathArc(path, x, y, d, d, 180, 90);
  GdipAddPathArc(path, x + w - d, y, d, d, 270, 90);
  GdipAddPathArc(path, x + w - d, y + h - d, d, d, 0, 90);
  GdipAddPathArc(path, x, y + h - d, d, d, 90, 90);
  GdipClosePathFigure(path);
  return path;
}

// Anti-aliased coverage (0..255) of one of the two squares, rendered on its own.
static unsigned char* coverage(int s, int slanted) {
  void* bmp = NULL; void* g = NULL; void* brush = NULL;
  GdipCreateBitmapFromScan0(s, s, 0, 0x26200A /*32bppARGB*/, NULL, &bmp);
  GdipGetImageGraphicsContext(bmp, &g);
  GdipSetSmoothingMode(g, 4);
  GdipSetPixelOffsetMode(g, 4);
  GdipGraphicsClear(g, 0x00000000);
  float k = (float)s / 24.0f;
  GdipScaleWorldTransform(g, k, k, 0);
  void* path;
  if (slanted) {
    GdipTranslateWorldTransform(g, BACK_CX, BACK_CY, 0);
    GdipRotateWorldTransform(g, SLANT, 0);
    path = round_rect_path(-SQ / 2, -SQ / 2, SQ, SQ, RAD);
  } else {
    path = round_rect_path(FRONT_X, FRONT_Y, SQ, SQ, RAD);
  }
  GdipCreateSolidFill(0xFFFFFFFF, &brush);
  GdipFillPath(g, brush, path);
  GdipDeleteBrush(brush);
  GdipDeletePath(path);
  GdipDeleteGraphics(g);
  unsigned char* cov = (unsigned char*)malloc((size_t)s * s);
  for (int y = 0; y < s; ++y)
    for (int x = 0; x < s; ++x) {
      unsigned argb = 0;
      GdipBitmapGetPixel(bmp, x, y, &argb);
      cov[y * s + x] = (unsigned char)(argb >> 24);
    }
  GdipDisposeImage(bmp);
  return cov;
}

static unsigned char* render_png(int s, size_t* outSize) {
  // The two squares are composed per pixel so every edge stays anti-aliased:
  // overlap = paper, upright only = green, slanted only = red.
  unsigned char* up = coverage(s, 0);
  unsigned char* sl = coverage(s, 1);
  void* bmp = NULL; void* g = NULL;
  GdipCreateBitmapFromScan0(s, s, 0, 0x26200A, NULL, &bmp);
  static const unsigned cols[3] = { PAPER, GREEN, RED };
  for (int y = 0; y < s; ++y)
    for (int x = 0; x < s; ++x) {
      float a = up[y * s + x] / 255.0f, b = sl[y * s + x] / 255.0f;
      float w[3] = { a * b, a * (1 - b), b * (1 - a) };
      float alpha = w[0] + w[1] + w[2];
      unsigned px = 0;
      if (alpha > 0.0f) {
        float r = 0, gg = 0, bl = 0;
        for (int c = 0; c < 3; ++c) {
          r += w[c] * ((cols[c] >> 16) & 255);
          gg += w[c] * ((cols[c] >> 8) & 255);
          bl += w[c] * (cols[c] & 255);
        }
        px = ((unsigned)(alpha * 255.0f + 0.5f) << 24) | ((unsigned)(r / alpha + 0.5f) << 16) |
             ((unsigned)(gg / alpha + 0.5f) << 8) | (unsigned)(bl / alpha + 0.5f);
      }
      GdipBitmapSetPixel(bmp, x, y, px);
    }
  free(up);
  free(sl);

  // delta
  GdipGetImageGraphicsContext(bmp, &g);
  GdipSetSmoothingMode(g, 4);
  GdipSetPixelOffsetMode(g, 4);
  float k = (float)s / 24.0f;
  float width = DELTA_STROKE;
  if (width * k < 1.5f) width = 1.5f / k;   // never thinner than a pixel and a half
  GdipScaleWorldTransform(g, k, k, 0);
  void* tri = NULL; void* pen = NULL;
  GdipCreatePath(0, &tri);
  GdipAddPathLine(tri, DELTA_CX, DELTA_TOP, DELTA_CX + DELTA_HALF, DELTA_BASE);
  GdipAddPathLine(tri, DELTA_CX + DELTA_HALF, DELTA_BASE, DELTA_CX - DELTA_HALF, DELTA_BASE);
  GdipClosePathFigure(tri);
  GdipCreatePen1(INK, width, 0 /*UnitWorld*/, &pen);
  GdipSetPenLineJoin(pen, 2 /*round*/);
  GdipDrawPath(g, pen, tri);
  GdipDeletePen(pen);
  GdipDeletePath(tri);

  IStream* stream = NULL;
  CreateStreamOnHGlobal(NULL, TRUE, &stream);
  CLSID png = { 0x557CF406, 0x1A04, 0x11D3, { 0x9A, 0x73, 0x00, 0x00, 0xF8, 0x1E, 0xF3, 0x2E } };
  GdipSaveImageToStream(bmp, stream, &png, NULL);
  STATSTG st;
  IStream_Stat(stream, &st, STATFLAG_NONAME);
  size_t size = (size_t)st.cbSize.QuadPart;
  unsigned char* buf = (unsigned char*)malloc(size);
  LARGE_INTEGER zero = { 0 };
  IStream_Seek(stream, zero, STREAM_SEEK_SET, NULL);
  ULONG got = 0;
  IStream_Read(stream, buf, (ULONG)size, &got);
  IStream_Release(stream);
  GdipDeleteGraphics(g);
  GdipDisposeImage(bmp);
  *outSize = size;
  return buf;
}

int main(int argc, char** argv) {
  if (argc < 2) { fprintf(stderr, "usage: mkicon <out.ico> [preview.png]\n"); return 2; }
  CoInitialize(NULL);
  ULONG_PTR tok; GdiplusStartupInput in = { 1, NULL, FALSE, FALSE };
  GdiplusStartup(&tok, &in, NULL);

  static const int sizes[] = { 16, 20, 24, 32, 40, 48, 64, 256 };
  enum { N = sizeof(sizes) / sizeof(sizes[0]) };
  unsigned char* data[N]; size_t len[N];
  for (int i = 0; i < N; ++i) data[i] = render_png(sizes[i], &len[i]);

  FILE* f = fopen(argv[1], "wb");
  if (!f) { fprintf(stderr, "mkicon: cannot write %s\n", argv[1]); return 1; }
  unsigned short hdr[3] = { 0, 1, N };
  fwrite(hdr, 2, 3, f);
  unsigned offset = 6 + 16 * N;
  for (int i = 0; i < N; ++i) {
    unsigned char e[16] = { 0 };
    e[0] = (unsigned char)(sizes[i] >= 256 ? 0 : sizes[i]);
    e[1] = e[0];
    e[4] = 1; e[6] = 32;
    unsigned sz = (unsigned)len[i];
    memcpy(e + 8, &sz, 4);
    memcpy(e + 12, &offset, 4);
    fwrite(e, 1, 16, f);
    offset += sz;
  }
  for (int i = 0; i < N; ++i) fwrite(data[i], 1, len[i], f);
  fclose(f);
  if (argc >= 3) {
    // previews: the largest size, plus the 32 px one (argv[2] with "-32" appended) to judge small rendering
    FILE* p = fopen(argv[2], "wb");
    if (p) { fwrite(data[N - 1], 1, len[N - 1], p); fclose(p); }
    char small[1024];
    snprintf(small, sizeof(small), "%s-32.png", argv[2]);
    p = fopen(small, "wb");
    if (p) { fwrite(data[3], 1, len[3], p); fclose(p); }
  }
  printf("mkicon: wrote %s (%d sizes)\n", argv[1], N);
  return 0;
}
