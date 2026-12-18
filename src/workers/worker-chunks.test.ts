/// <reference types="node" />
// The workers' code splitting (vite.config.ts): a lazy chunk never imports the worker's own script
// (WebKit would run that script twice), and code only the lazy chunk needs stays out of the worker's
// first load. Built with rolldown itself (Vite's bundler) on a small worker-shaped graph.
import { rolldown, type OutputChunk } from "rolldown";
import { describe, expect, it } from "vitest";
import { SHARED_CHUNK, workerSharedChunk } from "./worker-chunks";

/** A worker: it uses safety at once and imports the rewrite later; the rewrite uses safety too. */
const SOURCES: Record<string, string> = {
  "worker.js": "import { cap } from './safety.js';\nimport { hash } from './hash.js';\nself.onmessage = async (e) => {\n  if (e.data === 'steps') { const m = await import('./rewrite.js'); postMessage(m.rewrite(cap('x'))); }\n  else postMessage(hash(cap('y')));\n};\n",
  "safety.js": "export const MAX = 1048576;\nexport function cap(s) { return s.slice(0, MAX); }\n",
  "hash.js": "export function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }\n",
  "rewrite.js": "import { cap, MAX } from './safety.js';\nimport { grammar } from './grammar.js';\nexport function rewrite(s) { return grammar(cap(s)) + MAX; }\n",
  "grammar.js": "export function grammar(s) { return '[' + s + ']'; }\n",
};

async function chunks(split: boolean) {
  const bundle = await rolldown({
    input: "worker.js",
    plugins: [{
      name: "virtual",
      resolveId: (id) => id.replace(/^\.\//, ""),
      load: (id) => SOURCES[id] ?? null,
    }],
  });
  const { output } = await bundle.generate({
    format: "es",
    chunkFileNames: "[name].js",
    ...(split ? { codeSplitting: { groups: [{ name: workerSharedChunk(), debugName: "worker-shared" }] } } : {}),
  });
  await bundle.close();
  const list = output.filter((o): o is OutputChunk => o.type === "chunk");
  const entry = list.find((c) => c.isEntry)!;
  const lazy = list.find((c) => c.isDynamicEntry)!;
  return { list, entry, lazy, shared: list.find((c) => c.name === SHARED_CHUNK) };
}

describe("worker code splitting", () => {
  it("without the group, the lazy chunk imports the worker's own script (what WebKit runs twice)", async () => {
    const { entry, lazy } = await chunks(false);
    expect(lazy.imports).toContain(entry.fileName);
  });

  it("with it, the shared code has its own chunk: the lazy chunk imports that, never the worker's script", async () => {
    const { entry, lazy, shared } = await chunks(true);
    expect(shared).toBeDefined();
    expect(lazy.imports).not.toContain(entry.fileName);
    expect(lazy.imports).toContain(shared!.fileName);
    expect(entry.imports).toEqual([shared!.fileName]);
    expect(entry.dynamicImports).toEqual([lazy.fileName]);
    // Only what both need is shared; the grammar stays in the lazy chunk, the hash in the worker.
    expect(Object.keys(shared!.modules).sort()).toEqual(["safety.js"]);
    expect(Object.keys(lazy.modules).sort()).toEqual(["grammar.js", "rewrite.js"]);
    expect(Object.keys(entry.modules)).toContain("hash.js");
  });
});
