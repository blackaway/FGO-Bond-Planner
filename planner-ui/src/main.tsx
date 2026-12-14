import {createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {createRoot} from 'react-dom/client'
import {appleKeys, appleRecovery, planAppleUse} from './apple-plan'
import './style.css'

type Character = {id: number; name: string | null; forms: Record<string, string>;
  form_bond_equips?: Record<string, number[]>;
  form_bond_traits?: Record<string, string[]>;
  face?: string | null; class_id?: number | null; rarity?: number | null; collection_no?: number | null; distinct_forms?: boolean}
type Progress = Omit<Character, 'id'> & {
  servant_id: number; level: number | null; points: number | null; unlocked_cap: number | null;
  remaining: number | null; remaining_to_10: number | null; current_threshold?: number | null;
  next_threshold?: number | null; at_cap: boolean | null; growth_max: number; case: number | null
}
type Snapshot = {
  id: number; region: 'CN' | 'JP'; source_time: number | null; roster: Progress[];
  cost_max?: number | null;
  ap_max?: number | null;
  planning_inventory?: Record<string, number | null> | null;
  owned_equips: Record<number, number> | null; name?: string
}
type LocalUser = {id: number; name: string; snapshot_id: number | null; is_demo?: boolean}
type UserState = {users: LocalUser[]; selected_user_id: number | null; snapshot: Snapshot | null}
type GameDataStatus = {
  running: boolean; checked_at: string | null; updated_at: string | null; error: string | null;
  images?: {done: number; total: number; failed: number} | null;
  images_running?: boolean; images_error?: string | null;
  stage?: string; detail?: string
}
type Slot = {
  id: number; support_type: 'own' | 'friend' | 'guest'; form: number;
  ce_id: number; mlb: boolean; event_rate: number; event_flat: number;
  grand?: boolean; extra_ce_id?: number; extra_mlb?: boolean
  anonymous_support?: boolean
}
type Scenario = {
  snapshot_id: number; quest: {base: number; ap: number; seconds: number}; slots: (Slot | null)[];
  goals: {id: number; level: number}[]; teapots: number; lanterns: number; great_lanterns: number;
  frontline: boolean; bond15: boolean
}
type Effect = {label: string; rate: number; flat: number}
type Gain = {
  id: number; name: string; base: number; position_rate: number; after_position: number;
  total_rate: number; after_rates: number; flat: number; multiplier: number;
  theoretical: number; credited: number | null; effects: Effect[]
}
type Stage =
  | {kind: 'unlock'; id?: number; name: string; level: number; item: string}
  | {kind: 'run'; runs: number; end_run: number; ap: number; seconds: number; teapot: boolean;
     events: string[]; servants: {id: number; name: string; credited: number | null}[]}
type Result = {
  status: 'complete' | 'blocked' | 'preview'; reason: string | null; per_run: Gain[];
  stages: Stage[]; runs: number; ap: number; seconds: number; teapots_used: number; cap_model: string
}
type Saved = {id: number; name: string}
type Equip = {id: number; name: string; face?: string | null; support_allowed?: boolean; bond_effect?: string}
type Filters = {
  cost: number; classes: number[];
  required_servants: number[]; required_forms: Record<string, number>; excluded_servants: number[]; allow_capped_servants: number[]; required_equips: number[];
  excluded_equips: number[]; support_ce: number; extra_support_ce: number; excluded_support: number[];
  verify: boolean; grand_battle: boolean
}
type Recommendation = {
  score: number; cost: number; support_cost: number; slots: (Slot | null)[]; per_run: Gain[];
  equips: {id: number; wearer: string; support: boolean; mlb: boolean; points: number;
    conditions: string[]; targets: {name: string; points: number}[]; generic_five?: boolean; free_extra?: boolean}[];
}
type SearchResult = {results: Recommendation[]; evaluated: number; truncated: boolean;
  proof?: {status: string; upper_bound: number | null; absolute_gap: number | null};
  pruning?: {inactive: number; dominated: number; bounded: number}}
type SearchRequest = {snapshot_id: number; scenario: Scenario;
  filters: Filters & {count: number; equip_count: number; locked: number[]; position_only: boolean}}
const defaultFilters: Filters = {
  cost: 114, classes: [], required_servants: [], required_forms: {},
  excluded_servants: [], allow_capped_servants: [], required_equips: [], excluded_equips: [],
  support_ce: 0, extra_support_ce: 0, excluded_support: [], verify: false, grand_battle: false
}
const isAnonymousSupport = (slot: Slot | null) =>
  slot?.support_type === 'friend' && slot.id === 0 && slot.anonymous_support !== false
const hasSlot = (slot: Slot | null) => !!slot && (
  slot.id > 0 || isAnonymousSupport(slot) || slot.support_type === 'friend' && !!(slot.ce_id || slot.extra_ce_id)
)
const classOptions = [
  [1, '剑阶'], [2, '弓阶'], [3, '枪阶'], [4, '骑阶'], [5, '术阶'], [6, '杀阶'], [7, '狂阶'],
  [8, '盾阶'], [9, '裁定者'], [10, '他人格'], [11, '复仇者'], [23, '月之癌'], [25, '降临者'],
  [28, '伪装者'], [33, '兽阶']
].map(([id, name]) => ({id: Number(id), name: String(name)}))
const className = (id?: number | null) => classOptions.find(option => option.id === id)?.name || '职阶未知'
const stateNames = ['低于 10 级', '10–14 级 · 已满', '10–14 级 · 未满', '15 级 · 已满', '15 级 · 未满', '16 级']

const fmt = (value: number | null | undefined) => value == null ? '未知' : value.toLocaleString('zh-CN')
const bondTargetRemaining = (row: Pick<Partial<Progress>, 'level' | 'remaining_to_10' | 'remaining'>) => row.level == null || row.level >= 16
  ? null : row.level < 10 ? row.remaining_to_10 : row.remaining
const rosterSortOptions = [
  {id: 'collection_no', name: '图鉴编号'},
  {id: 'rarity', name: '星级'},
  {id: 'level', name: '羁绊等级'},
  {id: 'points', name: '累计羁绊'},
  {id: 'remaining', name: '距目标羁绊'},
] as const
type RosterSort = typeof rosterSortOptions[number]['id']

function NextBondRuns({progress, gain}: {progress?: Progress; gain: Gain}) {
  if (progress?.level == null) return <small>下一级场次未知</small>
  if (progress.level >= 16 || (progress.growth_max > 0 && progress.level >= progress.growth_max))
    return <small>已达最高羁绊等级</small>
  const next = Math.max(10, progress.level + 1)
  const remaining = bondTargetRemaining(progress)
  if (remaining == null) return <small>至羁绊 {next} 的场次未知</small>
  const cap = progress.unlocked_cap
  const label = `至羁绊 ${next} · 差 ${fmt(remaining)}`
  if (cap != null && next > cap) return <small>{label} · 需先解锁</small>
  if (gain.credited == null) return <small>{label} · 场次未知</small>
  if (gain.credited <= 0) return <small>{label} · 当前无入账</small>
  return <small title="按本队当前单场羁绊收益估算">{label} · <strong>约 {fmt(Math.ceil(remaining / gain.credited))} 场</strong></small>
}
const lanternIcon = new URL('./assets/items/1000.png', import.meta.url).href
const appleItems = [
  ['gold_apple', '金苹果', new URL('./assets/items/100.png', import.meta.url).href],
  ['silver_apple', '银苹果', new URL('./assets/items/101.png', import.meta.url).href],
  ['blue_apple', '蓝苹果', new URL('./assets/items/104.png', import.meta.url).href],
  ['copper_apple', '铜苹果', new URL('./assets/items/102.png', import.meta.url).href],
] as const
const planningItems = [
  ...appleItems,
  ['lantern', '梦火', lanternIcon],
  ['great_lantern', '大梦火', new URL('./assets/items/1001.png', import.meta.url).href],
] as const

function AppleEstimate({ap, account}: {ap: number; account: Snapshot}) {
  if (ap <= 0) return <section className="apple-estimate"><h3>苹果用量</h3><p>已计算的场次无需苹果。</p></section>
  const recovery = appleRecovery(account.ap_max)
  const inventory = account.planning_inventory
  const plan = inventory && planAppleUse(ap, inventory, account.ap_max)
  const total = plan ? appleKeys.reduce((sum, key) => sum + plan.counts[key], 0) : null
  return <section className="apple-estimate" aria-label="苹果用量">
    <h3>{plan ? `苹果用量 · ${fmt(total)} 个` : '苹果用量估算'}</h3>
    <p className="hint">{plan ? '按计划总 AP 和库存估算。' : '库存或体力上限不完整，以下为单独使用各类苹果的估算。'}
      {' '}未扣除当前体力和自然恢复。</p>
    <dl className="apple-estimate-items">
      {appleItems.map(([key, name, icon]) => {
        const refill = recovery[key]
        const count = plan ? plan.counts[key] : refill == null ? null : Math.ceil(ap / refill)
        return <div key={key}><dt><img src={icon} width={26} height={26} alt=""/>{name}</dt>
          <dd>{count == null ? '未知' : `${fmt(count)} 个`}</dd></div>
      })}
    </dl>
    {!!plan?.shortage && <p className="hint">现有苹果全部使用后仍缺 {fmt(plan.shortage)} AP。</p>}
    {!!plan?.surplus && <p className="hint">使用后剩余 {fmt(plan.surplus)} AP。</p>}
  </section>
}

type DesktopWebView = {
  postMessage: (message: string) => void
  addEventListener?: (type: 'message', listener: (event: {data: unknown}) => void) => void
  removeEventListener?: (type: 'message', listener: (event: {data: unknown}) => void) => void
}
const getDesktopWebView = (): DesktopWebView | null =>
  (window as unknown as {chrome?: {webview?: DesktopWebView}}).chrome?.webview ?? null
const emptySlot = (): Slot => ({
  id: 0, support_type: 'own', form: 0, ce_id: 0, mlb: false, event_rate: 0, event_flat: 0,
  grand: false, extra_ce_id: 0, extra_mlb: false
})
const defaultQuestBond = 855
const newScenario = (snapshot: Snapshot): Scenario => ({
  snapshot_id: snapshot.id, quest: {base: defaultQuestBond, ap: 0, seconds: 0}, slots: Array(6).fill(null),
  goals: [], teapots: 0, lanterns: 0, great_lanterns: 0, frontline: true, bond15: true
})

const STANDALONE = (import.meta as unknown as {env?: {VITE_STANDALONE?: string}}).env?.VITE_STANDALONE === '1'
if (STANDALONE && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => {}) })
}

async function api<T>(path: string, payload?: unknown): Promise<T> {
  if (STANDALONE) {
    const {localApi} = await import('./engine/local_api')
    return localApi<T>(path, payload)
  }
  const response = await fetch(path, payload === undefined ? undefined : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(data?.error || `请求失败（${response.status}）`)
  return data as T
}

function Count({label, value, onChange, max, step = 1}: {
  label: string; value: number; onChange: (value: number) => void; max: number; step?: number
}) {
  return <label className="field">{label}<input type="number" min={0} max={max} step={step} value={value}
    onFocus={event => event.currentTarget.select()}
    onChange={event => onChange(Math.min(max, Math.max(0, Number(event.currentTarget.value))))}/></label>
}

function Portrait({face, priority = false}: {face?: string | null; priority?: boolean}) {
  const [failed, setFailed] = useState<string | null>(null)
  const path = face?.replace(/^https:\/\/static\.atlasacademy\.io\/(?=(CN|JP)\/(Faces|EquipFaces)\/)/, '/image-cache/')
  return <span className="portrait" aria-hidden="true">
    {path && path !== failed ? <img src={path} alt="" loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'low'} decoding="async" referrerPolicy="no-referrer"
      onError={() => setFailed(path)} /> : '◇'}
  </span>
}

function AccountEditor({account, userId, row, onClose, onSaved}: {
  account: Snapshot; userId: number; row: Progress; onClose: () => void; onSaved: (snapshot: Snapshot) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [level, setLevel] = useState(row.level == null ? '' : String(row.level))
  const [remaining, setRemaining] = useState(row.remaining == null ? '' : String(row.remaining))
  const [cap, setCap] = useState(row.unlocked_cap == null ? '' : String(row.unlocked_cap))
  const nextLevel = level !== '' && cap !== '' && Number(level) < Number(cap) ? Number(level) + 1 : null
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => { dialog.current?.showModal() }, [])

  async function save() {
    setSaving(true)
    setError('')
    try {
      onSaved(await api<Snapshot>(`/api/users/${userId}/bond`, {
        snapshot_id: account.id, id: row.servant_id, level: Number(level),
        remaining: nextLevel == null ? null : Number(remaining), cap: Number(cap),
      }))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSaving(false)
    }
  }

  const title = `修改羁绊 · ${row.name || row.servant_id}`
  return <dialog className="picker-dialog account-editor" ref={dialog} aria-label={title}
    onClose={onClose} onCancel={event => { if (saving) event.preventDefault() }}>
    <form onSubmit={event => { event.preventDefault(); void save() }}>
      <div className="section-header"><h2>{title}</h2>
        <button type="button" className="button secondary" disabled={saving} onClick={() => dialog.current?.close()}>取消</button>
      </div>
        <label className="field">当前羁绊等级<input type="number" min={0} max={cap || Math.min(16, row.growth_max)}
          step={1} required value={level} onChange={event => {
            setLevel(event.target.value)
            setRemaining(event.target.value !== '' && Number(event.target.value) === row.level && row.remaining != null
              ? String(row.remaining) : '')
          }}/></label>
        {nextLevel != null && <label className="field">距羁绊 {nextLevel} 所需点数
          <input type="text" inputMode="numeric" required
            value={remaining.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
            onChange={event => {
              const digits = event.target.value.replace(/[,，]/g, '')
              if (/^\d*$/.test(digits)) setRemaining(digits)
            }}/></label>}
        <label className="field">已解锁上限<input type="number" min={1} max={Math.min(16, row.growth_max)} step={1}
          required value={cap} onChange={event => setCap(event.target.value)}/></label>
        {nextLevel != null && <p className="hint">填写 0 表示已达到羁绊 {nextLevel}。</p>}
      {error && <p className="message error" role="alert">{error}</p>}
      <button className="button primary" type="submit" disabled={saving}>{saving ? '正在保存…' : '保存到本机'}</button>
    </form>
  </dialog>
}

const BondEquipContext = createContext<Equip[]>([])

function bondEquipSignature(ids: number[]) {
  return [...new Set(ids)].sort((a, b) => a - b).join(',')
}

function groupBondForms(character: Pick<Character, 'forms' | 'form_bond_equips'>, preferred?: number) {
  const groups = new Map<string, {id: number; names: string[]; ids: number[]}>()
  const forms = Object.entries(character.forms)
  if (preferred != null) forms.sort(([a], [b]) => Number(b === String(preferred)) - Number(a === String(preferred)))
  for (const [key, name] of forms) {
    const ids = character.form_bond_equips?.[key]
    const signature = ids ? bondEquipSignature(ids) : `form:${key}`
    const group = groups.get(signature) ?? {id: Number(key), names: [], ids: ids ?? []}
    group.names.push(key === String(preferred) ? `${name}（当前）` : name)
    groups.set(signature, group)
  }
  return [...groups.values()]
}

function hasDifferentBondForms(character: Character) {
  return groupBondForms(character).length > 1
}

function ServantPortrait({character, priority, form}: {
  character?: Pick<Character, 'name' | 'face' | 'forms' | 'form_bond_equips'>
  priority?: boolean
  form?: number
}) {
  const equips = useContext(BondEquipContext)
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  if (!character) return <Portrait priority={priority}/>
  const groups = open ? groupBondForms(character, form) : []
  return <>
    <button type="button" className="servant-portrait-button" aria-label={`查看${character.name ?? '从者'}的特性加成礼装`}
      onClick={() => { setOpen(true); dialog.current?.showModal() }}>
      <Portrait face={character.face} priority={priority}/>
    </button>
    <dialog className="picker-dialog" ref={dialog} aria-label="特性加成礼装" onClose={event => {
      event.stopPropagation()
      setOpen(false)
    }}>
      {open && <>
        <div className="section-header"><h2>{character.name} · 特性加成礼装</h2>
          <button type="button" className="button secondary" onClick={() => dialog.current?.close()}>关闭</button></div>
        <p>按灵基或灵衣显示命中的礼装。装备者与助战条件仍需在编队中满足。</p>
        <div className="servant-list-scroll">
          {groups.map(({id, ids, names}) => {
            const cards = equips.filter(ce => ids.includes(ce.id))
            return <section key={id}><h3>{names.join(' / ')}</h3>
              {cards.length ? <ul className="bond-equip-list">{cards.map(ce =>
                <li key={ce.id}><Portrait face={ce.face}/><EquipChoiceText name={ce.name} effect={ce.bond_effect}/></li>)}</ul>
                : <p>无匹配的特性加成礼装</p>}
            </section>
          })}
        </div>
      </>}
    </dialog>
  </>
}

function ClassIcon({id, label = '', selected = true}: {id: number; label?: string; selected?: boolean}) {
  const [failed, setFailed] = useState(false)
  const allIcon = selected ? new URL('./assets/classes/all.webp', import.meta.url)
    : new URL('./assets/classes/all-bronze.webp', import.meta.url)
  const classIcon = selected ? new URL(`./assets/classes/${id}.png`, import.meta.url)
    : new URL(`./assets/classes/bronze-${id}.webp`, import.meta.url)
  const src = (id === 0 ? allIcon : classIcon).href
  return !failed ? <img className="choice-class-icon"
    src={src} alt={label}
    onError={() => setFailed(true)}/> : null
}

function FormTraits({character, form}: {character: Character; form: string}) {
  const traits = character.form_bond_traits?.[form]
  if (!traits?.length) return <small>无匹配的羁绊加成特性</small>
  return <span className="trait-tags">{traits.map((trait, index) =>
    <span key={index} className="trait-hit" title="命中羁绊加成礼装条件">✓ {trait}</span>
  )}</span>
}

function Choices<T extends string | number>({label, options, value, onChange, searchable, classIcons, disabled}: {
  label: string; options: {id: T; name: string | null; face?: string | null; detail?: ReactNode; bond_effect?: string}[]; value: T | null;
  onChange: (value: T) => void; searchable?: boolean; classIcons?: boolean; disabled?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const selected = options.find(option => option.id === value)
  const buttons = (rows: typeof options) => rows.map(row =>
    <button type="button" key={row.id} className={classIcons ? 'class-icon-button' : searchable ? 'picker-option' : 'chip'}
      disabled={disabled}
      aria-pressed={value === row.id} onClick={() => {onChange(row.id); dialog.current?.close()}}>
      {classIcons && <ClassIcon id={Number(row.id)} label={row.name ?? String(row.id)} selected={value === row.id}/>}
      {row.face && <Portrait face={row.face}/>}
      {row.bond_effect ? <EquipChoiceText name={row.name || String(row.id)} effect={row.bond_effect}/>
        : classIcons ? null : row.name || row.id}
      {row.detail}</button>)
  return <div className="field choice-field" role="group" aria-label={label}>
    <span>{label}</span>
    {searchable ? <>
      <button type="button" className="button secondary picker-trigger" disabled={disabled} aria-label={`${label} · ${selected?.name || '选择'}`}
        onClick={() => {setQuery(''); dialog.current?.showModal()}}>
        {selected?.face && <Portrait key={selected.id} face={selected.face} priority/>}
        {selected?.bond_effect ? <EquipChoiceText name={selected.name || String(selected.id)} effect={selected.bond_effect}/>
          : selected?.name || '选择'}
      </button>
      <dialog className="picker-dialog" ref={dialog} aria-label={label}>
        <div className="section-header"><h2>{label}</h2><button type="button" className="button secondary"
          onClick={() => dialog.current?.close()}>关闭</button></div>
        <label className="field">搜索<input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder="名称或编号"/></label>
        <div className="picker-grid">{buttons(options.filter(row =>
          String(row.name ?? row.id).toLowerCase().includes(query.trim().toLowerCase()) || String(row.id).includes(query.trim())))}</div>
      </dialog>
    </> : <div className="chips choice-buttons">{buttons(options)}</div>}
  </div>
}

const rarityOptions = [{id: -1, name: '全部'}, ...[0, 1, 2, 3, 4, 5].map(id => ({id, name: `${id} 星`}))];
const jobOptions = [{id: 0, name: '全部'}, ...classOptions]

type CharacterOption = Character & Partial<Progress>
const pickerSortOptions = rosterSortOptions.filter(option => option.id !== 'points')
type PickerSort = typeof pickerSortOptions[number]['id']

function CharacterMeta({row}: {row: CharacterOption}) {
  const remaining = bondTargetRemaining(row)
  return <><small>{row.class_id != null && <ClassIcon id={row.class_id} label={className(row.class_id)}/>} {row.rarity != null &&
    <span className="rarity-stars" aria-label={`${row.rarity} 星`}>{'★'.repeat(row.rarity) || '☆'}</span>}</small>
    {row.level != null && <small>羁绊 {row.level}{row.at_cap ? ' · 已满' : ''}</small>}
    {row.level != null && remaining != null && <small>距羁绊 {Math.max(10, row.level + 1)} · {fmt(remaining)}</small>}</>
}

function CharacterOptions({options, onSelect, classScope = [], emptyLabel = '没有符合条件的从者。'}: {
  options: CharacterOption[]; onSelect: (id: number) => void; classScope?: number[]; emptyLabel?: string
}) {
  const [query, setQuery] = useState('')
  const [jobs, setJobs] = useState<number[]>([...classScope])
  const [rarity, setRarity] = useState(-1)
  const [bondState, setBondState] = useState(0)
  const [sort, setSort] = useState<PickerSort>('rarity')
  const [descending, setDescending] = useState(true)
  const search = query.trim().toLowerCase()
  const sortValue = (row: CharacterOption) => sort === 'remaining' ? bondTargetRemaining(row) : row[sort]
  const shown = options.filter(row => {
    return (!jobs.length || (row.class_id != null && jobs.includes(row.class_id))) &&
      (rarity < 0 || row.rarity === rarity) && (bondState === 0 || (row.case ?? -1) === bondState) &&
      (!search || [row.name, row.id, row.collection_no].some(value => String(value ?? '').toLowerCase().includes(search)))
  }).sort((a, b) => {
    const first = sortValue(a)
    const second = sortValue(b)
    const order = first == null || second == null ? Number(first == null) - Number(second == null)
      : descending ? second - first : first - second
    return order || (a.collection_no ?? Infinity) - (b.collection_no ?? Infinity) || a.id - b.id
  })
  const groups = new Map<string, CharacterOption[]>()
  for (const row of shown) {
    const heading = row.id < 0 && (sort === 'rarity' || sort === 'level') ? '匿名助战'
      : sort === 'rarity' ? row.rarity == null ? '星级未知' : `${row.rarity} 星`
      : sort === 'level' ? row.level == null ? '羁绊等级未知' : row.level < 10 ? '羁绊 10 级以下' : '羁绊 10 级及以上'
      : ''
    const group = groups.get(heading)
    if (group) group.push(row)
    else groups.set(heading, [row])
  }
  return <>
      <div className="picker-filters">
        <label className="field">搜索<input autoFocus value={query} onChange={e => setQuery(e.target.value)}
          placeholder="从者名、图鉴编号或 ID"/></label>
        <details className="character-picker-filters"><summary>筛选与排序</summary>
        <div className="character-picker-controls">
          <Choices label="星级" options={rarityOptions} value={rarity} onChange={setRarity}/>
          <Choices label="羁绊状态" options={[{id: 0, name: '全部'},
            ...stateNames.map((name, index) => ({id: index + 1, name})), {id: -1, name: '未知'}]}
            value={bondState} onChange={setBondState}/>
          <Choices label="排序依据" options={pickerSortOptions} value={sort} onChange={setSort}/>
          <Choices label="顺序" options={[{id: 'asc', name: '升序'}, {id: 'desc', name: '降序'}]}
            value={descending ? 'desc' : 'asc'} onChange={order => setDescending(order === 'desc')}/>
        </div>
        <fieldset className="class-filter"><legend>职阶</legend>
          {!classScope.length && <button type="button" className="class-icon-button" aria-pressed={!jobs.length}
            onClick={() => setJobs([])}><ClassIcon id={0} label="全部" selected={!jobs.length}/></button>}
          {classOptions.filter(row => !classScope.length || classScope.includes(row.id)).map(row =>
            <button type="button" className="class-icon-button" key={row.id} aria-pressed={jobs.includes(row.id)}
              onClick={() => setJobs(current => {
                const next = current.includes(row.id) ? current.filter(id => id !== row.id) : [...current, row.id]
                return next.length ? next : [...classScope]
              })}><ClassIcon id={row.id} label={row.name} selected={jobs.includes(row.id)}/></button>)}
        </fieldset>
        </details>
      </div>
      {groups.size ? <div className="servant-list-scroll character-picker-results">
        {[...groups].map(([heading, rows]) => <section key={heading} aria-label={heading || '从者列表'}>
          {heading && <h3>{heading}</h3>}
          <div className="picker-grid">{rows.map(row => <div key={row.id} className="servant-picker-card">
            {row.id > 0 && <ServantPortrait character={row}/>}
            <button type="button" className="picker-option" onClick={() => onSelect(row.id)}><span><b>{row.name || row.id}</b>
              {row.collection_no != null && <small>图鉴 No. {row.collection_no}</small>}
              {row.id >= 0 && <CharacterMeta row={row}/>}</span>
          </button></div>)}</div>
        </section>)}
      </div> : <p className="hint">{options.length ? '没有符合条件的从者。' : emptyLabel}</p>}
  </>
}

function CharacterPicker({label, options, value, onChange, compact, classScope = []}: {
  label: string; options: CharacterOption[]; value?: number; onChange: (id: number) => void; compact?: boolean; classScope?: number[]
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const selected = options.find(row => row.id === value)
  return <div className={compact ? 'add-picker' : 'field'}>
    {!compact && label}<div className={selected ? 'servant-picker-card' : undefined}>{selected && <ServantPortrait character={selected} priority/>}<button type="button" aria-label={compact ? `添加${label}` : undefined}
      className="button secondary picker-trigger" onClick={() => {
      setOpen(true); dialog.current?.showModal()
    }}> 
      {compact ? '＋ 添加' : selected?.name || (value === undefined ? '添加从者' : '选择从者')}</button></div>
    <dialog className="picker-dialog" ref={dialog} aria-label={label} onClose={event => {
      if (event.target === event.currentTarget) setOpen(false)
    }}>
      <div className="section-header"><h2>{label}</h2>
        <button type="button" className="button secondary" onClick={() => dialog.current?.close()}>关闭</button></div>
      {value ? <button type="button" className="button secondary" onClick={() => {
        onChange(0); dialog.current?.close()
      }}>清除此位置</button> : null}
      {open && <CharacterOptions options={options} classScope={classScope} onSelect={id => {
        onChange(id); dialog.current?.close()
      }}/>}
    </dialog>
  </div>
}

function EquipChoiceText({name, effect}: {name: string; effect?: string}) {
  return <span><b>{name}</b>{effect && <small className="equip-choice-effect">{effect}</small>}</span>
}

function PickMany({label, options, value, onChange, servants, search, board, tone, classScope, cardDetail, automatic}: {
  label: string; options: {id: number; name: string | null; face?: string | null; bond_effect?: string}[]; value: number[];
  onChange: (ids: number[]) => void;
  servants?: Character[]; search?: boolean; board?: boolean; tone?: 'required' | 'excluded'; classScope?: number[];
  cardDetail?: (id: number) => ReactNode
  automatic?: Set<number>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const available = options.filter(row => !value.includes(row.id))
  const picker = servants ? <CharacterPicker compact={board} label={label} classScope={classScope} options={servants.filter(row => !value.includes(row.id))}
      onChange={id => onChange([...value, id])}/> : search ? <div className={board ? 'add-picker' : 'field'}>
      {!board && label}<button className="button secondary" aria-label={board ? `添加${label}` : undefined}
        onClick={() => {setQuery(''); dialog.current?.showModal()}}>{board ? '＋ 添加' : '添加礼装'}</button>
      <dialog className="picker-dialog equip-dialog" ref={dialog} aria-label={label}>
        <div className="section-header"><h2>{label}</h2><button className="button secondary" onClick={() => dialog.current?.close()}>关闭</button></div>
        <label className="field">搜索礼装<input autoFocus value={query} onChange={event => setQuery(event.target.value)} placeholder="礼装名或 ID"/></label>
        <div className="picker-grid">{available.filter(row => (row.name || '').includes(query.trim()) || String(row.id).includes(query.trim()))
          .map(row => <button className="picker-option" key={row.id} onClick={() => {
            onChange([...value, row.id]); dialog.current?.close()
          }}><Portrait face={row.face}/><EquipChoiceText name={row.name || String(row.id)} effect={row.bond_effect}/></button>)}</div>
        {!available.length && <p className="hint">没有其他可选礼装。</p>}
      </dialog>
    </div> : <Choices label={label} options={available} value={null} onChange={id => onChange([...value, id])}/>
  return <div className={board ? `selection-board${tone ? ` selection-board-${tone}` : ''}` : 'pick-many'}>
    {board ? <div className="selection-heading"><h3>{label}</h3><span>{value.length} 项</span>{picker}</div> : picker}
    <div className={board ? `selection-cards${servants ? ' selected-servants-scroll' : ''}` : 'chips'}
      aria-label={board && servants ? `${label}已选名单` : undefined}
      role={board && servants ? 'region' : undefined}
      tabIndex={board && servants && value.length ? 0 : undefined}>{value.map(id => board ? <article key={id}>
      {servants ? <ServantPortrait character={servants.find(row => row.id === id)}/>
        : search && <Portrait face={options.find(row => row.id === id)?.face}/>}
      <b>{options.find(row => row.id === id)?.name || id}</b>
      {cardDetail?.(id)}
      {automatic?.has(id) && <small className="hint">羁绊已满</small>}
      <button type="button" className="remove-choice" aria-label={`移除 ${options.find(row => row.id === id)?.name || id}`}
        onClick={() => onChange(value.filter(item => item !== id))}>×</button>
    </article> : <button type="button" className="chip" key={id}
      aria-label={`移除 ${options.find(row => row.id === id)?.name || id}`}
      onClick={() => onChange(value.filter(item => item !== id))}>{options.find(row => row.id === id)?.name || id} ×</button>)}
      {board && !value.length && <span className="selection-empty">未添加</span>}
    </div>
  </div>
}

function PositionLocks({slots, required, onSelect, onSwap}: {
  slots: (Slot | null)[]; required: CharacterOption[];
  onSwap: (from: number, to: number) => void
  onSelect: (index: number, id: number | null, type: 'own' | 'friend') => void
}) {
  const [position, setPosition] = useState(0)
  const [type, setType] = useState<'own' | 'friend'>('own')
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const board = useRef<HTMLDivElement>(null)
  const [dropTarget, setDropTarget] = useState<number | null>(null)
  function targetAt(x: number, y: number) {
    const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-position-index]')
    return tile?.parentElement === board.current ? Number(tile.dataset.positionIndex) : null
  }
  const label = (index: number) => `${index < 3 ? '前排' : '后排'} ${index % 3 + 1}`
  return <section className="position-locks">
    <h3>锁定编队位置</h3>
    <div className="position-board" ref={board}>{slots.map((slot, index) => {
      const character = required.find(row => row.id === slot?.id)
      return <div key={index} data-position-index={index} data-drop-target={dropTarget === index || undefined} className={`servant-picker-card position-tile ${index < 3 ? 'position-tile-front' : 'position-tile-back'}${slot ? ' position-tile-filled' : ''}`}>
        {character && <ServantPortrait character={character} priority form={slot?.form}/>}
        <button type="button"
        className="position-tile-action"
        aria-label={`锁定 ${label(index)}`}
        onClick={() => {
          setPosition(index); setType(slot && slot.support_type !== 'own' ? 'friend' : 'own')
          setOpen(true); dialog.current?.showModal()
        }}>
        <small>{label(index)}</small>
        <b>{slot?.support_type === 'friend' ? '助战' : character?.name || '自动补位'}</b>
        {slot?.support_type === 'own' && <small>必选从者</small>}
      </button>
        {slot && <button type="button" className="position-drag-handle" aria-label={`拖动 ${label(index)}`}
          onPointerDown={event => {
            if (event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            setDropTarget(index)
          }}
          onPointerMove={event => {
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              setDropTarget(targetAt(event.clientX, event.clientY))
          }}
          onPointerUp={event => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
            const target = targetAt(event.clientX, event.clientY)
            if (target !== null && target !== index) onSwap(index, target)
            setDropTarget(null)
          }}
          onLostPointerCapture={() => setDropTarget(null)}>⠿</button>}
      </div>
    })}</div>
    <dialog className="picker-dialog" ref={dialog} aria-label="锁定编队位置" onClose={event => {
      if (event.target === event.currentTarget) setOpen(false)
    }}>
      <div className="section-header"><h2>{label(position)}</h2><button type="button" className="button secondary"
        onClick={() => dialog.current?.close()}>关闭</button></div>
      <Choices<'own' | 'friend'> label="安排位置" options={[{id: 'own', name: '必选从者'}, {id: 'friend', name: '助战'}]}
        value={type} onChange={next => {
          if (next === 'friend') {
            onSelect(position, 0, 'friend')
            dialog.current?.close()
          } else {
            setType(next)
          }
        }}/>
      {slots[position] && <button type="button" className="button secondary" onClick={() => {
        onSelect(position, null, type); dialog.current?.close()
      }}>解除锁定</button>}
      {type === 'own' && open && <CharacterOptions options={required} emptyLabel="请先添加必选从者。"
        onSelect={id => {onSelect(position, id, 'own'); dialog.current?.close()}}/>}
    </dialog>
  </section>
}

function RecommendedEquips({cards, catalog, support}: {
  cards: Recommendation['equips']; catalog: Equip[]; support: boolean
}) {
  const label = support ? '助战礼装' : '自出礼装'
  return <section className={`team-equip-section${support ? ' team-equip-support' : ''}`} aria-label={label}>
    <header className="team-section-heading"><h3>{label}</h3>
      <small>{cards.length} 张</small></header>
    {cards.length ? <div className="equip-results">{cards.map(card => {
      const ce = catalog.find(item => item.id === card.id)
      return <div key={card.id} className="equip-result">
        <div className="equip-result-header">
          <Portrait face={ce?.face} priority/>
          <b>{ce?.name || card.id}</b>
          <strong>+{fmt(card.points)}</strong>
        </div>
        <details className="equip-breakdown"><summary>{card.targets.length ? `${card.targets.length} 位命中 · 收益明细` : '本队无人命中'}</summary>
          {!!card.conditions.length && <div className="equip-conditions">{card.conditions.map(condition =>
            <span key={condition}>{condition}</span>)}</div>}
          {!!card.targets.length && <ul className="equip-targets">{card.targets.map(row => <li key={row.name}>
            <span>{row.name}</span><strong>+{fmt(row.points)}</strong></li>)}</ul>}
        </details>
      </div>
    })}</div> : <p className="hint equip-empty">未装备羁绊加成礼装</p>}
  </section>
}

function App() {
  const [account, setAccount] = useState<Snapshot | null>(null)
  const [scenario, setScenario] = useState<Scenario | null>(null)
  const [catalog, setCatalog] = useState<Character[]>([])
  const [equips, setEquips] = useState<Equip[]>([])
  const [saved, setSaved] = useState<Saved[]>([])
  const [result, setResult] = useState<Result | null>(null)
  const currentScenario = useRef(scenario)
  useLayoutEffect(() => { currentScenario.current = scenario }, [scenario])
  const [reference, setReference] = useState<Result | null>(null)
  const [filters, setFilters] = useState<Filters>(defaultFilters)
  const [pendingForm, setPendingForm] = useState<Character | null>(null)
  const formDialog = useRef<HTMLDialogElement>(null)
  const [positionLocks, setPositionLocks] = useState<(Slot | null)[]>(() => Array(6).fill(null))
  const [completedSearch, setCompletedSearch] = useState<{key: string; request: SearchRequest; result: SearchResult} | null>(null)
  const searchGeneration = useRef(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [accountNotice, setAccountNotice] = useState('')
  const [accountError, setAccountError] = useState('')
  const [working, setWorking] = useState(false)
  const [name, setName] = useState('')
  const [query, setQuery] = useState('')
  const [rosterClass, setRosterClass] = useState(0)
  const [rosterState, setRosterState] = useState(0)
  const [rosterRarity, setRosterRarity] = useState(-1)
  const [rosterSort, setRosterSort] = useState<RosterSort>('rarity')
  const [rosterDescending, setRosterDescending] = useState(true)
  const [users, setUsers] = useState<LocalUser[]>([])
  const [gameData, setGameData] = useState<GameDataStatus | null>(null)
  const [selectedUser, setSelectedUser] = useState<number | null>(null)
  const [activeSnapshotId, setActiveSnapshotId] = useState<number | null>(null)
  const [newUser, setNewUser] = useState('')
  const [userError, setUserError] = useState('')
  const userDialog = useRef<HTMLDialogElement>(null)
  const [accountEdit, setAccountEdit] = useState<Progress | null>(null)
  const [page, setPage] = useState<'party' | 'solver' | 'roster' | 'users'>('party')
  const [maximized, setMaximized] = useState(false)
  const desktop = getDesktopWebView()
  const fileInput = useRef<HTMLInputElement>(null)
  const importTarget = useRef<LocalUser | null>(null)
  const results = useRef<HTMLElement>(null)

  useEffect(() => {
    if (pendingForm && !formDialog.current?.open) formDialog.current?.showModal()
  }, [pendingForm])

  function invalidateSearch() {
    searchGeneration.current += 1
    setCompletedSearch(null)
  }

  function loadAccount(snapshot: Snapshot) {
    setAccount(snapshot)
    setScenario(newScenario(snapshot))
    setResult(null)
    setReference(null)
    setFilters({...defaultFilters, cost: snapshot.cost_max ?? defaultFilters.cost})
    setPositionLocks(Array(6).fill(null))
    invalidateSearch()
  }

  function loadUsers(state: UserState) {
    setUsers(state.users)
    setSelectedUser(state.selected_user_id)
    setActiveSnapshotId(state.snapshot?.id ?? null)
    if (state.snapshot) loadAccount(state.snapshot)
    else {
      setAccount(null)
      setScenario(null)
      invalidateSearch()
      setResult(null)
      setReference(null)
    }
  }

  useEffect(() => {
    if (!desktop) return
    const onMessage = (event: {data: unknown}) => {
      if (event.data === 'state:maximized') setMaximized(true)
      else if (event.data === 'state:normal') setMaximized(false)
    }
    desktop.addEventListener?.('message', onMessage)
    desktop.postMessage('window:query-state')
    return () => desktop.removeEventListener?.('message', onMessage)
  }, [desktop])

  useEffect(() => {
    api<UserState>('/api/users').then(loadUsers).catch(error => setError(error.message))
    api<Saved[]>('/api/plans').then(setSaved).catch(error => setError(error.message))
  }, [])

  const updateRunning = !!(gameData?.running || gameData?.images_running)
  useEffect(() => {
    if (page !== 'users') return
    let active = true
    const check = () => {
      void api<GameDataStatus>('/api/game-data').then(status => {
        if (active) setGameData(status)
      }).catch(() => {})
    }
    check()
    const timer = window.setInterval(check, updateRunning ? 800 : 2500)
    return () => { active = false; window.clearInterval(timer) }
  }, [page, updateRunning])

  useEffect(() => {
    if (!account) return
    let active = true
    Promise.all([
      api<Equip[]>(`/api/equips?region=${account.region}`),
      api<Character[]>(`/api/servants?region=${account.region}`)
    ]).then(([items, characters]) => {
      if (active) { setEquips(items); setCatalog(characters) }
    }).catch(error => { if (active) setError(error.message) })
    return () => { active = false }
  }, [account])

  function applyAccountRevision(snapshot: Snapshot) {
    setAccountEdit(null)
    setAccount(snapshot)
    setActiveSnapshotId(snapshot.id)
    const progress = new Map(snapshot.roster.map(row => [row.servant_id, row]))
    const edited = accountEdit && progress.get(accountEdit.servant_id)
    if (edited?.at_cap && !accountEdit?.at_cap) {
      const id = edited.servant_id
      setFilters(current => ({...current, allow_capped_servants: current.allow_capped_servants.filter(value => value !== id)}))
    }
    setScenario(current => current && {...current, snapshot_id: snapshot.id,
      goals: current.goals.filter(goal => (progress.get(goal.id)?.level ?? 0) < goal.level)})
    invalidateSearch()
    setResult(null)
    setReference(null)
    setError('')
    setNotice('羁绊数据已保存。')
  }

  function update(patch: Partial<Scenario>) {
    setScenario(current => current && {...current, ...patch})
    setResult(null)
    setError('')
    setNotice('')
  }

  function setSlot(index: number, patch: Partial<Slot>) {
    if (!scenario) return
    const slots = [...scenario.slots]
    const slot = {...(slots[index] || emptySlot()), ...patch}
    slots[index] = slot
    if (patch.grand === true && slot.support_type === 'own') {
      slots.forEach((other, position) => {
        if (position !== index && other?.support_type === 'own' && other.grand) {
          slots[position] = {...other, grand: false, extra_ce_id: 0, extra_mlb: false}
        }
      })
    }
    const own = new Set(slots.filter(slot => slot?.support_type === 'own').map(slot => slot?.id))
    update({slots, goals: scenario.goals.filter(goal => own.has(goal.id))})
  }

  function setGoal(id: number, level: number) {
    if (!scenario) return
    const goals = scenario.goals.filter(goal => goal.id !== id)
    if (level) goals.push({id, level})
    update({goals})
  }

  async function perform(task: () => Promise<void>, scope?: 'users') {
    const reportError = scope === 'users' ? setAccountError : setError
    const reportNotice = scope === 'users' ? setAccountNotice : setNotice
    setWorking(true)
    reportError('')
    reportNotice('')
    try { await task() }
    catch (error) { reportError(error instanceof Error ? error.message : String(error)) }
    finally { setWorking(false) }
  }

  function importFile(file: File, user: LocalUser) {
    void perform(async () => {
      if (file.size > 32 * 1024 * 1024) throw new Error('导入文件超过 32 MB。')
      let payload: unknown
      try { payload = JSON.parse((await file.text()).replace(/^\uFEFF/, '')) }
      catch { throw new Error('文件不是有效的 JSON。') }
      const snapshot = await api<Snapshot>(`/api/imports?user_id=${user.id}`, payload)
      if (user.id === selectedUser) {
        setUsers(current => current.map(row => row.id === user.id ? {...row, snapshot_id: snapshot.id} : row))
        loadAccount(snapshot)
        setActiveSnapshotId(snapshot.id)
      } else {
        loadUsers(await api<UserState>(`/api/users/${user.id}/select`, {}))
      }
      setAccountNotice(`已导入 ${snapshot.roster.length} 位从者，当前账号为「${user.name}」。`)
    }, 'users')
  }

  function calculate(draft: Scenario | null = scenario) {
    if (!draft) return
    void perform(async () => {
      try {
        const calculated = await api<Result>('/api/calculate', {
          ...draft, slots: draft.slots.map(slot => hasSlot(slot) ? slot : null)
        })
        if (currentScenario.current !== draft) return
        setResult(calculated)
        requestAnimationFrame(() => results.current?.scrollIntoView({behavior: 'smooth', block: 'nearest'}))
      } catch (error) {
        if (currentScenario.current === draft) throw error
      }
    })
  }

  function save() {
    if (!scenario) return
    void perform(async () => {
      await api('/api/plans', {...scenario, name: name.trim(), slots: scenario.slots.map(slot => hasSlot(slot) ? slot : null)})
      setSaved(await api<Saved[]>('/api/plans'))
      setName('')
      setNotice('计划已保存到本机。')
    })
  }

  function setFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    if (key === 'classes') {
      const classes = value as number[]
      const allowed = new Set(account?.roster.filter(row => !classes.length ||
        (row.class_id != null && classes.includes(row.class_id))).map(row => row.servant_id))
      setFilters(current => ({...current, classes,
        required_servants: current.required_servants.filter(id => allowed.has(id)),
        required_forms: Object.fromEntries(Object.entries(current.required_forms).filter(([id]) => allowed.has(Number(id)))),
        excluded_servants: current.excluded_servants.filter(id => allowed.has(id)),
        allow_capped_servants: current.allow_capped_servants.filter(id => allowed.has(id))}))
      setPositionLocks(current => current.map(slot => slot?.support_type === 'own' && !allowed.has(slot.id) ? null : slot))
      setError('')
      if (filters.required_servants.some(id => !allowed.has(id)) || filters.excluded_servants.some(id => !allowed.has(id))) {
        setNotice('已清除不符合允许职阶的从者筛选项。')
      } else {
        setNotice('')
      }
      return
    }
    if (key === 'required_servants') {
      const selected = new Set(value as number[])
      setPositionLocks(current => current.map(slot => slot?.support_type === 'own' && !selected.has(slot.id) ? null : slot))
      setFilters(current => ({...current, required_servants: [...selected],
        required_forms: Object.fromEntries(Object.entries(current.required_forms).filter(([id]) => selected.has(Number(id))))}))
      return
    }
    setFilters(current => ({...current, [key]: value}))
  }

  function solve() {
    if (!searchRequest || searchKey === null) return
    const request = searchRequest
    invalidateSearch()
    const generation = searchGeneration.current
    void perform(async () => {
      try {
        const result = await api<SearchResult>('/api/recommendations', request)
        if (generation === searchGeneration.current) setCompletedSearch({key: searchKey, request, result})
      } catch (error) {
        if (generation === searchGeneration.current) throw error
      }
    })
  }

  function swapPositions(from: number, to: number) {
    setPositionLocks(current => current.map((slot, index) =>
      index === from ? current[to] : index === to ? current[from] : slot))
    setError('')
  }

  function lockPosition(index: number, id: number | null, type: 'own' | 'friend') {
    const previous = positionLocks[index]
    const origin = id === null ? -1 : positionLocks.findIndex(slot => slot &&
      (type === 'friend' ? slot.support_type === 'friend' : slot.support_type === 'own' && slot.id === id))
    if (origin === index) return
    if (origin >= 0) {
      swapPositions(origin, index)
      return
    }
    const next = positionLocks.map((slot, i) =>
      i === index ? (id === null ? null : {...emptySlot(), id, support_type: type}) : slot)
    setPositionLocks(next)
    if (previous && previous.support_type !== 'own' && !next.some(slot => slot && slot.support_type !== 'own')) {
      setFilters(current => ({...current, support_ce: 0, extra_support_ce: 0}))
    }
    setError('')
  }

  function applyRecommendation(team: Recommendation) {
    if (!currentSearch?.result.results.includes(team)) return
    const slots = team.slots.map(slot => slot && {...emptySlot(), ...slot})
    const next = {...currentSearch.request.scenario, slots}
    invalidateSearch()
    setScenario(next)
    setResult(null)
    setPage('party')
    calculate(next)
  }

  function openPlan(id: string) {
    if (!id) return
    void perform(async () => {
      const plan = await api<{snapshot: Snapshot; scenario: Scenario; result: Result}>(`/api/plans/${id}`)
      loadAccount(plan.snapshot)
      setScenario({...plan.scenario, quest: {...plan.scenario.quest, seconds: 0},
        teapots: 0, lanterns: 0, great_lanterns: 0, frontline: true, bond15: true})
      setResult(plan.scenario.teapots || plan.scenario.lanterns || plan.scenario.great_lanterns ||
        plan.scenario.frontline === false || plan.scenario.bond15 === false ? null : plan.result)
      setPage('party')
    })
  }

  const owned = useMemo<Character[]>(() => account?.roster.map(row => ({...row, id: row.servant_id})) || [], [account])
  const eligible = owned.filter(row => !filters.classes.length ||
    (row.class_id != null && filters.classes.includes(row.class_id)))
  const selectableSupportEquips = equips.filter(ce => ce.support_allowed !== false)
  const roster = useMemo(() => new Map(account?.roster.map(row => [row.servant_id, row])), [account])
  const capped = new Set([...roster.values()].filter(row => row.at_cap).map(row => row.servant_id))
  const autoExcluded = new Set([...capped].filter(id => !filters.allow_capped_servants.includes(id)))
  const requiredCandidates = eligible.filter(row => !autoExcluded.has(row.id) && !filters.excluded_servants.includes(row.id))
  const exclusionCandidates = eligible.filter(row => autoExcluded.has(row.id) || !filters.required_servants.includes(row.id))
  const displayedExclusions = exclusionCandidates.filter(row =>
    autoExcluded.has(row.id) || filters.excluded_servants.includes(row.id)).map(row => row.id)
  function changeExcluded(ids: number[]) {
    const selected = new Set(ids)
    const visible = new Set(exclusionCandidates.map(row => row.id))
    setFilters(current => ({...current,
      excluded_servants: [...current.excluded_servants.filter(id => !visible.has(id)), ...ids.filter(id => !capped.has(id))],
      allow_capped_servants: [...current.allow_capped_servants.filter(id => !visible.has(id)),
        ...[...capped].filter(id => visible.has(id) && !selected.has(id))]}))
  }
  const requiredIds = new Set(requiredCandidates.filter(row => filters.required_servants.includes(row.id)).map(row => row.id))
  const searchLocks = positionLocks.map(slot => slot?.support_type === 'own' && !requiredIds.has(slot.id) ? null : slot)
  const rosterSearch = query.trim().toLowerCase()
  const shown = useMemo(() => [...roster.values()].filter(row =>
    (!rosterClass || row.class_id === rosterClass) && (rosterRarity < 0 || row.rarity === rosterRarity) &&
    (!rosterState || (rosterState === -1 ? row.case === null : row.case === rosterState)) &&
    (!rosterSearch || [row.name, row.servant_id, row.collection_no].some(field =>
      String(field ?? '').toLowerCase().includes(rosterSearch))))
    .sort((a, b) => {
      const first = rosterSort === 'remaining' ? bondTargetRemaining(a) : a[rosterSort]
      const second = rosterSort === 'remaining' ? bondTargetRemaining(b) : b[rosterSort]
      if (first == null || second == null) {
        return Number(first == null) - Number(second == null) || a.servant_id - b.servant_id
      }
      return (rosterDescending ? second - first : first - second) || a.servant_id - b.servant_id
    }), [roster, rosterClass, rosterRarity, rosterState, rosterSearch, rosterSort, rosterDescending])
  const hasTeam = scenario?.slots.some(slot => slot?.id && slot.support_type === 'own')
  const searchRequest: SearchRequest | null = scenario && {
    snapshot_id: scenario.snapshot_id,
    scenario: {...scenario, goals: [], slots: searchLocks},
    filters: {...filters, count: 5, equip_count: filters.grand_battle ? 6 : 5, position_only: true,
      required_servants: filters.required_servants.filter(id => requiredIds.has(id)),
      required_forms: Object.fromEntries(Object.entries(filters.required_forms).filter(([id]) => requiredIds.has(Number(id)))),
      locked: searchLocks.flatMap((slot, index) => slot?.support_type === 'own' ? [index + 1] : [])}
  }
  const searchKey = searchRequest ? JSON.stringify(searchRequest) : null
  useLayoutEffect(() => {
    invalidateSearch()
  }, [searchKey])
  const currentSearch = completedSearch?.key === searchKey ? completedSearch : null
  const recommendations = currentSearch?.result

  function changeRequired(ids: number[]) {
    const added = eligible.find(row => ids.includes(row.id) && !filters.required_servants.includes(row.id))
    if (added && hasDifferentBondForms(added)) setPendingForm(added)
    else setFilter('required_servants', ids)
  }

  function confirmForm(form: number | null) {
    if (!pendingForm || !requiredCandidates.some(row => row.id === pendingForm.id)) {
      formDialog.current?.close()
      return
    }
    const id = pendingForm.id
    setFilters(current => {
      const required_forms = {...current.required_forms}
      if (form === null) delete required_forms[id]
      else required_forms[id] = form
      return {...current, required_forms, required_servants: [...new Set([...current.required_servants, id])]}
    })
    formDialog.current?.close()
  }

  return <BondEquipContext.Provider value={equips}>
    <header className="top"
      onMouseDown={event => {
        if (!desktop || event.button !== 0 || event.detail > 1) return
        if ((event.target as HTMLElement).closest('button, a, input, select')) return
        desktop.postMessage('window:drag')
      }}
      onDoubleClick={event => {
        if (!desktop) return
        if ((event.target as HTMLElement).closest('button, a, input, select')) return
        desktop.postMessage('window:toggle-maximize')
      }}>
      <div className="top-inner">
        <button type="button" className="brand" onClick={() => setPage('party')}>
          <img className="brand-icon" src={lanternIcon} alt="" aria-hidden="true"/>
          <span>FGO 羁绊规划器</span>
        </button>
        <nav aria-label="页面">
          <button className={page === 'solver' ? 'active' : ''} onClick={() => setPage('solver')}>自动组队</button>
          <button className={page === 'party' ? 'active' : ''} onClick={() => setPage('party')}>队伍规划</button>
          <button className={page === 'roster' ? 'active' : ''} onClick={() => setPage('roster')}>账号从者</button>
          <button className={page === 'users' ? 'active' : ''} onClick={() => setPage('users')}>用户账号</button>
        </nav>
        {account && <button type="button" className="top-account" onClick={() => setPage('users')} title="切换或管理本地账号">
          <span className="region-pill">{account.region === 'JP' ? '日服' : '国服'}</span>
          <span>{users.find(user => user.id === selectedUser)?.name || '当前账号'}</span>
        </button>}
        <input hidden ref={fileInput} type="file" accept=".json,application/json"
          onChange={event => {
            const file = event.target.files?.[0]
            const user = importTarget.current
            importTarget.current = null
            event.target.value = ''
            if (file && user) importFile(file, user)
          }}/>
      </div>
      {desktop && <div className="window-controls" aria-label="窗口控制">
        <button type="button" className="win-btn" aria-label="最小化" title="最小化"
          onClick={() => desktop.postMessage('window:minimize')}>
          <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><line x1="1" y1="5.5" x2="10" y2="5.5" stroke="currentColor" strokeWidth="1.2"/></svg>
        </button>
        <button type="button" className="win-btn" aria-label={maximized ? '向下还原' : '最大化'} title={maximized ? '向下还原' : '最大化'}
          onClick={() => desktop.postMessage('window:toggle-maximize')}>
          {maximized
            ? <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><path d="M3 3V1.5h6.5V8H8M1.5 3.5H8V10H1.5z" fill="none" stroke="currentColor" strokeWidth="1.1"/></svg>
            : <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><rect x="1.5" y="1.5" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.15"/></svg>}
        </button>
        <button type="button" className="win-btn win-btn-close" aria-label="关闭" title="关闭"
          onClick={() => desktop.postMessage('window:close')}>
          <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><path d="M1.5 1.5l8 8M9.5 1.5l-8 8" stroke="currentColor" strokeWidth="1.25"/></svg>
        </button>
      </div>}
    </header>
    <div className="app-scroll">
    <main>
      {error && <p role="alert" className="message error">{error}</p>}
      {notice && <p role="status" className="message">{notice}</p>}
      {page === 'users' ? <>
        {accountError && <p role="alert" className="message error">{accountError}</p>}
        {accountNotice && <p role="status" className="message">{accountNotice}</p>}
        <div className="page-heading account-heading">
          <h1>用户账号</h1>
          <div className="account-actions">
            <button type="button" className="button secondary" disabled={working} onClick={() => {
              setNewUser(''); setUserError(''); userDialog.current?.showModal()
            }}>新建用户</button>
          </div>
        </div>
        <ul className="panel account-list" aria-label="本地账号">
          {users.map(user => {
            const current = user.id === selectedUser && (account?.id ?? null) === activeSnapshotId
            return <li key={user.id} className={current ? 'account-item-current' : undefined}>
              <div>
                <b>{user.name}</b>
                <small>{user.is_demo ? '预设账号' : user.snapshot_id == null ? '尚未导入统计' : '已导入统计'}</small>
              </div>
              <div className="account-actions">
                {current ? <span className="account-current">当前账号</span> :
                  <button type="button" className="button secondary" disabled={working}
                  onClick={() => void perform(async () => {
                    loadUsers(await api<UserState>(`/api/users/${user.id}/select`, {}))
                  }, 'users')}>切换到此账号</button>}
                {!user.is_demo && <button type="button" className="button secondary" disabled={working}
                  aria-label={`为 ${user.name} 导入统计 JSON`} onClick={() => {
                    importTarget.current = user
                    fileInput.current?.click()
                  }}>导入统计 JSON</button>}
                <button type="button" className={user.is_demo ? 'button secondary' : 'button secondary account-delete'}
                  disabled={working || user.is_demo}
                  aria-label={`删除账号 ${user.name}`} onClick={() => {
                    if (!window.confirm(`删除本地账号「${user.name}」？已保存的队伍计划会保留。`)) return
                    void perform(async () => {
                      loadUsers(await api<UserState>(`/api/users/${user.id}/delete`, {}))
                      setAccountNotice(`已删除账号「${user.name}」。`)
                    }, 'users')
                  }}>删除账号</button>
              </div>
            </li>
          })}
        </ul>
        <section className="panel game-data-panel" aria-label="游戏资料">
          <div className="section-header"><h2>从者与礼装资料</h2>
            <button type="button" className="button secondary" disabled={working || !!gameData?.running}
              onClick={() => void perform(async () => {
                setGameData(await api<GameDataStatus>('/api/game-data/update', {}))
              }, 'users')}>
              {gameData?.running && <span className="spinner" aria-hidden="true"/>}
              {gameData?.running ? '正在检查…' : '检查更新'}
            </button>
          </div>
          {gameData?.running && (() => {
            const steps = [
              {id: 'checking', label: '检查版本'},
              {id: 'downloading', label: '下载资料'},
              {id: 'saving', label: '写入本地'},
            ] as const
            const activeIndex = Math.max(0, steps.findIndex(step => step.id === gameData.stage))
            return <div className="update-progress-box" role="status" aria-live="polite">
              <div className="update-progress-head">
                <span className="spinner" aria-hidden="true"/>
                <strong>{gameData.detail || '正在连接上游服务器检查最新资料…'}</strong>
              </div>
              <div className="update-steps" aria-hidden="true">
                {steps.map((step, index) => <span key={step.id}
                  className={`update-step${index < activeIndex ? ' update-step-done' : index === activeIndex ? ' update-step-active' : ''}`}>
                  {step.label}
                </span>)}
              </div>
              <div className="update-bar" aria-hidden="true"><div className="update-bar-indeterminate"/></div>
            </div>
          })()}
          <p role="status" className="hint status-line">
            <span className={`status-dot${gameData?.error ? ' status-dot-error' : gameData?.running ? ' status-dot-running' : ''}`} aria-hidden="true"/>
            <span>
              {gameData?.error ? `更新失败，正在使用已有资料。${gameData.error}` :
                gameData?.running ? '后台正在同步游戏资料，可继续浏览其他页面。' :
                gameData?.stage === 'done' && gameData.detail ? gameData.detail :
                gameData?.updated_at ? `资料更新于 ${new Date(gameData.updated_at).toLocaleString('zh-CN')}` : '正在使用随附资料'}
              {gameData?.checked_at && !gameData.error && !gameData.running && ` · 上次检查 ${new Date(gameData.checked_at).toLocaleString('zh-CN')}`}
            </span>
          </p>
          {gameData?.updated_at && <button type="button" className="button secondary"
            onClick={() => window.location.reload()}>重新加载资料</button>}
        </section>
        <section className="panel game-data-panel" aria-label="图片缓存">
          <div className="section-header"><h2>图片缓存</h2>
            <button type="button" className="button secondary" disabled={working || !!gameData?.images_running}
              onClick={() => void perform(async () => {
                setGameData(await api<GameDataStatus>('/api/game-data/cache-images', {}))
              }, 'users')}>
              {gameData?.images_running && <span className="spinner" aria-hidden="true"/>}
              {gameData?.images_running ? '正在缓存…' : '缓存图片'}
            </button>
          </div>
          {gameData?.images_running && (() => {
            const img = gameData.images
            const pct = img && img.total > 0 ? Math.min(100, Math.round((img.done / img.total) * 100)) : null
            return <div className="update-progress-box" role="status" aria-live="polite">
              <div className="update-progress-head">
                <span className="spinner" aria-hidden="true"/>
                <strong>{img ? `正在缓存从者头像与羁绊礼装卡面（${fmt(img.done)} / ${fmt(img.total)}）…` : '正在扫描缺失的头像与卡面…'}</strong>
                {pct != null && <span className="update-progress-pct">{pct}%</span>}
              </div>
              <div className="update-bar" aria-hidden="true">
                {pct != null
                  ? <div className="update-bar-fill" style={{width: `${pct}%`}}/>
                  : <div className="update-bar-indeterminate"/>}
              </div>
            </div>
          })()}
          <p role="status" className="hint status-line">
            <span className={`status-dot${gameData?.images_error ? ' status-dot-error' : gameData?.images_running ? ' status-dot-running' : ''}`} aria-hidden="true"/>
            <span>
              {gameData?.images_error ? `缓存失败。${gameData.images_error}`
                : gameData?.images ? `图片已缓存 ${fmt(gameData.images.done - gameData.images.failed)} / ${fmt(gameData.images.total)}${gameData.images.failed ? ` · ${fmt(gameData.images.failed)} 张下载失败` : ''}`
                : '下载当前资料中缺失的从者头像和羁绊礼装卡面。'}
            </span>
          </p>
        </section>
      </> : !account || !scenario ? <section className="welcome panel">
        <h1>规划下一次羁绊升级</h1>
        <p>{selectedUser == null ? '先新建本地用户，再导入统计 JSON。' : '为当前用户导入统计 JSON，即可查看从者进度并计算编队。'}</p>
        <button className="button primary" onClick={() => setPage('users')}>前往用户账号</button>
      </section> : <>
        <div className="page-heading">
          <div><h1>{{party: '队伍规划', solver: '自动组队', roster: '账号从者'}[page]}</h1>
          <p>{account.id === activeSnapshotId && users.find(user => user.id === selectedUser)?.name &&
            <>{users.find(user => user.id === selectedUser)?.name} · </>}
            {account.region === 'JP' ? '日服' : '国服'} · {account.roster.length} 位从者
            {account.source_time ? ` · ${new Date(account.source_time * 1000).toLocaleString('zh-CN')}` : ''}</p></div>
          {saved.length > 0 && <Choices searchable disabled={working} label="已保存计划" options={saved}
            value={null} onChange={id => openPlan(String(id))}/>}
        </div>
        {page === 'roster' ? <section className="panel">
          <div className="roster-filters">
            <label className="field">查找从者<input value={query} onChange={event => setQuery(event.target.value)} placeholder="从者名、图鉴编号或 ID"/></label>
            <Choices classIcons label="职阶" options={jobOptions} value={rosterClass} onChange={setRosterClass}/>
            <Choices label="星级" options={rarityOptions} value={rosterRarity} onChange={setRosterRarity}/>
            <Choices label="羁绊状态" options={[{id: 0, name: '全部'}, ...stateNames.map((name, i) => ({id: i + 1, name})),
              {id: -1, name: '资料缺失'}]} value={rosterState} onChange={setRosterState}/>
          </div>
          <div className="roster-sort">
            <Choices label="排序依据" options={[...rosterSortOptions]} value={rosterSort} onChange={setRosterSort}/>
            <button type="button" className="button secondary" aria-label={`排序方向：${rosterDescending ? '降序' : '升序'}`}
              onClick={() => setRosterDescending(value => !value)}>{rosterDescending ? '↓ 降序' : '↑ 升序'}</button>
            <span className="hint" role="status">显示 {shown.length} / {account.roster.length} 位从者</span>
          </div>
          {shown.length ? <div className="roster-cards">{shown.map(row => {
            const target = row.level == null ? null : Math.max(10, row.level + 1)
            const remaining = bondTargetRemaining(row)
            const maxed = row.level != null && (row.level >= 16 || row.growth_max > 0 && row.level >= row.growth_max)
            const span = row.next_threshold != null && row.current_threshold != null
              ? row.next_threshold - row.current_threshold : 0
            const pct = maxed ? 100
              : row.remaining != null && span > 0
                ? Math.max(0, Math.min(100, Math.round((1 - row.remaining / span) * 100)))
                : 0
            return <article className={`roster-card${maxed ? ' roster-card-max' : row.at_cap ? ' roster-card-capped' : ''}`}
              key={row.servant_id}>
              <header><ServantPortrait character={row}/><div className="roster-head-info">
                <h3>{row.name || row.servant_id}</h3>
                <div className="roster-meta-row">
                  <small>{row.class_id != null && <ClassIcon id={row.class_id} label={className(row.class_id)}/>} {row.rarity != null &&
                    <span className="rarity-stars" aria-label={`${row.rarity} 星`}>{'★'.repeat(row.rarity) || '☆'}</span>}</small>
                  {maxed ? <span className="roster-status-badge roster-status-max">满绊</span>
                    : row.at_cap ? <span className="roster-status-badge roster-status-capped">已达上限</span> : null}
                </div>
              </div></header>
              <div className="bond-progress" title={maxed ? '已达最高羁绊' : `距下一级进度 ${pct}%`} aria-hidden="true">
                <div className="bond-progress-bar" style={{width: `${pct}%`}}/>
              </div>
              <dl>
                <dt>羁绊等级</dt><dd>{fmt(row.level)} / {fmt(row.unlocked_cap)}</dd>
                <dt>累计羁绊</dt><dd>{fmt(row.points)}</dd>
                {!maxed && target != null && <><dt>距羁绊 {target}</dt><dd>{fmt(remaining)}</dd></>}
              </dl>
              <button type="button" className="button secondary roster-edit"
                disabled={!row.growth_max || account.id !== activeSnapshotId}
                aria-label={`修改 ${row.name || row.servant_id} 的羁绊`}
                onClick={() => setAccountEdit(row)}>修改羁绊</button>
            </article>
          })}</div> : <p>没有匹配的从者。</p>}
        </section> : <>
          {page === 'party' && <div className="workspace">
            <section className="panel">
              <h2>编队</h2>
              {account.owned_equips === null && <p className="hint">导出缺少礼装库存。请确认自出礼装和数量。</p>}
              {[0, 3].map(offset => <div key={offset}>
                <h3 className="party-section-title">
                  <span className={`line-badge ${offset === 0 ? 'line-badge-front' : 'line-badge-back'}`}>
                    {offset === 0 ? '前排 · 1–3 号位' : '后排 · 4–6 号位'}
                  </span>
                </h3>
                <div className="slots">{scenario.slots.slice(offset, offset + 3).map((entry, relative) => {
                  const index = offset + relative
                  const slot = entry || emptySlot()
                  const available = slot.support_type === 'own'
                    ? owned.filter(row => row.name && !scenario.slots.some((other, position) =>
                      position !== index && other?.support_type === 'own' && other.id === row.id))
                    : catalog
                  const anonymous = isAnonymousSupport(entry)
                  const anonymousOption = {id: -1, name: '未指定从者的助战', forms: {}}
                  const selected = anonymous ? anonymousOption : available.find(row => row.id === slot.id)
                  const progress = slot.support_type === 'own' ? roster.get(slot.id) : undefined
                  const chosenEquips = equips.filter(ce => slot.support_type !== 'own' || account.owned_equips === null || account.owned_equips[ce.id])
                  return <article className={`slot${slot.grand ? ' slot-grand' : ''}`} key={index}>
                    <div className="slot-header"><strong className="slot-pos-badge">位置 {index + 1}{slot.grand && <span className="grand-tag">冠位</span>}</strong>
                      <label className="check"><input type="checkbox" checked={!!slot.grand}
                        onChange={event => setSlot(index, event.target.checked
                          ? {grand: true} : {grand: false, extra_ce_id: 0, extra_mlb: false})}/>
                        设为冠位</label>
                    </div>
                    <Choices<Slot['support_type']> label={`位置 ${index + 1} 来源`} value={slot.support_type}
                      options={[{id: 'own', name: '自出'}, {id: 'friend', name: '助战'}, {id: 'guest', name: '剧情支援'}]}
                      onChange={support_type => {
                        if (support_type !== slot.support_type) {
                          setSlot(index, {...emptySlot(), support_type, anonymous_support: false})
                        }
                      }}/>
                    <CharacterPicker label="从者"
                      options={slot.support_type === 'friend' ? [anonymousOption, ...available] : available}
                      value={anonymous ? anonymousOption.id : slot.id} onChange={id =>
                        setSlot(index, {...emptySlot(), support_type: slot.support_type,
                          ce_id: slot.ce_id, mlb: slot.mlb,
                          grand: slot.grand, extra_ce_id: slot.extra_ce_id, extra_mlb: slot.extra_mlb,
                          id: Math.max(0, id), anonymous_support: id === anonymousOption.id})}/>
                    {selected && <>
                      {progress && <p className="hint">羁绊 {fmt(progress.level)} · 上限 {fmt(progress.unlocked_cap)}
                        {!progress.at_cap && progress.remaining != null &&
                          <span title="距离下一级羁绊所需点数"> · 还需 {fmt(progress.remaining)}</span>}</p>}
                      {!anonymous && hasDifferentBondForms(selected) && <Choices searchable label="灵基或灵衣" value={slot.form} options={groupBondForms(selected, slot.form).map(({id, names}) => ({
                        id, name: names.join(" / "), detail: 'form_bond_traits' in selected && <FormTraits character={selected} form={String(id)}/>
                      }))}
                        onChange={form => setSlot(index, {form})}/>}
                    </>}
                    <Choices searchable label="羁绊加成礼装" value={slot.ce_id}
                      options={[{id: 0, name: '未指定'}, ...chosenEquips.filter(ce => ce.id !== slot.extra_ce_id)]}
                      onChange={ce_id => setSlot(index, {ce_id, mlb: !!ce_id})}/>
                    {slot.grand &&
                        <Choices searchable label="额外羁绊加成礼装" value={slot.extra_ce_id ?? 0}
                          options={[{id: 0, name: '未指定'}, ...chosenEquips.filter(ce => ce.id !== slot.ce_id)]}
                          onChange={extra_ce_id => setSlot(index, {extra_ce_id, extra_mlb: !!extra_ce_id})}/>}
                    {selected && <>
                      {progress && <Choices label="目标羁绊" value={scenario.goals.find(goal => goal.id === slot.id)?.level || 0}
                        onChange={level => setGoal(slot.id, level)} options={[{id: 0, name: '无个人目标'},
                          ...Array.from({length: progress.growth_max}, (_, i) => i + 1).filter(level => level > (progress.level || 0))
                            .map(id => ({id, name: `${id} 级`}))]}/>}
                      {progress && <details className="slot-extra"><summary>关卡或活动加成</summary>
                        <Count label="加成百分比" value={slot.event_rate / 10} max={1000} step={0.1}
                          onChange={value => setSlot(index, {event_rate: Math.round(value * 10)})}/>
                      </details>}
                    </>}
                  </article>
                })}</div>
              </div>)}
            </section>
            <aside className="panel settings">
              <h2>关卡与道具</h2>
              <Count label="关卡基础羁绊" value={scenario.quest.base} max={1_000_000}
                onChange={base => update({quest: {...scenario.quest, base}})}/>
              <Count label="每场 AP" max={999} value={scenario.quest.ap} onChange={ap => update({quest: {...scenario.quest, ap}})}/>
              <dl className="planning-inventory">
                <div><dt>体力上限</dt><dd>{fmt(account.ap_max)}</dd></div>
                {planningItems.map(([key, name, icon]) =>
                  <div key={key} className="planning-item" title={name}>
                    <dt><img src={icon} alt={name} width={32} height={32}/></dt>
                    <dd>{fmt(account.planning_inventory?.[key])}</dd>
                  </div>)}
              </dl>
              <button className="button primary wide" disabled={!hasTeam || working} onClick={() => calculate()}>计算羁绊与场次</button>
              <p className="hint">计划按当前固定队伍计算。</p>
            </aside>
          </div>}
          {page === 'solver' && <div className="solver-workspace">
          <section className={`panel solver${filters.grand_battle ? ' solver-grand-active' : ''}`}>
            <h2 className="solver-panel-title">限制条件</h2>
            <div className="solver-primary">
              <Count label="自出 COST 上限" value={filters.cost} max={999} onChange={value => setFilter('cost', value)}/>
              <Count label="关卡基础羁绊" value={scenario.quest.base} max={1_000_000}
                onChange={base => update({quest: {...scenario.quest, base}})}/>
              <div className="field">游戏区服
                {users.some(user => user.id === selectedUser && user.is_demo) ?
                  <div className="solver-region-options" role="group" aria-label="游戏区服">
                    {(['CN', 'JP'] as const).map(region =>
                      <button key={region} type="button" className="chip" disabled={working}
                        aria-pressed={account.region === region} onClick={() => {
                          if (account.region === region) return
                          void perform(async () => {
                            loadUsers(await api<UserState>(`/api/users/${selectedUser}/demo-region`, {region}))
                          })
                        }}>{region === 'CN' ? '国服' : '日服'}</button>)}
                  </div> : <output className="solver-region">{account.region === 'CN' ? '国服' : '日服'}</output>}
              </div>
            </div>
            <div className="solver-toggles">
              <label className={`check toggle-card toggle-card-grand${filters.grand_battle ? ' toggle-card-active' : ''}`}><input type="checkbox" checked={filters.grand_battle}
                onChange={event => {
                  const grand_battle = event.target.checked
                  setFilters(current => ({...current, grand_battle,
                    extra_support_ce: grand_battle ? current.extra_support_ce : 0}))
                  if (grand_battle || scenario.quest.base === 4748)
                    update({quest: {...scenario.quest, base: grand_battle ? 4748 : defaultQuestBond}})
                }}/>
                冠位战</label>
            </div>
            <fieldset className="class-filter"><legend>允许职阶</legend>
              <button className="class-icon-button" aria-pressed={!filters.classes.length} onClick={() => setFilter('classes', [])}><ClassIcon id={0} label="全部" selected={!filters.classes.length}/></button>
              {classOptions.map(job => <button key={job.id} className="class-icon-button" aria-pressed={filters.classes.includes(job.id)}
                onClick={() => setFilter('classes', filters.classes.includes(job.id)
                  ? filters.classes.filter(id => id !== job.id) : [...filters.classes, job.id])}><ClassIcon id={job.id} label={job.name} selected={filters.classes.includes(job.id)}/></button>)}
            </fieldset>
            <p className="hint solver-rule">所选职阶会限制自动补位、必选和排除的候选名单。</p>
            <div className="selection-pair">
              <PickMany board tone="required" label="必选从者" options={requiredCandidates} servants={requiredCandidates} classScope={filters.classes}
                value={searchRequest?.filters.required_servants ?? []} onChange={changeRequired} cardDetail={id => {
                  const servant = eligible.find(row => row.id === id)
                  if (!servant || !hasDifferentBondForms(servant)) return null
                  return <button type="button" className="chip" aria-label={`修改 ${servant.name} 的形态`}
                    onClick={() => setPendingForm(servant)}>{servant.forms[String(filters.required_forms[id])] || '任意'}</button>
                }}/>
              <PickMany board tone="excluded" label="排除从者" options={exclusionCandidates} servants={exclusionCandidates} classScope={filters.classes}
                value={displayedExclusions} automatic={autoExcluded} onChange={changeExcluded} cardDetail={id => {
                  const row = roster.get(id)
                  return row && <><small>羁绊 {row.level ?? '未知'}</small>
                    <button type="button" className="chip" onClick={() => setAccountEdit(row)}>修改羁绊</button></>
                }}/>
            </div>
            <div className="selection-pair">
              <PickMany board tone="required" search label="必选羁绊加成礼装" options={equips.filter(ce => account.owned_equips?.[ce.id])}
                value={filters.required_equips} onChange={value => setFilter('required_equips', value)}/>
              <PickMany board tone="excluded" search label="排除羁绊加成礼装" options={equips.filter(ce => account.owned_equips?.[ce.id])} value={filters.excluded_equips} onChange={value => setFilter('excluded_equips', value)}/>
            </div>
            <section aria-label="助战礼装限制">
              <h3>助战礼装限制</h3>
              <div className="selection-pair">
                <div className="selection-board">
                  {(filters.grand_battle ? ['support_ce', 'extra_support_ce'] as const : ['support_ce'] as const).map((key, index) =>
                    <Choices key={key} searchable label={filters.grand_battle ? `锁定助战羁绊加成礼装 ${index + 1}` : '锁定助战羁绊加成礼装'}
                      value={filters[key]} options={[{id: 0, name: '由求解器搭配'}, ...selectableSupportEquips.filter(ce =>
                        ce.id !== filters[key === 'support_ce' ? 'extra_support_ce' : 'support_ce'] &&
                        !filters.excluded_support.includes(ce.id))]} onChange={id => setFilter(key, id)}/>)}
                </div>
                <PickMany board tone="excluded" search label="排除助战礼装"
                  options={selectableSupportEquips.filter(ce => ce.id !== filters.support_ce && ce.id !== filters.extra_support_ce)}
                  value={filters.excluded_support} onChange={value => setFilter('excluded_support', value)}/>
              </div>
            </section>
            <PositionLocks slots={searchLocks} required={requiredCandidates.filter(row => filters.required_servants.includes(row.id))}
              onSelect={lockPosition} onSwap={swapPositions}/>
            <div className="solver-action">
              {!scenario.quest.base && <p className="hint">填写关卡基础羁绊后可求解。</p>}
              <label className="check"><input type="checkbox" checked={filters.verify}
                onChange={event => setFilter('verify', event.target.checked)}/> 延长最优验证</label>
              <button className="button secondary" disabled={working} onClick={() => {
                setFilters({...defaultFilters, cost: account.cost_max ?? defaultFilters.cost})
                setPositionLocks(Array(6).fill(null)); invalidateSearch(); setError('')
              }}>重置限制</button>
              <button className="button primary" disabled={working || !scenario.quest.base} onClick={solve}>
                {working ? '正在计算…' : '开始求解'}</button>
            </div>
          </section>
          <section className="panel solver-results" aria-live="polite">
            <div className="section-header"><h2>推荐队伍</h2>{recommendations && <small>{recommendations.results.length} / 5 组</small>}</div>
            {!recommendations && <p className="solver-empty">{working ? '正在搜索符合条件的编队…' : '设置限制条件后开始求解。'}</p>}
            {recommendations && <div className="recommendations">
              {!recommendations.results.length && <p className="message">{recommendations.proof?.status === 'infeasible'
                ? '当前限制下无可行队伍。' : '在当前搜索范围内未找到满足条件的队伍。'}</p>}
              {recommendations.results.length > 0 && recommendations.results.length < 5 &&
                <p className="hint">当前找到 {recommendations.results.length} 组不同方案。</p>}
              {recommendations.results.map((team, rank) => <article className={`candidate${rank === 0 ? ' candidate-best' : ''}`} key={rank}>
                <header className="section-header candidate-header"><div className="candidate-score">
                  <h3>方案 {rank + 1}</h3>{rank === 0 && <span className="candidate-rank-badge">最优推荐</span>}<strong>{fmt(team.score)} 羁绊</strong><small>自出 COST {team.cost} / {currentSearch?.request.filters.cost}</small></div>
                  <button className="button secondary" disabled={working} onClick={() => applyRecommendation(team)}>
                    套用并计算场次</button></header>
                <section className="team-lineup" aria-label="从者站位">
                <div className="team-section-heading"><h3>从者站位</h3></div>
                <div className="candidate-slots">{team.slots.map((slot, index) => {
                  const posClass = index < 3 ? 'candidate-slot-front' : 'candidate-slot-back'
                  if (!slot) return <span className={`candidate-empty ${posClass}`} key={index}>{index < 3 ? '前排' : '后排'} · 空位</span>
                  const isSupport = slot.support_type && slot.support_type !== 'own'
                  const member = (isSupport ? catalog : owned).find(row => row.id === slot.id)
                  const gains = isSupport ? undefined : team.per_run.find(row => row.id === slot.id)
                  const shownGain = gains && (gains.credited ?? 0) > 0 ? gains.theoretical : gains?.credited
                  return <div key={index} className={`${posClass}${isSupport ? ' candidate-slot-support' : ''}${slot.grand ? ' candidate-slot-grand' : ''}`}><small>{index < 3 ? '前排' : '后排'} {index % 3 + 1}{slot.grand && <> · <span className="grand-tag">冠位</span></>}</small>
                    <div className="candidate-member"><ServantPortrait character={member} priority form={slot.form}/><b>{isSupport ? '助战' : member?.name || slot.id}</b></div>
                    {!isSupport && <div className="member-gain"><strong>+{fmt(shownGain)}</strong>
                      <small>{member?.forms[String(slot.form)]}</small></div>}
                    {gains && <NextBondRuns progress={roster.get(gains.id)} gain={gains}/>}
                    {gains && <details className="trait-details"><summary>羁绊结算</summary>
                      <dl className="member-calculation">
                        <dt>基础</dt><dd>{fmt(gains.base)}</dd><dt>站位</dt><dd>+{gains.position_rate / 10}%</dd>
                        <dt>百分比</dt><dd>+{gains.total_rate / 10}%</dd><dt>固定</dt><dd>+{fmt(gains.flat)}</dd>
                        {gains.credited !== gains.theoretical && <><dt>本场触顶入账</dt><dd>{fmt(gains.credited)}</dd></>}
                      </dl>
                    </details>}
                    {member && !!member.form_bond_traits?.[String(slot.form)]?.length &&
                      <details className="trait-details"><summary>羁绊礼装特性</summary>
                        <FormTraits character={member} form={String(slot.form)}/>
                    </details>}</div>
                })}</div>
                </section>
                <RecommendedEquips cards={team.equips.filter(card => !card.support)} catalog={equips} support={false}/>
                <RecommendedEquips cards={team.equips.filter(card => card.support)} catalog={equips} support/>
              </article>)}
            </div>}
          </section>
          </div>}
          {page === 'party' && result && <section ref={results} className="panel result">
            <div className="section-header"><h2>结算与阶段计划</h2>
              <button className="button secondary" onClick={() => setReference(result)}>保留为对照</button>
            </div>
            {result.reason && <p className="message">{result.reason}</p>}
            {result.status === 'preview' && <p className="hint">当前仅预览单场收益。给从者设置目标后即可计算场次。</p>}
            {result.status !== 'preview' && <div className="metrics">
              <div><span>模拟场次</span><strong>{fmt(result.runs)}</strong>{reference && <small>对照 {fmt(reference.runs)}</small>}</div>
              <div><span>AP</span><strong>{fmt(result.ap)}</strong>{reference && <small>对照 {fmt(reference.ap)}</small>}</div>
            </div>}
            {result.status !== 'preview' && <AppleEstimate ap={result.ap} account={account}/>}
            <h3>首场逐人结算</h3>
            {result.per_run.map(gain => <article className="gain" key={gain.id}>
              <header className="gain-header">
                <ServantPortrait character={roster.get(gain.id)} priority/>
                <b>{gain.name}</b><span>{fmt(gain.theoretical)} 理论 · {fmt(gain.credited)} 预计入账</span>
              </header>
              <p><NextBondRuns progress={roster.get(gain.id)} gain={gain}/></p>
              <p className="calculation">{fmt(gain.base)} → 站位 {fmt(gain.after_position)} → 百分比 {fmt(gain.after_rates)}
                {' '}→ 固定 +{fmt(gain.flat)}</p>
              <ul><li>站位 +{gain.position_rate / 10}% · 适用百分比 +{gain.total_rate / 10}%</li>
                {gain.effects.map((effect, index) => <li key={index}>{effect.label}
                  {effect.rate > 0 && ` +${effect.rate / 10}%`}{effect.flat > 0 && ` +${effect.flat} 点`}</li>)}
              </ul>
            </article>)}
            {result.stages.length > 0 && <>
              <h3>执行顺序</h3>
              <ol className="stages">{result.stages.map((stage, i) => <li key={i} className={stage.kind === 'unlock' ? 'stage-unlock' : 'stage-run'}>
                {stage.kind === 'unlock' ? <><div className="stage-member">
                  <ServantPortrait character={roster.get(stage.id ?? result.per_run.find(gain => gain.name === stage.name)?.id ?? 0)}/>
                  <b>解锁 {stage.name} 至 {stage.level} 级</b>
                </div><p>使用 1 个{stage.item}</p></>
                  : <><b>第 {fmt(stage.end_run - stage.runs + 1)}–{fmt(stage.end_run)} 场</b>
                    <p>{fmt(stage.ap)} AP · {stage.events.join('、')}</p>
                    <div className="stage-members">{stage.servants.map(row => <span className="stage-member" key={row.id}>
                      <ServantPortrait character={roster.get(row.id)}/><span>{row.name} <b>+{fmt(row.credited)}</b></span>
                    </span>)}</div></>}
              </li>)}</ol>
            </>}
            <p className="hint">{result.cap_model}</p>
            <div className="save"><label className="field">计划名称<input value={name} maxLength={100}
              onChange={event => setName(event.target.value)} placeholder="例如：周回队伍 A"/></label>
              <button className="button secondary" disabled={!name.trim() || working} onClick={save}>保存到本机</button></div>
          </section>}
        </>}
      </>}
    </main>
    </div>
    <dialog ref={userDialog} className="picker-dialog account-editor" aria-label="新建本地用户">
      <form onSubmit={event => {
        event.preventDefault()
        setUserError('')
        setWorking(true)
        void api<UserState>('/api/users', {name: newUser}).then(state => {
          loadUsers(state)
          setPage('users')
          userDialog.current?.close()
          setAccountError('')
          setAccountNotice('本地用户已创建，可以导入统计 JSON。')
        }).catch(failure => setUserError(failure.message)).finally(() => setWorking(false))
      }}>
        <div className="section-header"><h2>新建本地用户</h2>
          <button type="button" className="button secondary" disabled={working} onClick={() => userDialog.current?.close()}>取消</button>
        </div>
        <label className="field">用户名称<input required maxLength={80} value={newUser}
          onChange={event => setNewUser(event.target.value)}/></label>
        {userError && <p className="message error" role="alert">{userError}</p>}
        <button type="submit" className="button primary" disabled={working || !newUser.trim()}>创建用户</button>
      </form>
    </dialog>
    {account && selectedUser != null && accountEdit && <AccountEditor account={account} userId={selectedUser} row={accountEdit}
      onClose={() => setAccountEdit(null)} onSaved={applyAccountRevision}/>}
    <dialog className="picker-dialog" ref={formDialog} aria-label="选择必选从者形态"
      onClose={() => setPendingForm(null)}>
      {pendingForm && <>
        <div className="section-header"><h2>{pendingForm.name} · 选择形态</h2>
          <button type="button" className="button secondary" onClick={() => formDialog.current?.close()}>取消</button></div>
        <p className="hint">选择「任意」时，求解器会比较全部已解锁的灵基或灵衣。</p>
        {pendingForm.id === 4000100 && <p className="hint">Ｕ－奥尔加玛丽的技能组随形态变化。有固定打法时，请指定实战使用的形态。</p>}
        <div className="picker-grid">
          <button type="button" className="picker-option" onClick={() => confirmForm(null)}>任意</button>
          {groupBondForms(pendingForm, filters.required_forms[pendingForm.id]).map(({id, names}) =>
            <button type="button" className="picker-option" key={id} onClick={() => confirmForm(id)}>
              <span><b>{names.join(' / ')}</b><FormTraits character={pendingForm} form={String(id)}/></span>
            </button>)}
        </div>
      </>}
    </dialog>
  </BondEquipContext.Provider>
}

createRoot(document.getElementById('root')!).render(<App/>)
