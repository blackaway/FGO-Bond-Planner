// Core FGO bond data types, trait matching, export parser, and snapshot enrichment.

export interface StaticEffect {
  limit_broken: boolean
  support: boolean
  scope: 'wearer' | 'party'
  percent: number
  flat_points: number
  wearer_traits: number[]
  wearer_trait: number | null
  groups: number[][]
  partial: number[]
}

export interface StaticEquip {
  id: number
  name: string
  cost: number
  face: string | null
  effects: StaticEffect[]
}

export interface StaticServant {
  id: number
  name: string
  bondGrowth: number[]
  traits: number[]
  traitAdd: { eventId?: number; limitCount: number; condType: string; condId?: number; trait: (number | { id: number })[] }[]
  ascensionAdd: { individuality?: { ascension?: Record<string, (number | { id: number })[]>; costume?: Record<string, (number | { id: number })[]> } }
  costumes: Record<string, { id: number; name: string }>
  cost: number
  formCosts: Record<string, number>
  classId: number | null
  rarity: number | null
  collectionNo: number | null
  face: string | null
}

export interface RegionBundle {
  region: 'CN' | 'JP'
  servants: StaticServant[]
  equips: StaticEquip[]
  traitLabels: Record<string, string>
}

export interface RegionIndex {
  bundle: RegionBundle
  servants: Map<number, StaticServant>
  equips: Map<number, StaticEquip>
  // key: `${ceId}:${mlb?1:0}:${support?1:0}`
  effects: Map<string, (StaticEffect & { ce_id: number; name: string })[]>
}

const HEROIC_PINNACLE_MASH = 9311450
const CE_FAMILIES = new Map<number, number>()
for (let id = 9400970; id < 9401070; id += 10) CE_FAMILIES.set(id, 9400970)
for (let id = 9308100; id < 9308170; id += 10) CE_FAMILIES.set(id, 9308100)
for (let id = 9311310; id < 9311520; id += 10) CE_FAMILIES.set(id, HEROIC_PINNACLE_MASH)

const BEAST_CLASSES = new Set([33, 38, 40, 43])

export function canonicalCe(ceId: number): number {
  return CE_FAMILIES.get(ceId) ?? ceId
}

export function classGroup(classId: number | null | undefined): number | null {
  if (classId == null) return null
  return BEAST_CLASSES.has(classId) ? 33 : classId
}

export function effectKey(ceId: number, mlb: boolean, support: boolean): string {
  return `${ceId}:${mlb ? 1 : 0}:${support ? 1 : 0}`
}

const bundleCache = new Map<'CN' | 'JP', Promise<RegionIndex>>()

export function loadRegion(region: 'CN' | 'JP'): Promise<RegionIndex> {
  const existing = bundleCache.get(region)
  if (existing) return existing
  const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || './'
  const url = `${base.replace(/\/?$/, '/')}data/${region}.json`
  const promise = fetch(url).then(async res => {
    if (!res.ok) throw new Error(`无法加载 ${region} 游戏资料（${res.status}）`)
    const bundle = (await res.json()) as RegionBundle
    const servants = new Map<number, StaticServant>()
    for (const s of bundle.servants) servants.set(s.id, s)
    const equips = new Map<number, StaticEquip>()
    const effects = new Map<string, (StaticEffect & { ce_id: number; name: string })[]>()
    for (const ce of bundle.equips) {
      equips.set(ce.id, ce)
      for (const eff of ce.effects) {
        const key = effectKey(ce.id, eff.limit_broken, eff.support)
        const list = effects.get(key) || []
        list.push({ ...eff, ce_id: ce.id, name: ce.name })
        effects.set(key, list)
      }
    }
    return { bundle, servants, equips, effects }
  })
  bundleCache.set(region, promise)
  return promise
}

export function traitIds(values: (number | { id: number })[] | undefined | null): Set<number> {
  const out = new Set<number>()
  if (!values) return out
  for (const v of values) out.add(typeof v === 'number' ? v : v.id)
  return out
}

export function matches(traits: Set<number>, signed: number[], requireAll: boolean): boolean {
  if (!signed.length) return true
  const positive: number[] = []
  const negative: number[] = []
  for (const v of signed) {
    if (v > 0) positive.push(v)
    else negative.push(-v)
  }
  if (requireAll) {
    for (const p of positive) if (!traits.has(p)) return false
    if (negative.length && negative.every(n => traits.has(n))) return false
    return true
  }
  const posOk = !positive.length || positive.some(p => traits.has(p))
  const negOk = !negative.some(n => traits.has(n))
  return posOk && negOk
}

export function formTraits(servant: StaticServant, form: number, cleared: Set<number>): Set<number> {
  const overrides = servant.ascensionAdd?.individuality || {}
  const costume = servant.costumes?.[String(form)]
  const costumeOverrides = overrides.costume || {}
  const values =
    overrides.ascension?.[String(form)] ||
    costumeOverrides[String(form)] ||
    (costume ? costumeOverrides[String(costume.id)] : undefined)
  const traits = traitIds(values || servant.traits)
  for (const addition of servant.traitAdd || []) {
    if (addition.eventId) continue
    const limitTarget = costume ? costume.id : form
    if (addition.limitCount !== -1 && addition.limitCount !== limitTarget) continue
    if (addition.condType === 'none' || (addition.condType === 'questClear' && addition.condId != null && cleared.has(addition.condId))) {
      for (const tid of traitIds(addition.trait)) traits.add(tid)
    }
  }
  return traits
}

export function servantCost(servant: StaticServant, form: number): number {
  const f = String(form)
  const costume = servant.costumes?.[f]
  const formCost = servant.formCosts?.[f] ?? servant.cost
  return costume ? (servant.formCosts?.[String(costume.id)] ?? formCost) : formCost
}

export function supportCeAllowed(ceId: number, index: RegionIndex): boolean {
  if (canonicalCe(ceId) === 9308100) return false
  const entries = index.effects.get(effectKey(ceId, true, true)) || []
  if (!entries.length) return false
  if (entries.length === 1 && Math.round(entries[0].percent * 10) === 50 && !entries[0].flat_points) {
    return false
  }
  return true
}

export function unconditionalFivePercent(ceId: number, index: RegionIndex): boolean {
  const entries = index.effects.get(effectKey(ceId, true, false)) || []
  if (!entries.length) return false
  return (
    entries.every(
      e => e.scope === 'party' && !e.wearer_traits.length && !e.wearer_trait && !e.groups.length && !e.partial.length && !e.flat_points
    ) &&
    entries.reduce((acc, e) => acc + Math.round(e.percent * 10), 0) === 50
  )
}

export function hasDistinctForms(servant: StaticServant, forms: Record<string, string>, cleared: Set<number>): boolean {
  const keys = Object.keys(forms)
  if (keys.length < 2) return false
  if (servant.id === 4000100) return true
  const profiles = new Set<string>()
  for (const key of keys) {
    const traits = [...formTraits(servant, Number(key), cleared)].sort((a, b) => a - b).join(',')
    const cost = servantCost(servant, Number(key))
    profiles.add(`${cost}|${traits}`)
  }
  return profiles.size > 1
}

export function bondProgress(
  svtId: number,
  rank: number | null,
  points: number | null,
  unlocks: number | null,
  growth: number[]
) {
  const baseCap = svtId === 800100 ? 5 : 10
  let cap = unlocks != null ? Math.min(16, baseCap + unlocks) : null
  if (cap != null && growth.length > 0 && growth.length < 10) {
    cap = Math.min(cap, growth.length)
  }
  const capped = rank != null && cap != null ? rank >= cap : null
  let kase: number | null = null
  if (rank == null || rank > 16) kase = null
  else if (rank < 10) kase = 1
  else if (rank === 16) kase = 6
  else if (capped == null) kase = null
  else if (rank === 15) kase = capped ? 4 : 5
  else kase = capped ? 2 : 3

  const nextRank = rank != null && rank < 16 ? rank + 1 : null
  const currentThreshold =
    rank === 0 ? 0 : rank != null && rank > 0 && rank <= growth.length ? growth[rank - 1] : null
  const target = nextRank != null && rank != null && rank < growth.length ? growth[rank] : null
  return {
    case: kase,
    level: rank,
    points,
    unlocked_cap: cap,
    at_cap: rank === 16 ? true : capped,
    next_level: target != null || capped === false ? nextRank : null,
    current_threshold: currentThreshold,
    next_threshold: target,
    remaining: target != null && points != null ? Math.max(0, target - points) : null,
    requires_cap_unlock: target != null ? capped : null,
  }
}

export interface StoredRosterRow {
  servant_id: number
  name: string
  level: number | null
  points: number | null
  unlocked_cap: number | null
  at_cap: boolean | null
  next_level: number | null
  current_threshold?: number | null
  next_threshold: number | null
  remaining: number | null
  requires_cap_unlock: boolean | null
  case: number | null
  forms: Record<string, string>
  growth_max: number
}

export interface StoredSnapshot {
  id: number
  region: 'CN' | 'JP'
  source_time: number | null
  cost_max: number | null
  ap_max: number | null
  planning_inventory: Record<string, number | null> | null
  roster: StoredRosterRow[]
  owned_equips: Record<string, number> | null
  cleared: number[]
}

function asInt(row: Record<string, unknown> | undefined, key: string): number | null {
  if (!row) return null
  const v = row[key]
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v)
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Number(v.trim())
  return null
}

export async function normalizeExport(body: Record<string, unknown>): Promise<Omit<StoredSnapshot, 'id'>> {
  const cache = body?.cache as Record<string, unknown> | undefined
  const tables = cache?.replaced as Record<string, unknown> | undefined
  if (!tables || !Array.isArray(tables.userSvt) || !Array.isArray(tables.userSvtCollection)) {
    throw new Error('无法识别该文件。请选择有效的抓包统计 JSON。')
  }
  let region = body.region as 'CN' | 'JP' | undefined
  if (!region) {
    const games = tables.userGame as Record<string, unknown>[] | undefined
    const code = games?.[0]?.friendCode
    if (typeof code !== 'string' || !/^\d+$/.test(code) || !(code.length === 9 || (code.length >= 12 && code.length <= 20))) {
      throw new Error('无法从好友码识别国服或日服，请检查抓包文件。')
    }
    region = code.length === 9 ? 'JP' : 'CN'
  }
  if (region !== 'CN' && region !== 'JP') throw new Error('请选择国服或日服。')

  const idx = await loadRegion(region)
  const collections = new Map<number, Record<string, unknown>>()
  for (const row of tables.userSvtCollection as Record<string, unknown>[]) {
    const sid = asInt(row, 'svtId')
    if (sid != null) collections.set(sid, row)
  }

  const cards = [
    ...(tables.userSvt as Record<string, unknown>[]),
    ...(Array.isArray(tables.userSvtStorage) ? (tables.userSvtStorage as Record<string, unknown>[]) : []),
  ]
  const formsBySvt = new Map<number, Set<number>>()
  const heldCards = new Map<number, number>()
  for (const card of cards) {
    const sid = asInt(card, 'svtId')
    if (sid == null) continue
    heldCards.set(sid, (heldCards.get(sid) || 0) + 1)
    const lc = asInt(card, 'limitCount')
    if (lc != null) {
      let set = formsBySvt.get(sid)
      if (!set) { set = new Set(); formsBySvt.set(sid, set) }
      set.add(lc)
    }
  }

  const roster: StoredRosterRow[] = []
  for (const sid of [...formsBySvt.keys()].sort((a, b) => a - b)) {
    const svt = idx.servants.get(sid)
    if (!svt) continue
    const col = collections.get(sid)
    const heldForms = formsBySvt.get(sid)!
    const maxForm = Math.max(0, ...heldForms)
    const forms: Record<string, string> = {}
    for (let f = 0; f <= Math.min(4, maxForm); f++) forms[String(f)] = `灵基 ${f}`
    const unlockedCostumes = new Set(((col?.costumeIds as unknown[]) || []).map(v => String(v)))
    for (const [fKey, costume] of Object.entries(svt.costumes || {})) {
      if (unlockedCostumes.has(String(costume.id)) || unlockedCostumes.has(fKey) || heldForms.has(costume.id) || heldForms.has(Number(fKey))) {
        forms[fKey] = costume.name
      }
    }
    const progress = bondProgress(
      sid,
      asInt(col, 'friendshipRank'),
      asInt(col, 'friendship'),
      asInt(col, 'friendshipExceedCount'),
      svt.bondGrowth
    )
    roster.push({
      servant_id: sid,
      name: svt.name,
      ...progress,
      forms,
      growth_max: svt.bondGrowth.length,
    })
  }

  const heldEquips = new Map<number, number>()
  if (Array.isArray(tables.userEquip)) {
    for (const row of tables.userEquip as Record<string, unknown>[]) {
      const eid = asInt(row, 'equipId')
      if (eid != null) heldEquips.set(eid, (heldEquips.get(eid) || 0) + 1)
    }
  }
  const owned: Record<string, number> = {}
  const allEquipIds = new Set([...heldCards.keys(), ...heldEquips.keys()])
  for (const eid of allEquipIds) {
    const cid = canonicalCe(eid)
    if (!idx.equips.has(cid)) continue
    const count = Math.max(heldCards.get(eid) || 0, heldEquips.get(eid) || 0)
    owned[String(cid)] = (owned[String(cid)] || 0) + count
  }

  const cleared: number[] = []
  if (Array.isArray(tables.userQuest)) {
    for (const row of tables.userQuest as Record<string, unknown>[]) {
      if (asInt(row, 'clearNum')) {
        const qid = asInt(row, 'questId')
        if (qid != null) cleared.push(qid)
      }
    }
  }

  const games = tables.userGame as Record<string, unknown>[] | undefined
  const rawCostMax = games?.[0] ? asInt(games[0], 'costMax') : null
  const apMax = games?.[0] ? asInt(games[0], 'actMax') : null

  let inventory: Record<string, number> | null = null
  if (Array.isArray(tables.userItem)) {
    const counts = new Map<number, number>()
    for (const row of tables.userItem as Record<string, unknown>[]) {
      const iid = asInt(row, 'itemId')
      const num = asInt(row, 'num')
      if (iid != null && num != null) counts.set(iid, num)
    }
    inventory = {
      gold_apple: counts.get(100) || 0,
      silver_apple: counts.get(101) || 0,
      blue_apple: counts.get(104) || 0,
      copper_apple: counts.get(102) || 0,
      lantern: counts.get(1000) || 0,
      great_lantern: counts.get(1001) || 0,
    }
  }

  return {
    region,
    source_time: typeof cache?.serverTime === 'number' ? cache.serverTime : null,
    cost_max: rawCostMax != null && rawCostMax > 0 && rawCostMax <= 999 ? rawCostMax : null,
    ap_max: apMax,
    planning_inventory: inventory,
    roster,
    owned_equips: owned,
    cleared,
  }
}

export async function createDemoSnapshot(region: 'CN' | 'JP'): Promise<Omit<StoredSnapshot, 'id'>> {
  const idx = await loadRegion(region)
  const roster: StoredRosterRow[] = []
  for (const svt of idx.bundle.servants) {
    const forms: Record<string, string> = { '0': '灵基 0', '1': '灵基 1', '2': '灵基 2', '3': '灵基 3', '4': '灵基 4' }
    for (const [k, c] of Object.entries(svt.costumes || {})) forms[k] = c.name
    const progress = bondProgress(svt.id, 0, 0, svt.id === 800100 ? 5 : 0, svt.bondGrowth)
    roster.push({
      servant_id: svt.id,
      name: svt.name,
      ...progress,
      forms,
      growth_max: svt.bondGrowth.length,
    })
  }
  const owned: Record<string, number> = {}
  for (const ce of idx.bundle.equips) owned[String(ce.id)] = 1
  return {
    region,
    source_time: null,
    cost_max: 114,
    ap_max: 144,
    planning_inventory: { gold_apple: 0, silver_apple: 0, blue_apple: 0, copper_apple: 0, lantern: 0, great_lantern: 0 },
    roster,
    owned_equips: owned,
    cleared: [],
  }
}

export function editBondInSnapshot(
  snapshot: StoredSnapshot,
  idx: RegionIndex,
  edit: { id: number; level: number; remaining: number | null; cap: number }
): StoredSnapshot {
  const svt = idx.servants.get(edit.id)
  if (!svt || !svt.bondGrowth.length) throw new Error('该从者缺少羁绊成长资料。')
  const growth = svt.bondGrowth
  const maxLevel = Math.min(16, growth.length)
  const cap = Math.trunc(edit.cap)
  const rank = Math.trunc(edit.level)
  if (cap < 1 || cap > maxLevel) throw new Error('已解锁上限超出有效范围。')
  if (rank < 0 || rank > cap) throw new Error('当前羁绊等级不能高于已解锁上限。')
  const currentThreshold = rank > 0 ? growth[rank - 1] : 0
  let points = currentThreshold
  if (rank < cap) {
    const nextThreshold = growth[rank]
    const rem = Math.trunc(edit.remaining ?? 0)
    if (rem < 0 || rem > nextThreshold - currentThreshold) {
      throw new Error('距离下一级所需羁绊超出该等级范围。')
    }
    points = nextThreshold - rem
  }
  if (points > growth[cap - 1]) throw new Error('羁绊点数超出已解锁上限。')
  let actualRank = 0
  for (let i = 0; i < cap; i++) {
    if (growth[i] <= points) actualRank = i + 1
  }
  const baseCap = edit.id === 800100 ? 5 : 10
  const updatedProgress = bondProgress(edit.id, actualRank, points, cap - baseCap, growth)
  return {
    ...snapshot,
    roster: snapshot.roster.map(row =>
      row.servant_id === edit.id ? { ...row, ...updatedProgress } : row
    ),
  }
}

export function bondTargetConditions(idx: RegionIndex) {
  const conditions: { groups: number[][]; partial: number[] }[] = []
  const seen = new Set<string>()
  for (const entries of idx.effects.values()) {
    for (const e of entries) {
      if (e.percent <= 0 && e.flat_points <= 0) continue
      if (!e.groups.length && !e.partial.length) continue
      const key = JSON.stringify([e.groups, e.partial])
      if (!seen.has(key)) {
        seen.add(key)
        conditions.push({ groups: e.groups, partial: e.partial })
      }
    }
  }
  return conditions
}

export function bondConditionLabel(alternatives: number[][], labels: Record<string, string>): string {
  const parts = alternatives.map(group =>
    group
      .map(tid => {
        const name = labels[String(Math.abs(tid))] || `特性 ${Math.abs(tid)}`
        return tid < 0 ? `非${name}` : name
      })
      .join('且')
  )
  return [...new Set(parts)].join(' / ')
}

export function matchingBondEquips(traits: Set<number>, idx: RegionIndex): number[] {
  return idx.bundle.equips.filter(ce => [false, true].some(support =>
    idx.effects.get(effectKey(ce.id, true, support))?.some(effect =>
      (effect.percent > 0 || effect.flat_points > 0) &&
      (effect.groups.length ? effect.groups.some(group => matches(traits, group, true))
        : effect.partial.length > 0 && matches(traits, effect.partial, false))
    )
  )).map(ce => ce.id)
}

export function decorateSnapshot(snapshot: StoredSnapshot, idx: RegionIndex) {
  const cleared = new Set(snapshot.cleared || [])
  const conditions = bondTargetConditions(idx)
  const labels = idx.bundle.traitLabels
  const roster = snapshot.roster
    .filter(item => idx.servants.has(item.servant_id))
    .map(item => {
      const svt = idx.servants.get(item.servant_id)!
      const growth = svt.bondGrowth
      const points = item.points
      const level = item.level
      const currentThreshold =
        level === 0 ? 0 : level != null && level > 0 && level <= growth.length ? growth[level - 1] : null
      const nextThreshold = level != null && level >= 0 && level < growth.length ? growth[level] : null
      const formBondEquips: Record<string, number[]> = {}
      const formBondTraits: Record<string, string[]> = {}
      const forms: Record<string, string> = {}
      for (const [fKey, fName] of Object.entries(item.forms || {})) {
        forms[fKey] = svt.costumes?.[fKey]?.name || fName
        const traits = formTraits(svt, Number(fKey), cleared)
        formBondEquips[fKey] = matchingBondEquips(traits, idx)
        const hits: string[] = []
        for (const cond of conditions) {
          const matchedGroups = cond.groups.filter(g => matches(traits, g, true))
          if (cond.groups.length ? matchedGroups.length > 0 : matches(traits, cond.partial, false)) {
            const alts = cond.groups.length ? matchedGroups : cond.partial.filter(t => t > 0 && traits.has(t)).map(t => [t])
            if (alts.length) hits.push(bondConditionLabel(alts, labels))
          }
        }
        formBondTraits[fKey] = [...new Set(hits)]
      }
      return {
        ...item,
        name: svt.name,
        face: svt.face,
        rarity: svt.rarity,
        class_id: svt.classId,
        collection_no: svt.collectionNo,
        forms,
        distinct_forms: hasDistinctForms(svt, item.forms || {}, cleared),
        form_bond_traits: formBondTraits,
        form_bond_equips: formBondEquips,
        current_threshold: currentThreshold,
        next_threshold: nextThreshold,
        remaining_to_10: growth.length >= 10 && points != null ? Math.max(0, growth[9] - points) : null,
      }
    })
  return { ...snapshot, roster }
}
