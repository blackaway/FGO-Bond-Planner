// Local IndexedDB persistence for standalone Web/PWA/Android mode.

import type { StoredSnapshot } from './bond_core'

export interface StoredUser {
  id: number
  name: string
  snapshot_id: number | null
  is_demo?: boolean
}

export interface StoredPlan {
  id: number
  name: string
  snapshot_id: number
  scenario: Record<string, unknown>
  result: Record<string, unknown>
}

interface StoreBlob {
  nextUserId: number
  nextSnapshotId: number
  nextPlanId: number
  selectedUserId: number | null
  users: StoredUser[]
  snapshots: Record<string, StoredSnapshot>
  plans: StoredPlan[]
}

const DB_NAME = 'fgo-bond-planner-db'
const STORE_NAME = 'kv'
const BLOB_KEY = 'state-v1'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('无法打开本地 IndexedDB 数据库'))
  })
}

export async function loadStore(): Promise<StoreBlob | null> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const req = tx.objectStore(STORE_NAME).get(BLOB_KEY)
    req.onsuccess = () => resolve((req.result as StoreBlob) ?? null)
    req.onerror = () => reject(req.error)
  })
}

export async function saveStore(blob: StoreBlob): Promise<void> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put(blob, BLOB_KEY)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

export function emptyStore(): StoreBlob {
  return {
    nextUserId: 1,
    nextSnapshotId: 1,
    nextPlanId: 1,
    selectedUserId: null,
    users: [],
    snapshots: {},
    plans: [],
  }
}

export type { StoreBlob }
