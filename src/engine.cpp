#include "engine.h"
#include <llvm/IR/Module.h>
#include <llvm/Analysis/ValueTracking.h>
#include <llvm/ADT/DepthFirstIterator.h>
#include <llvm/ADT/SmallPtrSet.h>
#include <llvm/IR/CFG.h>
#include <llvm/IR/IRBuilder.h>
#include <llvm/IR/ValueHandle.h>
#include <llvm/IR/Verifier.h>
#include <llvm/Support/raw_ostream.h>
#include <z3++.h>
#include <map>
#include <set>
#include <sstream>
#include <stdexcept>

using namespace llvm;
namespace {
using Op = Instruction::BinaryOps;
const std::map<std::string, Op> ops = {
    {"add", Op::Add}, {"sub", Op::Sub}, {"mul", Op::Mul},
    {"xor", Op::Xor}, {"and", Op::And}, {"or", Op::Or}};

struct Term {
    std::string token;
    std::vector<Term> args;
    bool number() const { return token[0] >= '0' && token[0] <= '9'; }
};

struct Rule {
    unsigned bits;
    std::vector<Term> steps;
    std::set<std::string> linear;
};

unsigned occurrences(const Term &t, const std::string &name) {
    if (t.args.empty()) return t.token == name;
    return occurrences(t.args[0], name) + occurrences(t.args[1], name);
}

class Parser {
    std::istringstream in;
    std::set<std::string> vars;
    unsigned bits = 0;
    unsigned nodes = 0;

    std::string next() {
        std::string word;
        if (!(in >> word)) throw std::runtime_error("incomplete equation");
        return word;
    }

    Term term(bool lhs) {
        if (++nodes > 96) throw std::runtime_error("equation too large");
        auto token = next();
        if (token == "(") {
            auto op = next();
            if (!ops.count(op)) throw std::runtime_error("unknown operation " + op);
            Term t{op, {term(lhs), term(lhs)}};
            if (next() != ")") throw std::runtime_error("expected )");
            return t;
        }
        if (token.find_first_not_of("0123456789") == std::string::npos) {
            APInt n;
            if (StringRef(token).getAsInteger(10, n) || n.getActiveBits() > bits)
                throw std::runtime_error("unsigned constant out of range");
        } else {
            if (token.size() != 1 || token[0] < 'a' || token[0] > 'z')
                throw std::runtime_error("use single lowercase variables");
            if (lhs) vars.insert(token);
            if (!vars.count(token)) throw std::runtime_error("unbound " + token);
        }
        return {token, {}};
    }

public:
    Rule parse(const std::string &line) {
        if (line.size() > 2048) throw std::runtime_error("rule too long");
        std::string spaced;
        for (char c : line) {
            if (c == '(' || c == ')' || c == '=') spaced += std::string(" ") + c + " ";
            else spaced += c;
        }
        in.str(spaced);
        auto width = next();
        if (width[0] != 'i' || StringRef(width).drop_front().getAsInteger(10, bits)
            || !bits || bits > 256) throw std::runtime_error("expected i1 through i256");
        Rule rule{bits, {term(true)}, {}};
        if (rule.steps.front().args.empty()) throw std::runtime_error("expected operation on left");
        std::string eq;
        while (in >> eq) {
            if (eq != "=") throw std::runtime_error("expected =");
            rule.steps.push_back(term(false));
        }
        if (rule.steps.size() < 2) throw std::runtime_error("missing replacement");
        for (const auto &v : vars)
            if (occurrences(rule.steps.front(), v) == 1 && occurrences(rule.steps.back(), v) == 1)
                rule.linear.insert(v);
        return rule;
    }
};

z3::expr symbolic(z3::context &ctx, const Term &t, unsigned bits) {
    if (t.args.empty()) return t.number() ? ctx.bv_val(t.token.c_str(), bits)
                                          : ctx.bv_const(t.token.c_str(), bits);
    auto a = symbolic(ctx, t.args[0], bits);
    auto b = symbolic(ctx, t.args[1], bits);
    switch (ops.at(t.token)) {
    case Op::Add: return a + b;
    case Op::Sub: return a - b;
    case Op::Mul: return a * b;
    case Op::Xor: return a ^ b;
    case Op::And: return a & b;
    case Op::Or:  return a | b;
    default: throw std::logic_error("missing semantics");
    }
}

void prove(z3::context &ctx, const Rule &rule) {
    auto previous = symbolic(ctx, rule.steps.front(), rule.bits);
    for (size_t i = 1; i < rule.steps.size(); ++i) {
        auto next = symbolic(ctx, rule.steps[i], rule.bits);
        z3::solver solver(ctx, "QF_BV");
        solver.set("timeout", 3000u);
        solver.add(previous != next);
        auto result = solver.check();
        auto step = "equality " + std::to_string(i);
        if (result == z3::sat)
            throw std::runtime_error(step + " counterexample " + solver.get_model().to_string());
        if (result != z3::unsat)
            throw std::runtime_error(step + " unknown " + solver.reason_unknown());
        previous = next;
    }
}

// A disjunction of counterexamples is unsatisfiable precisely when every
// step holds universally. The same names can occur at different bit widths.
// On SAT or timeout retry individually for diagnostics and independent limits.
void proveChain(const std::vector<Rule> &rules) {
    z3::context ctx;
    if (rules.size() > 1) {
        z3::expr_vector violations(ctx);
        for (const auto &rule : rules) {
            auto previous = symbolic(ctx, rule.steps.front(), rule.bits);
            for (size_t i = 1; i < rule.steps.size(); ++i) {
                auto next = symbolic(ctx, rule.steps[i], rule.bits);
                violations.push_back(previous != next);
                previous = next;
            }
        }
        z3::solver solver(ctx, "QF_BV");
        solver.set("timeout", 3000u);
        solver.add(z3::mk_or(violations));
        if (solver.check() == z3::unsat) return;
    }
    for (const auto &rule : rules) prove(ctx, rule);
}

struct Match {
    std::map<std::string, Value *> bindings;
    std::vector<WeakVH> matched;
    unsigned bits;
    const std::set<std::string> &linear;

    bool bind(const Term &t, Value *v) {
        if (!t.args.empty()) {
            auto *op = dyn_cast<BinaryOperator>(v);
            if (!op || op->getOpcode() != ops.at(t.token) || op->getRawSubclassOptionalData())
                return false;
            matched.emplace_back(op);
            return bind(t.args[0], op->getOperand(0)) && bind(t.args[1], op->getOperand(1));
        }
        if (t.number()) {
            auto *c = dyn_cast<ConstantInt>(v);
            return c && c->getValue() == APInt(bits, t.token, 10);
        }
        // Every operation is strict. A leaf used exactly once on each side
        // propagates poison and makes one identical nondeterministic choice.
        // For repeated or removed leaves require a stable defined value.
        if (!linear.count(t.token) && !isGuaranteedNotToBeUndefOrPoison(v)) return false;
        return bindings.emplace(t.token, v).first->second == v;
    }

    Value *emit(const Term &t, IRBuilder<> &builder) {
        if (t.args.empty()) return t.number() ? builder.getInt(APInt(bits, t.token, 10))
                                              : bindings.at(t.token);
        auto *left = emit(t.args[0], builder);
        auto *right = emit(t.args[1], builder);
        return builder.CreateBinOp(ops.at(t.token), left, right);
    }
};

// Binary rewrites cannot change control flow. Walk the CFG once and retain
// the original module order, including for non-topologically ordered blocks.
// Never retain instructions across rewrites. A prior rule can delete them.
struct Block {
    BasicBlock *bb;
    uint64_t candidates;
};

std::vector<Block> inventory(Module &m, const std::vector<Rule> &rules) {
    std::map<std::pair<unsigned, unsigned>, uint64_t> masks;
    for (size_t i = 0; i < rules.size(); ++i)
        masks[{ops.at(rules[i].steps.front().token), rules[i].bits}] |= uint64_t{1} << i;
    std::vector<Block> blocks;
    for (auto &f : m) {
        if (f.isDeclaration()) continue;
        SmallPtrSet<BasicBlock *, 32> reachable;
        for (auto *bb : depth_first(&f.getEntryBlock())) reachable.insert(bb);
        for (auto &bb : f) {
            if (!reachable.contains(&bb)) continue;
            uint64_t possible = 0;
            for (auto &inst : bb) {
                if (!inst.isBinaryOp() || !inst.getType()->isIntegerTy()) continue;
                auto key = std::make_pair(inst.getOpcode(), inst.getType()->getIntegerBitWidth());
                if (auto it = masks.find(key); it != masks.end()) possible |= it->second;
            }
            if (possible) blocks.push_back({&bb, possible});
        }
    }
    return blocks;
}

unsigned applyRule(std::vector<Block> &blocks, const Rule &rule, size_t index) {
    unsigned changes = 0;
    const auto opcode = ops.at(rule.steps.front().token);
    for (auto &block : blocks) {
        if (!(block.candidates & (uint64_t{1} << index))) continue;
        for (auto &inst : make_early_inc_range(*block.bb)) {
            if (inst.getOpcode() != opcode || !inst.getType()->isIntegerTy(rule.bits) || inst.use_empty()) continue;
            Match match{{}, {}, rule.bits, rule.linear};
            if (!match.bind(rule.steps.front(), &inst)) continue;
            IRBuilder<> builder(&inst);
            auto *out = match.emit(rule.steps.back(), builder);
            inst.replaceAllUsesWith(out);
            // New RHS operations are inserted only in this block. Removals
            // elsewhere can leave false positives but never false negatives.
            if (!rule.steps.back().args.empty()) block.candidates = ~uint64_t{0};
            for (auto &handle : match.matched)
                if (Value *v = handle; v && v->use_empty()) cast<Instruction>(v)->eraseFromParent();
            ++changes;
        }
    }
    return changes;
}
} // namespace

unsigned irforge::run(Module &module, std::string_view chain) {
    if (verifyModule(module, &errs())) throw std::runtime_error("invalid input module");
    std::istringstream input{std::string(chain)};
    std::vector<Rule> rules;
    for (std::string line; std::getline(input, line);) {
        if (StringRef(line).trim().empty()) continue;
        if (rules.size() >= 64) throw std::runtime_error("at most 64 rules");
        rules.push_back(Parser().parse(line));
    }
    if (rules.empty()) return 0;
    proveChain(rules);
    auto blocks = inventory(module, rules);
    unsigned total = 0;
    const uint64_t limit = 2ULL * module.getInstructionCount() + 256;
    for (size_t i = 0; i < rules.size(); ++i) {
        const auto &rule = rules[i];
        auto count = applyRule(blocks, rule, i);
        if (count && module.getInstructionCount() > limit) throw std::runtime_error("IR growth limit");
        if (count && verifyModule(module, &errs())) throw std::runtime_error("invalid output module");
        errs() << "irforge proved=" << rule.steps.size() - 1 << " rewrites=" << count << "\n";
        total += count;
    }
    return total;
}
