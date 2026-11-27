export const DB_NAME = 'so_cong_thuc_db';
export const DB_VERSION = 1;

export const STORES = {
  RECIPES: 'recipes',
  RECIPE_IMAGES: 'recipe_images',
  DRAFTS: 'drafts',
  CATEGORIES: 'categories',
  SHOPPING_LISTS: 'shopping_lists',
  SHOPPING_LIST_ITEMS: 'shopping_list_items',
  SETTINGS: 'settings',
  AI_METADATA: 'ai_metadata',
  BACKUP_METADATA: 'backup_metadata',
} as const;

export type StoreName = (typeof STORES)[keyof typeof STORES];

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Trình duyệt không hỗ trợ IndexedDB.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;

      if (!db.objectStoreNames.contains(STORES.RECIPES)) {
        const store = db.createObjectStore(STORES.RECIPES, { keyPath: 'id' });
        store.createIndex('mainCategory', 'mainCategory', { unique: false });
        store.createIndex('subCategoryId', 'subCategoryId', { unique: false });
        store.createIndex('status', 'status', { unique: false });
        store.createIndex('favorite', 'favorite', { unique: false });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.RECIPE_IMAGES)) {
        const store = db.createObjectStore(STORES.RECIPE_IMAGES, { keyPath: 'id' });
        store.createIndex('recipeId', 'recipeId', { unique: false });
        store.createIndex('role', 'role', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.DRAFTS)) {
        const store = db.createObjectStore(STORES.DRAFTS, { keyPath: 'id' });
        store.createIndex('recipeId', 'recipeId', { unique: false });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.CATEGORIES)) {
        const store = db.createObjectStore(STORES.CATEGORIES, { keyPath: 'id' });
        store.createIndex('mainCategory', 'mainCategory', { unique: false });
        store.createIndex('order', 'order', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.SHOPPING_LISTS)) {
        const store = db.createObjectStore(STORES.SHOPPING_LISTS, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.SHOPPING_LIST_ITEMS)) {
        const store = db.createObjectStore(STORES.SHOPPING_LIST_ITEMS, { keyPath: 'id' });
        store.createIndex('listId', 'listId', { unique: false });
        store.createIndex('recipeId', 'recipeId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
        db.createObjectStore(STORES.SETTINGS, { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains(STORES.AI_METADATA)) {
        const store = db.createObjectStore(STORES.AI_METADATA, { keyPath: 'id' });
        store.createIndex('recipeId', 'recipeId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.BACKUP_METADATA)) {
        db.createObjectStore(STORES.BACKUP_METADATA, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(normalizeIndexedDbError(request.error || new Error('Không thể mở cơ sở dữ liệu IndexedDB.')));
    };

    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('Kết nối IndexedDB bị chặn bởi tab khác. Vui lòng đóng các tab khác và thử lại.'));
    };
  });

  return dbPromise;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Strips non-cloneable or undefined properties recursively so IndexedDB
 * structured clone never fails with DataCloneError or overwrites valid fields with undefined.
 * Preserves Blob, File, Date, ArrayBuffer, and TypedArrays untouched.
 */
export function sanitizeForIndexedDb<T>(value: T): T {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'number') {
    return (Number.isFinite(value) ? value : null) as unknown as T;
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (
    (typeof Blob !== 'undefined' && value instanceof Blob) ||
    (typeof File !== 'undefined' && value instanceof File) ||
    value instanceof Date ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    const cleaned = value
      .filter((item) => item !== undefined && typeof item !== 'function' && typeof item !== 'symbol')
      .map((item) => sanitizeForIndexedDb(item));
    return cleaned as unknown as T;
  }

  if (!isPlainObject(value)) {
    return value;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') {
      continue;
    }
    out[k] = sanitizeForIndexedDb(v);
  }
  return out as T;
}

export function normalizeIndexedDbError(err: unknown): Error {
  if (err instanceof Error && err.message.startsWith('[IDB] ')) {
    return err;
  }

  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';
  const rawMessage =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message || '')
        : String(err || '');

  switch (name) {
    case 'QuotaExceededError':
      return new Error(
        'Bộ nhớ thiết bị (IndexedDB) đã đầy. Hãy xóa bớt ảnh lớn hoặc sao lưu ZIP rồi giải phóng dung lượng.'
      );
    case 'DataCloneError':
      return new Error(
        'Dữ liệu công thức chứa định dạng không thể sao chép vào IndexedDB (DataCloneError).'
      );
    case 'ConstraintError':
      return new Error(
        'Xung đột khóa hoặc dữ liệu trùng lặp khi ghi vào IndexedDB (ConstraintError).'
      );
    case 'TransactionInactiveError':
      return new Error(
        'Giao dịch IndexedDB đã hết hiệu lực trước khi kịp lưu thay đổi. Vui lòng thử lưu lại.'
      );
    case 'InvalidStateError':
      return new Error(
        'Kết nối cơ sở dữ liệu cục bộ vừa bị đóng tạm thời. Vui lòng thử lưu lại.'
      );
    case 'AbortError':
      return new Error(
        rawMessage && rawMessage !== 'AbortError'
          ? `Giao dịch IndexedDB bị hủy: ${rawMessage}`
          : 'Giao dịch IndexedDB đã bị hủy trước khi hoàn tất.'
      );
    case 'VersionError':
      return new Error(
        'Phiên bản IndexedDB trên trình duyệt không tương thích với dữ liệu hiện tại.'
      );
    default:
      if (rawMessage && rawMessage !== '[object Object]') {
        return err instanceof Error ? err : new Error(rawMessage);
      }
      return new Error('Giao dịch IndexedDB thất bại.');
  }
}

async function openTransactionWithRetry(
  storeNames: StoreName[],
  mode: IDBTransactionMode
): Promise<IDBTransaction> {
  let db = await openDatabase();
  try {
    return db.transaction(storeNames, mode);
  } catch (err) {
    const name =
      err && typeof err === 'object' && 'name' in err
        ? String((err as { name?: unknown }).name || '')
        : '';
    if (name === 'InvalidStateError') {
      dbPromise = null;
      db = await openDatabase();
      return db.transaction(storeNames, mode);
    }
    throw normalizeIndexedDbError(err);
  }
}

export async function runReadTransaction<T>(
  storeNames: StoreName | StoreName[],
  fn: (tx: IDBTransaction) => Promise<T> | T
): Promise<T> {
  const names = Array.isArray(storeNames) ? storeNames : [storeNames];
  const tx = await openTransactionWithRetry(names, 'readonly');

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    tx.onerror = () => {
      if (!settled) {
        settled = true;
        reject(normalizeIndexedDbError(tx.error || new Error('Lỗi đọc dữ liệu IndexedDB.')));
      }
    };

    tx.onabort = () => {
      if (!settled) {
        settled = true;
        reject(normalizeIndexedDbError(tx.error || new Error('Giao dịch đọc IndexedDB đã bị hủy.')));
      }
    };

    Promise.resolve(fn(tx))
      .then((res) => {
        if (!settled) {
          settled = true;
          resolve(res);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          reject(normalizeIndexedDbError(err));
        }
      });
  });
}

/**
 * Executes a readwrite transaction and resolves ONLY after tx.oncomplete fires.
 * Guarantees data durability before returning success to UI.
 */
export async function runWriteTransaction<T>(
  storeNames: StoreName | StoreName[],
  fn: (tx: IDBTransaction) => T | Promise<T>
): Promise<T> {
  const names = Array.isArray(storeNames) ? storeNames : [storeNames];
  const tx = await openTransactionWithRetry(names, 'readwrite');

  return new Promise<T>((resolve, reject) => {
    let resultValue: T;
    let fnCompleted = false;
    let txCompleted = false;
    let settled = false;

    const tryResolve = () => {
      if (!settled && fnCompleted && txCompleted) {
        settled = true;
        resolve(resultValue);
      }
    };

    tx.oncomplete = () => {
      txCompleted = true;
      tryResolve();
    };

    tx.onerror = () => {
      if (!settled) {
        settled = true;
        reject(normalizeIndexedDbError(tx.error || new Error('Giao dịch IndexedDB thất bại.')));
      }
    };

    tx.onabort = () => {
      if (!settled) {
        settled = true;
        reject(normalizeIndexedDbError(tx.error || new Error('Giao dịch IndexedDB đã bị hủy.')));
      }
    };

    Promise.resolve(fn(tx))
      .then((res) => {
        resultValue = res;
        fnCompleted = true;
        tryResolve();
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          try {
            tx.abort();
          } catch {
            // ignore if already finished
          }
          reject(normalizeIndexedDbError(err));
        }
      });
  });
}

export function reqToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(normalizeIndexedDbError(request.error || new Error('Lỗi truy vấn IndexedDB.')));
  });
}
