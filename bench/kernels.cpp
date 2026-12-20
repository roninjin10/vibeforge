#include <chrono>
#include <cstdint>
#include <iostream>

extern "C" {
uint64_t words_fast(uint32_t);
uint64_t words_ref(uint32_t);
uint64_t gas(uint64_t);
uint64_t push_xor(uint64_t, uint64_t);
uint64_t push_zero_xor(uint64_t);
uint8_t stack_check(uint32_t, uint16_t, uint16_t);
}

int main() {
    uint64_t x = 42;
    for (unsigned i = 0; i < 100000; ++i) {
        x = x * 6364136223846793005ULL + 1;
        uint32_t n = i < 128 ? i : i == 128 ? UINT32_MAX : x;
        uint64_t words = n % 524289;
        uint32_t size = n % 1025, low = (x >> 32) % 1025, high = (x >> 48) % 1025;
        auto ref = (uint64_t(n) + 31) / 32;
        if (words_fast(n) != ref || words_ref(n) != ref ||
            gas(words) != 3 * words + words * words / 512 ||
            push_xor(x, n) != x || push_zero_xor(x) != x ||
            stack_check(size, low, high) != (size < low ? 1 : size + high > 1024 ? 2 : 0))
            return 1;
    }
    auto start = std::chrono::steady_clock::now();
    for (unsigned i = 0; i < 4000000; ++i) {
        auto n = static_cast<uint32_t>(x) & 0xffffff;
        x = push_zero_xor(push_xor(x, i)) + gas(words_fast(n)) + words_ref(n)
            + stack_check(n % 1025, i % 512, i % 256);
    }
    auto elapsed = std::chrono::steady_clock::now() - start;
    std::cout << std::chrono::duration<double, std::milli>(elapsed).count() << " " << x << "\n";
}
