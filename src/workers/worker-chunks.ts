// Build-time only (vite.config.ts, the workers' code splitting): never imported by the app.
// A worker that imports a chunk later (the compiler worker's "Run with steps" rewrite) shares some
// modules with it. Left to the bundler, those stay in the worker's own script and the lazy chunk
// imports them from there; WebKit then runs the worker's script a second time (measured 2026-12-17:
// Chromium keeps one copy), and that copy's fresh state answers the next message (a build with no
// compiler loaded). Here the shared modules get a chunk of their own, which both import. Only
// modules the worker loads anyway go there, so a normal start loads nothing more than before.

/** The part of rolldown's ModuleInfo this reads. */
export interface ModuleLinks {
  isEntry: boolean;
  importedIds: readonly string[];
  dynamicallyImportedIds: readonly string[];
  importers: readonly string[];
  dynamicImporters: readonly string[];
}
/** The part of rolldown's ChunkingContext this reads. */
export interface ChunkGraph {
  getModuleInfo(id: string): ModuleLinks | null;
}

export const SHARED_CHUNK = "shared";

/** Every module reachable from `starts` through static imports. */
function staticClosure(graph: ChunkGraph, starts: Iterable<string>): Set<string> {
  const seen = new Set<string>();
  const stack = [...starts];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const next of graph.getModuleInfo(id)?.importedIds ?? []) stack.push(next);
  }
  return seen;
}

/** The modules both the entry loads up front and a dynamically imported chunk needs. */
export function sharedWithLazyChunks(graph: ChunkGraph, from: string): Set<string> {
  // The whole graph, found from any one module through links in both directions.
  const all = new Set<string>();
  const queue = [from];
  while (queue.length) {
    const id = queue.pop()!;
    if (all.has(id)) continue;
    all.add(id);
    const info = graph.getModuleInfo(id);
    if (info) queue.push(...info.importedIds, ...info.dynamicallyImportedIds, ...info.importers, ...info.dynamicImporters);
  }
  const entries = [...all].filter((id) => graph.getModuleInfo(id)?.isEntry);
  const eager = staticClosure(graph, entries);
  const lazy = staticClosure(graph, [...all].flatMap((id) => graph.getModuleInfo(id)?.dynamicallyImportedIds ?? []));
  return new Set([...eager].filter((id) => lazy.has(id)));
}

/**
 * A rolldown code-splitting group's name function: SHARED_CHUNK for a module the entry and a lazy
 * chunk share, otherwise null (the default splitting). The graph is read once per chunking pass.
 */
export function workerSharedChunk(): (id: string, ctx: ChunkGraph) => string | null {
  const passes = new WeakMap<ChunkGraph, Set<string>>();
  return (id, ctx) => {
    let shared = passes.get(ctx);
    if (!shared) {
      shared = sharedWithLazyChunks(ctx, id);
      passes.set(ctx, shared);
    }
    return shared.has(id) ? SHARED_CHUNK : null;
  };
}
