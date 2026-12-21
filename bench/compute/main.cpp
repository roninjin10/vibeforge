#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <string>
#include <vector>

using Clock = std::chrono::steady_clock;
using Vec = std::vector<double>;
static double ms(Clock::time_point start) {
    return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}

static double entry(int i, int j) {
    const int k = i + j;
    return 1.0 / (k * (k + 1) / 2 + i + 1);
}

static void multiply(const Vec& v, Vec& out, bool transpose) {
    const int n = v.size();
    for (int i = 0; i < n; i++) {
        double sum = 0;
        for (int j = 0; j < n; j++)
            sum += v[j] * (transpose ? entry(j, i) : entry(i, j));
        out[i] = sum;
    }
}

static double spectral(int n) {
    Vec u(n, 1), v(n), tmp(n);
    for (int i = 0; i < 10; i++) {
        multiply(u, tmp, false);
        multiply(tmp, v, true);
        multiply(v, tmp, false);
        multiply(tmp, u, true);
    }
    double uv = 0, vv = 0;
    for (int i = 0; i < n; i++) {
        uv += u[i] * v[i];
        vv += v[i] * v[i];
    }
    return std::sqrt(uv / vv);
}

static std::pair<int, int> fannkuch(int n) {
    std::vector<int> perm(n), work(n), count(n);
    for (int i = 0; i < n; i++) perm[i] = i;
    int checksum = 0, maximum = 0, sign = 1;
    for (;;) {
        std::copy(perm.begin(), perm.end(), work.begin());
        int flips = 0;
        while (work[0]) {
            for (int a = 0, b = work[0]; a < b; a++, b--) std::swap(work[a], work[b]);
            flips++;
        }
        maximum = std::max(maximum, flips);
        checksum += flips * sign;
        sign = -sign;
        int r = 1;
        for (; r < n; r++) {
            const int first = perm[0];
            for (int j = 0; j < r; j++) perm[j] = perm[j+1];
            perm[r] = first;
            if (++count[r] <= r) break;
            count[r] = 0;
        }
        if (r == n) return {checksum, maximum};
    }
}

#ifdef VIBE
extern "C" void vibe_blocks(uint32_t*, size_t);
#endif

int main() {
    std::cout << std::fixed << std::setprecision(9);
    std::string task;
    int n;
    std::vector<uint32_t> pixels;
    while (std::cin >> task >> n) {
        if (n < 1) return 1;
        if (task == "pixels" && n <= 16777216 && n % 4 == 0) {
            pixels.resize(n);
            for (int i = 0; i < n; i++) pixels[i] = i * 1664525u + 1013904223u;
            auto start = Clock::now();
#ifdef VIBE
            vibe_blocks(pixels.data(), n / 4);
#else
            for (auto& x : pixels)
                x = (x & 0xff00ff00u) | ((x & 255) << 16) | ((x >> 16) & 255);
#endif
            const double elapsed = ms(start);
            uint32_t sum = 0;
            for (auto x : pixels) sum = sum * 31 + x;
            std::cout << elapsed << ' ' << sum << std::endl;
        } else if (task == "spectral" && n <= 5500) {
            auto start = Clock::now();
            const double result = spectral(n);
            std::cout << ms(start) << ' ' << result << std::endl;
        } else if (task == "fannkuch" && n <= 12) {
            auto start = Clock::now();
            const auto result = fannkuch(n);
            std::cout << ms(start) << ' ' << result.first << ' ' << result.second << std::endl;
        } else return 1;
    }
}
