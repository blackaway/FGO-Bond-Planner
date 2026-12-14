// Auto-team optimizer: grouped 4D knapsack DP with pruning + beam search fallback.

import {
  bondConditionLabel,
  canonicalCe,
  classGroup,
  effectKey,
  formTraits,
  matches,
  servantCost,
  supportCeAllowed,
  unconditionalFivePercent,
  type RegionIndex,
  type StaticEffect,
  type StoredSnapshot,
} from './bond_core'
import {
  activeBand,
  parseParty,
  type GainRow,
  type ServantState,
  type SlotInput,
} from './settle'

const PORTRAIT = 9400970
const ENCOUNTER = 9308100

type CandidateTuple = [number, number, (SlotInput | null)[], GainRow[]] // [score, cost, team, per_run]

function* combinations<T>(items: T[], k: number): Generator<T[]> {
  if (k === 0) { yield []; return }
  if (k > items.length) return
  const buf: T[] = new Array(k)
  function* rec(start: number, depth: number): Generator<T[]> {
    if (depth === k) { yield buf.slice(); return }
    for (let i = start; i <= items.length - (k - depth); i++) {
      buf[depth] = items[i]
      yield* rec(i + 1, depth + 1)
    }
  }
  yield* rec(0, 0)
}

function unconditionalChains(
  cards: number[],
  costs: Map<number, number>,
  idx: RegionIndex,
  support: boolean
): number[][] {
  const groups = new Map<string, [number, number][]>()
  for (const ce of cards) {
    const entries = idx.effects.get(effectKey(ce, true, support)) || []
    if (
      !entries.length ||
      entries.some(
        e => e.groups.length || e.partial.length || e.scope !== 'party' || e.wearer_traits.length || e.wearer_trait
      )
    ) continue
    const rate = entries.reduce((s, e) => s + Math.round(e.percent * 10), 0)
    const flat = entries.reduce((s, e) => s + e.flat_points, 0)
    if (rate && flat) continue
    const gKey = `${costs.get(ce) ?? 0}:${flat > 0 ? 1 : 0}`
    const arr = groups.get(gKey) || []
    arr.push([-(flat || rate), ce])
    groups.set(gKey, arr)
  }
  const out: number[][] = []
  for (const arr of groups.values()) {
    if (arr.length > 1) {
      arr.sort((a, b) => a[0] - b[0] || a[1] - b[1])
      out.push(arr.map(x => x[1]))
    }
  }
  return out
}

function* combinationsWithChains(cards: number[], chains: number[][], maximum: number): Generator<number[]> {
  const chained = new Set<number>()
  for (const c of chains) for (const ce of c) chained.add(ce)
  const plain = cards.filter(ce => !chained.has(ce))

  function* visit(index: number, left: number, prefix: number[]): Generator<number[]> {
    if (index === chains.length) {
      for (let count = Math.min(left, plain.length); count >= 0; count--) {
        for (const subset of combinations(plain, count)) {
          yield prefix.concat(subset)
        }
      }
      return
    }
    const chain = chains[index]
    for (let count = Math.min(left, chain.length); count >= 0; count--) {
      yield* visit(index + 1, left - count, prefix.concat(chain.slice(0, count)))
    }
  }
  yield* visit(0, maximum, [])
}

export function recommendLocal(
  body: {
    scenario: {
      quest: { base: number; ap: number; seconds: number }
      slots: (SlotInput | null)[]
      goals?: { id: number; level: number }[]
      teapots?: number
      frontline?: boolean
      bond15?: boolean
    }
    filters?: {
      cost?: number
      count?: number
      equip_count?: number
      classes?: number[]
      required_servants?: number[]
      required_forms?: Record<string, number>
      excluded_servants?: number[]
      allow_capped_servants?: number[]
      required_equips?: number[]
      excluded_equips?: number[]
      support_ce?: number
      extra_support_ce?: number
      excluded_support?: number[]
      fixed_costs?: Record<string, number>
      locked?: number[]
      position_only?: boolean
      verify?: boolean
      grand_battle?: boolean
    }
  },
  snapshot: StoredSnapshot,
  idx: RegionIndex
) {
  const scenario = body.scenario
  const filters = body.filters || {}
  const slots = scenario.slots || Array(6).fill(null)
  if (slots.length !== 6) throw new Error('请提供六个编队位置。')

  const locked = new Set(filters.locked || [])
  const required = new Set(filters.required_servants || [])
  const excluded = new Set(filters.excluded_servants || [])
  const allowCapped = new Set(filters.allow_capped_servants || [])
  const classes = new Set((filters.classes || []).map(c => classGroup(c)).filter((c): c is number => c != null))
  const requiredCe = new Set((filters.required_equips || []).map(canonicalCe))
  const excludedCe = new Set((filters.excluded_equips || []).map(canonicalCe))
  const excludedSupport = new Set((filters.excluded_support || []).map(canonicalCe))
  const budget = Math.max(0, Math.min(999, Math.trunc(filters.cost ?? 114)))
  const grandBattle = filters.grand_battle === true
  const ownCount = Math.max(1, Math.min(5, Math.trunc(filters.count ?? 5)))
  const ceLimit = Math.max(0, Math.min(6, Math.trunc(filters.equip_count ?? (grandBattle ? 6 : 5))))
  const fixedCosts = new Map<number, number>()
  for (const [k, v] of Object.entries(filters.fixed_costs || {})) {
    fixedCosts.set(Number(k) - 1, Math.max(0, Math.min(99, Math.trunc(v))))
  }

  for (const g of scenario.goals || []) {
    if (g.id > 0) required.add(g.id)
  }
  for (const sid of required) if (excluded.has(sid)) throw new Error('必选和排除条件冲突。')
  for (const ce of requiredCe) if (excludedCe.has(ce)) throw new Error('必选和排除条件冲突。')

  const requiredForms = new Map<number, number>()
  for (const [k, v] of Object.entries(filters.required_forms || {})) {
    requiredForms.set(Number(k), v)
  }

  const fixed: (SlotInput | null)[] = Array(6).fill(null)
  for (let i = 0; i < 6; i++) {
    const slot = slots[i]
    if (locked.has(i + 1)) {
      if (!slot) throw new Error('请先配置锁定位置。')
      if (filters.position_only && (slot.support_type || 'own') === 'own') {
        const { ce_id: _a, mlb: _b, extra_ce_id: _c, extra_mlb: _d, grand: _e, ...rest } = slot
        fixed[i] = { ...rest }
      } else {
        fixed[i] = { ...slot }
      }
    } else if (slot && (slot.support_type || 'own') !== 'own') {
      fixed[i] = { ...slot }
    }
    if (fixed[i] && (fixed[i]!.support_type || 'own') === 'own' && fixed[i]!.id && requiredForms.has(fixed[i]!.id!)) {
      fixed[i] = { ...fixed[i]!, form: requiredForms.get(fixed[i]!.id!) }
    }
  }

  const supportLock = filters.support_ce ? canonicalCe(filters.support_ce) : 0
  const extraSupportLock = filters.extra_support_ce ? canonicalCe(filters.extra_support_ce) : 0
  if (extraSupportLock && !grandBattle) throw new Error('只有冠位战可以锁定第二张助战礼装。')

  if (!fixed.some(s => s && (s.support_type || 'own') !== 'own')) {
    const relief = [0, 1, 2, 3, 4, 5].filter(i => fixed[i] === null && !fixedCosts.has(i))
    if (!relief.length) throw new Error('请为助战保留一个位置。')
    fixed[relief[relief.length - 1]] = { id: 0, support_type: 'friend' }
  }

  for (let i = 0; i < 6; i++) {
    let slot = fixed[i]
    if (!slot) continue
    if (slot.ce_id) slot = fixed[i] = { ...slot, ce_id: canonicalCe(slot.ce_id) }
    if (slot.extra_ce_id) slot = fixed[i] = { ...slot, extra_ce_id: canonicalCe(slot.extra_ce_id) }
    if ((slot.support_type || 'own') !== 'own') {
      if (supportLock) slot = fixed[i] = { ...slot, ce_id: supportLock }
      if (extraSupportLock) slot = fixed[i] = { ...slot, extra_ce_id: extraSupportLock }
      if (!grandBattle && slot.extra_ce_id) slot = fixed[i] = { ...slot, extra_ce_id: 0 }
      if (slot.extra_ce_id) {
        if (slot.ce_id === slot.extra_ce_id) throw new Error('两张助战礼装必须不同。')
        slot = fixed[i] = { ...slot, grand: true }
      }
      if ((slot.ce_id && excludedSupport.has(slot.ce_id)) || (slot.extra_ce_id && excludedSupport.has(slot.extra_ce_id))) {
        throw new Error('当前助战礼装已被排除。')
      }
      if (fixedCosts.has(i)) throw new Error('固定非羁绊加成礼装须占自出位置。')
      fixed[i] = { ...slot, mlb: true, extra_mlb: true }
    }
  }

  const base = Math.max(0, Math.trunc(scenario.quest?.base || 0))
  if (!base) throw new Error('自动组队需要大于 0 的关卡基础羁绊。')
  const teapots = Math.max(0, Math.trunc(scenario.teapots || 0))
  const frontline = true
  const bond15 = scenario.bond15 !== false
  const cleared = new Set(snapshot.cleared || [])
  const rosterMap = new Map(snapshot.roster.map(r => [r.servant_id, r]))
  const inventory = snapshot.owned_equips || {}

  const fixedOwn = new Set<number>()
  for (const s of fixed) {
    if (s && (s.support_type || 'own') === 'own' && s.id) fixedOwn.add(s.id)
  }
  const supportIndex = fixed.findIndex(s => s && (s.support_type || 'own') !== 'own')
  const supportSlot = fixed[supportIndex]!

  const state = new Map<number, ServantState>()
  const autoExcluded = new Set<number>()
  for (const row of snapshot.roster) {
    const growth = idx.servants.get(row.servant_id)?.bondGrowth || []
    const cap = row.unlocked_cap
    if (row.at_cap) autoExcluded.add(row.servant_id)
    state.set(row.servant_id, {
      level: row.level,
      points: row.points,
      cap_points: cap != null && cap > 0 && cap <= growth.length ? growth[cap - 1] : null,
    })
  }
  for (const sid of allowCapped) autoExcluded.delete(sid)
  for (const sid of autoExcluded) excluded.add(sid)

  const eligible = snapshot.roster
    .filter(r => {
      const sid = r.servant_id
      const svt = idx.servants.get(sid)
      const st = state.get(sid)
      return (
        svt &&
        !excluded.has(sid) &&
        !fixedOwn.has(sid) &&
        st?.points != null &&
        st?.cap_points != null &&
        (!classes.size || (svt.classId != null && classes.has(svt.classId)))
      )
    })
    .map(r => r.servant_id)

  const openSlots = [0, 1, 2, 3, 4, 5].filter(i => fixed[i] === null)
  const count = ownCount - fixedOwn.size
  if (count < 0 || count > openSlots.length) throw new Error('从者数量与锁定位置冲突。')
  const positions = [...openSlots]
    .sort((a, b) => Number(!fixedCosts.has(a)) - Number(!fixedCosts.has(b)) || a - b)
    .slice(0, count)

  const ownOptions = idx.bundle.equips
    .filter(ce => inventory[String(ce.id)] && !excludedCe.has(ce.id) && (requiredCe.has(ce.id) || (idx.effects.get(effectKey(ce.id, true, false))?.length || 0) > 0))
    .map(ce => ce.id)
    .sort((a, b) => a - b)

  const ceCosts = new Map<number, number>()
  for (const ce of idx.bundle.equips) ceCosts.set(ce.id, ce.cost)

  const supportKeys = (grandBattle ? (['ce_id', 'extra_ce_id'] as const) : (['ce_id'] as const)).filter(
    k => !supportSlot[k]
  )
  const supportOptions = idx.bundle.equips
    .filter(ce => {
      if (excludedSupport.has(ce.id) || !supportCeAllowed(ce.id, idx)) return false
      if (ce.id === supportSlot.ce_id || ce.id === supportSlot.extra_ce_id) return false
      const entries = idx.effects.get(effectKey(ce.id, true, true)) || []
      if (!entries.length) return false
      if (!supportSlot.id) {
        return entries.some(e => e.scope === 'party' && !e.wearer_traits.length && !e.wearer_trait)
      }
      return true
    })
    .map(ce => ce.id)
    .sort((a, b) => a - b)

  if (supportOptions.length < supportKeys.length) {
    throw new Error('排除和锁定条件下，没有足够的不同助战礼装。')
  }

  const originalById = new Map<number, SlotInput>()
  for (const s of slots) {
    if (s && s.id && (s.support_type || 'own') === 'own') originalById.set(s.id, s)
  }

  const formsFor = (sid: number): number[] => {
    if (requiredForms.has(sid)) return [requiredForms.get(sid)!]
    const forms = rosterMap.get(sid)?.forms
    return forms ? Object.keys(forms).map(Number) : [0]
  }

  const effectiveGain = (row: GainRow) => ((row.credited || 0) > 0 ? row.theoretical : 0)
  const totalBond = (rows: GainRow[]) => rows.reduce((s, r) => s + effectiveGain(r), 0)

  const ownEquips = (team: (SlotInput | null)[]): Set<number> => {
    const out = new Set<number>()
    for (const s of team) {
      if (!s || (s.support_type || 'own') !== 'own') continue
      if (s.ce_id) out.add(s.ce_id)
      if (s.extra_ce_id) out.add(s.extra_ce_id)
    }
    return out
  }

  const totalCost = (team: (SlotInput | null)[]): number => {
    let value = 0
    for (const c of fixedCosts.values()) value += c
    for (const s of team) {
      if (!s || (s.support_type || 'own') !== 'own' || !s.id) continue
      const svt = idx.servants.get(s.id)
      if (svt) value += servantCost(svt, s.form || 0)
      if (s.ce_id) value += ceCosts.get(s.ce_id) || 0
      if (s.extra_ce_id && !grandBattle) value += ceCosts.get(s.extra_ce_id) || 0
    }
    return value
  }

  let evaluated = 0
  const measure = (team: (SlotInput | null)[]): CandidateTuple | null => {
    const cost = totalCost(team)
    const equipped = ownEquips(team)
    const missingCosts: number[] = []
    for (const ce of requiredCe) if (!equipped.has(ce)) missingCosts.push(ceCosts.get(ce) || 0)
    const freeUsed = team.some(s => s && (s.support_type || 'own') === 'own' && s.extra_ce_id)
    let reserved = missingCosts.reduce((a, b) => a + b, 0)
    if (grandBattle && !freeUsed && missingCosts.length) reserved -= Math.max(...missingCosts)
    if (cost + reserved > budget) return null
    const party = parseParty(team, idx, snapshot)
    const values = activeBand(party, state, base, teapots > 0, frontline, bond15)
    const score = totalBond(values)
    evaluated++
    return [score, cost, team, values]
  }

  const genericFive = new Set(ownOptions.filter(ce => unconditionalFivePercent(ce, idx)))
  const teamSignature = (team: (SlotInput | null)[], partial = false): string => {
    const lineup: string[] = []
    const ownCards: string[] = []
    const supCards: number[] = []
    for (let i = 0; i < 6; i++) {
      const s = team[i]
      if (!s) continue
      const st = s.support_type || 'own'
      for (const key of ['ce_id', 'extra_ce_id'] as const) {
        const ce = s[key]
        if (!ce) continue
        if (st !== 'own') supCards.push(ce)
        else ownCards.push(!partial && genericFive.has(ce) ? `1:${ceCosts.get(ce) || 0}` : `0:${ce}`)
      }
      const pos = partial || locked.has(i + 1) || fixedCosts.has(i) || st !== 'own' ? `0:${i}` : `1:${i >= 3 ? 1 : 0}`
      lineup.push(`${pos}:${s.id || 0}:${s.form || 0}:${st}`)
    }
    lineup.sort()
    ownCards.sort()
    supCards.sort((a, b) => a - b)
    return `${lineup.join('|')}#${ownCards.join(',')}#${supCards.join(',')}`
  }

  const rankedDistinct = (rows: CandidateTuple[], limit: number, partial = false): CandidateTuple[] => {
    const sorted = [...rows].sort((a, b) => b[0] - a[0] || a[1] - b[1])
    const seen = new Set<string>()
    const out: CandidateTuple[] = []
    for (const row of sorted) {
      const sig = teamSignature(row[2], partial)
      if (seen.has(sig)) continue
      seen.add(sig)
      out.push(row)
      if (out.length === limit) break
    }
    return out
  }

  // === Knapsack DP Solver ===
  const pruning = { inactive: 0, dominated: 0, bounded: 0, inactive_ids: [] as number[] }
  const canUseKnapsack = fixedCosts.size === 0 && (fixedOwn.size === 0 || filters.position_only === true)
  let knapsackResults: CandidateTuple[] = []
  let verified = false

  if (canUseKnapsack) {
    const lockedSupport: [number, boolean][] = []
    if (supportSlot.ce_id) lockedSupport.push([supportSlot.ce_id, true])
    if (supportSlot.extra_ce_id) lockedSupport.push([supportSlot.extra_ce_id, true])

    const allEffects = new Map<string, (StaticEffect & { ce_id: number; name: string })[]>()
    let partyOnlyOk = true
    for (const [ce, assisted] of [
      ...ownOptions.map(c => [c, false] as [number, boolean]),
      ...supportOptions.map(c => [c, true] as [number, boolean]),
      ...lockedSupport,
    ]) {
      const entries = (idx.effects.get(effectKey(ce, true, assisted)) || []).filter(e => {
        const condWearer = e.scope !== 'party' || e.wearer_traits.length > 0 || Boolean(e.wearer_trait)
        if (assisted && !supportSlot.id && condWearer) return false
        if (condWearer) partyOnlyOk = false
        return true
      })
      allEffects.set(`${ce}:${assisted ? 1 : 0}`, entries)
    }

    if (partyOnlyOk) {
      const forced = new Map<number, [number, SlotInput]>()
      for (let i = 0; i < 6; i++) {
        if (fixed[i] && i !== supportIndex && fixed[i]!.id) forced.set(fixed[i]!.id!, [i, fixed[i]!])
      }
      const frontSlots = positions.filter(i => i < 3)
      const backSlots = positions.filter(i => i >= 3)
      const supportFront = frontline && supportIndex < 3 ? 40 : 0
      const frontBase = Math.floor((base * (1000 + supportFront + (frontline ? 200 : 0))) / 1000)
      const backBase = Math.floor((base * (1000 + supportFront)) / 1000)
      const mult = teapots > 0 ? 2 : 1

      const mandatory = new Set<number>([...required, ...forced.keys()])
      const ids = [...(mandatory.size === ownCount ? mandatory : new Set([...eligible, ...forced.keys()]))].sort((a, b) => a - b)

      const supportZeroCosts = new Map(supportOptions.map(c => [c, 0]))
      const supportChains = unconditionalChains(supportOptions, supportZeroCosts, idx, true)
      const supportCombos = [...combinationsWithChains(supportOptions, supportChains, supportKeys.length)].filter(
        c => c.length === supportKeys.length
      )

      const outfitCost = (cards: number[]) => {
        let sum = 0
        let mx = 0
        for (const c of cards) {
          const p = ceCosts.get(c) || 0
          sum += p
          if (p > mx) mx = p
        }
        return grandBattle ? sum - mx : sum
      }

      const reqCeArr = [...requiredCe].sort((a, b) => a - b)
      if (supportCombos.length && outfitCost(reqCeArr) <= budget) {
        const formsBySid = new Map<number, { form: number; price: number; profile: Map<string, [number, number]> }[]>()
        const providers = new Set<number>()
        const scoringCtx = new Map<number, { earns: boolean; roles: boolean[]; eventRate: number; eventFlat: number }>()

        for (const sid of ids) {
          const st = state.get(sid)!
          if (bond15 && (st.level || 0) >= 15) providers.add(sid)
          const fe = forced.get(sid)
          const roles = fe ? [fe[0] < 3] : [true, false]
          const orig = fe ? fe[1] : originalById.get(sid)
          const eventRate = Math.trunc(orig?.event_rate || 0)
          const eventFlat = Math.trunc(orig?.event_flat || 0)
          const earns = st.cap_points != null && st.points != null && st.cap_points > st.points
          scoringCtx.set(sid, { earns, roles, eventRate, eventFlat })

          const svt = idx.servants.get(sid)!
          const dedup = new Map<string, { form: number; price: number; profile: Map<string, [number, number]> }>()
          for (const form of formsFor(sid)) {
            const traits = formTraits(svt, form, cleared)
            const profile = new Map<string, [number, number]>()
            const sigParts: string[] = []
            for (const [k, entries] of allEffects) {
              let r = 0
              let f = 0
              for (const e of entries) {
                const hit = e.groups.length
                  ? e.groups.some(g => matches(traits, g, true))
                  : matches(traits, e.partial, false)
                if (hit) {
                  r += Math.round(e.percent * 10)
                  f += e.flat_points
                }
              }
              if (r || f) {
                profile.set(k, [r, f])
                sigParts.push(`${k}=${r},${f}`)
              }
            }
            const sig = sigParts.join(';')
            const price = servantCost(svt, form)
            const prev = dedup.get(sig)
            if (!prev || price < prev.price) dedup.set(sig, { form, price, profile })
          }
          formsBySid.set(sid, [...dedup.values()])
        }

        const minProviders = [...mandatory].filter(sid => providers.has(sid)).length
        const maxProviders = Math.min(ownCount, providers.size, ownCount - [...mandatory].filter(sid => !providers.has(sid)).length)

        const cheapest = new Map<number, number>()
        let mandatoryCost = 0
        const maxCosts: number[] = []
        for (const sid of ids) {
          const forms = formsBySid.get(sid)!
          const mn = Math.min(...forms.map(f => f.price))
          const mx = Math.max(...forms.map(f => f.price))
          cheapest.set(sid, mn)
          if (mandatory.has(sid)) mandatoryCost += mn
          maxCosts.push(mx)
        }
        maxCosts.sort((a, b) => b - a)
        const maxRosterCost = maxCosts.slice(0, ownCount).reduce((a, b) => a + b, 0)

        let optional = ownOptions.filter(ce => !requiredCe.has(ce))
        const optionalPruned = new Set<number>()
        for (const ce of [PORTRAIT, ENCOUNTER]) {
          if (!optional.includes(ce)) continue
          const ceKey = `${ce}:0`
          const inactive = ids.every(sid => !scoringCtx.get(sid)!.earns || !formsBySid.get(sid)!.some(f => f.profile.has(ceKey)))
          if (inactive) optionalPruned.add(ce)
        }
        optional = optional.filter(ce => !optionalPruned.has(ce))
        pruning.inactive = optionalPruned.size
        pruning.inactive_ids = [...optionalPruned].sort((a, b) => a - b)

        const chains = unconditionalChains(optional, ceCosts, idx, false)
        const predecessor = new Map<number, number>()
        for (const ch of chains) {
          for (let i = 0; i < ch.length - 1; i++) predecessor.set(ch[i + 1], ch[i])
        }

        // Dominated combo pruning for Portrait / Encounter
        const replacements = new Map<number, number[]>()
        for (const alt of optional) {
          const entries = allEffects.get(`${alt}:0`) || []
          if (!entries.length || entries.some(e => e.groups.length || e.partial.length || e.flat_points)) continue
          const rate = entries.reduce((s, e) => s + Math.round(e.percent * 10), 0)
          for (const ce of [PORTRAIT, ENCOUNTER]) {
            if (!optional.includes(ce)) continue
            if ((ce === PORTRAIT && rate >= 50) || (ce === ENCOUNTER && rate >= 100)) {
              const arr = replacements.get(ce) || []
              arr.push(alt)
              replacements.set(ce, arr)
            }
          }
        }

        const dominatedCombo = (own: number[], supportCards: [number, boolean][], cost: number): boolean => {
          const present = new Set(own)
          for (const [ce, alts] of replacements) {
            if (!present.has(ce)) continue
            for (const alt of alts) {
              if (present.has(alt)) continue
              const pred = predecessor.get(alt)
              if (pred != null && !present.has(pred)) continue
              const deltaCost = (ceCosts.get(alt) || 0) - (ceCosts.get(ce) || 0)
              if (deltaCost > 0 && cost + deltaCost + maxRosterCost > budget) continue
              if (ce === ENCOUNTER && deltaCost <= 0) return true
              const bgKeys = [
                ...own.filter(c => c !== ce).map(c => `${c}:0`),
                ...supportCards.map(([c]) => `${c}:1`),
              ]
              let nonworse = true
              let strictMand = false
              for (const sid of ids) {
                const ctx = scoringCtx.get(sid)!
                if (!ctx.earns || (ce === ENCOUNTER && !mandatory.has(sid))) continue
                let strictAll = true
                for (const f of formsBySid.get(sid)!) {
                  const [oldRate, oldFlat] = f.profile.get(`${ce}:0`) || [0, 0]
                  const [newRate] = f.profile.get(`${alt}:0`) || [0, 0]
                  let maxRate = ctx.eventRate + 250 * maxProviders
                  for (const bk of bgKeys) maxRate += (f.profile.get(bk) || [0, 0])[0]
                  const rateDiff = Math.min(maxRate + newRate, 5000) - Math.min(maxRate + oldRate, 5000)
                  const lowBase = ctx.roles.length === 1 && ctx.roles[0] ? frontBase : backBase
                  const inc = Math.floor((lowBase * rateDiff) / 1000) - oldFlat
                  if (inc < 0) nonworse = false
                  if (mandatory.has(sid) && inc <= 0) strictAll = false
                }
                if (mandatory.has(sid) && strictAll) strictMand = true
                if (!nonworse) break
              }
              if (nonworse && (deltaCost <= 0 || strictMand)) return true
            }
          }
          return false
        }

        // Main DP loop
        let work = 0
        const maxWork = filters.verify ? 1_200_000 : 400_000
        let best: CandidateTuple[] = []
        const seen = new Map<string, number>()
        let exhausted = true

        outer: for (const extra of combinationsWithChains(optional, chains, Math.max(0, ceLimit - reqCeArr.length))) {
          const own = [...reqCeArr, ...extra].sort((a, b) => a - b)
          const cost = outfitCost(own)
          if (cost + mandatoryCost > budget) continue
          const ownKeys = own.map(c => `${c}:0`)

          const ownProfiles = new Map<number, { form: number; price: number; rate: number; flat: number; profile: Map<string, [number, number]> }[]>()
          for (const sid of ids) {
            const ctx = scoringCtx.get(sid)!
            const avail = budget - cost - mandatoryCost + (mandatory.has(sid) ? cheapest.get(sid)! : 0)
            const list: { form: number; price: number; rate: number; flat: number; profile: Map<string, [number, number]> }[] = []
            for (const f of formsBySid.get(sid)!) {
              if (f.price > avail) continue
              let rate = ctx.eventRate
              let flat = ctx.eventFlat
              for (const k of ownKeys) {
                const add = f.profile.get(k)
                if (add) { rate += add[0]; flat += add[1] }
              }
              list.push({ form: f.form, price: f.price, rate, flat, profile: f.profile })
            }
            ownProfiles.set(sid, list)
          }

          for (const supportCombo of supportCombos) {
            work += 1 + ids.length
            if (work > maxWork) { exhausted = false; break outer }
            const supportCards: [number, boolean][] = [...lockedSupport, ...supportCombo.map(c => [c, true] as [number, boolean])]
            if (dominatedCombo(own, supportCards, cost)) {
              pruning.dominated++
              continue
            }
            const supKeys = supportCards.map(([c]) => `${c}:1`)
            const comboProfiles = new Map<number, { form: number; price: number; rate: number; flat: number }[]>()
            for (const sid of ids) {
              const list: { form: number; price: number; rate: number; flat: number }[] = []
              for (const f of ownProfiles.get(sid)!) {
                let rate = f.rate
                let flat = f.flat
                for (const sk of supKeys) {
                  const add = f.profile.get(sk)
                  if (add) { rate += add[0]; flat += add[1] }
                }
                list.push({ form: f.form, price: f.price, rate, flat })
              }
              comboProfiles.set(sid, list)
            }

            for (let tp = minProviders; tp <= maxProviders; tp++) {
              const optsBySid = new Map<number, Map<boolean, Map<number, [number, number]>>>()
              const optMax: number[] = []
              let mandMax = 0
              for (const sid of ids) {
                const ctx = scoringCtx.get(sid)!
                const byPos = new Map<boolean, Map<number, [number, number]>>()
                let ceiling = 0
                for (const front of ctx.roles) {
                  const raw = front ? frontBase : backBase
                  const byPrice = new Map<number, [number, number]>()
                  for (const f of comboProfiles.get(sid)!) {
                    const gain = ctx.earns
                      ? (Math.floor((raw * (1000 + Math.min(f.rate + 250 * tp, 5000))) / 1000) + f.flat) * mult
                      : 0
                    const prev = byPrice.get(f.price)
                    if (!prev || gain > prev[0]) byPrice.set(f.price, [gain, f.form])
                    if (gain > ceiling) ceiling = gain
                  }
                  byPos.set(front, byPrice)
                }
                optsBySid.set(sid, byPos)
                if (mandatory.has(sid)) mandMax += ceiling
                else optMax.push(ceiling)
              }
              optMax.sort((a, b) => b - a)
              const ub = mandMax + optMax.slice(0, Math.max(0, ownCount - mandatory.size)).reduce((a, b) => a + b, 0)
              if (best.length >= 5 && ub < best[4][0]) {
                pruning.bounded++
                continue
              }

              // Fast 4D DP with bit-packed integer key: (spent << 12) | (nf << 8) | (nb << 4) | np
              type DpVal = { score: number; sel: [number, number, boolean][] }
              let dp = new Map<number, DpVal>([[0, { score: 0, sel: [] }]])
              for (const sid of ids) {
                const profLen = comboProfiles.get(sid)!.length
                work += dp.size * Math.max(1, profLen)
                if (work > maxWork) { exhausted = false; break outer }
                const fe = forced.get(sid)
                const isProv = providers.has(sid) ? 1 : 0
                const nextDp = mandatory.has(sid) ? new Map<number, DpVal>() : new Map<number, DpVal>(dp)
                const byPos = optsBySid.get(sid)!
                for (const [key, val] of dp) {
                  const spent = key >>> 12
                  const nf = (key >>> 8) & 0xf
                  const nb = (key >>> 4) & 0xf
                  const np = key & 0xf
                  const nprov = np + isProv
                  if (nprov > tp) continue
                  for (const [pos, byPrice] of byPos) {
                    const nnf = nf + (pos && !fe ? 1 : 0)
                    const nnb = nb + (!pos && !fe ? 1 : 0)
                    if (nnf > frontSlots.length || nnb > backSlots.length || nnf + nnb + forced.size > ownCount) continue
                    for (const [price, [gain, form]] of byPrice) {
                      const nspent = spent + price
                      if (nspent + cost > budget) continue
                      const nkey = (nspent << 12) | (nnf << 8) | (nnb << 4) | nprov
                      const nscore = val.score + gain
                      const existing = nextDp.get(nkey)
                      if (!existing || nscore > existing.score) {
                        nextDp.set(nkey, { score: nscore, sel: [...val.sel, [sid, form, pos]] })
                      }
                    }
                  }
                }
                dp = nextDp
                if (!dp.size) break
              }

              const feasible: { score: number; spent: number; sel: [number, number, boolean][] }[] = []
              for (const [key, val] of dp) {
                const spent = key >>> 12
                const nf = (key >>> 8) & 0xf
                const nb = (key >>> 4) & 0xf
                const np = key & 0xf
                if (np === tp && val.sel.length && own.length <= nf + nb + forced.size + (grandBattle || ceLimit > 5 ? 1 : 0)) {
                  feasible.push({ score: val.score, spent, sel: val.sel })
                }
              }
              feasible.sort((a, b) => b.score - a.score || a.spent - b.spent)
              for (const item of feasible.slice(0, 5)) {
                const team: (SlotInput | null)[] = fixed.map(s => (s ? { ...s } : null))
                let fi = 0
                let bi = 0
                for (const [sid, form, pos] of item.sel) {
                  const fe = forced.get(sid)
                  const idxSlot = fe ? fe[0] : pos ? frontSlots[fi++] : backSlots[bi++]
                  const orig = originalById.get(sid)
                  team[idxSlot] = {
                    ...(team[idxSlot] || { event_rate: orig?.event_rate || 0, event_flat: orig?.event_flat || 0 }),
                    id: sid,
                    support_type: 'own',
                    form,
                  }
                }
                for (let k = 0; k < supportKeys.length; k++) {
                  const sKey = supportKeys[k]
                  team[supportIndex] = { ...team[supportIndex]!, [sKey]: supportCombo[k] }
                  if (sKey === 'extra_ce_id') team[supportIndex]!.grand = true
                }
                const occupied = [0, 1, 2, 3, 4, 5].filter(i => team[i] && i !== supportIndex)
                const freeCard = grandBattle && own.length ? own.reduce((a, b) => ((ceCosts.get(b) || 0) > (ceCosts.get(a) || 0) ? b : a), own[0]) : null
                if (freeCard != null && occupied.length) {
                  team[occupied[0]] = { ...team[occupied[0]]!, extra_ce_id: freeCard, extra_mlb: true, grand: true }
                }
                const paidCards = own.filter(c => c !== freeCard)
                for (let j = 0; j < paidCards.length; j++) {
                  const slotIdx = occupied[j % occupied.length]
                  team[slotIdx] = j < occupied.length
                    ? { ...team[slotIdx]!, ce_id: paidCards[j], mlb: true }
                    : { ...team[slotIdx]!, extra_ce_id: paidCards[j], extra_mlb: true, grand: true }
                }
                const sig = teamSignature(team)
                const finalCost = item.spent + cost
                if (!seen.has(sig) || finalCost < seen.get(sig)!) {
                  const measured = measure(team)
                  if (measured) {
                    if (seen.has(sig)) best = best.filter(r => teamSignature(r[2]) !== sig)
                    seen.set(sig, measured[1])
                    best.push(measured)
                  }
                }
              }
              best.sort((a, b) => b[0] - a[0] || a[1] - b[1])
              if (best.length > 20) best.length = 20
            }
          }
        }
        knapsackResults = best
        verified = exhausted
      } else {
        verified = true
      }
    }
  }

  // === Beam Search Fallback (if knapsack wasn't used or didn't exhaust) ===
  let beamResults: CandidateTuple[] = []
  if (!verified) {
    const width = 32
    const baseline = fixed.map(s => (s ? { ...s } : null))
    const start = measure(baseline)
    let beam: CandidateTuple[] = start ? [start] : []
    const servantBeams: CandidateTuple[] = []
    for (let step = 0; step < positions.length; step++) {
      const idxSlot = positions[step]
      const rem = positions.length - step - 1
      const expanded: CandidateTuple[] = []
      for (const row of beam) {
        const team = row[2]
        const sel = new Set<number>()
        for (const s of team) if (s && (s.support_type || 'own') === 'own' && s.id) sel.add(s.id)
        const missing = [...required].filter(sid => !sel.has(sid))
        if (!missing.length && sel.size) servantBeams.push(row)
        const cands = missing.length > rem ? missing : eligible
        for (const sid of cands) {
          if (sel.has(sid)) continue
          const orig = originalById.get(sid)
          for (const form of formsFor(sid)) {
            const next = team.slice()
            next[idxSlot] = { id: sid, support_type: 'own', form, ce_id: 0, event_rate: orig?.event_rate || 0, event_flat: orig?.event_flat || 0 }
            const res = measure(next)
            if (res) expanded.push(res)
          }
        }
      }
      beam = rankedDistinct(expanded, width, true)
    }
    servantBeams.push(...beam)
    const viable = rankedDistinct(
      servantBeams.filter(r => {
        const sel = new Set<number>()
        for (const s of r[2]) if (s && (s.support_type || 'own') === 'own' && s.id) sel.add(s.id)
        return sel.size > 0 && [...required].every(sid => sel.has(sid))
      }),
      width,
      true
    )

    const supportZeroCosts = new Map(supportOptions.map(c => [c, 0]))
    const supportChains = unconditionalChains(supportOptions, supportZeroCosts, idx, true)
    const supportCombos = [...combinationsWithChains(supportOptions, supportChains, supportKeys.length)].filter(
      c => c.length === supportKeys.length
    )

    const assignOwnSet = (team: (SlotInput | null)[], cards: number[]): (SlotInput | null)[] | null => {
      const occupied = [0, 1, 2, 3, 4, 5].filter(i => i !== supportIndex && team[i] && (team[i]!.support_type || 'own') === 'own')
      const paidSlots = occupied.filter(i => !fixedCosts.has(i))
      const canExtra = grandBattle || ceLimit > 5
      if (cards.length > paidSlots.length + (canExtra ? 1 : 0)) return null
      const next = team.map(s => (s ? { ...s } : null))
      const remaining = [...cards].sort((a, b) => a - b)
      if (canExtra && remaining.length && (grandBattle || remaining.length > paidSlots.length)) {
        const freeCe = grandBattle
          ? remaining.reduce((a, b) => ((ceCosts.get(b) || 0) > (ceCosts.get(a) || 0) ? b : a), remaining[0])
          : remaining[remaining.length - 1]
        remaining.splice(remaining.indexOf(freeCe), 1)
        next[occupied[0]] = { ...next[occupied[0]]!, extra_ce_id: freeCe, extra_mlb: true, grand: true }
      }
      for (let i = 0; i < remaining.length; i++) {
        next[paidSlots[i]] = { ...next[paidSlots[i]]!, ce_id: remaining[i], mlb: true }
      }
      return next
    }

    const active = new Map<string, { row: CandidateTuple; baseTeam: (SlotInput | null)[]; cards: number[]; last: number }>()
    for (const cur of viable) {
      for (const sc of supportCombos) {
        const supTeam = cur[2].map(s => (s ? { ...s } : null))
        for (let k = 0; k < supportKeys.length; k++) {
          supTeam[supportIndex] = { ...supTeam[supportIndex]!, [supportKeys[k]]: sc[k], mlb: true, extra_mlb: true }
          if (supportKeys[k] === 'extra_ce_id') supTeam[supportIndex]!.grand = true
        }
        const reqArr = [...requiredCe]
        const assigned = assignOwnSet(supTeam, reqArr)
        const measured = assigned ? measure(assigned) : null
        if (measured) active.set(teamSignature(measured[2], true), { row: measured, baseTeam: supTeam, cards: reqArr, last: 0 })
      }
    }

    let nodes = [...active.values()]
    while (nodes.length) {
      const topRows = rankedDistinct(nodes.map(n => n.row), width, true)
      beamResults = rankedDistinct([...beamResults, ...topRows], width)
      const bySig = new Map(nodes.map(n => [teamSignature(n.row[2], true), n]))
      const nextNodes: typeof nodes = []
      for (const r of topRows) {
        const node = bySig.get(teamSignature(r[2], true))
        if (!node || node.cards.length + fixedCosts.size >= ceLimit) continue
        for (const ce of ownOptions) {
          if (ce <= node.last || node.cards.includes(ce)) continue
          const cards = [...node.cards, ce]
          const assigned = assignOwnSet(node.baseTeam, cards)
          const cand = assigned ? measure(assigned) : null
          if (cand) nextNodes.push({ row: cand, baseTeam: node.baseTeam, cards, last: ce })
        }
      }
      nodes = nextNodes
    }
  }

  const combined = rankedDistinct(
    [...knapsackResults, ...beamResults].filter(row => {
      const sel = new Set<number>()
      for (const s of row[2]) if (s && (s.support_type || 'own') === 'own' && s.id) sel.add(s.id)
      const eq = ownEquips(row[2])
      return sel.size > 0 && [...required].every(sid => sel.has(sid)) && [...requiredCe].every(c => eq.has(c))
    }),
    5
  )

  const labels = idx.bundle.traitLabels
  const results = combined.map(([score, cost, team, perRun]) => {
    const party = parseParty(team, idx, snapshot)
    const report: unknown[] = []
    for (const wearer of party) {
      const slot = team[wearer.index]!
      for (const [ceKey, extra] of [['ce_id', false], ['extra_ce_id', true]] as const) {
        const ce = slot[ceKey]
        if (!ce) continue
        const matchedEffects = wearer.effects.filter(e => e.extra === extra)
        const conditions = matchedEffects
          .map(e => {
            const alts = e.groups.length ? e.groups : e.partial.map(t => [t])
            return alts.length ? bondConditionLabel(alts, labels) : ''
          })
          .filter(Boolean)
        const without = party.map(row =>
          row === wearer ? { ...row, effects: row.effects.filter(e => e.extra !== extra) } : row
        )
        const baseRows = activeBand(without, state, base, teapots > 0, frontline, bond15)
        const baseMap = new Map(baseRows.map(r => [r.id, effectiveGain(r)]))
        const targets = perRun
          .filter(row => row.effects.some(e => e.position === wearer.index && e.extra === extra && e.ce_id === ce))
          .map(row => ({ name: row.name, points: effectiveGain(row) - (baseMap.get(row.id) || 0) }))
        report.push({
          id: ce,
          wearer: wearer.name,
          support: wearer.support,
          mlb: true,
          points: targets.reduce((s, t) => s + t.points, 0),
          targets,
          conditions: [...new Set(conditions)],
          generic_five: !wearer.support && unconditionalFivePercent(ce, idx),
          free_extra: grandBattle && extra && !wearer.support,
        })
      }
    }
    return {
      score,
      cost,
      support_cost: 0,
      slots: team,
      per_run: perRun,
      equips: report,
    }
  })

  const bestScore = results[0]?.score ?? null
  const exactStatus = verified ? (bestScore == null ? 'infeasible' : 'optimal') : 'unresolved'
  return {
    results,
    evaluated,
    truncated: exactStatus !== 'optimal',
    method: verified ? 'knapsack' : 'hybrid',
    proof: {
      status: exactStatus,
      upper_bound: exactStatus === 'optimal' ? bestScore : null,
      absolute_gap: exactStatus === 'optimal' ? 0 : null,
    },
    pruning,
    objective: '首场全队理论羁绊合计（不按距上限剩余点数截断）',
  }
}
