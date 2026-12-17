// "Run with steps" for C and C++ (the owner's option 1, 2026-12-17: trace only on request): a copy of
// the program's run file with a call before each statement the chart has a box for, so the run
// reports the lines it executes in order, the way Python's trace does (core/types.ts RunTrace).
// The editor's text is never touched: the copy is a build artefact, compiled only for a run with
// steps (cpp-runner.ts), never shown, saved or synced. A normal Run never sees any of this.
//
// The rewrite adds text but never a newline, so every line keeps its number (only columns on a
// rewritten line move; diagnostics always come from the plain compile, which the runner does
// first). Inserted forms:
//   function entry   C:   int __ce_f __attribute__((cleanup(__ce_x), unused)) = __ce_e(K);
//                    C++: __ce_guard __ce_f(K);              (returns -1, an exception -2)
//   statement        __ce_l(L);                               (before the statement)
//   condition        if ((__ce_l(L), cond))                   (while, do-while, for, switch, if)
//   brace-less body  { __ce_l(L); stmt }                      (so the event belongs to the body)
//   C++ range-for    for (x : __ce_range(L, range))           (an event on each begin != end test)
// The functions and their names and first lines come from the flowchart's own collectFunctions, so
// the trace's codes match the charts by construction. The prelude (STEPS_PRELUDE) is given to
// clang with -include, so line 1 isn't touched either.
//
// Not traced, by design (measured in the spike, .claude/verify/spike-cpp-trace/RESULTS.md):
// statements inside macro bodies, #if blocks, try blocks and lambdas; constexpr and consteval
// functions (a call would make them unusable in constant expressions) and functions with a syntax
// mistake are listed as untraced codes. Declaration conditions (`if (int x = f())`) get one event
// before the construct, not one per test.
import type { Node } from "web-tree-sitter";
import { collectFunctions } from "../flowchart/cfamily";
import { codeChildren, lineOf } from "../flowchart/walk";

/** One function of the rewritten file: its chart's name and first line (RunTrace.codes). */
export interface StepsCode {
  name: string;
  line: number;
  /** Ran untraced (constexpr, consteval, a function-try-block, a syntax mistake inside). */
  untraced?: boolean;
}

export interface StepsUnit {
  /** The rewritten file: as many lines as the original. */
  text: string;
  codes: StepsCode[];
  /** Lines in the file (the trace host refuses line events outside 1..lines). */
  lines: number;
  /** Per line (1-based): [original column (0-based, UTF-16), inserted length], in column order. */
  shifts: Map<number, [number, number][]>;
  /** Functions left untraced, and why (for a bug report). */
  skipped: { name: string; reason: string }[];
  /** Event sites inserted. */
  sites: number;
}

/** Where the prelude is put in the compiler's file tree (clang.worker.ts), given with -include. */
export const STEPS_PRELUDE_PATH = "/ce/steps/execflow-steps.h";

/** At the same position: closers of the construct before, then a function's entry, openers, events. */
const CLOSE = 0;
const ENTRY = 1;
const OPEN = 2;
const EVENT = 3;

interface Insert {
  at: number;
  text: string;
  rank: number;
  seq: number;
}

interface Site {
  line: number;
  at: number;
  /** A loop's test: always kept (it is where a jump back lands). */
  loop: boolean;
  /** Puts the site's inserts in (only if the site is kept). */
  apply: () => void;
}

const SKIP_STATEMENTS = new Set(["break_statement", "continue_statement", "compound_statement", "ERROR", ";", "statement_identifier", "comment"]);
const DECLARATION = /declaration|declarator/;

/** Rewrites one C or C++ file (its tree from the flowchart's grammar) for a run with steps. */
export function rewriteForSteps(root: Node, source: string, cpp: boolean): StepsUnit {
  const inserts: Insert[] = [];
  let seq = 0;
  const put = (at: number, text: string, rank: number) => inserts.push({ at, text, rank, seq: seq++ });

  // The file's own macros: one of them as a whole brace-less body may expand to several statements.
  const macros = new Set<string>();
  const collectMacros = (n: Node) => {
    if (n.type === "preproc_def" || n.type === "preproc_function_def") {
      const name = n.childForFieldName("name")?.text;
      if (name) macros.add(name);
    }
    for (const c of n.namedChildren) if (c) collectMacros(c);
  };
  collectMacros(root);
  const usesMacro = (n: Node): boolean => {
    if (n.type === "identifier" && macros.has(n.text)) return true;
    return n.namedChildren.some((c) => c !== null && usesMacro(c));
  };

  const codes: StepsCode[] = [];
  const skipped: StepsUnit["skipped"] = [];
  let sites = 0;

  collectFunctions(root).forEach((f, k) => {
    const line = lineOf(f.node);
    const head = source.slice(f.node.startIndex, f.body.startIndex);
    const reason = /\b(constexpr|consteval)\b/.test(head)
      ? "constexpr or consteval: a trace call would make it unusable in constant expressions"
      : f.body.type !== "compound_statement"
        ? "a function-try-block body"
        : f.node.hasError
          ? "a syntax mistake inside"
          : null;
    if (reason) {
      skipped.push({ name: f.name, reason });
      codes.push({ name: f.name, line, untraced: true });
      return;
    }
    codes.push({ name: f.name, line });
    const fnSites: Site[] = [];
    const site = (node: Node, at: number, loop: boolean, apply: () => void) => fnSites.push({ line: lineOf(node), at, loop, apply });
    const ev = (L: number) => `__ce_l(${L});`;

    /** A statement's own event, before it. */
    const stmtSite = (s: Node) => {
      const L = lineOf(s);
      site(s, s.startIndex, false, () => put(s.startIndex, ev(L), EVENT));
    };
    /** The parentheses `(cond)` can take an event as `((__ce_l(L), cond))`: not a declaration, not an init-statement. */
    const wrappable = (cond: Node | null): { open: Node; close: Node } | null => {
      if (!cond) return null;
      if (cond.type === "condition_clause") {
        if (cond.childForFieldName("initializer")) return null;
        const value = cond.childForFieldName("value");
        if (!value || DECLARATION.test(value.type)) return null;
      } else if (cond.type !== "parenthesized_expression") return null;
      const open = cond.child(0);
      const close = cond.child(cond.childCount - 1);
      return open?.type === "(" && close?.type === ")" ? { open, close } : null;
    };
    const condSite = (owner: Node, cond: Node | null, loop: boolean, L = lineOf(owner)): boolean => {
      const p = wrappable(cond);
      if (!p) return false;
      site(owner, p.open.endIndex, loop, () => {
        put(p.open.endIndex, `(__ce_l(${L}), `, OPEN);
        put(p.close.startIndex, ")", CLOSE);
      });
      return true;
    };
    /** An if whose event goes in its condition (nothing is put before the `if` itself). */
    const eventInCondition = (s: Node) => !s.children.some((c) => c?.type === "constexpr") && wrappable(s.childForFieldName("condition")) !== null;

    /** A body that isn't a block: wrapped in braces so its event belongs to it (never a macro, never an empty statement). */
    const body = (b: Node | null) => {
      if (!b) return;
      if (b.type === "compound_statement" || (b.type === "expression_statement" && b.namedChildCount === 0)) return stmt(b);
      // A macro as the whole body (`if (c) SWAP(a, b);`) may expand to several statements: wrapping
      // it would change what the if controls, so it is left alone and gets no event.
      if (b.type === "expression_statement" && usesMacro(b)) return;
      if (b.type.startsWith("preproc_")) return;
      put(b.startIndex, "{", OPEN);
      put(b.endIndex, "}", CLOSE);
      stmt(b);
    };
    const block = (n: Node) => {
      for (const c of codeChildren(n)) stmt(c);
    };
    const stmt = (s: Node): void => {
      switch (s.type) {
        case "compound_statement":
          return block(s);
        case "if_statement": {
          const constexprIf = s.children.some((c) => c?.type === "constexpr");
          if (constexprIf || !condSite(s, s.childForFieldName("condition"), false)) stmtSite(s);
          body(s.childForFieldName("consequence"));
          const alt = s.childForFieldName("alternative");
          if (alt) {
            const inner = alt.type === "else_clause" ? (codeChildren(alt)[0] ?? null) : alt;
            // `else if (...)`: its event goes inside its own condition. One whose event goes before
            // it (`else if (int x = f())`) is wrapped in braces, or the event would be the else's
            // whole statement and the if would always run.
            if (inner?.type === "if_statement" && eventInCondition(inner)) stmt(inner);
            else body(inner);
          }
          return;
        }
        case "while_statement":
          if (!condSite(s, s.childForFieldName("condition"), true)) stmtSite(s);
          return body(s.childForFieldName("body"));
        case "do_statement": {
          const cond = s.childForFieldName("condition");
          body(s.childForFieldName("body"));
          if (cond) condSite(cond, cond, true);
          return;
        }
        case "for_statement": {
          const cond = s.childForFieldName("condition");
          const L = lineOf(s);
          if (cond && !DECLARATION.test(cond.type)) {
            site(s, cond.startIndex, true, () => {
              put(cond.startIndex, `(__ce_l(${L}), `, OPEN);
              put(cond.endIndex, ")", CLOSE);
            });
          } else if (!cond) {
            // for (init;; update): the empty test becomes an always-true one with the event. The
            // ";" that ends the empty test: the second one, unless the init is a declaration,
            // which carries its own ";".
            const semis = s.children.filter((c) => c?.type === ";");
            const init = s.childForFieldName("initializer");
            const at = (init?.type === "declaration" ? semis[0] : semis[1])?.startIndex;
            if (at !== undefined) site(s, at, true, () => put(at, `(__ce_l(${L}), 1)`, OPEN));
            else stmtSite(s);
          } else stmtSite(s);
          return body(s.childForFieldName("body"));
        }
        case "for_range_loop": {
          const right = s.childForFieldName("right");
          const L = lineOf(s);
          if (cpp && right && right.type !== "initializer_list") {
            site(s, right.startIndex, true, () => {
              put(right.startIndex, `__ce_range(${L}, `, OPEN);
              put(right.endIndex, ")", CLOSE);
            });
          } else stmtSite(s);
          return body(s.childForFieldName("body"));
        }
        case "switch_statement": {
          if (!condSite(s, s.childForFieldName("condition"), false)) stmtSite(s);
          const b = s.childForFieldName("body");
          if (b) for (const c of codeChildren(b)) stmt(c);
          return;
        }
        case "case_statement": {
          const value = s.childForFieldName("value");
          for (const c of codeChildren(s)) if (c.id !== value?.id) stmt(c);
          return;
        }
        case "labeled_statement": {
          const inner = codeChildren(s).filter((c) => c.type !== "statement_identifier");
          const L = lineOf(s);
          if (inner[0] && !inner[0].type.startsWith("preproc_")) {
            const at = inner[0].startIndex;
            site(s, at, false, () => put(at, ev(L), EVENT));
          }
          for (const c of inner) stmt(c);
          return;
        }
        default:
          if (SKIP_STATEMENTS.has(s.type) || s.type.startsWith("preproc_")) return;
          if (s.type === "expression_statement" && s.namedChildCount === 0) return;
          stmtSite(s);
      }
    };
    block(f.body);
    // One event site per line (the leftmost), except loop tests, which always fire. A loop test
    // counts as its line's site too, so a body on the test's line gets no event of its own (as in
    // Python's one-line loops: trace.ts treats a repeated line as once round).
    const firstOnLine = new Map<number, number>();
    for (const x of fnSites) firstOnLine.set(x.line, Math.min(firstOnLine.get(x.line) ?? Infinity, x.at));
    for (const x of fnSites) {
      if (x.loop || firstOnLine.get(x.line) === x.at) {
        x.apply();
        sites++;
      }
    }
    // The call's entry, right after the body's "{" (before any event at that spot).
    put(f.body.startIndex + 1, cpp ? `__ce_guard __ce_f(${k});` : `int __ce_f __attribute__((cleanup(__ce_x), unused)) = __ce_e(${k});`, ENTRY);
  });

  inserts.sort((a, b) => a.at - b.at || a.rank - b.rank || a.seq - b.seq);
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) starts.push(i + 1);
  const rowOf = (at: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const parts: string[] = [];
  const shifts: StepsUnit["shifts"] = new Map();
  let from = 0;
  for (const ins of inserts) {
    parts.push(source.slice(from, ins.at), ins.text);
    from = ins.at;
    const row = rowOf(ins.at);
    const list = shifts.get(row + 1) ?? [];
    list.push([ins.at - starts[row], ins.text.length]);
    shifts.set(row + 1, list);
  }
  parts.push(source.slice(from));
  return { text: parts.join(""), codes, lines: starts.length, shifts, skipped, sites };
}

/**
 * A 1-based column on `line` of the rewritten text as the original's column, or null when it is
 * inside inserted text (for the reason kept when a build with steps fails: it names the student's
 * own columns). Clang counts UTF-8 bytes, the map UTF-16 units: exact on ASCII lines.
 */
export function mapColumn(shifts: StepsUnit["shifts"], line: number, column: number): number | null {
  let col0 = column - 1;
  for (const [at, len] of shifts.get(line) ?? []) {
    if (col0 < at) break;
    if (col0 < at + len) return null;
    col0 -= len;
  }
  return col0 + 1;
}

/**
 * Given to clang with -include, before the file's first line. No #include: it must not change what
 * the program's own includes mean, nor the precompiled <bits/stdc++.h>. C89-clean (no // comments,
 * __inline__). The flag only makes the program skip the calls once the trace is full; the host
 * (cpp-steps-trace.ts) enforces every limit itself, whatever the program does to the flag.
 */
export const STEPS_PRELUDE = `#ifdef __cplusplus
extern "C" {
#endif
__attribute__((import_module("execflow"), import_name("line"))) int __ce_line(int);
__attribute__((import_module("execflow"), import_name("enter"))) int __ce_enter(int);
__attribute__((import_module("execflow"), import_name("leave"))) void __ce_leave(int);
#ifdef __cplusplus
#if __cplusplus >= 201103L
unsigned int __cxa_uncaught_exceptions(void) noexcept;
#else
unsigned int __cxa_uncaught_exceptions(void) throw();
#endif
}
#endif
static int __ce_on __attribute__((unused)) = 1;
#define __ce_l(L) (__ce_on ? (void)(__ce_on = __ce_line(L)) : (void)0)
static __inline__ __attribute__((unused)) int __ce_e(int k) { return __ce_on ? __ce_enter(k) : 0; }
static __inline__ __attribute__((unused)) void __ce_x(int *open) { if (*open && __ce_on) __ce_leave(-1); }
#ifdef __cplusplus
struct __ce_guard {
  int open;
  unsigned int ex;
  explicit __ce_guard(int k) : open(__ce_e(k)), ex(__cxa_uncaught_exceptions()) {}
  ~__ce_guard() { if (open && __ce_on) __ce_leave(__cxa_uncaught_exceptions() > ex ? -2 : -1); }
private:
  __ce_guard(const __ce_guard &);
};
#if __cplusplus >= 201103L
template <class T> static auto __ce_begin(T &x) -> decltype(x.begin()) { return x.begin(); }
template <class T, unsigned long N> static T *__ce_begin(T (&x)[N]) { return x; }
template <class T> static auto __ce_end(T &x) -> decltype(x.end()) { return x.end(); }
template <class T, unsigned long N> static T *__ce_end(T (&x)[N]) { return x + N; }
template <class It> struct __ce_it {
  It it;
  int line;
  auto operator*() -> decltype(*it) { return *it; }
  __ce_it &operator++() { ++it; return *this; }
  template <class E> bool operator!=(const E &end) { __ce_l(line); return it != end; }
};
template <class R> struct __ce_rng {
  R r;
  int line;
  auto begin() -> __ce_it<decltype(__ce_begin(r))> { return __ce_it<decltype(__ce_begin(r))>{__ce_begin(r), line}; }
  auto end() -> decltype(__ce_end(r)) { return __ce_end(r); }
};
template <class R> static __ce_rng<R> __ce_range(int line, R &&r) { return __ce_rng<R>{static_cast<R &&>(r), line}; }
#endif
#endif
`;
