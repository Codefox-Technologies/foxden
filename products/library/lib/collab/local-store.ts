/**
 * What a browser keeps of each page it edits, so a reload or a crashed tab loses nothing it had not
 * yet sent (design §6.2): every Yjs update the page's doc took, local or remote, tagged with the
 * purge epoch it was made under, and whether any of it may not have reached the server.
 *
 * IndexedDB, database `library-collab`: `updates` keyed `[pageId, n]`, and `pages` keyed by page id
 * holding `{ epoch, unsent, next }`. A load folds a page's updates into one.
 */
import * as Y from "yjs";

export interface LocalCopy {
  epoch: number;
  updates: Uint8Array[];
  /** Some local edit may not have been acknowledged when this was last written. */
  unsent: boolean;
}

export interface LocalStore {
  load(pageId: string): Promise<LocalCopy | null>;
  append(pageId: string, epoch: number, update: Uint8Array): Promise<void>;
  setUnsent(pageId: string, unsent: boolean): Promise<void>;
  clear(pageId: string): Promise<void>;
}

interface PageRow {
  epoch: number;
  unsent: boolean;
  next: number;
}

const DB_NAME = "library-collab";

/** The store on `factory` (the browser's `indexedDB` unless given one). */
export function indexedDbStore(factory: IDBFactory = indexedDB): LocalStore {
  let opened: Promise<IDBDatabase> | null = null;
  const db = () =>
    (opened ??= new Promise((resolve, reject) => {
      const req = factory.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("updates");
        req.result.createObjectStore("pages");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));

  const range = (pageId: string) => IDBKeyRange.bound([pageId, 0], [pageId, Number.MAX_SAFE_INTEGER]);

  async function run<T>(mode: IDBTransactionMode, fn: (updates: IDBObjectStore, pages: IDBObjectStore) => Promise<T> | T): Promise<T> {
    const tx = (await db()).transaction(["updates", "pages"], mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    const out = await fn(tx.objectStore("updates"), tx.objectStore("pages"));
    await done;
    return out;
  }

  return {
    async load(pageId) {
      return run("readwrite", async (updates, pages) => {
        const row = await request<PageRow | undefined>(pages.get(pageId));
        if (!row) return null;
        const stored = await request<Uint8Array[]>(updates.getAll(range(pageId)));
        if (stored.length > 1) {
          const merged = Y.mergeUpdates(stored);
          updates.delete(range(pageId));
          updates.put(merged, [pageId, 0]);
          pages.put({ ...row, next: 1 }, pageId);
          return { epoch: row.epoch, unsent: row.unsent, updates: [merged] };
        }
        return { epoch: row.epoch, unsent: row.unsent, updates: stored };
      });
    },
    async append(pageId, epoch, update) {
      await run("readwrite", async (updates, pages) => {
        const row = (await request<PageRow | undefined>(pages.get(pageId))) ?? { epoch, unsent: false, next: 0 };
        updates.put(update, [pageId, row.next]);
        pages.put({ ...row, epoch, next: row.next + 1 }, pageId);
      });
    },
    async setUnsent(pageId, unsent) {
      await run("readwrite", async (_, pages) => {
        const row = await request<PageRow | undefined>(pages.get(pageId));
        if (row && row.unsent !== unsent) pages.put({ ...row, unsent }, pageId);
      });
    },
    async clear(pageId) {
      await run("readwrite", (updates, pages) => {
        updates.delete(range(pageId));
        pages.delete(pageId);
      });
    },
  };
}

function request<T>(req: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}
