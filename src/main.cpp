#include "engine.h"
#include <llvm/IR/Module.h>
#include <llvm/IR/LegacyPassManager.h>
#include <llvm/MC/TargetRegistry.h>
#include <llvm/Support/FileSystem.h>
#include <llvm/Support/MemoryBuffer.h>
#include <llvm/Support/TargetSelect.h>
#include <llvm/Target/TargetMachine.h>
#include <llvm/TargetParser/Host.h>
#include <llvm/IRReader/IRReader.h>
#include <llvm/Support/SourceMgr.h>
#include <llvm/Support/raw_ostream.h>
#include <z3.h>
#include <stdexcept>

using namespace llvm;

static void emitObject(Module &module, StringRef output) {
    InitializeAllTargetInfos();
    InitializeAllTargets();
    InitializeAllTargetMCs();
    InitializeAllAsmPrinters();
    InitializeAllAsmParsers();
    if (module.getTargetTriple().str().empty())
        module.setTargetTriple(Triple(sys::getDefaultTargetTriple()));
    const auto &triple = module.getTargetTriple();
    std::string error;
    auto *target = TargetRegistry::lookupTarget(triple, error);
    if (!target) throw std::runtime_error(error);
    std::unique_ptr<TargetMachine> machine(target->createTargetMachine(
        triple, "", "", TargetOptions{}, std::nullopt, std::nullopt, CodeGenOptLevel::Aggressive));
    if (!machine) throw std::runtime_error("unsupported target machine");
    module.setDataLayout(machine->createDataLayout());
    // Build in memory so a rejected chain or codegen failure cannot truncate
    // a previous object. The replace pipeline uses the same LLVM backend.
    SmallVector<char, 0> bytes;
    raw_svector_ostream buffer(bytes);
    legacy::PassManager pm;
    if (machine->addPassesToEmitFile(pm, buffer, nullptr, CodeGenFileType::ObjectFile))
        throw std::runtime_error("target does not support object emission");
    pm.run(module);
    std::error_code ec;
    raw_fd_ostream stream(output, ec, sys::fs::OF_None);
    if (ec) throw std::runtime_error(ec.message());
    stream.write(bytes.data(), bytes.size());
    stream.close();
    if (stream.has_error()) {
        auto message = stream.error().message();
        stream.clear_error();
        throw std::runtime_error(message);
    }
}

int main(int argc, char **argv) try {
    if (argc == 2 && StringRef(argv[1]) == "--version") {
        outs() << "LLVM " << LLVM_VERSION_STRING << " Z3 " << Z3_get_full_version() << "\n";
        return 0;
    }
    const bool object = argc == 5 && StringRef(argv[2]) == "--object";
    if (!object && (argc < 2 || argc > 3))
        throw std::runtime_error("usage: irforge INPUT.ll|INPUT.bc|- [EQUATIONS | --object OUTPUT CHAIN_FILE]");
    LLVMContext ctx;
    SMDiagnostic error;
    auto module = parseIRFile(argv[1], error, ctx);
    if (!module) {
        error.print("irforge", errs());
        return 1;
    }
    if (object) {
        auto file = MemoryBuffer::getFile(argv[4]);
        if (!file) throw std::runtime_error(file.getError().message());
        irforge::run(*module, (*file)->getBuffer());
        emitObject(*module, argv[3]);
        return 0;
    }
    irforge::run(*module, argc == 3 ? argv[2] : "");
    errs() << "instructions=" << module->getInstructionCount() << "\n";
    module->print(outs(), nullptr);
    return 0;
} catch (const std::exception &e) {
    errs() << "irforge: " << e.what() << "\n";
    return 1;
}
