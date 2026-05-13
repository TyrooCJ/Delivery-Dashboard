/**
 * db.js — IndexedDB wrapper for CJ CPS Dashboard
 * Stores: advertiser targets, fee targets, actuals (publisher-wise uploads)
 */

const DB_NAME    = 'cjcps_db';
const DB_VERSION = 2;

let _db = null;

async function openDB() {
  if (_db) return _db;
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('advertisers')) {
        db.createObjectStore('advertisers', { keyPath: 'cid' });
      }
      if (!db.objectStoreNames.contains('feeTargets')) {
        db.createObjectStore('feeTargets', { keyPath: 'advertiser' });
      }
      if (!db.objectStoreNames.contains('actuals')) {
        const s = db.createObjectStore('actuals', { keyPath: 'id', autoIncrement: true });
        s.createIndex('by_month', 'month');
        s.createIndex('by_advertiser', 'advertiserName');
        s.createIndex('by_publisher', 'publisherName');
        s.createIndex('by_key', 'uniqueKey', { unique: true });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess  = e => { _db = e.target.result; resolve(_db); };
    req.onerror    = e => reject(e.target.error);
  });
}

async function getAll(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx  = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = e => resolve(e.target.result);
    req.onerror   = e => reject(e.target.error);
  });
}

async function putMany(storeName, items) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const st = tx.objectStore(storeName);
    items.forEach(item => st.put(item));
    tx.oncomplete = resolve;
    tx.onerror    = e => reject(e.target.error);
  });
}

async function getMeta(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction('meta', 'readonly').objectStore('meta').get(key);
    req.onsuccess = e => resolve(e.target.result?.value);
    req.onerror   = e => reject(e.target.error);
  });
}

async function setMeta(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key, value });
    tx.oncomplete = resolve;
    tx.onerror    = e => reject(e.target.error);
  });
}

/**
 * Upsert actuals: deduplicate by uniqueKey = advertiser+publisher+month+type
 */
async function upsertActuals(rows) {
  const db   = await openDB();
  const st   = db.transaction('actuals', 'readwrite').objectStore('actuals');
  const idx  = st.index('by_key');
  let inserted = 0, updated = 0;

  for (const row of rows) {
    await new Promise((res, rej) => {
      const r = idx.get(row.uniqueKey);
      r.onsuccess = e => {
        const existing = e.target.result;
        if (existing) {
          st.put({ ...existing, ...row, id: existing.id });
          updated++;
        } else {
          st.add(row);
          inserted++;
        }
        res();
      };
      r.onerror = rej;
    });
  }
  return { inserted, updated };
}

async function clearActuals() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('actuals', 'readwrite');
    tx.objectStore('actuals').clear();
    tx.oncomplete = resolve;
    tx.onerror    = e => reject(e.target.error);
  });
}

// ── Bootstrap static data from JSON files ──
async function bootstrapStaticData() {
  const db        = await openDB();
  const existing  = await getAll('advertisers');
  if (existing.length > 0) return; // already seeded

  try {
    const [advRes, feeRes] = await Promise.all([
      fetch('./data/advertisers.json'),
      fetch('./data/fee_targets.json'),
    ]);
    const advertisers = await advRes.json();
    const feeTargets  = await feeRes.json();

    await putMany('advertisers', advertisers);
    await putMany('feeTargets', feeTargets);
    console.log(`Seeded ${advertisers.length} advertisers, ${feeTargets.length} fee targets`);
  } catch (err) {
    console.warn('Could not load static data:', err);
  }
}

window.DB = { openDB, getAll, putMany, getMeta, setMeta, upsertActuals, clearActuals, bootstrapStaticData };
