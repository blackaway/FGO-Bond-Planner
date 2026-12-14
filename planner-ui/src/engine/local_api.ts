// Local in-browser API router mirroring bond_planner.py endpoints for PWA/Android offline mode.

import {
  createDemoSnapshot,
  decorateSnapshot,
  editBondInSnapshot,
  hasDistinctForms,
  formTraits,
  matchingBondEquips,
  loadRegion,
  normalizeExport,
  supportCeAllowed,
  type StoredSnapshot,
} from './bond_core'
import { simulateScenario } from './settle'
import { recommendLocal } from './solver'
import { emptyStore, loadStore, saveStore, type StoreBlob } from './storage'

let storePromise: Promise<StoreBlob> | undefined

async function initializeStore(): Promise<StoreBlob> {
  const store = (await loadStore()) || emptyStore()
  const demos = store.users.filter(user => user.is_demo)
  if (demos.length > 1) {
    const activeDemo = demos.find(user => user.id === store.selectedUserId)
    const hasSnapshot = (user: typeof demos[number]) =>
      user.snapshot_id != null && !!store.snapshots[String(user.snapshot_id)]
    const retained = (activeDemo && hasSnapshot(activeDemo) ? activeDemo : demos.find(hasSnapshot)) ?? demos[0]
    store.users = [retained, ...store.users.filter(user => !user.is_demo)]
    if (activeDemo) store.selectedUserId = retained.id
    // Saved plans can still reference the other demo snapshots.
    await saveStore(store)
  } else if (!demos.length) {
    const demo = await createDemoSnapshot('CN')
    const snapId = store.nextSnapshotId++
    store.snapshots[String(snapId)] = { ...demo, id: snapId }
    const userId = store.nextUserId++
    store.users.unshift({ id: userId, name: '全从者测试账号', snapshot_id: snapId, is_demo: true })
    if (store.selectedUserId == null) store.selectedUserId = userId
    await saveStore(store)
  }
  return store
}

function getStore(): Promise<StoreBlob> {
  storePromise ??= initializeStore().catch(error => {
    storePromise = undefined
    throw error
  })
  return storePromise
}

async function buildUserState(store: StoreBlob) {
  const user = store.users.find(u => u.id === store.selectedUserId)
  const snap = user?.snapshot_id != null ? store.snapshots[String(user.snapshot_id)] : null
  let decorated = null
  if (snap) {
    const idx = await loadRegion(snap.region)
    decorated = decorateSnapshot(snap, idx)
  }
  return {
    users: store.users,
    selected_user_id: store.selectedUserId,
    snapshot: decorated,
  }
}

export async function localApi<T>(path: string, payload?: unknown): Promise<T> {
  const url = new URL(path, 'http://local.app')
  const pathname = url.pathname
  const store = await getStore()

  // GET /api/users or POST /api/users
  if (pathname === '/api/users') {
    if (payload === undefined) {
      return (await buildUserState(store)) as T
    }
    const name = String((payload as { name?: string })?.name || '').trim()
    if (!name) throw new Error('请输入用户名称。')
    if (store.users.some(u => u.name === name)) throw new Error('用户名称已存在。')
    const id = store.nextUserId++
    store.users.push({ id, name, snapshot_id: null })
    store.selectedUserId = id
    await saveStore(store)
    return (await buildUserState(store)) as T
  }

  // POST /api/users/:id/select
  let match = pathname.match(/^\/api\/users\/(\d+)\/select$/)
  if (match) {
    const uid = Number(match[1])
    if (!store.users.some(u => u.id === uid)) throw new Error('用户不存在。')
    store.selectedUserId = uid
    await saveStore(store)
    return (await buildUserState(store)) as T
  }

  // POST /api/users/:id/delete
  match = pathname.match(/^\/api\/users\/(\d+)\/delete$/)
  if (match) {
    const uid = Number(match[1])
    const user = store.users.find(u => u.id === uid)
    if (!user) throw new Error('用户不存在。')
    if (user.is_demo) throw new Error('预设账号不可删除。')
    store.users = store.users.filter(u => u.id !== uid)
    if (store.selectedUserId === uid) {
      store.selectedUserId = store.users[0]?.id ?? null
    }
    await saveStore(store)
    return (await buildUserState(store)) as T
  }

  // POST /api/users/:id/demo-region
  match = pathname.match(/^\/api\/users\/(\d+)\/demo-region$/)
  if (match) {
    const uid = Number(match[1])
    const user = store.users.find(u => u.id === uid && u.is_demo)
    if (!user) throw new Error('仅预设账号可切换区服。')
    const region = (payload as { region?: 'CN' | 'JP' })?.region
    if (region !== 'CN' && region !== 'JP') throw new Error('区服无效。')
    const demo = await createDemoSnapshot(region)
    const snapId = store.nextSnapshotId++
    store.snapshots[String(snapId)] = { ...demo, id: snapId }
    user.snapshot_id = snapId
    await saveStore(store)
    return (await buildUserState(store)) as T
  }

  // POST /api/users/:id/bond
  match = pathname.match(/^\/api\/users\/(\d+)\/bond$/)
  if (match) {
    const uid = Number(match[1])
    const user = store.users.find(u => u.id === uid)
    if (!user || user.snapshot_id == null) throw new Error('当前用户尚无导入资料。')
    const snap = store.snapshots[String(user.snapshot_id)]
    if (!snap) throw new Error('快照不存在。')
    const idx = await loadRegion(snap.region)
    const edit = payload as { id: number; level: number; remaining: number | null; cap: number }
    const updated = editBondInSnapshot(snap, idx, edit)
    const snapId = store.nextSnapshotId++
    store.snapshots[String(snapId)] = { ...updated, id: snapId }
    user.snapshot_id = snapId
    await saveStore(store)
    return decorateSnapshot(store.snapshots[String(snapId)], idx) as T
  }

  // POST /api/imports?user_id=...
  if (pathname === '/api/imports') {
    const uid = Number(url.searchParams.get('user_id'))
    const user = store.users.find(u => u.id === uid)
    if (!user) throw new Error('目标用户不存在。')
    const normalized = await normalizeExport(payload as Record<string, unknown>)
    const snapId = store.nextSnapshotId++
    const snap: StoredSnapshot = { ...normalized, id: snapId }
    store.snapshots[String(snapId)] = snap
    user.snapshot_id = snapId
    await saveStore(store)
    const idx = await loadRegion(snap.region)
    return decorateSnapshot(snap, idx) as T
  }

  // GET /api/equips?region=...
  if (pathname === '/api/equips') {
    const region = (url.searchParams.get('region') === 'JP' ? 'JP' : 'CN') as 'CN' | 'JP'
    const idx = await loadRegion(region)
    return idx.bundle.equips.map(ce => ({
      id: ce.id,
      name: ce.name,
      face: ce.face,
      support_allowed: supportCeAllowed(ce.id, idx),
    })) as T
  }

  // GET /api/servants?region=...
  if (pathname === '/api/servants') {
    const region = (url.searchParams.get('region') === 'JP' ? 'JP' : 'CN') as 'CN' | 'JP'
    const idx = await loadRegion(region)
    const emptyCleared = new Set<number>()
    return idx.bundle.servants.map(svt => {
      const forms: Record<string, string> = { '0': '灵基 0', '1': '灵基 1', '2': '灵基 2', '3': '灵基 3', '4': '灵基 4' }
      for (const [k, c] of Object.entries(svt.costumes || {})) forms[k] = c.name
      return {
        id: svt.id,
        name: svt.name,
        forms,
        face: svt.face,
        class_id: svt.classId,
        rarity: svt.rarity,
        collection_no: svt.collectionNo,
        distinct_forms: hasDistinctForms(svt, forms, emptyCleared),
        form_bond_equips: Object.fromEntries(Object.keys(forms).map(key =>
          [key, matchingBondEquips(formTraits(svt, Number(key), emptyCleared), idx)])),
      }
    }) as T
  }

  // POST /api/calculate
  if (pathname === '/api/calculate') {
    const body = payload as Parameters<typeof simulateScenario>[0] & { snapshot_id: number }
    const snap = store.snapshots[String(body.snapshot_id)]
    if (!snap) throw new Error('账号快照不存在。')
    const idx = await loadRegion(snap.region)
    return simulateScenario(body, snap, idx) as T
  }

  // POST /api/recommendations
  if (pathname === '/api/recommendations') {
    const body = payload as Parameters<typeof recommendLocal>[0] & { snapshot_id: number }
    const snap = store.snapshots[String(body.snapshot_id)]
    if (!snap) throw new Error('账号快照不存在。')
    const idx = await loadRegion(snap.region)
    return recommendLocal(body, snap, idx) as T
  }

  // GET/POST /api/plans
  if (pathname === '/api/plans') {
    if (payload === undefined) {
      return store.plans.map(p => ({ id: p.id, name: p.name })) as T
    }
    const body = payload as Parameters<typeof simulateScenario>[0] & { snapshot_id: number; name?: string }
    const name = String(body.name || '').trim()
    if (!name) throw new Error('请输入计划名称。')
    const snap = store.snapshots[String(body.snapshot_id)]
    if (!snap) throw new Error('账号快照不存在。')
    const idx = await loadRegion(snap.region)
    const result = simulateScenario(body, snap, idx)
    const id = store.nextPlanId++
    store.plans.unshift({ id, name, snapshot_id: snap.id, scenario: body as unknown as Record<string, unknown>, result: result as unknown as Record<string, unknown> })
    await saveStore(store)
    return { id, name } as T
  }

  // GET /api/plans/:id
  match = pathname.match(/^\/api\/plans\/(\d+)$/)
  if (match) {
    const pid = Number(match[1])
    const plan = store.plans.find(p => p.id === pid)
    if (!plan) throw new Error('计划不存在。')
    const snap = store.snapshots[String(plan.snapshot_id)]
    if (!snap) throw new Error('计划关联的账号快照不存在。')
    const idx = await loadRegion(snap.region)
    return {
      snapshot: decorateSnapshot(snap, idx),
      scenario: plan.scenario,
      result: plan.result,
    } as T
  }

  // /api/game-data (offline bundled status)
  if (pathname === '/api/game-data' || pathname === '/api/game-data/update' || pathname === '/api/game-data/cache-images') {
    return {
      running: false,
      checked_at: null,
      updated_at: null,
      error: null,
      images: null,
      images_running: false,
      images_error: null,
      stage: 'idle',
      detail: '独立离线版内置随附图鉴资料',
    } as T
  }

  throw new Error(`未知接口：${pathname}`)
}
