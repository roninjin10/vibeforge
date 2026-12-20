#include <errno.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>

extern int32_t vibe_main(int32_t);
int main(int argc, char **argv) {
    for (int i = 1; i < argc; ++i) {
        char *end;
        errno = 0;
        intmax_t x = strtoimax(argv[i], &end, 10);
        if (errno || *end || end == argv[i] || x < INT32_MIN || x > INT32_MAX) return 2;
        printf("%" PRId32 "\n", vibe_main((int32_t)x));
    }
    return 0;
}
