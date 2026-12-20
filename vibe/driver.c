#include <errno.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>

extern int32_t vibe_main(int32_t);
#ifdef VIBE_MAP
#include <string.h>
extern void vibe_blocks(int32_t *, size_t);

// The assembly entry point consumes groups of four, counted in blocks.
static int map_stream(void) {
    int32_t xs[4096];
    size_t bytes;
    while ((bytes = fread(xs, 1, sizeof(xs), stdin)) != 0) {
        if (bytes % sizeof(*xs)) return 2;
        size_t n = bytes / sizeof(*xs);
        vibe_blocks(xs, n / 4);
        for (size_t i = n - n % 4; i < n; ++i) xs[i] = vibe_main(xs[i]);
        if (fwrite(xs, 1, bytes, stdout) != bytes) return 1;
    }
    return ferror(stdin) || fflush(stdout) != 0;
}
#endif

int main(int argc, char **argv) {
#ifdef VIBE_MAP
    if (argc == 2 && strcmp(argv[1], "--binary") == 0) return map_stream();
#endif
    for (int i = 1; i < argc; ++i) {
        char *end;
        errno = 0;
        intmax_t x = strtoimax(argv[i], &end, 10);
        if (errno || *end || end == argv[i] || x < INT32_MIN || x > INT32_MAX) return 2;
        printf("%" PRId32 "\n", vibe_main((int32_t)x));
    }
    return 0;
}
