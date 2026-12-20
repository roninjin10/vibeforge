LLVM_CONFIG ?= $(shell command -v llvm-config || echo /opt/homebrew/opt/llvm/bin/llvm-config)
LLVM_BIN := $(shell $(LLVM_CONFIG) --bindir)
Z3_PREFIX ?= $(shell if command -v brew >/dev/null; then brew --prefix z3; else echo /usr; fi)
CPPFLAGS += $(shell $(LLVM_CONFIG) --cxxflags) -std=c++20 -fexceptions -fPIC -I$(Z3_PREFIX)/include -Wall -MMD -MP
LDLIBS += $(shell $(LLVM_CONFIG) --ldflags --link-shared --libs core irreader analysis passes --system-libs) -L$(Z3_PREFIX)/lib -lz3
CXXFLAGS ?= -O2
.PHONY: all test clean
all: build/irforge build/IRForge.so build/llvm-bin
build/%.o: src/%.cpp Makefile
	@mkdir -p build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -c $< -o $@
build/irforge: build/main.o build/engine.o
	$(CXX) $^ $(LDLIBS) -o $@
build/IRForge.so: build/plugin.o build/engine.o
	$(CXX) -shared $^ $(LDLIBS) -o $@
build/llvm-bin: Makefile
	@mkdir -p build
	@printf '%s\n' "$(LLVM_BIN)" > $@
test: all
	node --test tests/*.test.mjs
clean:
	rm -rf build
-include build/*.d
