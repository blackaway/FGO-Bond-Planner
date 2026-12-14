// Single-run integer bond settlement (activeBand) and multi-stage run simulation (simulate).

import {
  canonicalCe,
  effectKey,
  formTraits,
  matches,
  type RegionIndex,
  type StaticEffect,
  type StoredRosterRow,
  type StoredSnapshot,
} from './bond_core'

export interface SlotInput {
  id?: number
  support_type?: 'own' | 'friend' | 'guest'
  form?: number
  ce_id?: number
  mlb?: boolean
  event_rate?: number
  event_flat?: number
  grand?: boolean
  extra_ce_id?: number
  extra_mlb?: boolean
  anonymous_support?: boolean
}

export interface ParsedMember {
  index: number
  id: number
  name: string
  support: boolean
  traits: Set<number>
  event_rate: number
  event_flat: number
  effects: (StaticEffect & { ce_id: number; name: string; extra: boolean })[]
}

export interface ServantState {
  level: number | null
  points: number | null
  cap?: number | null
  cap_points: number | null
}

export interface GainLine {
  label: string
  rate: number
  flat: number
  ce_id?: number
  position?: number
  extra?: boolean
  matched_traits?: number[]
}

export interface GainRow {
  id: number
  name: string
  base: number
  position_rate: number
  after_position: number
  total_rate: number
  after_rates: number
  flat: number
  multiplier: number
  theoretical: number
  credited: number | null
  effects: GainLine[]
  traits?: number[]
}

export function parseSlot(
  slot: SlotInput,
  index: number,
  idx: RegionIndex,
  rosterMap: Map<number, StoredRosterRow>,
  cleared: Set<number>
): ParsedMember {
  const support = (slot.support_type || 'own') !== 'own'
  const sid = Math.trunc(slot.id || 0)
  const svt = sid > 0 ? idx.servants.get(sid) : undefined
  const form = Math.trunc(slot.form || 0)
  const traits = svt ? formTraits(svt, form, cleared) : new Set<number>()
  const memberEffects: ParsedMember['effects'] = []
  for (const [ceKey, mlbKey, extra] of [
    ['ce_id', 'mlb', false],
    ['extra_ce_id', 'extra_mlb', true],
  ] as const) {
    const rawCe = slot[ceKey]
    if (!rawCe) continue
    const cid = canonicalCe(rawCe)
    const mlb = slot[mlbKey] !== false
    const entries = idx.effects.get(effectKey(cid, mlb, support)) || []
    for (const e of entries) {
      memberEffects.push({ ...e, extra })
    }
  }
  const rosterRow = rosterMap.get(sid)
  return {
    index,
    id: sid,
    name: svt?.name || rosterRow?.name || (support ? '助战' : String(sid)),
    support,
    traits,
    event_rate: Math.trunc(slot.event_rate || 0),
    event_flat: Math.trunc(slot.event_flat || 0),
    effects: memberEffects,
  }
}

export function parseParty(
  slots: (SlotInput | null)[],
  idx: RegionIndex,
  snapshot: StoredSnapshot
): ParsedMember[] {
  const rosterMap = new Map(snapshot.roster.map(r => [r.servant_id, r]))
  const cleared = new Set(snapshot.cleared || [])
  const party: ParsedMember[] = []
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]
    if (!slot) continue
    const hasMember =
      (slot.id || 0) > 0 ||
      (slot.support_type === 'friend' && slot.anonymous_support !== false) ||
      (slot.support_type === 'friend' && Boolean(slot.ce_id || slot.extra_ce_id))
    if (!hasMember) continue
    party.push(parseSlot(slot, i, idx, rosterMap, cleared))
  }
  return party
}

export function activeBand(
  party: ParsedMember[],
  state: Map<number, ServantState>,
  base: number,
  teapot: boolean,
  frontline: boolean,
  bond15: boolean
): GainRow[] {
  const supportFront = party.filter(r => r.index < 3 && r.support).length
  const bond15Sources = party
    .filter(r => !r.support && (state.get(r.id)?.level || 0) >= 15)
    .map(r => r.name)

  const results: GainRow[] = []
  for (const target of party) {
    if (target.support) continue
    const position = frontline ? 200 * (target.index < 3 ? 1 : 0) + 40 * supportFront : 0
    let rate = target.event_rate
    let flat = target.event_flat
    const lines: GainLine[] = []
    if (rate || flat) lines.push({ label: '关卡或活动加成', rate, flat })
    if (bond15) {
      for (const source of bond15Sources) {
        rate += 250
        lines.push({ label: `梦火指引 · ${source}`, rate: 250, flat: 0 })
      }
    }
    for (const wearer of party) {
      for (const effect of wearer.effects) {
        if (effect.scope === 'wearer' && wearer !== target) continue
        if (!matches(wearer.traits, effect.wearer_traits, false)) continue
        if (effect.wearer_trait && !matches(wearer.traits, [effect.wearer_trait], false)) continue
        const matchedGroups = effect.groups.filter(g => matches(target.traits, g, true))
        const matched = effect.groups.length ? matchedGroups.length > 0 : matches(target.traits, effect.partial, false)
        if (matched) {
          const increment = Math.round(effect.percent * 10)
          rate += increment
          flat += effect.flat_points
          const traitPool = effect.groups.length
            ? new Set(matchedGroups.flat())
            : new Set(effect.partial)
          const matchedTraits = [...target.traits].filter(t => traitPool.has(t)).sort((a, b) => a - b)
          lines.push({
            label: effect.name,
            rate: increment,
            flat: effect.flat_points,
            ce_id: effect.ce_id,
            position: wearer.index,
            extra: effect.extra,
            matched_traits: matchedTraits,
          })
        }
      }
    }
    const afterPosition = Math.floor((base * (1000 + position)) / 1000)
    const cappedRate = Math.min(rate, 5000)
    const afterRates = Math.floor((afterPosition * (1000 + cappedRate)) / 1000)
    const multiplier = teapot ? 2 : 1
    const points = (afterRates + flat) * multiplier
    const current = state.get(target.id)
    const credited =
      current?.cap_points == null || current.points == null
        ? null
        : Math.min(points, Math.max(0, current.cap_points - current.points))
    results.push({
      id: target.id,
      name: target.name,
      base,
      position_rate: position,
      after_position: afterPosition,
      total_rate: cappedRate,
      after_rates: afterRates,
      flat,
      multiplier,
      theoretical: points,
      credited,
      effects: lines,
    })
  }
  return results
}

export function simulateScenario(
  body: {
    quest: { base: number; ap: number; seconds: number }
    slots: (SlotInput | null)[]
    goals: { id: number; level: number }[]
    teapots?: number
    lanterns?: number
    great_lanterns?: number
    bond15?: boolean
  },
  snapshot: StoredSnapshot,
  idx: RegionIndex
) {
  const party = parseParty(body.slots || [], idx, snapshot)
  const base = Math.max(0, Math.trunc(body.quest?.base || 0))
  const ap = Math.max(0, Math.trunc(body.quest?.ap || 0))
  const seconds = Math.max(0, Math.trunc(body.quest?.seconds || 0))
  let teapots = Math.max(0, Math.trunc(body.teapots || 0))
  let lanterns = Math.max(0, Math.trunc(body.lanterns || 0))
  let great = Math.max(0, Math.trunc(body.great_lanterns || 0))
  const frontline = true
  const bond15 = body.bond15 !== false

  const rosterMap = new Map(snapshot.roster.map(r => [r.servant_id, r]))
  const goals = new Map<number, number>()
  for (const g of body.goals || []) {
    if (g.id > 0 && g.level > 0) goals.set(g.id, g.level)
  }

  const state = new Map<number, ServantState>()
  for (const row of party) {
    if (row.support) continue
    const progress = rosterMap.get(row.id)
    const growth = idx.servants.get(row.id)?.bondGrowth || []
    const cap = progress?.unlocked_cap ?? null
    state.set(row.id, {
      level: progress?.level ?? null,
      points: progress?.points ?? null,
      cap,
      cap_points: cap != null && cap > 0 && cap <= growth.length ? growth[cap - 1] : null,
    })
  }

  const initial = activeBand(party, state, base, teapots > 0, frontline, bond15)
  const stages: unknown[] = []
  let total = 0
  let usedTeapots = 0
  let status: 'complete' | 'blocked' | 'preview' = goals.size ? 'complete' : 'preview'
  let reason: string | null = null

  let step = 0
  for (; step < 130; step++) {
    const pending = new Map<number, number>()
    for (const [sid, goal] of goals) {
      if ((state.get(sid)?.level || 0) < goal) pending.set(sid, goal)
    }
    if (!pending.size) break
    if ([...pending.keys()].some(sid => state.get(sid)?.cap_points == null || state.get(sid)?.points == null)) {
      status = 'blocked'
      reason = '目标从者缺少当前羁绊或已解锁上限，无法估算剩余场次。'
      break
    }
    for (const sid of pending.keys()) {
      const entry = state.get(sid)!
      if (entry.points! < entry.cap_points!) continue
      const cap = entry.cap!
      const growth = idx.servants.get(sid)!.bondGrowth
      if (cap < 10 || cap >= growth.length || (cap === 15 && !great) || (cap < 15 && !lanterns)) continue
      entry.cap = cap + 1
      entry.cap_points = growth[cap]
      if (cap === 15) great -= 1
      else lanterns -= 1
      stages.push({
        kind: 'unlock',
        id: sid,
        name: idx.servants.get(sid)!.name,
        level: entry.cap,
        item: cap === 15 ? '16 级解锁道具' : '普通解锁道具',
      })
    }
    const blocked = [...pending.keys()]
      .filter(sid => state.get(sid)!.points! >= state.get(sid)!.cap_points!)
      .map(sid => idx.servants.get(sid)!.name)
    if (blocked.length) {
      status = 'blocked'
      reason = `${blocked.join('、')}已触顶，需要先解锁或调整目标。`
      break
    }
    const gains = activeBand(party, state, base, teapots > 0, frontline, bond15)
    const distances: [number, string][] = []
    for (const gain of gains) {
      const sid = gain.id
      const entry = state.get(sid)!
      const growth = idx.servants.get(sid)!.bondGrowth
      if (!gain.theoretical || !gain.credited) continue
      const checkpoints: [number, string][] = [[entry.cap_points!, '触及当前上限']]
      if (pending.has(sid)) checkpoints.push([growth[pending.get(sid)! - 1], '达到目标'])
      if (bond15 && (entry.level || 0) < 15 && growth.length >= 15) checkpoints.push([growth[14], '获得羁绊 15 加成'])
      for (const [threshold, label] of checkpoints) {
        if (threshold > entry.points!) {
          const runs = Math.ceil((threshold - entry.points!) / gain.theoretical)
          distances.push([runs, `${gain.name} · ${label}`])
        }
      }
    }
    if (!distances.length || [...pending.keys()].every(sid => !(gains.find(g => g.id === sid)?.credited))) {
      status = 'blocked'
      reason = '当前编队无法让目标获得羁绊。'
      break
    }
    if (teapots) distances.push([teapots, '星见茶壶用完'])
    const runs = Math.min(...distances.map(d => d[0]))
    total += runs
    const events = distances.filter(d => d[0] === runs).map(d => d[1])
    if (teapots) {
      teapots -= runs
      usedTeapots += runs
    }
    const outputs: { id: number; name: string; credited: number | null }[] = []
    for (const gain of gains) {
      const sid = gain.id
      const entry = state.get(sid)!
      if (gain.credited == null) {
        outputs.push({ id: sid, name: gain.name, credited: null })
        continue
      }
      const awarded = Math.max(0, Math.min(entry.cap_points! - entry.points!, runs * gain.theoretical))
      entry.points! += awarded
      const growth = idx.servants.get(sid)!.bondGrowth
      let rank = 0
      for (const n of growth) if (n <= entry.points!) rank += 1
      entry.level = Math.max(entry.level || 0, Math.min(entry.cap!, rank))
      outputs.push({ id: sid, name: gain.name, credited: awarded })
    }
    stages.push({
      kind: 'run',
      runs,
      end_run: total,
      ap: runs * ap,
      seconds: runs * seconds,
      teapot: gains[0]?.multiplier === 2,
      events,
      servants: outputs,
    })
  }
  if (step >= 130) {
    status = 'blocked'
    reason = '阶段超过计算范围。'
  }
  return {
    status,
    reason,
    per_run: initial,
    stages,
    runs: total,
    ap: total * ap,
    seconds: total * seconds,
    teapots_used: usedTeapots,
    cap_model: '触顶当场按当前门槛截断估算，溢出行为待实战验证。',
  }
}
