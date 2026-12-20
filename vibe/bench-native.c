#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

extern uint32_t prior(uint32_t), current(uint32_t);
static uint32_t endian(uint32_t x) {
    return (x << 24) | ((x & 0xff00) << 8) | ((x >> 8) & 0xff00) | (x >> 24);
}
static uint32_t rotate(uint32_t x) { return (x << 11) | (x >> 21); }
static uint32_t address(uint32_t x) { return x * 5 + 12; }
static uint32_t channels(uint32_t x) {
    return (x & 0xff00ff00) | ((x & 255) << 16) | ((x >> 16) & 255);
}

static double now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1e3 + t.tv_nsec * 1e-6;
}

#ifdef LARGE
enum { count = 4194304, rounds = 12, repeats = 2 };
#else
enum { count = 4096, rounds = 12, repeats = 2048 };
#endif
static uint32_t inputs[count];
extern void vibe_blocks(uint32_t *, size_t);
static void old_map(uint32_t *p, size_t blocks) {
    for (size_t i = 0; i < blocks * 4; ++i) p[i] = prior(p[i]);
}
static void new_map(uint32_t *p, size_t blocks) {
    for (size_t i = 0; i < blocks * 4; ++i) p[i] = current(p[i]);
}
static void clang_map(uint32_t *p, size_t blocks) {
    for (size_t i = 0; i < blocks * 4; ++i) p[i] = KERNEL(p[i]);
}
typedef void (*map_fn)(uint32_t *, size_t);
static map_fn volatile maps[] = {old_map, new_map, vibe_blocks, clang_map};

int main(void) {
    uint32_t seed = 42;
    static uint32_t work[count], expected[count];
    uint64_t sum = 0;
    for (int i = 0; i < count; ++i) {
        inputs[i] = seed = seed * 1664525u + 1013904223u;
        sum += KERNEL(seed);
    }
    memcpy(expected, inputs, sizeof(inputs));
    for (int j = 0; j < repeats; ++j) clang_map(expected, count / 4);
    double times[4][rounds];
    for (int r = -1; r < rounds; ++r) {
        for (int i = 0; i < 4; ++i) {
            int k = (i + r + 4) % 4;
            map_fn fn = maps[k];
            memcpy(work, inputs, sizeof(inputs));
            fn(work, count / 4);
            for (int q = 0; q < count; ++q) if (work[q] != KERNEL(inputs[q])) return 1;
            memcpy(work, inputs, sizeof(inputs));
            double start = now();
            for (int j = 0; j < repeats; ++j) fn(work, count / 4);
            double ms = now() - start;
            if (memcmp(work, expected, sizeof(work))) return 2;
            if (r >= 0) times[k][r] = ms;
        }
    }
    printf("{\"words\":%d,\"sumPerBlock\":%llu", count * repeats, (unsigned long long)sum);
    const char *names[] = {"prior", "current", "vector", "clang"};
    for (int i = 0; i < 4; ++i) {
        printf(",\"%s\":[", names[i]);
        for (int j = 0; j < rounds; ++j) printf("%s%.3f", j ? "," : "", times[i][j]);
        printf("]");
    }
    puts("}");
}
