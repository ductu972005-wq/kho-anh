import type { AlbumDoc, PhotoDoc } from '../types';

const DB_NAME = 'kho-anh-offline-v1';
const DB_VERSION = 1;
const STORE_VAULT = 'vault_meta';
const STORE_MEDIA = 'media_cache';
const STORE_OUTBOX = 'sync_outbox';

// Cap local preview cache to 50 MB so phone storage stays lean (~600-800 photos)
export const MAX_OFFLINE_CACHE_BYTES = 50 * 1024 * 1024;

export type OfflineOp =
  | {
      id: string;
      ownerUid: string;
      createdAt: number;
      type: 'upload_photo';
      tempPhotoId: string;
      albumId: string;
      title: string;
      caption: string;
      fileName: string;
      width: number;
      height: number;
      takenAt: number;
      originalSize: number;
      blob: Blob;
    }
  | {
      id: string;
      ownerUid: string;
      createdAt: number;
      type: 'update_photo';
      photoId: string;
      prevAlbumId: string;
      patch: {
        title?: string;
        caption?: string;
        isFavorite?: boolean;
        albumId?: string;
      };
    }
  | {
      id: string;
      ownerUid: string;
      createdAt: number;
      type: 'delete_photo';
      photoId: string;
    }
  | {
      id: string;
      ownerUid: string;
      createdAt: number;
      type: 'create_album';
      tempAlbumId: string;
      name: string;
      color: string;
    }
  | {
      id: string;
      ownerUid: string;
      createdAt: number;
      type: 'update_album';
      albumId: string;
      name: string;
      color: string;
    }
  | {
      id: string;
      ownerUid: string;
      createdAt: number;
      type: 'delete_album';
      albumId: string;
      affectedPhotoIds: string[];
    };

// Internal IndexedDB representations store ArrayBuffer + mimeType instead of raw Blob
// because iOS Safari / WebKit frequently fails or corrupts Blob objects stored in IndexedDB.
type StoredOfflineOp =
  | (Omit<Extract<OfflineOp, { type: 'upload_photo' }>, 'blob'> & {
      bytes?: ArrayBuffer;
      mimeType?: string;
      blob?: Blob;
    })
  | Exclude<OfflineOp, { type: 'upload_photo' }>;

interface VaultMetaRecord {
  ownerUid: string;
  photos: PhotoDoc[];
  albums: AlbumDoc[];
  migratedIds: string[];
  updatedAt: number;
}

interface MediaCacheRecord {
  key: string; // `${ownerUid}:${photoId}`
  ownerUid: string;
  photoId: string;
  bytes?: ArrayBuffer;
  mimeType?: string;
  blob?: Blob; // Backward compatibility with records written before ArrayBuffer migration
  size: number;
  lastAccessed: number;
  pinned?: boolean; // Pinned while unsynced in outbox so LRU never evicts it
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openOfflineDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_VAULT)) {
        db.createObjectStore(STORE_VAULT, { keyPath: 'ownerUid' });
      }
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        const mediaStore = db.createObjectStore(STORE_MEDIA, { keyPath: 'key' });
        mediaStore.createIndex('byOwner', 'ownerUid', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        const outboxStore = db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
        outboxStore.createIndex('byOwner', 'ownerUid', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open offline DB'));
    };
  });

  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB tx error'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB tx aborted'));
  });
}

function reqResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
    reader.readAsArrayBuffer(blob);
  });
}

function reconstructBlob(rec: { bytes?: ArrayBuffer; mimeType?: string; blob?: Blob }): Blob | null {
  if (rec.bytes && rec.bytes.byteLength > 0) {
    return new Blob([rec.bytes], { type: rec.mimeType || 'image/jpeg' });
  }
  if (rec.blob && rec.blob.size > 0) {
    return rec.blob;
  }
  return null;
}

/**
 * Downscales a full-HD blob into a lean ~50-80 KB offline viewing copy so hundreds
 * of photos remain viewable offline without eating up iPhone storage.
 */
async function createCompactOfflineBlob(blob: Blob): Promise<Blob> {
  if (blob.size <= 110_000) return blob;

  try {
    const bitmap =
      typeof createImageBitmap === 'function'
        ? await createImageBitmap(blob)
        : await new Promise<HTMLImageElement>((resolve, reject) => {
            const url = URL.createObjectURL(blob);
            const img = new Image();
            img.onload = () => {
              URL.revokeObjectURL(url);
              resolve(img);
            };
            img.onerror = () => {
              URL.revokeObjectURL(url);
              reject(new Error('decode failed'));
            };
            img.src = url;
          });

    try {
      const srcW = 'width' in bitmap ? bitmap.width : 1080;
      const srcH = 'height' in bitmap ? bitmap.height : 1080;
      const maxDim = 1080;
      const scale = Math.min(1, maxDim / Math.max(1, srcW, srcH));
      const w = Math.max(1, Math.round(srcW * scale));
      const h = Math.max(1, Math.round(srcH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return blob;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bitmap as CanvasImageSource, 0, 0, w, h);

      const compact = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.72)
      );
      return compact && compact.size < blob.size ? compact : blob;
    } finally {
      if ('close' in bitmap && typeof bitmap.close === 'function') {
        bitmap.close();
      }
    }
  } catch {
    return blob;
  }
}

export async function saveOfflineVaultMeta(
  ownerUid: string,
  photos: PhotoDoc[],
  albums: AlbumDoc[],
  migratedIds: Set<string>
): Promise<void> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_VAULT, 'readwrite');
    const cleanPhotos: PhotoDoc[] = photos.map((p) => ({
      ...p,
      imageData: '',
      thumbData: '',
      createdAt: null,
      updatedAt: null,
    }));
    const cleanAlbums: AlbumDoc[] = albums.map((a) => ({
      ...a,
      createdAt: null,
      updatedAt: null,
    }));
    const rec: VaultMetaRecord = {
      ownerUid,
      photos: cleanPhotos,
      albums: cleanAlbums,
      migratedIds: Array.from(migratedIds),
      updatedAt: Date.now(),
    };
    tx.objectStore(STORE_VAULT).put(rec);
    await txDone(tx);
  } catch {
    // Best-effort offline cache
  }
}

export async function loadOfflineVaultMeta(ownerUid: string): Promise<{
  photos: PhotoDoc[];
  albums: AlbumDoc[];
  migratedIds: Set<string>;
} | null> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_VAULT, 'readonly');
    const rec = await reqResult<VaultMetaRecord | undefined>(
      tx.objectStore(STORE_VAULT).get(ownerUid)
    );
    if (!rec) return null;
    return {
      photos: rec.photos || [],
      albums: rec.albums || [],
      migratedIds: new Set(rec.migratedIds || []),
    };
  } catch {
    return null;
  }
}

export async function cachePhotoMediaOffline(
  ownerUid: string,
  photoId: string,
  sourceBlob: Blob,
  options?: { pinned?: boolean; preserveFullQuality?: boolean }
): Promise<void> {
  try {
    const blobToStore = options?.preserveFullQuality
      ? sourceBlob
      : await createCompactOfflineBlob(sourceBlob);
    const bytes = await blobToArrayBuffer(blobToStore);
    if (bytes.byteLength === 0) return;

    const db = await openOfflineDb();
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    const rec: MediaCacheRecord = {
      key: `${ownerUid}:${photoId}`,
      ownerUid,
      photoId,
      bytes,
      mimeType: blobToStore.type || 'image/jpeg',
      size: bytes.byteLength,
      lastAccessed: Date.now(),
      pinned: Boolean(options?.pinned),
    };
    tx.objectStore(STORE_MEDIA).put(rec);
    await txDone(tx);

    // Enforce strict 50 MB LRU budget on non-pinned cached previews
    await enforceMediaCacheBudget(ownerUid);
  } catch {
    // Ignore storage quota errors gracefully
  }
}

async function enforceMediaCacheBudget(ownerUid: string): Promise<void> {
  try {
    const db = await openOfflineDb();
    // Tx 1 (readonly): read metadata — NEVER await inside a readwrite tx before writes (Safari WebKit auto-commits tx!)
    const readTx = db.transaction(STORE_MEDIA, 'readonly');
    const all = await reqResult<MediaCacheRecord[]>(
      readTx.objectStore(STORE_MEDIA).index('byOwner').getAll(ownerUid)
    );

    let total = all.reduce((sum, item) => sum + (item.size || 0), 0);
    if (total <= MAX_OFFLINE_CACHE_BYTES) return;

    const evictable = all
      .filter((r) => !r.pinned)
      .sort((a, b) => a.lastAccessed - b.lastAccessed);

    const keysToDelete: string[] = [];
    for (const item of evictable) {
      if (total <= MAX_OFFLINE_CACHE_BYTES * 0.85) break;
      keysToDelete.push(item.key);
      total -= item.size || 0;
    }

    if (keysToDelete.length === 0) return;

    // Tx 2 (readwrite): perform all deletes synchronously inside a fresh transaction
    const writeTx = db.transaction(STORE_MEDIA, 'readwrite');
    const store = writeTx.objectStore(STORE_MEDIA);
    for (const key of keysToDelete) {
      store.delete(key);
    }
    await txDone(writeTx);
  } catch {
    // Ignore
  }
}

export async function getCachedPhotoBlob(
  ownerUid: string,
  photoId: string
): Promise<Blob | null> {
  try {
    const db = await openOfflineDb();
    // Pure readonly transaction — 100% immune to Safari TransactionInactiveError!
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const key = `${ownerUid}:${photoId}`;
    const rec = await reqResult<MediaCacheRecord | undefined>(tx.objectStore(STORE_MEDIA).get(key));
    if (!rec) return null;
    return reconstructBlob(rec);
  } catch {
    return null;
  }
}

export async function listCachedPhotoIds(ownerUid: string): Promise<Set<string>> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const keys = await reqResult<IDBValidKey[]>(
      tx.objectStore(STORE_MEDIA).index('byOwner').getAllKeys(ownerUid)
    );
    const prefix = `${ownerUid}:`;
    const ids = new Set<string>();
    for (const k of keys) {
      const s = String(k);
      if (s.startsWith(prefix)) {
        ids.add(s.slice(prefix.length));
      }
    }
    return ids;
  } catch {
    return new Set();
  }
}

export async function deleteCachedPhotoMedia(
  ownerUid: string,
  photoId: string
): Promise<void> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    tx.objectStore(STORE_MEDIA).delete(`${ownerUid}:${photoId}`);
    await txDone(tx);
  } catch {
    // Ignore
  }
}

export async function getOfflineCacheUsageBytes(ownerUid: string): Promise<number> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const all = await reqResult<MediaCacheRecord[]>(
      tx.objectStore(STORE_MEDIA).index('byOwner').getAll(ownerUid)
    );
    return all.reduce((sum, item) => sum + (item.size || 0), 0);
  } catch {
    return 0;
  }
}

export async function clearEvictableMediaCache(ownerUid: string): Promise<number> {
  try {
    const db = await openOfflineDb();
    // Tx 1 (readonly): find evictable keys
    const readTx = db.transaction(STORE_MEDIA, 'readonly');
    const all = await reqResult<MediaCacheRecord[]>(
      readTx.objectStore(STORE_MEDIA).index('byOwner').getAll(ownerUid)
    );
    let remaining = 0;
    const keysToDelete: string[] = [];
    for (const item of all) {
      if (item.pinned) {
        remaining += item.size || 0;
      } else {
        keysToDelete.push(item.key);
      }
    }

    if (keysToDelete.length > 0) {
      // Tx 2 (readwrite): delete synchronously without interleaved awaits
      const writeTx = db.transaction(STORE_MEDIA, 'readwrite');
      const store = writeTx.objectStore(STORE_MEDIA);
      for (const key of keysToDelete) {
        store.delete(key);
      }
      await txDone(writeTx);
    }
    return remaining;
  } catch {
    return 0;
  }
}

export async function enqueueOfflineOp(op: OfflineOp): Promise<void> {
  let stored: StoredOfflineOp;
  if (op.type === 'upload_photo') {
    const bytes = await blobToArrayBuffer(op.blob);
    const { blob: _ignored, ...rest } = op;
    void _ignored;
    stored = {
      ...rest,
      bytes,
      mimeType: op.blob.type || 'image/jpeg',
    };
  } else {
    stored = op;
  }

  const db = await openOfflineDb();
  const tx = db.transaction(STORE_OUTBOX, 'readwrite');
  tx.objectStore(STORE_OUTBOX).put(stored);
  await txDone(tx);
}

export async function listOfflineOps(ownerUid: string): Promise<OfflineOp[]> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_OUTBOX, 'readonly');
    const rawOps = await reqResult<StoredOfflineOp[]>(
      tx.objectStore(STORE_OUTBOX).index('byOwner').getAll(ownerUid)
    );
    const result: OfflineOp[] = [];
    for (const raw of rawOps) {
      if (raw.type === 'upload_photo') {
        const blob = reconstructBlob(raw);
        if (!blob) continue;
        const { bytes: _b, mimeType: _m, blob: _old, ...rest } = raw;
        void _b;
        void _m;
        void _old;
        result.push({ ...rest, blob });
      } else {
        result.push(raw);
      }
    }
    return result.sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

export async function removeOfflineOp(opId: string): Promise<void> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    tx.objectStore(STORE_OUTBOX).delete(opId);
    await txDone(tx);
  } catch {
    // Ignore
  }
}

export async function clearUserOfflineData(ownerUid: string): Promise<void> {
  try {
    const db = await openOfflineDb();
    // Tx 1 (readonly): collect keys first so Safari never hits TransactionInactiveError
    const readTx = db.transaction([STORE_MEDIA, STORE_OUTBOX], 'readonly');
    const [mediaKeys, outboxKeys] = await Promise.all([
      reqResult<IDBValidKey[]>(readTx.objectStore(STORE_MEDIA).index('byOwner').getAllKeys(ownerUid)),
      reqResult<IDBValidKey[]>(readTx.objectStore(STORE_OUTBOX).index('byOwner').getAllKeys(ownerUid)),
    ]);

    // Tx 2 (readwrite): perform all deletes synchronously
    const writeTx = db.transaction([STORE_VAULT, STORE_MEDIA, STORE_OUTBOX], 'readwrite');
    writeTx.objectStore(STORE_VAULT).delete(ownerUid);
    const mediaStore = writeTx.objectStore(STORE_MEDIA);
    for (const k of mediaKeys) mediaStore.delete(k);
    const outboxStore = writeTx.objectStore(STORE_OUTBOX);
    for (const k of outboxKeys) outboxStore.delete(k);
    await txDone(writeTx);
  } catch {
    // Ignore
  }
}
