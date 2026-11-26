// IndexedDB 封装：元数据 + 图片/栅格 Blob 分库存放
import type { Batch, Hide, Pattern, NestJob, NestResult, GradeGridMeta } from './types';

const DB_NAME = 'leather-nest-db';
const DB_VERSION = 2;

const STORES = {
  batches: 'batches',
  hides: 'hides',
  patterns: 'patterns',
  jobs: 'jobs',
  results: 'results',
  blobs: 'blobs', // key -> Blob（扫描图、等级栅格）
  kv: 'kv',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.batches)) db.createObjectStore(STORES.batches, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.hides)) db.createObjectStore(STORES.hides, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.patterns)) db.createObjectStore(STORES.patterns, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.jobs)) db.createObjectStore(STORES.jobs, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.results)) db.createObjectStore(STORES.results, { keyPath: 'jobId' });
      if (!db.objectStoreNames.contains(STORES.blobs)) db.createObjectStore(STORES.blobs);
      if (!db.objectStoreNames.contains(STORES.kv)) db.createObjectStore(STORES.kv);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function idbPut<T>(store: string, value: T, key?: IDBValidKey): Promise<void> {
  await openDb().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const t = db.transaction(store, 'readwrite');
        const s = t.objectStore(store);
        const req = key !== undefined ? s.put(value as unknown as object, key) : s.put(value as unknown as object);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      }),
  );
}

export async function idbGet<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
  return tx(store, 'readonly', (s) => s.get(key) as IDBRequest<T>);
}

export async function idbGetAll<T>(store: string): Promise<T[]> {
  return tx(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

export async function idbDelete(store: string, key: IDBValidKey): Promise<void> {
  await tx(store, 'readwrite', (s) => s.delete(key));
}

export async function idbClear(store: string): Promise<void> {
  await tx(store, 'readwrite', (s) => s.clear());
}

// ---------- 业务级快捷方法 ----------
export const db = {
  // 批次
  putBatch: (b: Batch) => idbPut(STORES.batches, b),
  listBatches: () => idbGetAll<Batch>(STORES.batches),
  getBatch: (id: string) => idbGet<Batch>(STORES.batches, id),
  deleteBatch: (id: string) => idbDelete(STORES.batches, id),

  // 皮料
  putHide: (h: Hide) => idbPut(STORES.hides, h),
  listHides: () => idbGetAll<Hide>(STORES.hides),
  getHide: (id: string) => idbGet<Hide>(STORES.hides, id),
  deleteHide: async (id: string) => {
    const h = await idbGet<Hide>(STORES.hides, id);
    if (h) {
      await idbDelete(STORES.blobs, h.imageName);
      if (h.gradeGrid) await idbDelete(STORES.blobs, h.gradeGrid.blobName);
    }
    await idbDelete(STORES.hides, id);
  },

  // 图片 / 栅格 Blob（out-of-line，显式用 name 作 key，值直接存 Blob）
  putBlob: (name: string, blob: Blob) => idbPut(STORES.blobs, blob, name),
  getBlob: (name: string) => idbGet<Blob>(STORES.blobs, name),
  putGrid: async (meta: GradeGridMeta, grid: Uint8Array) => {
    const buf = grid.buffer.slice(grid.byteOffset, grid.byteOffset + grid.byteLength) as ArrayBuffer;
    await idbPut(STORES.blobs, new Blob([buf], { type: 'application/octet-stream' }), meta.blobName);
  },
  getGrid: async (name: string): Promise<Uint8Array | undefined> => {
    const blob = await idbGet<Blob>(STORES.blobs, name);
    if (!blob) return undefined;
    return new Uint8Array(await blob.arrayBuffer());
  },

  // 款式
  putPattern: (p: Pattern) => idbPut(STORES.patterns, p),
  listPatterns: () => idbGetAll<Pattern>(STORES.patterns),
  getPattern: (id: string) => idbGet<Pattern>(STORES.patterns, id),
  deletePattern: (id: string) => idbDelete(STORES.patterns, id),

  // 排料任务与结果
  putJob: (j: NestJob) => idbPut(STORES.jobs, j),
  listJobs: () => idbGetAll<NestJob>(STORES.jobs),
  getJob: (id: string) => idbGet<NestJob>(STORES.jobs, id),
  putResult: (r: NestResult) => idbPut(STORES.results, r),
  /** 同一 job 多版本：results 里按 jobId 存最新版，历史版本存 jobId#vN */
  putResultVersion: async (r: NestResult, version: number) => {
    const key = version <= 1 ? r.jobId : `${r.jobId}#v${version}`;
    await idbPut(STORES.results, { ...r, jobId: key, version });
  },
  getResult: (jobId: string) => idbGet<NestResult>(STORES.results, jobId),
  listResults: () => idbGetAll<NestResult>(STORES.results),
  deleteJob: async (id: string) => {
    const all = await idbGetAll<NestResult>(STORES.results);
    await Promise.all(all.filter((r) => r.jobId === id || r.jobId.startsWith(`${id}#`)).map((r) => idbDelete(STORES.results, r.jobId)));
    await idbDelete(STORES.jobs, id);
  },

  // 杂项键值
  kvSet: (key: string, value: unknown) => idbPut(STORES.kv, { key, value }, key),
  kvGet: async <T>(key: string): Promise<T | undefined> => (await idbGet<{ key: string; value: T }>(STORES.kv, key))?.value,
};

export function blobToImageBitmap(blob: Blob): Promise<ImageBitmap> {
  return createImageBitmap(blob);
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/png'): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('canvasToBlob 失败'))), type);
  });
}
