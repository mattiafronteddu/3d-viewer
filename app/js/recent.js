// Recently opened files, kept on the device (IndexedDB) so they reopen with one tap, also offline.
// Nothing leaves the device. Limits keep the browser storage reasonable on a phone.
const DB = '3dviewer', STORE = 'recent';
const MAX_FILES = 10;
const MAX_TOTAL = 300 * 1024 * 1024;
export const MAX_FILE = 150 * 1024 * 1024;

let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in self)) { reject(new Error('IndexedDB not available')); return; }
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'name' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let result;
    Promise.resolve(fn(store)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const all = (store) => new Promise((res, rej) => {
  const r = store.getAll();
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});

/** Newest first, without the file data: [{ name, size, date }] */
export async function listRecent() {
  try {
    const rows = await tx('readonly', all);
    return rows.sort((a, b) => b.date - a.date).map(({ name, size, date }) => ({ name, size, date }));
  } catch {
    return [];
  }
}

/** Stores (or refreshes) a file; drops the oldest ones beyond the limits. Never throws. */
export async function addRecent(file) {
  try {
    if (file.size > MAX_FILE) return false;
    const data = await file.arrayBuffer(); // copy: the File may come from a picker that expires
    await tx('readwrite', (s) => s.put({ name: file.name, size: file.size, type: file.type, date: Date.now(), data }));
    const rows = (await tx('readonly', all)).sort((a, b) => b.date - a.date);
    let total = 0;
    const drop = [];
    rows.forEach((r, i) => {
      total += r.size;
      if (i >= MAX_FILES || total > MAX_TOTAL) drop.push(r.name);
    });
    if (drop.length) await tx('readwrite', (s) => drop.forEach((n) => s.delete(n)));
    return true;
  } catch {
    return false;
  }
}

/** The stored file as a File, or null. */
export async function getRecent(name) {
  try {
    const row = await tx('readonly', (s) => new Promise((res, rej) => {
      const r = s.get(name);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    return row ? new File([row.data], row.name, { type: row.type || '' }) : null;
  } catch {
    return null;
  }
}

export async function removeRecent(name) {
  try { await tx('readwrite', (s) => s.delete(name)); } catch { /* ignore */ }
}
