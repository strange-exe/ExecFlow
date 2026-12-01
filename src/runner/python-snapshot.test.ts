import { describe, expect, it } from "vitest";
import { sha256Hex } from "../flowchart/download";
import { readSnapshot, saveSnapshot, SNAPSHOT_HASH_HEADER, type SnapshotCache } from "./python-snapshot";

const KEY = "/python-snapshot/314.0.7-heap512/stdlib/config-1";
const OLD_KEY = "/python-snapshot/313.0.0/stdlib/config-1";
const url = (key: string) => `http://h${key}`;

/** Cache Storage's cache as the worker uses it: put reads the body and keeps the headers, match hands out a fresh copy. */
class FakeCache implements SnapshotCache {
  entries = new Map<string, { body: Uint8Array; headers: [string, string][] }>();
  failPuts = false;
  failMatch = false;
  async match(key: string) {
    if (this.failMatch) throw new DOMException("gone", "InvalidStateError");
    const e = this.entries.get(url(key));
    return e ? new Response(e.body.slice(), { headers: e.headers }) : undefined;
  }
  async put(key: string, response: Response) {
    const body = new Uint8Array(await response.arrayBuffer());
    if (this.failPuts) throw new DOMException("quota", "QuotaExceededError");
    this.entries.set(url(key), { body, headers: [...response.headers] });
  }
  async keys() {
    return [...this.entries.keys()].map((u) => new Request(u));
  }
  async delete(key: string | Request) {
    return this.entries.delete(typeof key === "string" ? url(key) : key.url);
  }
}

/** Bytes that stand in for an interpreter's memory. */
const memory = (n = 4096) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 0xff);

describe("the Python memory snapshot on this device", () => {
  it("is stored with its SHA-256, and read back as the same bytes", async () => {
    const cache = new FakeCache();
    const made = memory();
    await saveSnapshot(cache, KEY, made);
    const stored = cache.entries.get(url(KEY))!;
    expect(new Map(stored.headers).get(SNAPSHOT_HASH_HEADER.toLowerCase())).toBe(await sha256Hex(made));
    expect(await readSnapshot(cache, KEY, true)).toEqual(made);
    expect(cache.entries.has(url(KEY))).toBe(true);
  });

  it("a snapshot whose bytes changed is dropped, so Python starts fresh (and makes a new one)", async () => {
    for (const damage of [
      (b: Uint8Array) => void (b[100] ^= 1), // one bit
      (b: Uint8Array) => b.fill(0, 0, 16), // the start overwritten
    ]) {
      const cache = new FakeCache();
      await saveSnapshot(cache, KEY, memory());
      damage(cache.entries.get(url(KEY))!.body);
      expect(await readSnapshot(cache, KEY, true)).toBeNull();
      expect(cache.entries.has(url(KEY))).toBe(false);
    }
    // Cut short, and with bytes added.
    for (const resize of [(b: Uint8Array) => b.slice(0, b.length - 1), (b: Uint8Array) => Uint8Array.from([...b, 0])]) {
      const cache = new FakeCache();
      await saveSnapshot(cache, KEY, memory());
      const entry = cache.entries.get(url(KEY))!;
      entry.body = resize(entry.body);
      expect(await readSnapshot(cache, KEY, true)).toBeNull();
      expect(cache.entries.has(url(KEY))).toBe(false);
    }
  });

  it("a snapshot stored without a hash (an older version's), or with one that isn't a SHA-256, is dropped", async () => {
    const cache = new FakeCache();
    await cache.put(KEY, new Response(memory()));
    expect(await readSnapshot(cache, KEY, true)).toBeNull();
    expect(cache.entries.has(url(KEY))).toBe(false);

    await cache.put(KEY, new Response(memory(), { headers: { [SNAPSHOT_HASH_HEADER]: "" } }));
    expect(await readSnapshot(cache, KEY, true)).toBeNull();
    await cache.put(KEY, new Response(memory(), { headers: { [SNAPSHOT_HASH_HEADER]: "abc" } }));
    expect(await readSnapshot(cache, KEY, true)).toBeNull();
    expect(cache.entries.size).toBe(0);
  });

  it("a later start of the same page uses the snapshot without hashing it again, as it does the runtime's files", async () => {
    const cache = new FakeCache();
    const made = memory();
    await saveSnapshot(cache, KEY, made);
    expect(await readSnapshot(cache, KEY, false)).toEqual(made);
    // Not checked on this start, so nothing is dropped: the next page load checks it.
    cache.entries.get(url(KEY))!.body[5] ^= 0xff;
    expect(await readSnapshot(cache, KEY, false)).not.toBeNull();
    expect(cache.entries.has(url(KEY))).toBe(true);
    expect(await readSnapshot(cache, KEY, true)).toBeNull();
  });

  it("is null when there is none, and when the cache can't be read (a slow start, never an error)", async () => {
    const cache = new FakeCache();
    expect(await readSnapshot(cache, KEY, true)).toBeNull();
    await saveSnapshot(cache, KEY, memory());
    cache.failMatch = true;
    expect(await readSnapshot(cache, KEY, true)).toBeNull();
    // Not being readable now is no evidence of damage: it stays.
    expect(cache.entries.has(url(KEY))).toBe(true);
  });

  it("keeps one snapshot: saving drops the ones of other runtime versions, and a full disk is not an error", async () => {
    const cache = new FakeCache();
    await saveSnapshot(cache, OLD_KEY, memory(64));
    await saveSnapshot(cache, KEY, memory());
    expect([...cache.entries.keys()]).toEqual([url(KEY)]);

    const full = new FakeCache();
    full.failPuts = true;
    await expect(saveSnapshot(full, KEY, memory())).resolves.toBeUndefined();
    expect(full.entries.size).toBe(0);
  });
});
