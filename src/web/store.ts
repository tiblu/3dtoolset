/** Things kept on this device: preferences (localStorage) and Recent (IndexedDB, with file copies). */

export function pref<T>(key: string, def: T): T {
  try { const v = localStorage.getItem(`3dt.${key}`); return v === null ? def : (JSON.parse(v) as T); } catch { return def; }
}
export function setPref(key: string, v: unknown) {
  try { localStorage.setItem(`3dt.${key}`, JSON.stringify(v)); } catch { /* private mode */ }
}

const GROUND = 'cad.ground', MAX_GROUND = 200;
type Grounds = [file: string, turn: number[]][];
/** Name and size: a copy opened from Recent keeps both, but not its date. */
const fileKey = (f: File) => `${f.size} ${f.name}`;
const grounds = (): Grounds => { const l = pref<Grounds>(GROUND, []); return Array.isArray(l) ? l : []; };

/** How the CAD Viewer had this file turned, as a 3×3 rotation, however it is opened again. */
export function groundOf(f: File): number[] | null {
  const t = grounds().find(([k]) => k === fileKey(f))?.[1];
  return Array.isArray(t) && t.length === 9 && t.every(Number.isFinite) ? t : null;
}
/** Null: the way it is in the file. The files turned longest ago are forgotten first. */
export function rememberGround(f: File, turn: readonly number[] | null) {
  const rest = grounds().filter(([k]) => k !== fileKey(f));
  setPref(GROUND, turn ? [[fileKey(f), [...turn]], ...rest].slice(0, MAX_GROUND) : rest);
}

export interface RecentItem {
  id: string;
  tool: string;
  title: string;
  /** hash route to reopen it */
  href: string;
  when: number;
  /** G-code: id of the stored file copy */
  fileId?: string;
  bytes?: number;
}

const DB = '3dtoolset', FILES = 'files', RECENT = 'recent';
export const FILE_CAP = 50 * 1024 * 1024;
const MAX_RECENT = 12;

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore(FILES);
      r.result.createObjectStore(RECENT, { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return open().then((db) => new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => { res(req ? req.result : undefined); db.close(); };
    t.onerror = () => { rej(t.error); db.close(); };
  }));
}

const listeners = new Set<() => void>();
export function onRecentChange(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); }
const changed = () => listeners.forEach((f) => f());

export async function listRecent(): Promise<RecentItem[]> {
  try {
    const all = (await tx<RecentItem[]>(RECENT, 'readonly', (s) => s.getAll())) ?? [];
    return all.sort((a, b) => b.when - a.when);
  } catch { return []; }
}

export async function addRecent(item: Omit<RecentItem, 'when'>, file?: Blob) {
  try {
    const all = await listRecent();
    // one entry per thing: same href (generators) or same file name (viewers)
    for (const old of all.filter((r) => r.id === item.id || (r.tool === item.tool && r.title === item.title))) {
      await tx(RECENT, 'readwrite', (s) => s.delete(old.id));
      if (old.fileId) await tx(FILES, 'readwrite', (s) => s.delete(old.fileId!));
    }
    const rec: RecentItem = { ...item, when: Date.now() };
    if (file && file.size <= FILE_CAP) {
      rec.fileId = `f-${rec.id}`;
      rec.bytes = file.size;
      await tx(FILES, 'readwrite', (s) => s.put(file, rec.fileId));
    }
    await tx(RECENT, 'readwrite', (s) => s.put(rec));
    const rest = (await listRecent()).slice(MAX_RECENT);
    for (const r of rest) {
      await tx(RECENT, 'readwrite', (s) => s.delete(r.id));
      if (r.fileId) await tx(FILES, 'readwrite', (s) => s.delete(r.fileId!));
    }
    changed();
  } catch { /* storage full or blocked: Recent is a convenience */ }
}

/** Changes an entry without touching its stored file (e.g. the units chosen for it). */
export async function updateRecent(id: string, patch: Partial<Pick<RecentItem, 'href' | 'title'>>) {
  try {
    const all = await listRecent();
    const r = all.find((x) => x.id === id);
    if (!r) return;
    await tx(RECENT, 'readwrite', (s) => s.put({ ...r, ...patch }));
    changed();
  } catch { /* Recent is a convenience */ }
}

export async function recentFile(fileId: string): Promise<Blob | undefined> {
  try { return await tx<Blob>(FILES, 'readonly', (s) => s.get(fileId)); } catch { return undefined; }
}

export async function clearHistory() {
  try { localStorage.removeItem(`3dt.${GROUND}`); } catch { /* private mode */ }
  try {
    await tx(RECENT, 'readwrite', (s) => s.clear());
    await tx(FILES, 'readwrite', (s) => s.clear());
  } catch { /* ignore */ }
  changed();
}

export async function storageUsed(): Promise<number | null> {
  try { return (await navigator.storage?.estimate())?.usage ?? null; } catch { return null; }
}
