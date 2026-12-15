// Global test shims for the node environment:
//  - fake IndexedDB (storage layer talks to it)
//  - a minimal localStorage/window stub (store reads localStorage)
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';

if (!Number.isFinite((globalThis as { indexedDB?: unknown }).indexedDB as never)) {
  // nothing
}
(globalThis as Record<string, unknown>).indexedDB = indexedDB;
(globalThis as Record<string, unknown>).IDBKeyRange = IDBKeyRange;

const mem = new Map<string, string>();
const localStorageStub: Storage = {
  get length() { return mem.size; },
  clear: () => mem.clear(),
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  key: (i: number) => [...mem.keys()][i] ?? null,
  removeItem: (k: string) => { mem.delete(k); },
  setItem: (k: string, v: string) => { mem.set(k, String(v)); },
} as Storage;

if (typeof globalThis.localStorage === 'undefined') {
  (globalThis as Record<string, unknown>).localStorage = localStorageStub;
}
if (typeof (globalThis as Record<string, unknown>).window === 'undefined') {
  // enough of a window for the store's setTimeout usage
  (globalThis as Record<string, unknown>).window = globalThis;
}
