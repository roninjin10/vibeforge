// Incremental JSON projection. Success means exactly {items:[{id:uint,...},...]}
// in the supported lexical subset. Any ambiguity delegates the entire original
// byte string to JS. State contains no pointers and no dynamically owned memory.
#include <cstdint>
#include <cstring>
#include <emmintrin.h>

namespace {
// A validated document can train one bounded layout per worker. Persist byte
// ranges, fixed punctuation and ID offsets only. No responses or input buffers.
// Ranges preserve token boundaries, integer widths, and which keys equal "id".
struct Layout {
  static constexpr uint32_t capacity = 32768;
  uint8_t low[capacity], high[capacity];
  uint16_t offsets[512];
  uint32_t size, rows, cooldown;
  void train(const uint8_t *data, uint32_t n, uint32_t count) {
    size = 0;
    bool quoted = false, first = true;
    uint32_t open = 0;
    for (uint32_t i = 0; i < n; ++i) {
      const auto c = data[i];
      low[i] = high[i] = c;
      if (c == '"') {
        if (quoted) {
          // Keep the root key exact. For every two-byte string followed
          // by a colon, freeze id or decline the layout (duplicate keys).
          if (i - open == 3) {
            auto j = i + 1;
            while (j < n && data[j] <= ' ') ++j;
            if (j < n && data[j] == ':') {
              if (data[open + 1] != 'i' || data[open + 2] != 'd') return;
              low[open + 1] = high[open + 1] = 'i';
              low[open + 2] = high[open + 2] = 'd';
            }
          }
          first = false;
        } else open = i;
        quoted = !quoted;
      } else if (quoted && !first) {
        // ASCII intervals excluding control bytes, quote and backslash.
        low[i] = c < '"' ? 32 : c < '\\' ? 35 : 93;
        high[i] = c < '"' ? 33 : c < '\\' ? 91 : 127;
      } else if (!quoted && c >= '0' && c <= '9') {
        bool head = !i || data[i - 1] < '0' || data[i - 1] > '9';
        bool multi = i + 1 < n && data[i + 1] >= '0' && data[i + 1] <= '9';
        low[i] = head && multi ? '1' : '0';
        high[i] = '9';
      }
    }
    size = n;
    rows = count;
  }
  int32_t apply(const uint8_t *data, uint32_t n, uint32_t count, uint32_t limit) const {
    if (!size || size != n || rows != count) return -1;
    uint32_t i = 0;
    auto invalid = _mm_setzero_si128();
    for (; i + 16 <= n; i += 16) {
      auto load = [](const uint8_t* p) { return _mm_loadu_si128(reinterpret_cast<const __m128i*>(p)); };
      const auto v = load(data + i);
      invalid = _mm_or_si128(invalid, _mm_or_si128(
        _mm_cmplt_epi8(v, load(low + i)), _mm_cmpgt_epi8(v, load(high + i))));
    }
    if (_mm_movemask_epi8(invalid)) return -1;
    for (; i < n; ++i) if (data[i] < low[i] || data[i] > high[i]) return -1;
    uint32_t sum = 0;
    for (i = 0; i < rows; ++i) {
      uint32_t value = 0, j = offsets[i];
      // Every accepted integer ends before a structural delimiter.
      do { value = value * 10 + data[j++] - '0'; } while (data[j] >= '0' && data[j] <= '9');
      if (value > limit || value > 2147483647U - sum) return -1;
      sum += value;
    }
    return static_cast<int32_t>(sum);
  }
};
thread_local Layout layout{};

enum Token : uint8_t { String = 128, Number, Literal };
enum Phase : uint8_t { Start, RootKey, Colon, List, Item, AfterItem, End, Done,
                       KeyOrEnd, Key, Separator, Value, More, ElementOrEnd, Element, Next };
struct Frame {
  Phase phase;
  bool id;
  bool seen;
};
struct Parser {
  Frame stack[36];
  uint32_t depth, rows, sum, number;
  uint8_t lex, length, literal;
  char key[5];

  bool push(Phase phase) {
    if (depth == 35) return false;
    stack[++depth] = {phase, false, false};
    return true;
  }
  bool pop() {
    if (!depth || (depth == 1 && !stack[depth].seen)) return false;
    --depth;
    return true;
  }
  bool accept(uint8_t token, uint32_t count, uint32_t limit) {
    auto &f = stack[depth];
    switch (f.phase) {
      case Start: f.phase = RootKey; return token == '{';
      case RootKey:
        f.phase = Colon;
        return token == String && length == 5 && !std::memcmp(key, "items", 5);
      case Colon: f.phase = List; return token == ':';
      case List: f.phase = Item; return token == '[';
      case Item:
        f.phase = AfterItem;
        return token == '{' && ++rows <= count && push(Key);
      case AfterItem:
        if (token == ',') { f.phase = Item; return true; }
        f.phase = End;
        return token == ']' && rows == count;
      case End: f.phase = Done; return token == '}';
      case Done: return false;
      case KeyOrEnd:
        if (token == '}') return pop();
        [[fallthrough]];
      case Key:
        f.phase = Separator;
        f.id = depth == 1 && length == 2 && !std::memcmp(key, "id", 2);
        return token == String && !(f.id && f.seen);
      case Separator: f.phase = Value; return token == ':';
      case More:
        if (token == '}') return pop();
        f.phase = Key;
        return token == ',';
      case Next:
        if (token == ']') return pop();
        f.phase = Element;
        return token == ',';
      case ElementOrEnd:
        if (token == ']') return pop();
        [[fallthrough]];
      case Element:
      case Value:
        f.phase = f.phase == Value ? More : Next;
        if (f.id) {
          if (token != Number || number > limit || number > 2147483647U - sum) return false;
          sum += number;
          f.seen = true;
          return true;
        }
        if (token == '{') return push(KeyOrEnd);
        if (token == '[') return push(ElementOrEnd);
        return token == Number || token == Literal || token == String;
    }
    return false;
  }

  bool feed(const uint8_t *p, uint32_t size, uint32_t count, uint32_t limit, Layout *trace) {
    const auto begin = p;
    constexpr const char *words[] = {"true", "false", "null"};
    while (size) {
      const uint8_t c = *p;
      if (lex == Number) {
        if (c >= '0' && c <= '9') {
          if (!number || number > 99999999U) return false;
          number = number * 10 + c - '0';
        } else {
          if (!accept(Number, count, limit)) return false;
          lex = 0;
          continue; // delimiter belongs to the next token
        }
      } else if (lex == Literal) {
        const auto word = words[literal];
        if (c != word[length++]) return false;
        if (!word[length]) {
          if (!accept(Literal, count, limit)) return false;
          lex = 0;
        }
      } else if (lex == String) {
        if (c == '"') {
          if (!accept(String, count, limit)) return false;
          lex = 0;
        } else {
          if (c < 32 || c >= 128 || c == '\\') return false;
          if (size >= 16) {
            // Signed compare also stops at non-ASCII. Never read past this slice.
            const auto v = _mm_loadu_si128(reinterpret_cast<const __m128i *>(p));
            const auto special = _mm_or_si128(_mm_cmplt_epi8(v, _mm_set1_epi8(32)),
              _mm_or_si128(_mm_cmpeq_epi8(v, _mm_set1_epi8('"')), _mm_cmpeq_epi8(v, _mm_set1_epi8('\\'))));
            if (!_mm_movemask_epi8(special)) {
              length = 6;
              size -= 16;
              p += 16;
              continue;
            }
          }
          if (length < 5) key[length] = static_cast<char>(c);
          if (length < 6) ++length;
        }
      } else if (c == '"') {
        lex = String;
        length = 0;
      } else if (c >= '0' && c <= '9') {
        if (trace && stack[depth].phase == Value && stack[depth].id)
          trace->offsets[rows - 1] = static_cast<uint16_t>(p - begin);
        lex = Number;
        number = c - '0';
      } else if (c == 't' || c == 'f' || c == 'n') {
        literal = c == 't' ? 0 : c == 'f' ? 1 : 2;
        lex = Literal;
        length = 1;
      } else if (c != ' ' && c != '\t' && c != '\r' && c != '\n') {
        if (c >= 128 || !accept(c, count, limit)) return false;
      }
      ++p;
      --size;
    }
    return true;
  }
};
static_assert(sizeof(Parser) <= 160);
}

// -1 asks the caller to fall back. -2 yields with a resumable, request-local
// frame. Only this library writes a frame and JS never shares it across calls.
extern "C" int32_t ir_reduce(const uint8_t *data, uint32_t size, uint32_t count,
                             uint32_t limit, void *frame, uint32_t final) {
  Parser parser{};
  if (frame) std::memcpy(&parser, frame, sizeof(parser));
  Layout *trace = nullptr;
  if (!frame && final && count <= 512 && size <= Layout::capacity) {
    const auto result = layout.apply(data, size, count, limit);
    if (result >= 0) return result;
    if (!layout.cooldown) {
      layout.size = 0; // invalidate before writing any offsets
      layout.cooldown = 8;
      trace = &layout;
    } else --layout.cooldown;
  }
  if (!parser.feed(data, size, count, limit, trace)) return -1;
  if (!final && frame) {
    std::memcpy(frame, &parser, sizeof(parser));
    return -2;
  }
  if (parser.lex || parser.depth || parser.stack[0].phase != Done) return -1;
  if (trace) trace->train(data, size, count);
  return static_cast<int32_t>(parser.sum);
}
