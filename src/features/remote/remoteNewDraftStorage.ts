import type { RemoteNewDraft } from './RemoteNewSession';

const databaseName = 'droidex-remote-new-drafts';
const pending = new Map<string, Promise<void>>();
let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (!database) {
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('drafts');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Could not open draft storage.'));
      request.onblocked = () => reject(new Error('Draft storage is blocked.'));
    });
    database.catch(() => { database = undefined; });
  }
  return database;
}

async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('drafts', mode);
    const request = action(tx.objectStore('drafts'));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error ?? new Error('Could not save the draft.'));
    tx.onerror = () => reject(tx.error ?? new Error('Could not save the draft.'));
  });
}

export async function loadRemoteNewDraft(key: string): Promise<RemoteNewDraft | undefined> {
  await pending.get(key)?.catch(() => {});
  const value: unknown = await transaction('readonly', (store) => store.get(key));
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || !('text' in value) || typeof value.text !== 'string' ||
      !('requestId' in value) || typeof value.requestId !== 'string' || !value.requestId ||
      !('base' in value) || typeof value.base !== 'string' || !('branch' in value) || typeof value.branch !== 'string' ||
      !('worktree' in value) || !['new', 'existing', 'checkout'].includes(String(value.worktree)) ||
      !('files' in value) || !Array.isArray(value.files) || !value.files.every((file) => file instanceof File)) {
    throw new Error('Stored remote draft is invalid.');
  }
  return value as RemoteNewDraft;
}

function enqueue(key: string, action: () => Promise<unknown>): Promise<void> {
  const next = (pending.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => { await action(); });
  pending.set(key, next);
  void next.finally(() => { if (pending.get(key) === next) pending.delete(key); }).catch(() => {});
  return next;
}

export function saveRemoteNewDraft(key: string, draft: RemoteNewDraft): Promise<void> {
  return enqueue(key, () => transaction('readwrite', (store) => store.put(draft, key)));
}

export function deleteRemoteNewDraft(key: string): Promise<void> {
  return enqueue(key, () => transaction('readwrite', (store) => store.delete(key)));
}
