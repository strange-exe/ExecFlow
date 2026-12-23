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
//
// With values (asked for apart from steps, cpp-steps-values.ts), and only then, a variable of a
// scalar-looking declaration is registered with the host by its address, and the file's table says
// which variables are in scope at each line's event and which ones each line writes:
//   after a declaration    int a = 1, b;__ce_d(0, a);__ce_d(1, b);
//   parameters, at entry   {__ce_guard __ce_f(0);__ce_d(0, n);
//   a for loop's own       for (int i = 0; (__ce_d(2, i), __ce_l(3), i < n); i++)
//   C++ range-for          for (int x : v) {__ce_d(3, x);...}
// Only plain names are registered (no arrays, pointers, references or structured bindings), not
// `register` or `extern` ones, and not written class, struct, union or template types; the compiler
// says what each one is (STEPS_VALUES_PRELUDE), and the host ignores the kinds stage 1 doesn't show.
// Without values the rewrite is exactly the steps-only one.
import type { Node } from "web-tree-sitter";
import { collectFunctions } from "../flowchart/cfamily";
import { codeChildren, lineOf } from "../flowchart/walk";
import { MAX_SLOTS, VAR_LOOP, VAR_UNSET, type StepsValues } from "./cpp-steps-values";
import { MAX_NAME } from "./run-trace";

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
  /** A rewrite with values only: the variables' table (StepsValues). */
  values?: StepsValues;
}

/** Where the prelude is put in the compiler's file tree (clang.worker.ts), given with -include. */
export const STEPS_PRELUDE_PATH = "/ce/steps/execflow-steps.h";

/**
 * At the same position: a declaration's registration (still inside any construct ending there),
 * closers of the construct before, then a function's entry, its parameters' registrations, openers,
 * a range-for variable's registration, events.
 */
const DECL = -1;
const CLOSE = 0;
const ENTRY = 1;
const PARAMS = 1.5;
const OPEN = 2;
const BODY_DECL = 2.5;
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
  /** With values: the parts of its statement that run after its event, and those that ran before it. */
  own: (Node | null)[];
  pre: (Node | null)[];
}

/** A registered variable of one function: its slot, where it is in scope (source offsets), its flags. */
interface Decl {
  slot: number;
  name: string;
  from: number;
  to: number;
  flags: number;
}

const SKIP_STATEMENTS = new Set(["break_statement", "continue_statement", "compound_statement", "ERROR", ";", "statement_identifier", "comment"]);
const DECLARATION = /declaration|declarator/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Written types that are never a scalar: not registered (no call, no address taken). */
const NOT_SCALAR = new Set(["struct_specifier", "class_specifier", "union_specifier", "template_type"]);
/** std:: names that are integer typedefs (the compiler still decides). */
const STD_INTEGER = /^std::(u?int(8|16|32|64)_t|u?int_(fast|least)(8|16|32|64)_t|size_t|ptrdiff_t|u?intptr_t|u?intmax_t)$/;

/** The name a declarator gives a plain variable (not an array, pointer, reference, function), or null. */
function plainName(d: Node | null): string | null {
  if (d?.type === "init_declarator") d = d.childForFieldName("declarator");
  return d?.type === "identifier" && IDENTIFIER.test(d.text) ? d.text : null;
}

/** Whether a declaration (or parameter, or range-for) may declare a scalar the host can read. */
function maybeScalar(n: Node): boolean {
  for (const c of n.children) {
    if (c?.type === "storage_class_specifier" && /^(register|extern)$/.test(c.text)) return false;
  }
  const t = n.childForFieldName("type");
  if (!t || NOT_SCALAR.has(t.type)) return false;
  if (t.type === "qualified_identifier") return STD_INTEGER.test(t.text);
  return true;
}

/** Whether a declaration has `static` or `thread_local` storage: zero-initialised, never "not set yet". */
const isStatic = (n: Node) => n.children.some((c) => c?.type === "storage_class_specifier" && /^(static|thread_local|_Thread_local)$/.test(c.text));

/**
 * Names the code under `nodes` may write: `x = ...`, `x += ...`, `x++`, `&x` (scanf), and in C++
 * `cin >> x` and a name passed to a call (a reference parameter). It errs towards "written".
 */
function writesIn(nodes: (Node | null)[], cpp: boolean): Set<string> {
  const out = new Set<string>();
  const ident = (n: Node | null) => {
    while (n?.type === "parenthesized_expression") n = n.namedChild(0);
    if (n?.type === "identifier") out.add(n.text);
  };
  const walk = (n: Node) => {
    if (n.type === "assignment_expression") ident(n.childForFieldName("left"));
    else if (n.type === "update_expression") ident(n.childForFieldName("argument"));
    else if (n.type === "pointer_expression" && n.childForFieldName("operator")?.type === "&") ident(n.childForFieldName("argument"));
    else if (cpp && n.type === "binary_expression" && n.childForFieldName("operator")?.type === ">>") ident(n.childForFieldName("right"));
    else if (cpp && n.type === "call_expression") for (const a of n.childForFieldName("arguments")?.namedChildren ?? []) ident(a);
    for (const c of n.namedChildren) if (c) walk(c);
  };
  for (const n of nodes) if (n) walk(n);
  return out;
}

/** Rewrites one C or C++ file (its tree from the flowchart's grammar) for a run with steps; `values` adds the variables. */
export function rewriteForSteps(root: Node, source: string, cpp: boolean, values = false): StepsUnit {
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
  const table: StepsValues = { vars: [], rows: [] };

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
    table.vars[k] = [];
    table.rows[k] = [];
    if (reason) {
      skipped.push({ name: f.name, reason });
      codes.push({ name: f.name, line, untraced: true });
      return;
    }
    codes.push({ name: f.name, line });
    const fnSites: Site[] = [];
    const site = (node: Node, at: number, loop: boolean, apply: () => void, own: (Node | null)[] = [], pre: (Node | null)[] = []) =>
      fnSites.push({ line: lineOf(node), at, loop, apply, own, pre });
    const ev = (L: number) => `__ce_l(${L});`;

    // ---- values: this function's registered variables, and where the current block ends ----
    const decls: Decl[] = [];
    let scopeEnd = f.body.endIndex;
    const addDecl = (name: string, from: number, to: number, flags: number): number => {
      // A name the page wouldn't show (checkValuesMap refuses the whole table for one) is left out,
      // so one very long identifier doesn't turn values off for the file.
      if (decls.length >= MAX_SLOTS || name.length > MAX_NAME) return -1;
      decls.push({ slot: decls.length, name, from, to, flags });
      return decls.length - 1;
    };
    /** Registers a declaration's plain variables, in scope from `from` to `to`: their decl calls. */
    const register = (n: Node, from: number, to: number, loop: boolean): string[] => {
      if (!values || !maybeScalar(n)) return [];
      const out: string[] = [];
      for (const d of n.childrenForFieldName("declarator")) {
        const name = plainName(d);
        if (!d || !name) continue;
        const unset = d.type !== "init_declarator" && !isStatic(n);
        const slot = addDecl(name, from, to, (unset ? VAR_UNSET : 0) | (loop ? VAR_LOOP : 0));
        if (slot >= 0) out.push(`__ce_d(${slot}, ${name})`);
      }
      return out;
    };

    /** A statement's own event, before it (`own`: the parts that run after it, for values). */
    const stmtSite = (s: Node, own: (Node | null)[] = [s]) => {
      const L = lineOf(s);
      site(s, s.startIndex, false, () => put(s.startIndex, ev(L), EVENT), own);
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
      }, [cond]);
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
      // C++ allows a declaration as such a body: its variable ends with the braces put round it.
      inScope(b.endIndex, () => stmt(b));
    };
    /** Runs `fn` with the current block ending at `end` (where a variable declared in it goes). */
    const inScope = (end: number, fn: () => void) => {
      const saved = scopeEnd;
      scopeEnd = end;
      fn();
      scopeEnd = saved;
    };
    const block = (n: Node) => inScope(n.endIndex, () => {
      for (const c of codeChildren(n)) stmt(c);
    });
    const stmt = (s: Node): void => {
      switch (s.type) {
        case "compound_statement":
          return block(s);
        case "if_statement": {
          const constexprIf = s.children.some((c) => c?.type === "constexpr");
          if (constexprIf || !condSite(s, s.childForFieldName("condition"), false)) stmtSite(s, [s.childForFieldName("condition")]);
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
          if (!condSite(s, s.childForFieldName("condition"), true)) stmtSite(s, [s.childForFieldName("condition")]);
          return body(s.childForFieldName("body"));
        case "do_statement": {
          const cond = s.childForFieldName("condition");
          body(s.childForFieldName("body"));
          if (cond) condSite(cond, cond, true);
          return;
        }
        case "for_statement": {
          const cond = s.childForFieldName("condition");
          const init = s.childForFieldName("initializer");
          const update = s.childForFieldName("update");
          const L = lineOf(s);
          // Values: the init declaration's variables, registered at each test (before its event).
          const regs = (at: number) => (init?.type === "declaration" ? register(init, at, s.endIndex, true).map((r) => `${r}, `).join("") : "");
          if (cond && !DECLARATION.test(cond.type)) {
            const r = regs(cond.startIndex);
            site(s, cond.startIndex, true, () => {
              put(cond.startIndex, `(${r}__ce_l(${L}), `, OPEN);
              put(cond.endIndex, ")", CLOSE);
            }, [cond], [init, update]);
          } else if (!cond) {
            // for (init;; update): the empty test becomes an always-true one with the event. The
            // ";" that ends the empty test: the second one, unless the init is a declaration,
            // which carries its own ";".
            const semis = s.children.filter((c) => c?.type === ";");
            const at = (init?.type === "declaration" ? semis[0] : semis[1])?.startIndex;
            if (at !== undefined) {
              const r = regs(at);
              site(s, at, true, () => put(at, `(${r}__ce_l(${L}), 1)`, OPEN), [], [init, update]);
            } else stmtSite(s, [init, cond, update]);
          } else stmtSite(s, [init, cond, update]);
          return body(s.childForFieldName("body"));
        }
        case "for_range_loop": {
          const right = s.childForFieldName("right");
          const L = lineOf(s);
          if (cpp && right && right.type !== "initializer_list") {
            site(s, right.startIndex, true, () => {
              put(right.startIndex, `__ce_range(${L}, `, OPEN);
              put(right.endIndex, ")", CLOSE);
            }, [right]);
          } else stmtSite(s, [right]);
          // Values: the loop's variable, registered at the top of its body each time round.
          const b = s.childForFieldName("body");
          const wrapped = b && !(b.type === "expression_statement" && (b.namedChildCount === 0 || usesMacro(b))) && !b.type.startsWith("preproc_");
          if (values && b && wrapped && maybeScalar(s)) {
            const name = plainName(s.childForFieldName("declarator"));
            const from = b.type === "compound_statement" ? b.startIndex + 1 : b.startIndex;
            const slot = name ? addDecl(name, from, b.endIndex, 0) : -1;
            if (slot >= 0) put(from, `__ce_d(${slot}, ${name});`, BODY_DECL);
          }
          return body(b);
        }
        case "switch_statement": {
          if (!condSite(s, s.childForFieldName("condition"), false)) stmtSite(s, [s.childForFieldName("condition")]);
          const b = s.childForFieldName("body");
          if (b) inScope(b.endIndex, () => {
            for (const c of codeChildren(b)) stmt(c);
          });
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
            site(s, at, false, () => put(at, ev(L), EVENT), []);
          }
          for (const c of inner) stmt(c);
          return;
        }
        default:
          if (SKIP_STATEMENTS.has(s.type) || s.type.startsWith("preproc_")) return;
          if (s.type === "expression_statement" && s.namedChildCount === 0) return;
          stmtSite(s);
          // Values: the declaration's variables, from its end to the end of its block.
          if (s.type === "declaration") {
            const regs = register(s, s.endIndex, scopeEnd, false);
            if (regs.length) put(s.endIndex, regs.map((r) => `${r};`).join(""), DECL);
          }
      }
    };
    // Values: the parameters, registered at the call's start.
    if (values) {
      let fd: Node | null = f.node.childForFieldName("declarator");
      while (fd && fd.type !== "function_declarator") fd = fd.childForFieldName("declarator");
      const regs: string[] = [];
      for (const p of fd?.childForFieldName("parameters")?.namedChildren ?? []) {
        if (!p || (p.type !== "parameter_declaration" && p.type !== "optional_parameter_declaration") || !maybeScalar(p)) continue;
        const name = plainName(p.childForFieldName("declarator"));
        const slot = name ? addDecl(name, f.body.startIndex + 1, f.body.endIndex, 0) : -1;
        if (slot >= 0) regs.push(`__ce_d(${slot}, ${name});`);
      }
      if (regs.length) put(f.body.startIndex + 1, regs.join(""), PARAMS);
    }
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
    if (values) {
      table.vars[k] = decls.map((d) => ({ name: d.name, flags: d.flags }));
      table.rows[k] = scopeRows(fnSites, decls, firstOnLine, cpp);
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
  return { text: parts.join(""), codes, lines: starts.length, shifts, skipped, sites, ...(values ? { values: table } : {}) };
}

/**
 * One function's scope rows (StepsValues.rows): per line with a kept event, the variables in scope
 * there (of two with one name, the later-declared, inner one), the ones the line's statements write
 * (all of them, events or not: a statement sharing a line has none of its own) and the ones a for
 * loop wrote before its test. A line with two kept events (a statement, then a loop's test) gets
 * the union: a variable registered only later on the line isn't read before its registration anyway.
 */
function scopeRows(fnSites: Site[], decls: Decl[], firstOnLine: Map<number, number>, cpp: boolean): number[] {
  /** The variables in scope at a position, by name (the inner one wins). */
  const visible = (at: number) => {
    const best = new Map<string, Decl>();
    for (const d of decls) if (d.from <= at && at < d.to && (best.get(d.name)?.from ?? -1) <= d.from) best.set(d.name, d);
    return best;
  };
  const bits = (names: Set<string>, seen: Map<string, Decl>) => {
    let m = 0;
    for (const name of names) {
      const d = seen.get(name);
      if (d) m |= 1 << d.slot;
    }
    return m;
  };
  const rows = new Map<number, [Map<string, Decl>, number, number]>();
  for (const x of fnSites) {
    const kept = x.loop || firstOnLine.get(x.line) === x.at;
    const seen = visible(x.at);
    const row = rows.get(x.line) ?? [new Map<string, Decl>(), 0, 0];
    if (kept) for (const [name, d] of seen) if ((row[0].get(name)?.from ?? -1) <= d.from) row[0].set(name, d);
    row[1] |= bits(writesIn(x.own, cpp), seen);
    if (kept) row[2] |= bits(writesIn(x.pre, cpp), seen);
    rows.set(x.line, row);
  }
  const out: number[] = [];
  for (const [line, [scope, writes, before]] of [...rows].sort((a, b) => a[0] - b[0])) {
    let m = 0;
    for (const d of scope.values()) m |= 1 << d.slot;
    if (m || writes || before) out.push(line, m, writes, before);
  }
  return out;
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

/**
 * Added after STEPS_PRELUDE for a run with values (never otherwise): __ce_d(slot, x) tells the host
 * where x is, how big, and of which kind (cpp-steps-values.ts KIND), the kind decided by the
 * compiler: C11's _Generic in C (`__extension__`: no warning in older modes), overloads on a pointer
 * in C++ (no template, so a local class type is fine in C++98; anything else takes the `...` one,
 * kind 0, which the host ignores). The address comes from __builtin_addressof in C++, so a class's
 * own operator& is never called: no code of the program runs for this. C89-clean, as above.
 */
export const STEPS_VALUES_PRELUDE = `#ifdef __cplusplus
extern "C" {
#endif
__attribute__((import_module("execflow"), import_name("decl"))) void __ce_decl(int, void *, int, int);
#ifdef __cplusplus
}
static __inline__ __attribute__((unused)) int __ce_kind(const volatile char *) { return 3; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile signed char *) { return 1; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile unsigned char *) { return 2; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile short *) { return 1; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile unsigned short *) { return 2; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile int *) { return 1; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile unsigned int *) { return 2; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile long *) { return 1; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile unsigned long *) { return 2; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile long long *) { return 1; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile unsigned long long *) { return 2; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile bool *) { return 4; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile float *) { return 5; }
static __inline__ __attribute__((unused)) int __ce_kind(const volatile double *) { return 6; }
static __inline__ __attribute__((unused)) int __ce_kind(...) { return 0; }
#define __ce_d(S, X) (__ce_on ? __ce_decl((S), (void *)__builtin_addressof(X), (int)sizeof(X), __ce_kind(__builtin_addressof(X))) : (void)0)
#else
#define __ce_d(S, X) (__ce_on ? __ce_decl((S), (void *)&(X), (int)sizeof(X), __extension__ _Generic((X), char: 3, signed char: 1, unsigned char: 2, \\
  short: 1, unsigned short: 2, int: 1, unsigned int: 2, long: 1, unsigned long: 2, long long: 1, unsigned long long: 2, \\
  _Bool: 4, float: 5, double: 6, default: 0)) : (void)0)
#endif
`;

/** The prelude a build with steps is given: with values, the registration macro too. */
export const stepsPrelude = (values: boolean) => (values ? STEPS_PRELUDE + STEPS_VALUES_PRELUDE : STEPS_PRELUDE);
