export type PhotoRecord = { full: Blob; th?: Blob };

/** The storage itself failed (not "the photo is not there"). */
export class PhotoDbError extends Error {}

type Res<T> = { ok: true; value: T } | { ok: false };

/**
 * Photos live in IndexedDB (one database per link), never in localStorage.
 * iOS drops the connection when the page is in the background, so a failed
 * transaction drops the cached connection, reopens and tries once more. When
 * IndexedDB is not available the photos are kept in memory and `degraded` says
 * so, so the screen can warn that closing the page loses them.
 */
export class PhotoDb {
  protected mem = new Map<string, PhotoRecord>();
  private opening: Promise<IDBDatabase | null> | null = null;
  /** True once a write to IndexedDB failed and the memory copy is all there is. */
  degraded = false;

  constructor(private name: string) {}

  private open(): Promise<IDBDatabase | null> {
    this.opening ??= new Promise((res) => {
      const fail = () => {
        this.opening = null; // try again on the next call
        res(null);
      };
      try {
        const r = indexedDB.open(this.name, 1);
        r.onupgradeneeded = () => {
          try {
            r.result.createObjectStore("ph");
          } catch {}
        };
        r.onsuccess = () => {
          const db = r.result;
          const drop = () => {
            if (this.opening) this.opening = null;
            try {
              db.close();
            } catch {}
          };
          db.onclose = drop;
          db.onversionchange = drop;
          res(db);
        };
        r.onerror = r.onblocked = fail;
      } catch {
        fail();
      }
    });
    return this.opening;
  }

  private async once<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | null): Promise<Res<T | undefined>> {
    const db = await this.open();
    if (!db) return { ok: false };
    return new Promise((res) => {
      try {
        const t = db.transaction("ph", mode);
        const q = fn(t.objectStore("ph"));
        t.oncomplete = () => res({ ok: true, value: q ? q.result : undefined });
        t.onerror = t.onabort = () => res({ ok: false });
      } catch {
        res({ ok: false });
      }
    });
  }

  private async run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | null): Promise<Res<T | undefined>> {
    const first = await this.once(mode, fn);
    if (first.ok) return first;
    this.opening = null; // a lost connection: open a fresh one and try once more
    return this.once(mode, fn);
  }

  async usable(): Promise<boolean> {
    return !!(await this.open()) && !this.degraded;
  }

  async put(id: string, v: PhotoRecord): Promise<void> {
    this.mem.set(id, v);
    const r = await this.run("readwrite", (s) => s.put(v, id));
    if (!r.ok) this.degraded = true;
    else this.mem.delete(id);
  }

  /** The photo, or null when it is not there. Throws `PhotoDbError` when the storage failed: that is not "gone". */
  async get(id: string): Promise<PhotoRecord | null> {
    const m = this.mem.get(id);
    if (m) return m;
    const r = await this.run("readonly", (s) => s.get(id));
    if (!r.ok) throw new PhotoDbError("read failed");
    return (r.value as PhotoRecord | undefined) ?? null;
  }

  async del(id: string): Promise<void> {
    this.mem.delete(id);
    await this.run("readwrite", (s) => s.delete(id));
  }

  /** Every id held. Throws `PhotoDbError` when the storage failed. */
  async keys(): Promise<string[]> {
    const r = await this.run("readonly", (s) => s.getAllKeys());
    if (!r.ok) throw new PhotoDbError("read failed");
    return [...new Set([...((r.value as IDBValidKey[] | undefined) ?? []).map(String), ...this.mem.keys()])];
  }
}

/** Photos held only while the page is open: the dashboard's form uploads them when it saves, and keeps nothing on the computer. */
export class MemoryPhotoDb extends PhotoDb {
  constructor() {
    super("");
  }
  override async usable(): Promise<boolean> {
    return true;
  }
  override async put(id: string, v: PhotoRecord): Promise<void> {
    this.mem.set(id, v);
  }
  override async get(id: string): Promise<PhotoRecord | null> {
    return this.mem.get(id) ?? null;
  }
  override async del(id: string): Promise<void> {
    this.mem.delete(id);
  }
  override async keys(): Promise<string[]> {
    return [...this.mem.keys()];
  }
}
