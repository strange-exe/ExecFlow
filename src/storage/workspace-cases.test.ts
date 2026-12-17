// A program's practice checks live in an ordinary file beside it (core/checks.ts, "sum.py" keeps
// "sum.py.cases.json"): renaming or moving the program takes the file along in the same
// transaction, deleting the program deletes it, and as a plain file it is exported and synced.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openWorkspaceDb, StorageError, type WorkspaceDb } from "./db";
import { createSyncStore } from "./sync-store";
import { createWorkspaceStore, type WorkspaceStore } from "./workspace";

let db: WorkspaceDb;
let store: WorkspaceStore;
let ws: string;

beforeEach(async () => {
  db = await openWorkspaceDb({ name: `test-${crypto.randomUUID()}` });
  store = createWorkspaceStore(db);
  ws = (await store.ensureWorkspace("Default")).id;
});

afterEach(() => db.close());

const CASES = '{\n  "version": 1,\n  "cases": []\n}\n';
const files = async () => (await store.loadTree(ws)).filter((e) => e.kind === "file").map((e) => e.path);

async function outcome(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "ok";
  } catch (error) {
    if (error instanceof StorageError) return error.code;
    throw error;
  }
}

describe("a program's cases file", () => {
  it("follows a rename of the program, keeping its text, and both moves are reported", async () => {
    await store.createFile(ws, "sum.py", "print(7)\n");
    await store.createFile(ws, "sum.py.cases.json", CASES);
    expect(await store.renamePath(ws, "sum.py", "total.py")).toEqual([
      { from: "sum.py", to: "total.py" },
      { from: "sum.py.cases.json", to: "total.py.cases.json" },
    ]);
    expect(await files()).toEqual(["total.py", "total.py.cases.json"]);
    expect(await store.readFile(ws, "total.py.cases.json")).toBe(CASES);
  });

  it("follows a move into another folder, and a folder's rename carries it as any file", async () => {
    await store.createFile(ws, "sum.c", "int main(void) { return 0; }\n");
    await store.createFile(ws, "sum.c.cases.json", CASES);
    await store.renamePath(ws, "sum.c", "lab/sum.c");
    expect(await files()).toEqual(["lab/sum.c", "lab/sum.c.cases.json"]);
    await store.renamePath(ws, "lab", "week1");
    expect(await files()).toEqual(["week1/sum.c", "week1/sum.c.cases.json"]);
  });

  it("goes with a deleted program, and the deleted list names it", async () => {
    await store.createFile(ws, "sum.py", "");
    await store.createFile(ws, "sum.py.cases.json", CASES);
    await store.createFile(ws, "other.py", "");
    expect(await store.deletePath(ws, "sum.py")).toEqual(["sum.py", "sum.py.cases.json"]);
    expect(await files()).toEqual(["other.py"]);
  });

  it("leaves other files alone: a program without cases, the cases file renamed or deleted by itself", async () => {
    await store.createFile(ws, "a.py", "");
    expect(await store.renamePath(ws, "a.py", "b.py")).toEqual([{ from: "a.py", to: "b.py" }]);
    await store.createFile(ws, "b.py.cases.json", CASES);
    expect(await store.renamePath(ws, "b.py.cases.json", "keep.json")).toEqual([{ from: "b.py.cases.json", to: "keep.json" }]);
    expect(await files()).toEqual(["b.py", "keep.json"]);
    await store.renamePath(ws, "keep.json", "b.py.cases.json");
    expect(await store.deletePath(ws, "b.py.cases.json")).toEqual(["b.py.cases.json"]);
    expect(await files()).toEqual(["b.py"]);
  });

  it("refuses the rename, moving nothing, when the new name's cases file is taken", async () => {
    await store.createFile(ws, "a.py", "");
    await store.createFile(ws, "a.py.cases.json", CASES);
    await store.createFile(ws, "b.py.cases.json", "{}\n");
    expect(await outcome(store.renamePath(ws, "a.py", "b.py"))).toBe("exists");
    expect(await files()).toEqual(["a.py", "a.py.cases.json", "b.py.cases.json"]);
  });

  it("stays where it is when it is a read-only file from GitHub: the program moves alone", async () => {
    await store.createFile(ws, "a.py", "");
    await createSyncStore(db, ws).commit({
      put: [],
      remove: [],
      base: [],
      remote: { provider: "github", owner: "me", repo: "code", branch: "main", baseCommit: null, baseTree: null, refEtag: null, lastSyncAt: null, lastError: null, deviceName: "laptop" },
      opaque: [{ path: "a.py.cases.json", sha: "a".repeat(40), mode: "100644", size: 12, expect: "absent" }],
    });
    expect(await store.renamePath(ws, "a.py", "b.py")).toEqual([{ from: "a.py", to: "b.py" }]);
    expect(await files()).toEqual(["a.py.cases.json", "b.py"]);
  });

  it("is exported and synced like any file", async () => {
    await store.createFile(ws, "sum.py", "");
    await store.createFile(ws, "sum.py.cases.json", CASES);
    expect((await store.loadExport(ws)).files.map((f) => f.path)).toEqual(["sum.py", "sum.py.cases.json"]);
    expect([...(await createSyncStore(db, ws).snapshot()).local.keys()].sort()).toEqual(["sum.py", "sum.py.cases.json"]);
  });
});
