// Import the actual production implementations from an external checkout.
const ops = @import("verified_ops");
export fn words_ref(n: u32) u64 {
    return ops.memoryWordCountRef(n);
}
export fn words_fast(n: u32) u64 {
    return ops.memoryWordCountFast(n);
}
export fn gas(words: u64) u64 {
    return ops.memoryGasCost(words);
}
export fn push_xor(x: u64, y: u64) u64 {
    var top: u256 = x;
    ops.stackPushXorTop(&top, y);
    ops.stackPushXorTop(&top, y);
    return @truncate(top);
}
export fn push_zero_xor(x: u64) u64 {
    var top: u256 = x;
    ops.stackPushXorTop(&top, 0);
    return @truncate(top);
}
export fn stack_check(size: u32, low: u16, high: u16) u8 {
    return ops.blockStackGuardFastCode(size, low, high, 1024);
}
