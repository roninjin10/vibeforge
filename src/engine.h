#pragma once
#include <string>
#include <string_view>
namespace llvm { class Module; }

namespace irforge {
// A whole chain must prove before the first mutation. Throws on any failure.
unsigned run(llvm::Module &module, std::string_view chain);
}
