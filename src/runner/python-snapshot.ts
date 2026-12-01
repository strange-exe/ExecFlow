// The Python memory snapshot kept on this device (src/workers/python.worker.ts makes and loads it):
// reading and storing it, apart from the worker so the unit tests run it with a fake cache.
//
// The snapshot is this device's own copy of a started interpreter's memory, and Pyodide loads it
// as given. It is stored with its SHA-256 (one entry: the bytes and, as a response header, their
// hash), and a copy that no longer matches is dropped, so Python starts the full way and makes a
// new one. The hash only says the bytes are the ones this worker stored: it guards against a copy
// Cache Storage damaged or cut short, not against code of the page itself, which could store a
// hash to match (python-download.ts missingFiles says the same of the runtime's files).

import { sha256Hex } from "../flowchart/download";

/** The Cache Storage cache that holds the snapshot (one entry). */
export const SNAPSHOT_CACHE = "codeeditor-python-snapshot";

/** The response header the snapshot's SHA-256 (hex) is stored in, with the bytes it is of. */
export const SNAPSHOT_HASH_HEADER = "X-Snapshot-Sha256";

/** The parts of a Cache the snapshot needs. */
export interface SnapshotCache {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
  keys(): Promise<readonly Request[]>;
  delete(key: string | Request): Promise<boolean>;
}

/**
 * The stored snapshot, or null when there is none to use: the worker then starts Python the full
 * way and stores a new one. With `verify`, the bytes are hashed and compared with the hash stored
 * beside them; a copy that differs, or has no hash (an earlier version stored it), is deleted. The worker
 * asks for that on the first start of a page only, exactly as for the runtime's files and for the
 * reasons given there (python-download.ts missingFiles: user code can't reach Cache Storage, and
 * a page starts a new worker often). A cache that can't be read now is no evidence of damage:
 * null, and the copy stays.
 */
export async function readSnapshot(cache: SnapshotCache, key: string, verify: boolean): Promise<Uint8Array | null> {
  let hit: Response | undefined;
  let bytes: Uint8Array;
  try {
    hit = await cache.match(key);
    if (!hit) return null;
    bytes = new Uint8Array(await hit.arrayBuffer());
  } catch {
    return null;
  }
  if (!verify) return bytes;
  const stored = hit.headers.get(SNAPSHOT_HASH_HEADER);
  if (stored && stored === (await sha256Hex(bytes))) return bytes;
  await cache.delete(key).catch(() => false);
  return null;
}

/** Stores `snapshot` with its SHA-256 as the only entry (snapshots of other runtime versions go). */
export async function saveSnapshot(cache: SnapshotCache, key: string, snapshot: Uint8Array): Promise<void> {
  try {
    const hash = await sha256Hex(snapshot);
    for (const old of await cache.keys()) if (!old.url.endsWith(key)) await cache.delete(old);
    await cache.put(key, new Response(snapshot as Uint8Array<ArrayBuffer>, { headers: { [SNAPSHOT_HASH_HEADER]: hash } }));
  } catch {
    // Storage full or unavailable: the next start is simply the slow one.
  }
}
