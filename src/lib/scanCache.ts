/**
 * Persistent IndexedDB cache for Ariadne's scanned sessions, docs, and refusals.
 *
 * IndexedDB (rather than localStorage) is used because 1,800+ SessionState
 * objects can exceed localStorage's ~5 MB quota. When indexedDB is unavailable
 * (e.g. test environments) or fails, every operation degrades to a no-op with
 * a warning so the in-memory scan still works.
 */
import type { DocState, SessionState } from '@mnemosyne_os/agent-transcripts';

const DB_NAME = 'ariadne.scan-cache.v1';
const DB_VERSION = 1;
const STORE = 'entries';

export interface CachedScanEntry {
  /** `<sourceId>|<path>` */
  key: string;
  /** `<sizeBytes>:<mtime>` */
  print: string;
  kind: 'session' | 'doc' | 'empty' | 'refused';
  session?: SessionState;
  doc?: DocState;
  refusal?: string;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        console.warn('[Ariadne] scan cache open failed:', req.error);
        resolve(null);
      };
    } catch (err) {
      console.warn('[Ariadne] scan cache unavailable:', err);
      resolve(null);
    }
  });
  return dbPromise;
}

export async function loadScanCache(): Promise<CachedScanEntry[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => resolve((req.result as CachedScanEntry[]) ?? []);
      req.onerror = () => {
        console.warn('[Ariadne] scan cache read failed:', req.error);
        resolve([]);
      };
    } catch (err) {
      console.warn('[Ariadne] scan cache read threw:', err);
      resolve([]);
    }
  });
}

export async function putScanCache(entries: CachedScanEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      for (const entry of entries) store.put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        console.warn('[Ariadne] scan cache write failed:', tx.error);
        resolve();
      };
    } catch (err) {
      console.warn('[Ariadne] scan cache write threw:', err);
      resolve();
    }
  });
}

export async function deleteScanCacheKeys(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      for (const key of keys) store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        console.warn('[Ariadne] scan cache delete failed:', tx.error);
        resolve();
      };
    } catch (err) {
      console.warn('[Ariadne] scan cache delete threw:', err);
      resolve();
    }
  });
}

export async function deleteScanCacheSource(sourceId: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  const prefix = `${sourceId}|`;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
      store.delete(range);
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        console.warn('[Ariadne] scan cache source delete failed:', tx.error);
        resolve();
      };
    } catch (err) {
      console.warn('[Ariadne] scan cache source delete threw:', err);
      resolve();
    }
  });
}

export async function clearScanCache(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        console.warn('[Ariadne] scan cache clear failed:', tx.error);
        resolve();
      };
    } catch (err) {
      console.warn('[Ariadne] scan cache clear threw:', err);
      resolve();
    }
  });
}
