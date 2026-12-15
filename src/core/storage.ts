/**
 * IndexedDB persistence layer.
 * Stores:
 *   projects — id → Project JSON (namedVersions kept inline; they hold snapshots)
 *   media    — assetId → Blob
 *   thumbs   — assetId → dataURL string
 *   peaks    — assetId → ArrayBuffer (Float32Array mono peaks)
 *   luts     — lutId → { name, size, data(ArrayBuffer), domainMin, domainMax }
 *   handles  — assetId → FileSystemFileHandle (where the File System Access API exists)
 *
 * Nothing here throws raw exceptions at call sites; callers get resolved values
 * or rejected promises with descriptive messages.
 */
import type { Project } from './types';
import type { ParsedLut } from './lut';

const DB_NAME = 'vidup';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects');
      if (!db.objectStoreNames.contains('media')) db.createObjectStore('media');
      if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs');
      if (!db.objectStoreNames.contains('peaks')) db.createObjectStore('peaks');
      if (!db.objectStoreNames.contains('luts')) db.createObjectStore('luts');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error(`IndexedDB open failed: ${req.error?.message ?? 'unknown error'}. The browser may be in private mode or storage is full.`));
    req.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another open tab.'));
  });
  return dbPromise;
}

function store(mode: IDBTransactionMode, name: string) {
  return openDb().then(db => {
    const tx = db.transaction(name, mode);
    const st = tx.objectStore(name);
    return { tx, st };
  });
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted (storage quota exceeded?)'));
  });
}

export const storage = {
  async get<T>(storeName: string, key: string): Promise<T | undefined> {
    const { st } = await store('readonly', storeName);
    return reqToPromise(st.get(key) as IDBRequest<T | undefined>);
  },
  async put(storeName: string, key: string, value: unknown): Promise<void> {
    const { tx, st } = await store('readwrite', storeName);
    st.put(value, key);
    return txDone(tx);
  },
  async del(storeName: string, key: string): Promise<void> {
    const { tx, st } = await store('readwrite', storeName);
    st.delete(key);
    return txDone(tx);
  },
  async keys(storeName: string): Promise<string[]> {
    const { st } = await store('readonly', storeName);
    const all = await reqToPromise(st.getAllKeys());
    return all.map(String);
  },
  async clear(storeName: string): Promise<void> {
    const { tx, st } = await store('readwrite', storeName);
    st.clear();
    return txDone(tx);
  },

  /* ── projects ─────────────────────────────────────────── */
  async saveProject(p: Project): Promise<void> {
    const clone = JSON.parse(JSON.stringify(p)) as Project;
    await storage.put('projects', p.id, clone);
  },
  async loadProject(id: string): Promise<Project | undefined> {
    return storage.get<Project>('projects', id);
  },
  async listProjects(): Promise<Project[]> {
    const keys = await storage.keys('projects');
    const out: Project[] = [];
    for (const k of keys) {
      const p = await storage.get<Project>('projects', k);
      if (p) out.push(p);
    }
    return out.sort((a, b) => b.modifiedAt - a.modifiedAt);
  },
  async deleteProject(id: string): Promise<void> {
    await storage.del('projects', id);
  },

  /* ── media blobs ──────────────────────────────────────── */
  async saveMedia(assetId: string, blob: Blob): Promise<void> {
    await storage.put('media', assetId, blob);
  },
  async loadMedia(assetId: string): Promise<Blob | undefined> {
    return storage.get<Blob>('media', assetId);
  },
  async deleteMedia(assetId: string): Promise<void> {
    await storage.del('media', assetId);
    await storage.del('thumbs', assetId);
    await storage.del('peaks', assetId);
  },

  /* ── cached thumbnails & waveform peaks ───────────────── */
  async saveThumb(assetId: string, dataUrl: string): Promise<void> {
    await storage.put('thumbs', assetId, dataUrl);
  },
  async loadThumb(assetId: string): Promise<string | undefined> {
    return storage.get<string>('thumbs', assetId);
  },
  async savePeaks(assetId: string, peaks: Float32Array): Promise<void> {
    await storage.put('peaks', assetId, peaks.buffer.slice(0));
  },
  async loadPeaks(assetId: string): Promise<Float32Array | undefined> {
    const buf = await storage.get<ArrayBuffer>('peaks', assetId);
    return buf ? new Float32Array(buf) : undefined;
  },

  /* ── LUTs ─────────────────────────────────────────────── */
  async saveLut(id: string, lut: ParsedLut): Promise<void> {
    await storage.put('luts', id, {
      name: lut.name, size: lut.size,
      data: lut.data.buffer.slice(0),
      domainMin: lut.domainMin, domainMax: lut.domainMax,
    });
  },
  async loadLut(id: string): Promise<ParsedLut | undefined> {
    const raw = await storage.get<{ name: string; size: number; data: ArrayBuffer; domainMin: [number, number, number]; domainMax: [number, number, number] }>('luts', id);
    if (!raw) return undefined;
    return { name: raw.name, size: raw.size, data: new Float32Array(raw.data), domainMin: raw.domainMin, domainMax: raw.domainMax };
  },
  async listLutIds(): Promise<string[]> {
    return storage.keys('luts');
  },

  async estimate(): Promise<{ usage: number; quota: number }> {
    if (navigator.storage?.estimate) {
      const e = await navigator.storage.estimate();
      return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
    }
    return { usage: 0, quota: 0 };
  },
};
