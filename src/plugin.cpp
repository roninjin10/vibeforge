#include "engine.h"
#include <llvm/Passes/PassBuilder.h>
#include <llvm/Plugins/PassPlugin.h>
#include <llvm/Support/MemoryBuffer.h>
#include <cstdlib>
#include <stdexcept>

using namespace llvm;
namespace {
struct ForgePass : PassInfoMixin<ForgePass> {
    PreservedAnalyses run(Module &module, ModuleAnalysisManager &) {
        try {
            auto *path = std::getenv("IRFORGE_CHAIN");
            if (!path || !*path) throw std::runtime_error("set IRFORGE_CHAIN to a chain file");
            auto chain = MemoryBuffer::getFile(path);
            if (!chain) throw std::runtime_error(chain.getError().message());
            return irforge::run(module, (*chain)->getBuffer()) ?
                PreservedAnalyses::none() : PreservedAnalyses::all();
        } catch (const std::exception &e) {
            module.getContext().emitError(Twine("IRForge: ") + e.what());
            return PreservedAnalyses::none();
        }
    }
};
} // namespace

extern "C" LLVM_ATTRIBUTE_WEAK PassPluginLibraryInfo llvmGetPassPluginInfo() {
    return {LLVM_PLUGIN_API_VERSION, "IRForge", "0.1", [](PassBuilder &pb) {
        pb.registerPipelineParsingCallback([](StringRef name, ModulePassManager &pm,
                                              ArrayRef<PassBuilder::PipelineElement>) {
            if (name != "irforge") return false;
            pm.addPass(ForgePass{});
            return true;
        });
        pb.registerPipelineStartEPCallback([](ModulePassManager &pm, OptimizationLevel) {
            pm.addPass(ForgePass{});
        });
    }};
}
