#include "engine.h"
#include <llvm/IR/Module.h>
#include <llvm/IRReader/IRReader.h>
#include <llvm/Support/SourceMgr.h>
#include <llvm/Support/raw_ostream.h>
#include <z3.h>
#include <stdexcept>

using namespace llvm;
int main(int argc, char **argv) try {
    if (argc == 2 && StringRef(argv[1]) == "--version") {
        outs() << "LLVM " << LLVM_VERSION_STRING << " Z3 " << Z3_get_full_version() << "\n";
        return 0;
    }
    if (argc < 2 || argc > 3)
        throw std::runtime_error("usage: irforge INPUT.ll|INPUT.bc|- [EQUATIONS]");
    LLVMContext ctx;
    SMDiagnostic error;
    auto module = parseIRFile(argv[1], error, ctx);
    if (!module) {
        error.print("irforge", errs());
        return 1;
    }
    irforge::run(*module, argc == 3 ? argv[2] : "");
    errs() << "instructions=" << module->getInstructionCount() << "\n";
    module->print(outs(), nullptr);
    return 0;
} catch (const std::exception &e) {
    errs() << "irforge: " << e.what() << "\n";
    return 1;
}
