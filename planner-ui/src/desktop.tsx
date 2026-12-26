import {createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {createRoot} from 'react-dom/client'
import {appleKeys, appleRecovery, planAppleUse} from './apple-plan'
import './style.css'

function GrandBadge(){
  return <span className="grand-tag servant-grand">冠位</span>
}
type Character = {isGrand?:boolean; id: number; name: string | null; forms: Record<string, string>;
  form_bond_equips?: Record<string, number[]>;
  form_bond_traits?: Record<string, string[]>;
  face?: string | null; class_id?: number | null; rarity?: number | null; collection_no?: number | null; distinct_forms?: boolean}
type Progress = Omit<Character, 'id'> & {
  servant_id: number; level: number | null; points: number | null; unlocked_cap: number | null;
  remaining: number | null; remaining_to_9?: number | null; remaining_to_10: number | null; current_threshold?: number | null;
  next_threshold?: number | null; at_cap: boolean | null; growth_max: number; case: number | null
}
type Snapshot = {
  crowns_imported?: boolean
  settings?: {crowns?:number[]; presets?:Preset[]; routes?:SavedRoute[]}
  id: number; region: 'CN' | 'JP'; source_time: number | null; roster: Progress[];
  cost_max?: number | null;
  ap_max?: number | null;
  planning_inventory?: Record<string, number | null> | null;
  owned_equips: Record<number, number> | null; name?: string
}
type LocalUser = {id: number; name: string; snapshot_id: number | null; is_demo?: boolean}
type UserState = {revision:string|null; users: LocalUser[]; selected_user_id: number | null; snapshot: Snapshot | null}
type GameDataStatus = {
  report?:Record<string,{servants:number;equips:number;effects:number;forms:number;traits:number}>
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
  grand_class?:number; grand_battle?: boolean; fixed_costs?: Record<string,number>; multi_grand?: boolean; grand_ids?: number[]; double_support?: boolean
  snapshot_id: number; quest: {base: number; ap: number; seconds: number}; slots: (Slot | null)[];
  goals: {id: number; level: number; weight?: number}[]; teapots: number; lanterns: number; great_lanterns: number;
  bond15: boolean; bond15_overrides?: Record<string, boolean>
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
type Saved = {id: number; name: string; snapshot_id:number; created_at:string}
type Equip = {bond_effect?:string; cost?:number; bonus?:string; aid_bonus?:string; id: number; name: string; face?: string | null; support_allowed?: boolean}
type Filters = {
  cost: number; classes: number[];
  exclude_nine?: boolean; nine_exempt?: number[]; required_weights?: Record<number,number>;
  required_servants: number[]; required_forms: Record<string, number>; excluded_servants: number[]; allow_capped_servants: number[]; required_equips: number[];
  excluded_equips: number[]; support_ce: number; extra_support_ce: number; excluded_support: number[];
  fixed_costs: Record<string, number>; seconds: number; diverse: boolean; loss: number; changes: number; form_variants: boolean
}
type Recommendation = {
  original?: Recommendation
  pools?: {id:number;form:number}[][]
  fixedCosts?: Filters['fixed_costs']
  weighted_score?: number;
  score: number; cost: number; support_cost: number; slots: (Slot | null)[]; per_run: (Omit<Gain, "credited"> & {score: number; hit_labels?: string[]; replaceable?: boolean; replacements?: {id:number;form:number;cost:number}[]})[];
  equips: {id: number; wearer: string; support: boolean; mlb: boolean; points: number;
    conditions: string[]; targets: {name: string; points: number}[]; generic_five?: boolean; free_extra?: boolean}[];
}
type SearchResult = {results: Recommendation[]; evaluated: number; truncated: boolean;
  proof?: {status: string; upper_bound: number | null; absolute_gap: number | null};
  timing: {total: number; prepare: number; dp: number; beam: number; exact: number}
  pruning?: {compressed: number; portfolios: number; inactive: number; dominated: number; bounded: number}}
type SearchRequest = {snapshot_id: number; scenario: Scenario; filters: Filters & {locked: number[]; position_only: boolean}}
const defaultFilters: Filters = {
  cost: 114, classes: [], required_servants: [], required_forms: {},
  excluded_servants: [], allow_capped_servants: [], required_equips: [], excluded_equips: [],
  support_ce: 0, extra_support_ce: 0, excluded_support: [], fixed_costs: {}, seconds: 5, diverse: false, loss: 10, changes: 1, form_variants: false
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
const grandGroups=[[1],[2],[3],[4],[5],[6],[7],[9,11,23,8],[10,25,28,33]]
const groupOf=(id?:number|null)=>grandGroups.find(group=>group.includes(id??0))??grandGroups[0]
const extraLimit = (region: Snapshot['region']) => region === 'JP' ? 4 : 2
const stateNames = ['羁绊 10 以下', '羁绊 10–14 · 需梦火', '羁绊 10–14 · 可提升', '羁绊 15 · 需大梦火', '羁绊 15 · 可提升', '羁绊 16 · 满绊']

const fmt = (value: number | null | undefined) => value == null ? '未知' : value.toLocaleString('zh-CN')
const bondTargetRemaining = (row: Pick<Partial<Progress>, 'level' | 'remaining_to_9' | 'remaining_to_10' | 'remaining'>, nine=false) => row.level == null || row.level >= 16
  ? null : nine && row.level < 9 ? row.remaining_to_9 : row.level < 10 ? row.remaining_to_10 : row.remaining
const rosterSortOptions = [
  {id: 'collection_no', name: '图鉴编号'},
  {id: 'rarity', name: '星级'},
  {id: 'level', name: '羁绊等级'},
  {id: 'points', name: '累计羁绊'},
  {id: 'remaining', name: '距离下一级羁绊（10 级前按 10 级）'},
] as const
type RosterSort = typeof rosterSortOptions[number]['id']

function NextBondRuns({progress, gain}: {progress?: Progress; gain: {score:number|null}}) {
  const nine=useContext(NineContext)
  if (progress?.level == null) return <small>下一级场次未知</small>
  if (progress.level >= 16 || (progress.growth_max > 0 && progress.level >= progress.growth_max))
    return <small>已达最高羁绊等级</small>
  const next = Math.max(nine?9:10, progress.level + 1)
  const remaining = bondTargetRemaining(progress,nine)
  if (remaining == null) return <small>至羁绊 {next} 的场次未知</small>
  const cap = progress.unlocked_cap
  const label = `至羁绊 ${next} · 差 ${fmt(remaining)}`
  if (cap != null && next > cap) return <small>{label} · 需先解锁</small>
  if (gain.score == null) return <small>{label} · 场次未知</small>
  if (gain.score <= 0) return <small>{label} · 当前无入账</small>
  return <small>{label} · <strong>约 {fmt(Math.ceil(remaining / gain.score))} 场</strong></small>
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
  if (ap <= 0) return <section className="apple-estimate"><h3>苹果用量</h3><p>无需苹果</p></section>
  const recovery = appleRecovery(account.ap_max)
  const inventory = account.planning_inventory
  const plan = inventory && planAppleUse(ap, inventory, account.ap_max)
  const total = plan ? appleKeys.reduce((sum, key) => sum + plan.counts[key], 0) : null
  return <section className="apple-estimate" aria-label="苹果用量">
    <h3>{plan ? `苹果用量 · ${fmt(total)} 个` : '苹果用量估算'}</h3>
    <p className="hint">{!plan && '库存或体力上限不全，按单种苹果估算。'}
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
const placeholderCE = -1
// The placeholder is a UI value only. Persistent parties store it in fixed_costs.
function assignGrand(slots:Scenario['slots'], ids:number[], chosen?:number) {
  const own=slots.filter((s):s is Slot=>!!s?.id && s.support_type==='own')
  const current=own.find(s=>s.grand)
  const candidates=own.filter(s=>ids.includes(s.id))
  const target=candidates.find(s=>s.id===chosen)?.id??candidates.find(s=>s.id===current?.id)?.id??candidates[0]?.id
  return slots.map(s=>{
    if(!s || s.support_type!=='own')return s
    if(!target || s.id!==target)return {...s,grand:false,extra_ce_id:0,extra_mlb:false}
    return {...s,grand:true,extra_ce_id:current?.extra_ce_id??s.extra_ce_id,extra_mlb:current?.extra_mlb??s.extra_mlb}
  })
}
const defaultQuestBond = 855
const defaultAP = 40
const newScenario = (snapshot: Snapshot): Scenario => ({
  snapshot_id: snapshot.id, quest: {base: defaultQuestBond, ap: defaultAP, seconds: 0}, slots: Array(6).fill(null),
  goals: [], teapots: 0, lanterns: 0, great_lanterns: 0, bond15: true
})

import './desktop.css'
import supportIndex from './cn-support.json'
import {createPortal} from 'react-dom'
import type {ComponentPropsWithRef} from 'react'

const openPickers: HTMLDialogElement[] = []
function syncPickers() {
  const top = openPickers.at(-1)
  for (const picker of openPickers) picker.inert = picker !== top
  document.querySelectorAll<HTMLElement>('#root > :not(.top,.resize-edge), .top-inner').forEach(el => {
    el.inert = !!top
  })
}

function showPickerDialog(dialog: HTMLDialogElement | null) {
  if (!dialog || dialog.open) return
  const previous = document.activeElement
  const layer = dialog.parentElement!
  layer.style.zIndex = String(100 + openPickers.length)
  openPickers.push(dialog)
  syncPickers()
  dialog.show()
  const cleanup = () => {
    const index = openPickers.indexOf(dialog)
    if (index < 0) return
    openPickers.splice(index, 1)
    syncPickers()
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true})
  }
  dialog.addEventListener('close', cleanup, {once:true})
}

function DesktopDialog(props: ComponentPropsWithRef<'dialog'>) {
  const layer = useRef<HTMLDivElement>(null)
  const outside = useRef(false)
  useLayoutEffect(() => {
    const dialog = layer.current!.querySelector('dialog')!
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || openPickers.at(-1) !== dialog || e.defaultPrevented) return
      e.preventDefault()
      if (dialog.dispatchEvent(new Event('cancel',{cancelable:true}))) dialog.close()
    }
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('keydown', escape)
      const i = openPickers.indexOf(dialog)
      if (i >= 0) {openPickers.splice(i,1); syncPickers()}
    }
  }, [])
  return createPortal(<div className="picker-layer" ref={layer}
    onPointerDown={e=>{outside.current=e.target===e.currentTarget}}
    onClick={e=>{
      if (outside.current && e.target===e.currentTarget) {
        const d = openPickers.at(-1)
        if (d?.parentElement===e.currentTarget && d.dispatchEvent(new Event('cancel',{cancelable:true}))) d.close()
      }
      outside.current=false
    }}><dialog {...props}/></div>,document.body)
}

function askPlayer(title:string, initial?:string):Promise<string|null> {
  return new Promise(resolve=>{
    const host=document.createElement('div')
    const root=createRoot(host)
    function Question() {
      const dialog=useRef<HTMLDialogElement>(null)
      const field=useRef<HTMLInputElement>(null)
      useLayoutEffect(()=>{showPickerDialog(dialog.current); field.current?.select()},[])
      return <DesktopDialog ref={dialog} className="picker-dialog question" aria-label={title}
        onClose={event=>{
          const answer=event.currentTarget.returnValue==='ok' ? field.current?.value ?? 'ok' : null
          queueMicrotask(()=>{root.unmount();resolve(answer)})
        }}>
        <form onSubmit={e=>{e.preventDefault();dialog.current?.close('ok')}}>
          <h2>{title}</h2>
          {initial!==undefined && <input aria-label={title} defaultValue={initial} ref={field} maxLength={100}/>}
          <div className="chips">
            <button type="button" className="button secondary" onClick={()=>dialog.current?.close()}>取消</button>
            <button type="submit" className="button primary">确定</button>
          </div>
        </form>
      </DesktopDialog>
    }
    root.render(<Question/>)
  })
}
async function api<T>(path: string, payload?: unknown): Promise<T> {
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
  useEffect(() => { showPickerDialog(dialog.current) }, [])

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
  return <DesktopDialog className="picker-dialog account-editor" ref={dialog} aria-label={title}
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
  </DesktopDialog>
}

const NineContext = createContext(false)
const CnLongContext = createContext(false)
const BondEquipContext = createContext<Equip[]>([])

function bondEquipSignature(ids: number[]) {
  return [...new Set(ids)].sort((a, b) => a - b).join(',')
}

const mashId = 800100
const mashFive = [800190,800200,800210]
const mashLabel = (form:number) => mashFive.includes(form) ? '五星 · COST 16' : '四星 · COST 0'
const finaleMash = '五星 · COST 16 · 全队羁绊 +20%'
function groupBondForms(character: Pick<Character, 'forms' | 'form_bond_equips'> & {id?:number;servant_id?:number}, preferred?: number) {
  const groups = new Map<string, {id: number; names: string[]; ids: number[]}>()
  const forms = Object.entries(character.forms)
  if (preferred != null) forms.sort(([a], [b]) => Number(b === String(preferred)) - Number(a === String(preferred)))
  for (const [key, name] of forms) {
    const ids = character.form_bond_equips?.[key]
    const signature = ((character.id??character.servant_id)===mashId ? mashLabel(Number(key)) : '') + (ids ? bondEquipSignature(ids) : `form:${key}`)
    const group = groups.get(signature) ?? {id: Number(key), names: [], ids: ids ?? []}
    group.names.push(key === String(preferred) ? `${name}（当前）` : name)
    if((character.id??character.servant_id)===mashId && group.names.length===1) group.names[0]=mashLabel(Number(key))+' · '+group.names[0]
    groups.set(signature, group)
  }
  return [...groups.values()]
}

function hasDifferentBondForms(character: Character) {
  return groupBondForms(character).length > 1
}

// CN Atlas Academy skill snapshot. Keys are servant IDs, then skill slots (0 = passive).
import {emptySkills, skillMatches, skillLabels, unit, type SkillFilter} from './support-filter'
function SkillFilters({value,onChange}:{value:SkillFilter;onChange:(next:SkillFilter)=>void}){
  const {minimum,conditional}=value
  const selected=Object.keys(minimum)
  function toggle(key:string){
    const next={...minimum}
    if(key in next)delete next[key]
    else next[key]=''
    onChange({...value,minimum:next})
  }
  return <div className="field skill-filter" role="group" aria-label="辅助技能">
    <span>辅助技能</span>
    <div>
      <div className="skill-tags">
        <button type="button" className="chip" aria-pressed={!selected.length} onClick={()=>onChange(emptySkills)}>全部</button>
        {Object.entries(skillLabels).map(([key,name])=><button key={key} title={key} type="button" className="chip"
          aria-pressed={key in minimum} onClick={()=>toggle(key)}>{name}</button>)}
      </div>
      {!!selected.length && <div className="skill-limits">
        {selected.map(key=><label key={key}>{key} ≥
          <input type="number" min="0" step={unit(key)==='%'?'0.1':'1'} placeholder="0" aria-label={key+'最低值'}
            value={minimum[key]} onChange={e=>onChange({...value,minimum:{...minimum,[key]:e.target.value===''?'':String(Math.max(0,Number(e.target.value)))}})}/>
          {unit(key)}</label>)}
        <label><input type="checkbox" checked={conditional} onChange={e=>onChange({...value,conditional:e.target.checked})}/>含条件效果</label>
        <small>国服满级 · 各项同时满足 · 充能按单个队友合计</small>
      </div>}
    </div>
  </div>
}

const supportById: Record<string,Record<string,string[]>> = supportIndex
function SupportSummary({id}: {id?:number}) {
  const skills = id && supportById[id]
  if (!skills) return null
  return <section className="support-summary">
    <h3>辅助效果 <small>国服 · 满级 · 首回合</small></h3>
    {Object.entries(skills).map(([slot, effects])=>
      <div key={slot}><b>{slot==='0'?'被动':'技能 '+slot}</b><span>{effects.join('、')}</span></div>)}
    {!Object.keys(skills).length && <small>无符合条件的辅助效果</small>}
  </section>
}

function ServantPortrait({character, priority, form}: {
  character?: Pick<Character, 'name' | 'face' | 'forms' | 'form_bond_equips'> & {id?:number;servant_id?:number}
  priority?: boolean
  form?: number
}) {
  const equips = useContext(BondEquipContext)
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  if (!character) return <Portrait priority={priority}/>
  const groups = open ? groupBondForms(character, form) : []
  return <>
    <button type="button" className="servant-portrait-button" aria-label={`查看${character.name ?? '从者'}的从者详情`}
      onClick={() => { setOpen(true); showPickerDialog(dialog.current) }}>
      <Portrait face={character.face} priority={priority}/>
    </button>
    <DesktopDialog className="picker-dialog" ref={dialog} aria-label="从者详情" onClose={event => {
      event.stopPropagation()
      setOpen(false)
    }}>
      {open && <>
        <div className="section-header"><h2>{character.name} · 从者详情</h2>
          <button type="button" className="button secondary" onClick={() => dialog.current?.close()}>关闭</button></div>
        <div className="servant-list-scroll">
          <SupportSummary id={character.servant_id ?? character.id}/>
          <h3>特性加成礼装</h3>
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
    </DesktopDialog>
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

function FormTraits({character, form, hits}: {character: Character; form: string; hits?:string[]}) {
  const traits = character.form_bond_traits?.[form]
  if (!traits?.length) return <small>无匹配的羁绊加成特性</small>
  return <span className="trait-tags">{traits.map((trait, index) =>
    hits && !hits.includes(trait) ? <span key={index} className="trait-miss">{trait}</span> :
    <span key={index} className="trait-hit">✓ {trait}</span>
  )}</span>
}

function Choices<T extends string | number>({selectedIds,label, options, value, onChange, searchable, classIcons, disabled, previewSlot}: {
  label: string; options: {id: T; name: string | null; disabled?: boolean; face?: string | null; detail?: ReactNode; bond_effect?: string}[]; value: T | null;
  selectedIds?: T[]; previewSlot?:{scenario:Scenario;index:number;extra:boolean;aid:boolean}
  onChange: (value: T) => void; searchable?: boolean; classIcons?: boolean; disabled?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const selected = options.find(option => option.id === value)
  const [active,setActive]=useState(false)
  const aid=label.includes('助战') || !!previewSlot?.aid
  const [deltas,setDeltas]=useState<Record<string,number>>({})
  const payload=previewSlot && active ? JSON.stringify({...previewSlot.scenario,
    slots:previewSlot.scenario.slots.map(s=>hasSlot(s)?s:null),compare_slot:previewSlot.index,extra:previewSlot.extra}) : ''
  useEffect(()=>{
    if(!payload)return
    let live=true
    setDeltas({})
    void api<Preview>('/api/preview',JSON.parse(payload)).then(res=>{
      if(live)setDeltas(res.deltas||{})
    }).catch(()=>{})
    return ()=>{live=false}
  },[payload])
  const isCE = searchable && label.includes('礼装')
  const pressed = (id:T) => selectedIds ? selectedIds.includes(id) : value === id
  const buttons = (rows: typeof options) => rows.map(row =>
    <button type="button" key={row.id} className={classIcons ? 'class-icon-button' : searchable ? 'picker-option' : 'chip'}
      disabled={disabled || row.disabled}
      aria-pressed={pressed(row.id)} onClick={() => {onChange(row.id); dialog.current?.close()}}>
      {classIcons && <ClassIcon id={Number(row.id)} label={row.name ?? String(row.id)} selected={pressed(row.id)}/>}
      {row.face && <Portrait face={row.face}/>}
      {row.bond_effect ? <EquipChoiceText name={row.name || String(row.id)} effect={row.bond_effect}/>
        : classIcons ? null : row.name || row.id}
      {row.detail}</button>)
  return <div className="field choice-field" role="group" aria-label={label}>
    <span>{label}</span>
    {searchable ? <>
      <button type="button" className="button secondary picker-trigger" disabled={disabled} aria-label={`${label} · ${selected?.name || '选择'}`}
        onClick={() => {setActive(true);setQuery(''); showPickerDialog(dialog.current)}}>
        {selected?.face && <Portrait key={selected.id} face={selected.face} priority/>}
        {selected?.bond_effect ? <EquipChoiceText name={selected.name || String(selected.id)} effect={equipEffect(selected,aid)}/>
          : selected?.name || '选择'}
      </button>
      <DesktopDialog className="picker-dialog" ref={dialog} aria-label={label} onClose={()=>setActive(false)}>
        <div className="section-header"><h2>{label}</h2><button type="button" className="button secondary"
          onClick={() => dialog.current?.close()}>关闭</button></div>
        {active && (isCE ? <EquipGrid rows={options} aid={aid} value={value}
          deltas={previewSlot ? deltas : undefined}
          choose={id=>{onChange(id);dialog.current?.close()}}/> : <>
          <label className="field">搜索<input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder="名称或编号"/></label>
          <div className="picker-grid">{buttons(options.filter(row =>
            [row.name,row.id].some(v=>String(v??'').toLowerCase().includes(query.trim().toLowerCase()))))}</div>
        </>)}
      </DesktopDialog>
    </> : <div className="chips choice-buttons">{buttons(options)}</div>}
  </div>
}

const belowNine = -2
function toggleFilter(ids:number[], id:number, all:number) {
  return id===all ? [] : ids.includes(id) ? ids.filter(n=>n!==id) : [...ids,id]
}
function matchesProgress(row:Partial<Progress>, states:number[]) {
  return !states.length || states.includes(row.case ?? -1) ||
    (states.includes(belowNine) && row.level!=null && row.level<9)
}
function MultiFilter({label,options,value,onChange,classIcons}:{
  label:string; options:{id:number;name:string}[]; value:number[]; onChange:(ids:number[])=>void; classIcons?:boolean
}) {
  const all=options[0].id
  return <Choices label={label} classIcons={classIcons} options={options} value={null}
    selectedIds={value.length?value:[all]} onChange={id=>onChange(toggleFilter(value,id,all))}/>
}

const rarityOptions = [{id: -1, name: '全部'}, ...[0, 1, 2, 3, 4, 5].map(id => ({id, name: `${id} 星`}))];
const jobOptions = [{id: 0, name: '全部'}, ...classOptions]

type CharacterOption = Character & Partial<Progress>
const pickerSortOptions = rosterSortOptions.filter(option => option.id !== 'points')
type PickerSort = typeof pickerSortOptions[number]['id']

function bondStatus(row?:CharacterOption) {
  if(row?.level==null)return ''
  if(row.level>=16 || (row.growth_max && row.level>=row.growth_max))return 'max'
  return row.at_cap?'capped':''
}
function BondBadge({row}:{row?:CharacterOption}) {
  const status=bondStatus(row)
  return status?<span className={'roster-status-badge roster-status-'+status}>{status==='max'?'满绊':'已达上限'}</span>:null
}
function CharacterMeta({row}: {row: CharacterOption}) {
  const nine=useContext(NineContext)
  const remaining = bondTargetRemaining(row,nine)
  return <><small>{row.class_id != null && <ClassIcon id={row.class_id} label={className(row.class_id)}/>} {row.rarity != null &&
    <span className="rarity-stars" aria-label={`${row.rarity} 星`}>{'★'.repeat(row.rarity) || '☆'}</span>}</small>
    {row.level != null && <small>羁绊 {row.level} <BondBadge row={row}/></small>}
    {row.level != null && remaining != null && <small>距羁绊 {Math.max(nine?9:10, row.level + 1)} · {fmt(remaining)}</small>}</>
}

function CharacterOptions({crown, options, picked, onSelect, classScope = [], emptyLabel = '没有符合条件的从者。'}: {
  crown?: boolean; options: CharacterOption[]; onSelect: (id: number) => void; classScope?: number[]; emptyLabel?: string; picked?: number[]
}) {
  const [query, setQuery] = useState('')
  const [jobs, setJobs] = useState<number[]>([])
  const [rarity, setRarity] = useState<number[]>([])
  const cnLong=useContext(CnLongContext)
  const states=cnLong?[...stateNames.slice(0,3),'羁绊 15 · 满绊']:stateNames
  const [pickerSkills,setPickerSkills]=useState(emptySkills)
  const pickerSkillsHits=useMemo(()=>skillMatches(pickerSkills),[pickerSkills])
  const [bondState, setBondState] = useState<number[]>([])
  const [sort, setSort] = useState<PickerSort>('rarity')
  const [descending, setDescending] = useState(true)
  const search = query.trim().toLowerCase()
  const nine=useContext(NineContext)
  const sortValue = (row: CharacterOption) => sort === 'remaining' ? bondTargetRemaining(row,nine) : row[sort]
  const shown = options.filter(row => {
    return (!classScope.length || classScope.includes(row.class_id ?? -1)) &&
      (!jobs.length || jobs.includes(row.class_id ?? -1)) &&
      (!rarity.length || rarity.includes(row.rarity ?? -1)) && matchesProgress(row,bondState) &&
      (!pickerSkillsHits || pickerSkillsHits.has(row.id)) &&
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
          <MultiFilter label="星级" options={rarityOptions} value={rarity} onChange={setRarity}/>
          <MultiFilter label="羁绊进度" options={[{id: 0, name: '全部'}, {id:belowNine,name:'羁绊 9 以下'},
             ...states.map((name, index) => ({id: index + 1, name})), {id: -1, name: '未知'}]}
            value={bondState} onChange={setBondState}/>
          <SkillFilters value={pickerSkills} onChange={setPickerSkills}/>
          <Choices label="排序依据" options={nine?pickerSortOptions.map(o=>o.id==='remaining'?{...o,name:'距离下一级羁绊（9 级前按 9 级）'}:o):pickerSortOptions} value={sort} onChange={setSort}/>
          <Choices label="顺序" options={[{id: 'asc', name: '升序'}, {id: 'desc', name: '降序'}]}
            value={descending ? 'desc' : 'asc'} onChange={order => setDescending(order === 'desc')}/>
        </div>
        {!crown && <fieldset className="class-filter"><legend>职阶</legend>
          <button type="button" className="class-icon-button" aria-pressed={!jobs.length}
            onClick={() => setJobs([])}><ClassIcon id={0} label="全部" selected={!jobs.length}/></button>
          {classOptions.filter(row => !classScope.length || classScope.includes(row.id)).map(row =>
            <button type="button" className="class-icon-button" key={row.id} aria-pressed={jobs.includes(row.id)}
              onClick={() => setJobs(current => {
                const next = current.includes(row.id) ? current.filter(id => id !== row.id) : [...current, row.id]
                return next
              })}><ClassIcon id={row.id} label={row.name} selected={jobs.includes(row.id)}/></button>)}
        </fieldset>}
        </details>
        {crown && classScope.length > 1 && <div className="extra-classes" role="group" aria-label="Extra 职阶">
          <button className="chip" aria-pressed={!jobs.length} onClick={()=>setJobs([])}>全部</button>
          {classScope.map(id=><button key={id} className="chip" aria-pressed={jobs.includes(id)}
            onClick={()=>setJobs(current=>toggleFilter(current,id,0))}><ClassIcon id={id} selected={jobs.includes(id)}/>{id===11 ? '仇阶' : className(id)}</button>)}
        </div>}
      </div>
      {groups.size ? <div className="character-picker-results">
        {[...groups].map(([heading, rows]) => <section key={heading} aria-label={heading || '从者列表'}>
          {heading && <h3>{heading}</h3>}
          <div className="picker-grid">{rows.map(row => <div key={row.id} className="servant-picker-card" data-bond={bondStatus(row)}>
            {row.id > 0 && <ServantPortrait character={row}/>}
            <button type="button" className="picker-option" aria-pressed={picked?.includes(row.id)} onClick={() => onSelect(row.id)}><span><b>{row.isGrand && <GrandBadge/>}{row.name || row.id}</b>
              {row.id >= 0 && <CharacterMeta row={row}/>}
              {pickerSkillsHits && <small className="skill-match">{pickerSkillsHits.get(row.id)}</small>}</span>
          </button></div>)}</div>
        </section>)}
      </div> : <p className="hint">{options.length ? '没有符合条件的从者。' : emptyLabel}</p>}
  </>
}

type ChooseForm = (id:number, accept:(form:number|null)=>void)=>void
function CharacterPicker({chooseForm,crown, label, onBatch, options, value, onChange, compact, classScope = []}: {
  crown?: boolean; label: string; options: CharacterOption[]; value?: number; onChange: (id: number) => void; compact?: boolean; classScope?: number[]; chooseForm?:ChooseForm; onBatch?: (ids:number[],forms:Record<number,number>)=>void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const selected = options.find(row => row.id === value)
  const [draft,setDraft] = useState(new Map<number,number|null>())
  const picked = [...draft.keys()]
  function showPicker() {
    setDraft(new Map())
    setOpen(true)
    showPickerDialog(dialog.current)
  }
  return <div className={crown ? 'crown-picker' : compact ? 'add-picker' : 'field'}>
    {crown ? <button type="button" className="crown-card" aria-label={label + ' · ' + (selected?.name || '选择从者')}
      title={selected?.name || label} onClick={showPicker}>
      {selected ? <Portrait face={selected.face} priority/> : <span className="crown-empty">＋</span>}
      <span className="crown-name">{selected?.name || '选择从者'}</span>
    </button> : <>{!compact && label}<div className={selected ? 'servant-picker-card' : undefined}>{selected && <ServantPortrait character={selected} priority/>}<button type="button" aria-label={compact ? `添加${label}` : undefined}
      className="button secondary picker-trigger" onClick={showPicker}>
      {compact ? '＋ 添加' : selected?.name || (value === undefined ? '添加从者' : '选择从者')}</button></div></>}
    <DesktopDialog className="picker-dialog character-dialog" ref={dialog} aria-label={label} onClose={event => {
      if (event.target !== event.currentTarget) return
      setOpen(false)
      if (picked.length) onBatch?.(picked,Object.fromEntries([...draft].flatMap(([id,form])=>form===null?[]:[[id,form]])))
    }}>
      <div className="section-header"><h2>{label}</h2>
        <button type="button" className="button secondary" onClick={() => dialog.current?.close()}>关闭</button></div>
      {value ? <button type="button" className="button secondary" onClick={() => {
        onChange(0); dialog.current?.close()
      }}>清除此位置</button> : null}
      {open && <CharacterOptions crown={crown} picked={onBatch ? picked : undefined} options={options} classScope={classScope} onSelect={id => {
        if (!onBatch) {onChange(id); dialog.current?.close(); return}
        if (draft.has(id)) {
          const next = new Map(draft)
          next.delete(id)
          setDraft(next)
          return
        }
        const accept = (form:number|null)=>setDraft(current=>new Map(current).set(id,form))
        if (chooseForm) chooseForm(id,accept)
        else accept(null)
      }}/>}
    </DesktopDialog>
  </div>
}

function EquipChoiceText({name, effect}: {name: string; effect?: string}) {
  return <span><b>{name}</b>{effect && <small className="equip-choice-effect">{effect}</small>}</span>
}

type EquipRow<T> = {id:T; name:string|null; face?:string|null; bonus?:string; aid_bonus?:string; bond_effect?:string; cost?:number}
function equipEffect(row:EquipRow<unknown>, aid:boolean) {
  return (aid ? row.aid_bonus : row.bonus) || row.bond_effect
}

function EquipGrid<T extends number|string>({rows,aid,value,deltas,choose}:{
  rows:EquipRow<T>[]; aid:boolean; value?:T|null; deltas?:Record<string,number>; choose:(id:T)=>void
}) {
  const [query,setQuery] = useState('')
  const [order,setOrder] = useState('default')
  const search = query.trim().toLowerCase()
  const visible = rows.filter(row=>[row.name,row.id,equipEffect(row,aid)].some(v=>String(v??'').toLowerCase().includes(search)))
    .sort((a,b)=>order==='gain' ? (deltas?.[String(b.id)]??0)-(deltas?.[String(a.id)]??0)
      : order==='name' ? (a.name||'').localeCompare(b.name||'','zh') : 0)
  return <>
    <div className="equip-tools">
      <label className="field">搜索礼装<input autoFocus value={query} onChange={e=>setQuery(e.target.value)} placeholder="礼装名、效果或 ID"/></label>
      <label className="field">排列<select value={order} onChange={e=>setOrder(e.target.value)}>
        <option value="default">默认</option>{deltas && <option value="gain">本队收益优先</option>}
        <option value="name">按名称</option>
      </select></label>
    </div>
    <div className="picker-grid equip-grid">{visible.map(row=>{
      const delta=deltas?.[String(row.id===placeholderCE?0:row.id)]
      return <button type="button" className="picker-option" key={row.id} aria-pressed={value==null?undefined:value===row.id}
        onClick={()=>choose(row.id)}>
        {row.face && <Portrait face={row.face}/>}
        <span><b>{row.name || row.id}</b>
          {row.bond_effect && <small>{equipEffect(row,aid)}</small>}
          {delta!=null && <small className={delta<0?'negative':'positive'}>全队理论 {delta>0?'+':''}{fmt(delta)}</small>}
        </span>
      </button>
    })}</div>
    {!visible.length && <p className="hint">没有符合条件的礼装。</p>}
  </>
}

function PickMany({headingAction,chooseForm,label, options, value, onChange, servants, search, board, tone, classScope, cardDetail, automatic}: {
  label: string; options: {id: number; name: string | null; face?: string | null; bond_effect?: string}[]; value: number[];
  chooseForm?: ChooseForm; onChange: (ids: number[], forms?:Record<number,number>) => void;
  servants?: Character[]; search?: boolean; board?: boolean; tone?: 'required' | 'excluded'; classScope?: number[];
  headingAction?: ReactNode
  cardDetail?: (id: number) => ReactNode
  automatic?: Set<number>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [picking,setPicking] = useState(false)
  const available = options.filter(row => !value.includes(row.id))
  const picker = servants ? <CharacterPicker compact={board} label={label} classScope={classScope} options={servants.filter(row => !value.includes(row.id))}
      chooseForm={chooseForm} onBatch={(ids,forms)=>onChange([...value,...ids],forms)}
      onChange={id => onChange([...value, id])}/> : search ? <div className={board ? 'add-picker' : 'field'}>
      {!board && label}<button className="button secondary" aria-label={board ? `添加${label}` : undefined}
        onClick={() => {setPicking(true); showPickerDialog(dialog.current)}}>{board ? '＋ 添加' : '添加礼装'}</button>
      <DesktopDialog className="picker-dialog equip-dialog" ref={dialog} aria-label={label} onClose={()=>setPicking(false)}>
        <div className="section-header"><h2>{label}</h2><button className="button secondary" onClick={() => dialog.current?.close()}>关闭</button></div>
        {picking && <EquipGrid rows={available} aid={label.includes('助战')}
          choose={id=>{onChange([...value,id]);dialog.current?.close()}}/>}
      </DesktopDialog>
    </div> : <Choices label={label} options={available} value={null} onChange={id => onChange([...value, id])}/>
  return <div className={board ? `selection-board${tone ? ` selection-board-${tone}` : ''}` : 'pick-many'}>
    {board ? <div className="selection-heading"><h3>{label}</h3><span>{value.length} 项</span>{picker}{headingAction}</div> : picker}
    <div className={board ? `selection-cards${servants ? ' selected-servants-scroll' : ''}` : 'chips'}
      aria-label={board && servants ? `${label}已选名单` : undefined}
      role={board && servants ? 'region' : undefined}
      tabIndex={board && servants && value.length ? 0 : undefined}>{value.map(id => board ? <article key={id} data-bond={bondStatus(servants?.find(row=>row.id===id))}>
      {servants ? <ServantPortrait character={servants.find(row => row.id === id)}/>
        : search && <Portrait face={options.find(row => row.id === id)?.face}/>}
      {servants?.find(row=>row.id===id)?.isGrand && <GrandBadge/>}
      <b>{options.find(row => row.id === id)?.name || id}</b>
      {cardDetail?.(id)}
      {servants&&<BondBadge row={servants.find(row=>row.id===id)}/>}
      {automatic?.has(id)&&!bondStatus(servants?.find(row=>row.id===id))&&<small className="hint">羁绊已满</small>}
      <button type="button" className="remove-choice" aria-label={`移除 ${options.find(row => row.id === id)?.name || id}`}
        onClick={() => onChange(value.filter(item => item !== id))}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 2L8 8M8 2L2 8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/>
        </svg>
      </button>
    </article> : <button type="button" className="chip" key={id}
      aria-label={`移除 ${options.find(row => row.id === id)?.name || id}`}
      onClick={() => onChange(value.filter(item => item !== id))}>{options.find(row => row.id === id)?.name || id} ×</button>)}
      {board && !value.length && <span className="selection-empty">未添加</span>}
    </div>
  </div>
}

function PositionLocks({slots, required, onSelect, onSwap, fixed, onFixed}: {
  fixed: Filters['fixed_costs']; onFixed: (costs: Filters['fixed_costs']) => void
  slots: (Slot | null)[]; required: CharacterOption[];
  onSwap: (from: number, to: number) => void
  onSelect: (index: number, id: number | null, type: 'own' | 'friend') => void
}) {
  const [position, setPosition] = useState(0)
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const board = useRef<HTMLDivElement>(null)
  const [dragFrom,setDragFrom] = useState<number|null>(null)
  const [dropTarget, setDropTarget] = useState<number | null>(null)
  function targetAt(x: number, y: number) {
    const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-position-index]')
    return tile?.parentElement === board.current ? Number(tile.dataset.positionIndex) : null
  }
  const label = (index: number) => `${index < 3 ? '前排' : '后排'} ${index % 3 + 1}`
  const reservedCost = fixed[position + 1]
  const friendIndex = slots.findIndex(slot=>slot?.support_type === 'friend')
  const ownFixed = Object.entries(fixed).filter(([key])=>Number(key)!==friendIndex+1)
  const supportFixed = friendIndex >= 0 && fixed[friendIndex+1] != null
  return <section className="position-locks">
    <h3>锁定编队位置 <small>自出固定 {ownFixed.length} / 5　合计 COST {ownFixed.reduce((sum,[,n])=>sum+n,0)}{supportFixed && "　助战已固定"}</small></h3>
    {dragFrom!==null && <p className="hint drag-guide" role="status">{label(dragFrom)}{dropTarget===null ? ' · 松开取消' : dropTarget===dragFrom ? ' → …' : ' → '+label(dropTarget)}</p>}
    <div className="position-board" ref={board}>{slots.map((slot, index) => {
      const key = String(index + 1)
      const reserved = key in fixed
      const support = slot && slot.support_type !== 'own'
      const character = required.find(row => row.id === slot?.id)
      return <div key={index} data-position-index={index} data-drag-source={dragFrom===index || undefined} data-drop-target={dropTarget === index && dragFrom!==index || undefined} className={`servant-picker-card position-tile ${index < 3 ? 'position-tile-front' : 'position-tile-back'}${slot ? ' position-tile-filled' : ''}`}>
        <div className="position-bar"><small>{label(index)}</small>
        {(slot || reserved) && <button type="button" className="position-drag-handle" aria-label={`拖动 ${label(index)}`}
          onPointerDown={event => {
            if (event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            setDragFrom(index)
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
            setDragFrom(null)
            setDropTarget(null)
          }}
          onLostPointerCapture={() => {setDropTarget(null);setDragFrom(null)}}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            {[3,8,13].map(y=><g key={y}><circle cx="5" cy={y} r="1.5"/><circle cx="11" cy={y} r="1.5"/></g>)}
          </svg></button>}
        </div>
        <div className="position-member">
        {character && <ServantPortrait character={character} priority form={slot?.form}/>}
        <button type="button"
        className="position-tile-action"
        aria-label={support ? '解除助战锁定 '+label(index) : '锁定 '+label(index)}
        onClick={() => {
          if (support) {onSelect(index, null, 'friend'); return}
          setPosition(index)
          setOpen(true); showPickerDialog(dialog.current)
        }}>

        <b>{!support && character?.isGrand && <GrandBadge/>}{slot?.support_type === 'friend' ? '助战' : character?.name || '自动补位'}</b>
        {slot?.support_type === 'own' && <small>必选从者</small>}
      </button>
        </div>
        <div className="position-cost">
            <label className="check"><input type="checkbox" aria-label={label(index)+' 助战'}
              checked={slot?.support_type === 'friend'}
              onChange={event => onSelect(index, event.target.checked ? 0 : null, 'friend')}/>助战</label>
            <label className="check"><input type="checkbox" aria-label={label(index)+' 固定礼装'}
              checked={reserved} disabled={!support && !reserved && ownFixed.length >= 5}
              onChange={event => {
                const next = {...fixed}
                if (event.target.checked) next[key] = support ? 0 : 12
                else delete next[key]
                onFixed(next)
              }}/>固定礼装</label>
            {!support && reserved && <label>COST <input type="number" min={0} max={99} aria-label={label(index)+' 礼装 COST'}
              value={fixed[key]} onFocus={e=>e.currentTarget.select()}
              onChange={e=>onFixed({...fixed,[key]:Math.min(99,Math.max(0,Math.trunc(Number(e.target.value))))})}/></label>}
          </div>
      </div>
    })}</div>
    <DesktopDialog className="picker-dialog character-dialog" ref={dialog} aria-label="锁定编队位置" onClose={event => {
      if (event.target === event.currentTarget) setOpen(false)
    }}>
      <div className="section-header"><h2>{label(position)}</h2><button type="button" className="button secondary"
        onClick={() => dialog.current?.close()}>关闭</button></div>
      {reservedCost != null && <div className="lock-note" role="status">
        <span>固定礼装 · COST {reservedCost}</span>
        <button className="button secondary" onClick={()=>{
          const next = {...fixed}
          delete next[position+1]
          onFixed(next)
        }}>解除固定礼装</button>
      </div>}
      {slots[position] && <button type="button" className="button secondary" onClick={() => {
        onSelect(position, null, 'own'); dialog.current?.close()
      }}>解除锁定</button>}
      {open && <CharacterOptions options={required} emptyLabel="请先添加必选从者。"
        onSelect={id => {onSelect(position, id, 'own'); dialog.current?.close()}}/>}
    </DesktopDialog>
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

type Workspace = 'solver'|'party'|'long'
function useWorkspace<T,>(key:Workspace, initial:T) {
  const [all,write]=useState({solver:initial,party:initial,long:initial})
  function set(value:T|((old:T)=>T), target:Workspace=key) {
    write(prev=>({...prev,[target]:typeof value==='function' ? (value as (old:T)=>T)(prev[target]) : value}))
  }
  function sync(fn:(old:T)=>T) {
    write(prev=>({solver:fn(prev.solver),party:fn(prev.party),long:fn(prev.long)}))
  }
  return [all[key],set,sync,all] as const
}
const quests=[7,3,2,5,28,1,6,4]
const firstOpenQuest=(enabled:number[])=>quests.find(id=>enabled.includes(id))??quests[0]
const finaleAP=27
function finaleRoute(s:Scenario):Scenario {
  return {...s,grand_battle:false,multi_grand:true,
    quest:{...s.quest,base:s.multi_grand?s.quest.base:5436,ap:finaleAP}}
}
function cnRoute(s:Scenario):Scenario {
  return {...s,great_lanterns:0,bond15_overrides:{},goals:s.goals.map(g=>({...g,level:Math.min(15,g.level)}))}
}
type Lineup={name:string; job:number; runs:number; slots:Scenario['slots']; fixed_costs:Filters['fixed_costs']; filters:SearchRequest['filters']}
const newRoute=()=>({
  mode:'schedule', runs:100, shortage:'stock', strategy:'gain', strict:false,
  enabled:quests.filter(id=>id!==28), revealed:false, queue:[] as Lineup[], templates:[] as Lineup[]
})
type SavedRoute={name:string; plan:ReturnType<typeof newRoute>; scenario:Scenario}
function withCrowns(s:Scenario,ids:number[]):Scenario {
  return {...s,grand_ids:ids,slots:s.slots.map(slot=>{
    if(!s.multi_grand || slot?.support_type!=='own')return slot
    return ids.includes(slot.id)?{...slot,grand:true}:{...slot,grand:false,extra_ce_id:0,extra_mlb:false}
  })}
}

function App() {
  const [page, setPage] = useState<'crowns' | 'long' | 'party' | 'solver' | 'roster' | 'users'>('solver')
  const workspace:Workspace=page==='long'||page==='party'?page:'solver'
  const [editor,setEditor]=useState(false)
  const [routeView,setRouteView]=useState<'overview'|'result'|number>('overview')
  const queueDialog=useRef<HTMLDialogElement>(null)
  const queueDraft=useRef<Scenario|null>(null)
  const queueFilters=useRef<SearchRequest['filters']|null>(null)
  const [questJob,setQuestJob]=useState(quests[0])
  const [routeName,setRouteName]=useState('')
  const [editing,setEditing]=useState(-1)
  const [beforeEdit,setBeforeEdit]=useState<Scenario|null>(null)
  const [account, setAccount] = useState<Snapshot | null>(null)
  const [scenario, setScenario, syncScenarios, drafts] = useWorkspace<Scenario | null>(workspace,null)
  const [catalog, setCatalog] = useState<Character[]>([])
  const [equips, setEquips] = useState<Equip[]>([])
  const [saved, setSaved] = useState<Saved[]>([])
  const [result, setResult] = useState<Result | null>(null)
  const currentScenario = useRef(scenario)
  useLayoutEffect(() => { currentScenario.current = scenario }, [scenario])
  const [reference, setReference] = useState<Result | null>(null)
  const [filters, setFilters, syncFilters] = useWorkspace<Filters>(workspace,defaultFilters)
  const [pendingForm, setPendingForm] = useState<Character | null>(null)
  const formDialog = useRef<HTMLDialogElement>(null)
  const [positionLocks, setPositionLocks, syncLocks] = useWorkspace<Scenario["slots"]>(workspace,Array(6).fill(null))
  const [plan,setPlan] = useState(newRoute)
  const [longResult,setLongResult] = useState<{key:string; data:LongResult; crowns:number[]}|null>(null)
  const [completedSearch, setCompletedSearch] = useState<{key: string; request: SearchRequest; result: SearchResult} | null>(null)
  const searchGeneration = useRef(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [accountNotice, setAccountNotice] = useState('')
  const [accountError, setAccountError] = useState('')
  const [job,setJob]=useState('')
  const [swap,setSwap]=useState<number|null>(null)
  const [preview,setPreview]=useState<Preview|null>(null)
  const [previewError,setPreviewError]=useState('')
  const [working, setWorking] = useState(false)
  const [name, setName] = useState('')
  const [query, setQuery] = useState('')
  const [visibleCount,setVisibleCount]=useState(60)
  const [rosterClass, setRosterClass] = useState<number[]>([])
  const [rosterSkills,setRosterSkills]=useState(emptySkills)
  const rosterSkillsHits=useMemo(()=>skillMatches(rosterSkills),[rosterSkills])
  const [rosterState, setRosterState] = useState<number[]>([])
  const [rosterRarity, setRosterRarity] = useState<number[]>([])
  const [rosterSort, setRosterSort] = useState<RosterSort>('rarity')
  const [rosterDescending, setRosterDescending] = useState(true)
  const [users, setUsers] = useState<LocalUser[]>([])
  const [revision,setRevision] = useState<string|null|undefined>(undefined)
  const [refreshFailure,setRefreshFailure] = useState('')
  const refreshedAccount = useRef<Snapshot|null>(null)
  const [gameData, setGameData] = useState<GameDataStatus | null>(null)
  const [selectedUser, setSelectedUser] = useState<number | null>(null)
  const [activeSnapshotId, setActiveSnapshotId] = useState<number | null>(null)
  const [newUser, setNewUser] = useState('')
  const [userError, setUserError] = useState('')
  const userDialog = useRef<HTMLDialogElement>(null)
  const [accountEdit, setAccountEdit] = useState<Progress | null>(null)

  const [maximized, setMaximized] = useState(false)
  const desktop = getDesktopWebView()
  const fileInput = useRef<HTMLInputElement>(null)
  const importTarget = useRef<LocalUser | null>(null)
  const results = useRef<HTMLElement>(null)

  useEffect(() => {
    if (pendingForm && !formDialog.current?.open) showPickerDialog(formDialog.current)
  }, [pendingForm])

  function invalidateSearch() {
    searchGeneration.current += 1
    setCompletedSearch(null)
  }

  function loadAccount(snapshot: Snapshot) {
    setAccount(snapshot)
    const fresh = newScenario(snapshot)
    fresh.grand_ids = availableCrowns(snapshot, snapshot.settings?.crowns ?? [])
    syncScenarios(()=>fresh)
    setScenario(finaleRoute(fresh),'long')
    setPlan(newRoute())
    setRouteName('')
    setQuestJob(quests[0])
    setRouteView('overview')
    setEditor(false)
    setBeforeEdit(null)
    setEditing(-1)
    setLongResult(null)
    setResult(null)
    setReference(null)
    syncFilters(()=>({...defaultFilters, cost: snapshot.cost_max ?? defaultFilters.cost}))
    syncLocks(()=>Array(6).fill(null))
    invalidateSearch()
  }

  function loadUsers(state: UserState) {
    setRevision(state.revision)
    setUsers(state.users)
    setSelectedUser(state.selected_user_id)
    setActiveSnapshotId(state.snapshot?.id ?? null)
    if (state.snapshot) loadAccount(state.snapshot)
    else {
      setAccount(null)
      syncScenarios(()=>null)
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
    if (page !== 'users' && !updateRunning) return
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

  useEffect(()=>{
    const next=gameData?.updated_at
    if (!next || revision===undefined || revision===next || gameData.running || working || refreshFailure) return
    if (!account) {setRevision(next);return}
    let active=true
    const history=account.id!==activeSnapshotId ? '&history='+account.id : ''
    void pendingWrites.current.then(()=>api<{state:UserState;equips:Equip[];servants:Character[]}>(
      '/api/game-data/view?region='+account.region+history
    )).then(({state,servants,equips})=>{
      if (!active) return
      const snapshot=state.snapshot
      if (!snapshot || snapshot.region!==account.region || state.selected_user_id!==selectedUser || state.revision!==next)
        throw new Error('账号或资料版本已变化')
      refreshedAccount.current=snapshot
      setAccount(snapshot)
      setUsers(state.users)
      if (!history) setActiveSnapshotId(snapshot.id)
      syncScenarios(current=>current && {...current,snapshot_id:snapshot.id})
      setEquips(equips)
      setCatalog(servants)
      invalidateSearch()
      setResult(null)
      setReference(null)
      setLongResult(null)
      setRevision(next)
    }).catch(e=>{if(active)setRefreshFailure(String(e))})
    return ()=>{active=false}
  },[gameData?.updated_at,gameData?.running,revision,working,account,activeSnapshotId,selectedUser,refreshFailure])

  useEffect(() => {
    if (!account || refreshedAccount.current===account) return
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
    syncScenarios(current => current && {...current, snapshot_id: snapshot.id,
      goals: current.goals.filter(goal => (progress.get(goal.id)?.level ?? 0) < goal.level),
      bond15_overrides: Object.fromEntries(Object.entries(current.bond15_overrides || {})
        .filter(([id]) => progress.get(Number(id))?.level === 15))})
    setLongResult(null)
    searchGeneration.current += 1
    setCompletedSearch(old=>old && {...old, key:'progress-changed', request:{...old.request,
      snapshot_id:snapshot.id,scenario:{...old.request.scenario,snapshot_id:snapshot.id}}})
    setResult(null)
    setReference(null)
    setError('')
    setNotice('羁绊数据已保存。')
  }

  function update(patch: Partial<Scenario>) {
    setScenario(current => current && {...current, ...patch})
    if(page==="party")setResult(null)
    setError('')
    setNotice('')
  }

  function setSlot(index: number, patch: Partial<Slot>) {
    if (!scenario) return
    const slots = [...scenario.slots]
    const slot = {...(slots[index] || emptySlot()), ...patch}
    if (scenario.multi_grand && slot.id===mashId && !mashFive.includes(slot.form)) slot.form=mashFive[0]
    slots[index] = slot
    if (scenario.multi_grand && slot.support_type !== 'own') {
      slot.grand = scenario.double_support !== false
      if (!slot.grand) { slot.extra_ce_id = 0; slot.extra_mlb = false }
    } else if (scenario.multi_grand && slot.support_type === 'own') {
      slot.grand = !!scenario.grand_ids?.includes(slot.id)
      if (!slot.grand) { slot.extra_ce_id = 0; slot.extra_mlb = false }
    } else if (scenario.grand_battle && slot.support_type==='own' && slot.id!==scenario.slots[index]?.id) {
      slot.grand=false
      slot.extra_ce_id=0
      slot.extra_mlb=false
    }
    const own = new Set(slots.filter(slot => slot?.support_type === 'own').map(slot => slot?.id))
    const fixed_costs = {...scenario.fixed_costs}
    if (slot.ce_id || !hasSlot(slot) || slot.support_type !== scenario.slots[index]?.support_type) delete fixed_costs[index+1]
    update({slots:scenario.grand_battle?assignGrand(slots,scenario.grand_ids??[]):slots, fixed_costs, goals: page==="long"?scenario.goals:scenario.goals.filter(goal => own.has(goal.id))})
  }

  function setBaseEquip(index:number, id:number) {
    const slot=scenario?.slots[index]
    if(!scenario || !slot)return
    const fixed_costs={...scenario.fixed_costs}
    if(id===placeholderCE)fixed_costs[index+1]=slot.support_type==='own'?(fixed_costs[index+1]??12):0
    else delete fixed_costs[index+1]
    const slots=[...scenario.slots]
    slots[index]={...slot,ce_id:id===placeholderCE?0:id,mlb:id>0}
    update({slots,fixed_costs})
  }

  function setGoal(id: number, level: number) {
    if (!scenario) return
    const goals = scenario.goals.filter(goal => goal.id !== id)
    if (level) goals.push({...scenario.goals.find(g=>g.id===id), id, level})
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
      await pendingWrites.current
      const snapshot = await api<Snapshot>(`/api/imports?user_id=${user.id}`, payload)
      if (user.id === selectedUser) {
        setUsers(current => current.map(row => row.id === user.id ? {...row, snapshot_id: snapshot.id} : row))
        loadAccount(snapshot)
        setActiveSnapshotId(snapshot.id)
      } else {
        loadUsers(await api<UserState>(`/api/users/${user.id}/select`, {}))
      }
      setAccountNotice(`已导入 ${snapshot.roster.length} 位从者，当前账号为「${user.name}」。${snapshot.crowns_imported ? "已同步冠位名单 " + (snapshot.settings?.crowns?.length ?? 0) + " / " + (7+extraLimit(snapshot.region)) + "。" : "未读取到完整冠位配置，沿用本地名单。"}`)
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
        required_weights:Object.fromEntries(Object.entries(current.required_weights||{}).filter(([id])=>selected.has(Number(id)))),
        required_forms: Object.fromEntries(Object.entries(current.required_forms).filter(([id]) => selected.has(Number(id))))}))
      return
    }
    setFilters(current => ({...current, [key]: value}))
  }

  async function compute<T>(path:string,request:unknown){
    const id=crypto.randomUUID()
    setJob(id)
    try {return await api<T>(path+'?job='+id,request)}
    finally {setJob('')}
  }

  function moveMember(from:number,to:number){
    if(!scenario || from===to || from<0 || from>5) return
    const slots=scenario.slots.slice()
    const old=slots[from]
    slots[from]=slots[to];slots[to]=old
    const fixed_costs = {...scenario.fixed_costs}
    const sourceCost = fixed_costs[from+1]
    const targetCost = fixed_costs[to+1]
    delete fixed_costs[from+1]
    delete fixed_costs[to+1]
    if (sourceCost != null) fixed_costs[to+1] = sourceCost
    if (targetCost != null) fixed_costs[from+1] = targetCost
    update({slots,fixed_costs})
    setSwap(null)
  }
  useEffect(()=>{
    setSwap(null)
    setError(current => current === '已取消计算' ? '' : current)
    document.querySelector('.app-scroll')?.scrollTo(0,0)
  },[page])
  useEffect(()=>{
    setPreview(null);setPreviewError('')
    if((page!=='party'&&!(page==='long'&&editor&&plan.mode==='queue'))||!scenario||!scenario.slots.some(s=>s?.id && s.support_type==='own')) return
    let current=true
    const timer=setTimeout(()=>{
      void api<Preview>('/api/preview',{...scenario, slots:scenario.slots.map(s=>hasSlot(s)?s:null)}).then(data=>{
        if(current)setPreview(data)
      }).catch(e=>{if(current)setPreviewError(e.message)})
    },200)
    return ()=>{current=false;clearTimeout(timer)}
  },[page,scenario,editor,plan.mode])
  function solve() {
    if (!searchRequest || searchKey === null) return
    const request = searchRequest
    const generation = ++searchGeneration.current
    void perform(async () => {
      try {
        const result = await compute<SearchResult>('/api/recommendations', request)
        if (generation === searchGeneration.current) {
          setCompletedSearch({key: searchKey, request, result})
          requestAnimationFrame(()=>document.getElementById('recommendations')?.scrollIntoView({block:'start'}))
        }
      } catch (error) {
        if (generation === searchGeneration.current) throw error
      }
    })
  }

  function swapPositions(from: number, to: number) {
    setFilters(current => {
      const costs = {...current.fixed_costs}
      const a = costs[from+1], b = costs[to+1]
      delete costs[from+1]
      delete costs[to+1]
      if (a != null) costs[to+1] = a
      if (b != null) costs[from+1] = b
      return {...current, fixed_costs:costs}
    })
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
    if (type === 'friend' && id !== null && index+1 in filters.fixed_costs) {
      setFilters(current=>({...current, support_ce:0, fixed_costs:{...current.fixed_costs,[index+1]:0}}))
    }
    const oldSupport = positionLocks.find(slot => slot && slot.support_type !== 'own')
    const next = positionLocks.map((slot, i) => {
      if (i === index) {
        if (id === null) return null
        if (type === 'friend' && oldSupport?.id === id) return oldSupport
        const existing = type === 'own' ? scenario?.slots.find(member => member?.id === id && member.support_type === 'own') : null
        return {...emptySlot(), id, support_type: type, form: existing?.form ?? 0,
          event_rate: existing?.event_rate ?? 0, event_flat: existing?.event_flat ?? 0}
      }
      if (id !== null && slot && (type === 'friend' ? slot.support_type !== 'own' : slot.support_type === 'own' && slot.id === id)) return null
      return slot
    })
    setPositionLocks(next)
    if (previous && previous.support_type !== 'own' && !next.some(slot => slot && slot.support_type !== 'own')) {
      setFilters(current => {
        const fixed_costs = {...current.fixed_costs}
        delete fixed_costs[index+1]
        return {...current, fixed_costs, support_ce: 0, extra_support_ce: 0}
      })
    }
    setError('')
  }

  function replaceResult(team:Recommendation, next:Recommendation) {
    setCompletedSearch(old => old && old.result.results.includes(team) ? {...old,result:{
      ...old.result,results:old.result.results.map(row=>row===team?next:row)
    }} : old)
  }

  function editResult(team:Recommendation, index:number, change:number|{id:number;form:number}) {
    if (!currentSearch || working) return
    const {request}=currentSearch
    const slots=team.slots.slice()
    const fixedCosts={...(team.fixedCosts??request.filters.fixed_costs)}
    const pools=team.pools?.slice() ?? slots.map(slot=>{
      if(!slot || (slot.support_type && slot.support_type!=='own')) return []
      const options=team.per_run.find(g=>g.id===slot.id)?.replacements??[]
      return [{id:slot.id,form:slot.form??0},...options.map(({id,form})=>({id,form}))]
    })
    if(typeof change==='number'){
      const to=change
      if(to===index)return
      ;[slots[index],slots[to]]=[slots[to],slots[index]]
      ;[pools[index],pools[to]]=[pools[to],pools[index]]
      const a=fixedCosts[index+1], b=fixedCosts[to+1]
      delete fixedCosts[index+1]
      delete fixedCosts[to+1]
      if(a!=null)fixedCosts[to+1]=a
      if(b!=null)fixedCosts[index+1]=b
    } else {
      const slot=slots[index]
      if(!slot)return
      slots[index]={...slot,id:change.id,form:change.form}
    }
    void perform(async()=>{
      const updated=await api<Recommendation>('/api/recommendations/recalculate',{
        ...request.scenario,snapshot_id:request.snapshot_id,filters:request.filters,slots,pools,fixed_costs:fixedCosts
      })
      replaceResult(team,{...updated,pools,fixedCosts,original:team.original??team})
    })
  }

  function applyRecommendation(team: Recommendation) {
    if (!currentSearch?.result.results.includes(team)) return
    const slots = team.slots.map(slot => slot && {...emptySlot(), ...slot})
    const source=currentSearch.request.scenario
    const next = {...source, goals:source.goals.filter(goal=>slots.some(s=>s?.support_type==='own' && s.id===goal.id)), slots:source.grand_battle?assignGrand(slots,source.grand_ids??[]):slots,
      fixed_costs:team.fixedCosts??currentSearch.request.filters.fixed_costs}
    setScenario(next,'party')
    setResult(null)
    setPage('party')
    calculate(next)
  }

  function openPlan(id: string) {
    if (!id) return
    void perform(async () => {
      const plan = await api<{snapshot: Snapshot; scenario: Scenario; result: Result}>(`/api/plans/${id}`)
      if(plan.snapshot.id!==account?.id) loadAccount(plan.snapshot)
      setFilters(current=>({...current,
        fixed_costs:plan.scenario.fixed_costs || {}}))
      setPositionLocks(plan.scenario.slots.map((slot,i)=>
        slot && slot.support_type !== 'own' && plan.scenario.fixed_costs?.[i+1] != null
          ? {...emptySlot(),support_type:'friend'} : null))
      const saved = plan.scenario
      const restored = {...newScenario(plan.snapshot), ...saved,
        quest:{...saved.quest,ap:saved.quest.ap || defaultAP,seconds:0},
        teapots:0,lanterns:0,great_lanterns:0}
      if(restored.grand_battle){
        restored.grand_ids=availableCrowns(plan.snapshot,plan.snapshot.settings?.crowns??[])
        const lead=restored.slots.find(s=>s?.id&&s.support_type==='own')
        restored.grand_class??=groupOf(plan.snapshot.roster.find(r=>r.servant_id===lead?.id)?.class_id)[0]
        restored.slots=assignGrand(restored.slots,restored.grand_ids??plan.snapshot.settings?.crowns??[])
      }
      setScenario(restored,'party')
      const recalculate = restored.grand_battle || !saved.quest.ap || saved.quest.seconds || saved.teapots || saved.lanterns || saved.great_lanterns
      setResult(recalculate ? await api<Result>('/api/calculate',restored) : plan.result)
      setPage('party')
    })
  }

  const cnLong=page==='long' && account?.region==='CN'
  const progressRows=useMemo(()=>cnLong?account.roster.map(r=>({
    ...r,growth_max:Math.min(15,r.growth_max),
    unlocked_cap:r.unlocked_cap==null?null:Math.min(15,r.unlocked_cap),
    ...((r.level??0)>=15?{level:15,case:4,at_cap:true,remaining:null}:{})
  })):account?.roster,[account,cnLong])
  const owned = useMemo<Character[]>(() => progressRows?.map(row => ({...row, id: row.servant_id,
    isGrand:!!(scenario?.multi_grand || scenario?.grand_battle) && scenario?.grand_ids?.includes(row.servant_id),
    rarity:row.servant_id===mashId && scenario?.multi_grand ? 5 : row.rarity})) || [], [progressRows,scenario?.multi_grand,scenario?.grand_battle,scenario?.grand_ids,page])
  const grandScope=scenario?.grand_battle?groupOf(scenario.grand_class):[]
  const solverScope=grandScope.length?grandScope:filters.classes
  const eligible=owned.filter(row=>!solverScope.length||solverScope.includes(row.class_id??0))
  const canPlanEquip = (ce: Equip) => account?.owned_equips?.[ce.id] ||
    (account?.region === 'CN' && scenario?.multi_grand && ce.id === 9311450)
  const selectableSupportEquips = equips.filter(ce => ce.support_allowed !== false)
  const roster = useMemo(() => new Map(progressRows?.map(row => [row.servant_id, row])), [progressRows])
  const capped = new Set([...roster.values()].filter(row => {
    const full = scenario?.bond15_overrides?.[row.servant_id]
    const extended = full === false && row.unlocked_cap === 15 && row.growth_max >= 16
    if(page==='long' && full!==true && scenario?.goals.some(g=>g.id===row.servant_id && g.level>(row.unlocked_cap??0)))return false
    return full === true || (row.at_cap && !extended)
  }).map(row => row.servant_id))
  const autoExcluded = new Set([...capped].filter(id => !(page!=='long'&&scenario?.multi_grand && id===mashId) && !filters.allow_capped_servants.includes(id)))
  const isNine = (id:number) => !!filters.exclude_nine && roster.get(id)?.level===9 &&
    !filters.required_servants.includes(id) && !positionLocks.some(slot=>slot?.support_type==='own' && slot.id===id)
  const nineExcluded = (id:number) => isNine(id) && !filters.nine_exempt?.includes(id)
  const requiredCandidates = eligible.filter(row => !autoExcluded.has(row.id) && !filters.excluded_servants.includes(row.id) && !nineExcluded(row.id))
  const exclusionCandidates = eligible.filter(row => autoExcluded.has(row.id) || !filters.required_servants.includes(row.id))
  const displayedExclusions = exclusionCandidates.filter(row =>
    autoExcluded.has(row.id) || nineExcluded(row.id) || filters.excluded_servants.includes(row.id)).map(row => row.id)
  function changeExcluded(ids: number[]) {
    const selected = new Set(ids)
    const visible = new Set(exclusionCandidates.map(row => row.id))
    setFilters(current => ({...current,
      nine_exempt: [...(current.nine_exempt||[]).filter(id=>!visible.has(id)),
        ...[...visible].filter(id=>isNine(id)&&!selected.has(id))],
      excluded_servants: [...current.excluded_servants.filter(id => !visible.has(id)), ...ids.filter(id =>
        (!nineExcluded(id) || current.excluded_servants.includes(id)) &&
        (!capped.has(id) || (page!=='long'&&scenario?.multi_grand && id===mashId)))],
      allow_capped_servants: [...current.allow_capped_servants.filter(id => !visible.has(id)),
        ...[...capped].filter(id => visible.has(id) && !selected.has(id))]}))
  }
  const requiredIds = new Set(requiredCandidates.filter(row => filters.required_servants.includes(row.id)).map(row => row.id))
  const searchLocks = positionLocks.map(slot => slot?.support_type === 'own' && !requiredIds.has(slot.id) ? null : slot)
  const bond15Candidates = eligible.filter(row => roster.get(row.id)?.level === 15)
  const moreRows=useRef<HTMLDivElement>(null)
  useEffect(()=>{setVisibleCount(60)},[query,rosterClass,rosterState,rosterSkillsHits,rosterRarity,rosterSort,rosterDescending,account])
  const rosterSearch = query.trim().toLowerCase()
  const shown = useMemo(() => [...roster.values()].filter(row =>
    (!rosterClass.length || rosterClass.includes(row.class_id ?? -1)) && (!rosterRarity.length || rosterRarity.includes(row.rarity ?? -1)) &&
    matchesProgress(row,rosterState) && (!rosterSkillsHits || rosterSkillsHits.has(row.servant_id)) &&
    (!rosterSearch || [row.name, row.servant_id, row.collection_no].some(field =>
      String(field ?? '').toLowerCase().includes(rosterSearch))))
    .sort((a, b) => {
      const first = rosterSort === 'remaining' ? bondTargetRemaining(a) : a[rosterSort]
      const second = rosterSort === 'remaining' ? bondTargetRemaining(b) : b[rosterSort]
      if (first == null || second == null) {
        return Number(first == null) - Number(second == null) || a.servant_id - b.servant_id
      }
      return (rosterDescending ? second - first : first - second) || a.servant_id - b.servant_id
    }), [roster, rosterClass, rosterRarity, rosterState, rosterSkillsHits, rosterSearch, rosterSort, rosterDescending])
  useEffect(()=>{
    if(page!=='roster'||!moreRows.current||visibleCount>=shown.length)return
    const observer=new IntersectionObserver(entries=>{
      if(entries[0].isIntersecting)setVisibleCount(n=>n+60)
    },{rootMargin:'500px'})
    observer.observe(moreRows.current)
    return ()=>observer.disconnect()
  },[page,visibleCount,shown.length])
  const supportPosition = searchLocks.findIndex(slot=>slot?.support_type === 'friend')
  const supportReserved = supportPosition >= 0 && filters.fixed_costs[supportPosition+1] != null
  const grandChoices = scenario?.grand_battle ? scenario.slots.flatMap((slot,index) =>
    slot?.id && slot.support_type === 'own' && scenario.grand_ids?.includes(slot.id)
      ? [{id:slot.id, position:index+1}] : []) : []
  const hasTeam = scenario?.slots.some(slot => slot?.id && slot.support_type === 'own')
  const searchRequest: SearchRequest | null = scenario && {
    snapshot_id: scenario.snapshot_id,
    scenario: {...scenario, goals: scenario.goals.filter(goal => !autoExcluded.has(goal.id)),
      slots: scenario.slots.map((slot, index) =>
        searchLocks[index] || (slot?.id && slot.support_type === 'own' ? slot : null))},
    filters: {...filters, classes:solverScope, position_only: true,
      required_weights:Object.fromEntries([...requiredIds].map(id=>[id,filters.required_weights?.[id]??0.5])),
      required_servants: filters.required_servants.filter(id => requiredIds.has(id)),
      required_forms: Object.fromEntries(Object.entries(filters.required_forms).filter(([id]) => requiredIds.has(Number(id)))),
      locked: searchLocks.flatMap((slot, index) => slot?.support_type === 'own' ? [index + 1] : [])}
  }
  const longRequest = scenario && {snapshot_id:scenario.snapshot_id,
    scenario:{...scenario,slots:[],fixed_costs:{}},plan}
  const manual=plan.mode==='queue'
  const rows=manual?plan.queue:plan.templates
  const selectedQuest=scenario?.multi_grand && typeof routeView==='number'?routeView:null
  const visibleRows=rows.flatMap((r,i)=>selectedQuest===null || r.job===selectedQuest?[i]:[])
  const activeRows=rows.filter(r=>!scenario?.multi_grand||plan.enabled.includes(r.job))
  function showRoute(view:typeof routeView){
    setRouteView(view)
    requestAnimationFrame(()=>document.querySelector('.route-layout')?.scrollIntoView({block:'nearest'}))
  }
  function toggleQuest(id:number){
    const enabled=plan.enabled.includes(id)?plan.enabled.filter(n=>n!==id):[...plan.enabled,id]
    const reveal=!plan.revealed && enabled.filter(n=>n!==28).length<=3
    if(reveal && !enabled.includes(28))enabled.push(28)
    setPlan({...plan,enabled,revealed:plan.revealed||reveal})
  }
  const routes=account?.settings?.routes||[]
  function setRows(next:Lineup[]) {
    setPlan({...plan,[manual?'queue':'templates']:next})
  }
  function sendTeam(team:Scenario, sourceFilters?:SearchRequest['filters']) {
    const dest=drafts.long
    if(!dest || !searchRequest || !team.multi_grand)return
    if(editor){setError('请先在终章规划完成当前队伍编辑。');return}
    const first=!plan.queue.length && !plan.templates.length
    if(!first && ((dest.multi_grand && (dest.double_support!==false)!==(team.double_support!==false)) || !!dest.multi_grand!==!!team.multi_grand || !!dest.grand_battle!==!!team.grand_battle || dest.quest.base!==team.quest.base)){
      setError('终章规划的战斗模式或基础羁绊不同，请先保存并新建规划。')
      return
    }
    const goals=[...dest.goals,...team.goals.filter(g=>!dest.goals.some(d=>d.id===g.id))]
    const next=finaleRoute({...(first?team:dest),goals})
    queueFilters.current=sourceFilters??searchRequest.filters
    queueDraft.current={...next,slots:team.slots,fixed_costs:team.fixed_costs}
    showPickerDialog(queueDialog.current)
  }
  function appendQueue(destination:number){
    const next=queueDraft.current
    if(!next||!searchRequest||!plan.enabled.includes(destination))return
    const team=next
    queueDialog.current?.close()
    setQuestJob(destination)
    setScenario(account?.region==='CN'?cnRoute(next):next,'long')
    setPlan({...plan,mode:'queue',queue:[...plan.queue,{name:'队伍 '+(plan.queue.length+1),job:destination,runs:0,
      slots:team.slots.map(s=>hasSlot(s)?s:null),fixed_costs:team.fixed_costs||{},filters:queueFilters.current??searchRequest.filters}]})
    setEditor(false)
    setRouteView('overview')
    setError('')
    setNotice('已加入终章规划 → 手动队列 · '+className(destination)+' · 第 '+(plan.queue.length+1)+' 队')
    document.querySelector('.app-scroll')?.scrollTo(0,0)
  }
  function beginEdit(index=-1){
    if(!scenario || !account)return
    const item=rows[index]
    setBeforeEdit(scenario)
    setEditing(index)
    setEditor(true)
    setQuestJob(item?.job ?? selectedQuest ?? firstOpenQuest(plan.enabled))
    if(manual)update({slots:item?.slots || Array(6).fill(null),fixed_costs:item?.fixed_costs||{}})
    else {
      setPositionLocks(item?.slots || Array(6).fill(null))
      setFilters(item?.filters || {...defaultFilters,cost:account.cost_max??114})
    }
    requestAnimationFrame(()=>document.getElementById('lineup-editor')?.scrollIntoView({block:'start'}))
  }
  function commitLineup(){
    if(!scenario || !searchRequest)return
    const item=rows[editing]
    if(!manual && filters.required_servants.some(id=>!requiredIds.has(id))){
      setError('必选从者已达上限或不在可用名单，请设置解锁目标或调整必选。')
      return
    }
    const entry={name:item?.name||((manual?'队伍 ':'模板 ')+(rows.length+1)),job:questJob,runs:item?.runs||0,
      slots:manual?scenario.slots.map(s=>hasSlot(s)?s:null):searchLocks,filters:searchRequest.filters,
      fixed_costs:manual?scenario.fixed_costs||{}:filters.fixed_costs}
    setError('')
    setRows(item?rows.map((r,i)=>i===editing?entry:r):[...rows,entry])
    if(selectedQuest!==null)setRouteView(questJob)
    setEditor(false)
  }
  // The launcher assigns a fresh HTTP port on each launch. Persist outside WebView storage.
  const pendingWrites = useRef(Promise.resolve())
  function persist(kind:'crowns'|'presets'|'routes', value:number[]|Preset[]|SavedRoute[]) {
    if (!account) return
    const {id, region} = account
    pendingWrites.current = pendingWrites.current.then(async () => {
      await api('/api/settings/'+kind, {snapshot_id:id, region, value})
      setAccount(current => current?.id===id && current.region===region
        ? {...current,settings:{...current.settings,[kind]:value}} : current)
    }).catch(error => setError('保存本机设置失败，'+error.message))
  }
  const mode = scenario?.multi_grand ? 'multi' : scenario?.grand_battle ? 'grand' : 'normal'
  const battleModes = {normal:'普通战',grand:'冠位战',multi:'终章'} as const
  const doubleSupport = mode === 'multi' ? scenario?.double_support !== false : mode === 'grand'
  async function selectGrandGroup(group:number[], patch:Partial<Scenario>={}) {
    if(!scenario)return
    const next={...scenario,...patch,grand_class:group[0]}
    if(page==='party'){
      const slots=next.slots.map(s=>{
        if(!s?.id)return s
        const job=roster.get(s.id)?.class_id??catalog.find(row=>row.id===s.id)?.class_id
        return group.includes(job??0)?s:null
      })
      const removed=next.slots.filter((s,i)=>s&&!slots[i])
      if(removed.length && !await askPlayer('切换后将移除 '+removed.length+' 位不符合职阶的从者及其礼装，继续吗？'))return
      next.slots=assignGrand(slots,next.grand_ids??[])
      next.fixed_costs=Object.fromEntries(Object.entries(next.fixed_costs||{}).filter(([pos])=>slots[Number(pos)-1]))
      next.goals=next.goals.filter(g=>slots.some(s=>s?.support_type==='own'&&s.id===g.id))
    }
    update(next)
  }
  function changeMode(next: 'normal'|'grand'|'multi', ids=scenario?.grand_ids ?? [], double=scenario?.double_support!==false) {
    if (!scenario) return
    if(page==='long' && next!=='multi')return
    const grand = next === 'grand', multi = next === 'multi'
    const twoSupport = grand || (multi && double)
    const initial=page==='party'?scenario.slots.find(s=>s?.id&&s.support_type==='own')?.id:filters.required_servants[0]
    const group=grand?groupOf(scenario.grand_class??roster.get(initial??0)?.class_id??filters.classes[0]):[]
    const sourceSlots=grand && page==='party'?assignGrand(scenario.slots.map(s=>mode==='multi'&&s?.support_type==='own'?{...s,grand:false}:s),ids):scenario.slots
    const slots = sourceSlots.map(slot => {
      if (!slot) return null
      if (slot.id===mashId && multi && !mashFive.includes(slot.form)) slot={...slot,form:mashFive[0]}
      if (slot.id===mashId && mode==='multi' && !multi) slot={...slot,form:0}
      const allowed = slot.support_type !== 'own' ? twoSupport && (multi || slot.grand) :
        multi ? ids.includes(slot.id) : grand && slot.grand
      return allowed ? {...slot, grand:true} : {...slot, grand:false, extra_ce_id:0, extra_mlb:false}
    })
    const defaults = {normal: defaultQuestBond, grand: 4748, multi: 5436}
    const base = next === mode || (next === 'normal' && scenario.quest.base !== defaults[mode])
      ? scenario.quest.base : defaults[next]
    const patch={grand_battle:grand, multi_grand:multi, grand_ids:ids, double_support:double, slots,
      quest:{...scenario.quest,base}}
    if(grand)void selectGrandGroup(group,patch)
    else update(patch)
    if (!twoSupport) setFilter('extra_support_ce', 0)
  }
  function configureCrowns(ids:number[]) {
    syncScenarios(s=>s&&withCrowns(s,ids))
    setScenario(s=>s?.grand_battle?{...s,slots:assignGrand(s.slots,ids)}:s,'party')
    setPlan(prev=>({...prev,queue:prev.queue.map(r=>({...r,slots:drafts.long?withCrowns({...drafts.long,slots:r.slots},ids).slots:r.slots}))}))
    setResult(null)
    persist('crowns',ids)
  }
  const searchKey = searchRequest ? JSON.stringify(searchRequest) : null
  const currentSearch = page==='solver' ? completedSearch : null
  const recommendations = currentSearch?.result

  const draftAccept = useRef<((form:number|null)=>void)|null>(null)
  const chooseRequiredForm:ChooseForm = (id,accept)=>{
    const row = requiredCandidates.find(r=>r.id===id)
    if (!row || (mode==='multi' && id===mashId) || !hasDifferentBondForms(row)) {
      accept(null)
      return
    }
    draftAccept.current = accept
    setPendingForm(row)
  }

  function changeRequired(ids:number[], forms?:Record<number,number>) {
    setFilter('required_servants', ids)
    if (forms) setFilters(current=>({...current,required_forms:{...current.required_forms,...forms}}))
  }

  function confirmForm(form: number | null) {
    if (!pendingForm || !requiredCandidates.some(row => row.id === pendingForm.id)) {
      formDialog.current?.close()
      return
    }
    if (draftAccept.current) {
      draftAccept.current(form)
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

  return <NineContext.Provider value={!!filters.exclude_nine && (page==='solver'||(page==='long'&&editor))}><CnLongContext.Provider value={cnLong}><BondEquipContext.Provider value={equips}>
    <header className="top" onClick={e=>{if (!(e.target as HTMLElement).closest(".window-controls") && !desktop) openPickers.at(-1)?.close()}}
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
        <button type="button" className="brand" aria-label="FGO 羁绊规划器" onClick={() => setPage('solver')}>
          <img className="brand-icon" src={lanternIcon} alt="" aria-hidden="true"/>
          <span>FGO 羁绊规划器</span>
        </button>
        <nav aria-label="页面">
          <button className={page === 'solver' ? 'active' : ''} onClick={() => setPage('solver')}>自动组队</button>
          <button className={page === 'party' ? 'active' : ''} onClick={() => setPage('party')}>羁绊计算器</button>
          <button className={page === 'long' ? 'active' : ''} onClick={() => setPage('long')}>终章规划</button>
          <button className={page === 'roster'||page === 'crowns' ? 'active' : ''} onClick={() => setPage('roster')}>账号从者</button>
          <button className={page === 'users' ? 'active' : ''} onClick={() => setPage('users')}>用户账号</button>
        </nav>
        {account && <button type="button" className="top-account" onClick={() => setPage('users')} title={'切换或管理本地账号 · ' + (users.find(user=>user.id===selectedUser)?.name || '当前账号')}>
          <span className="region-pill">{account.region === 'JP' ? '日服' : '国服'}</span>
          <span>{users.find(user => user.id === selectedUser)?.name || '当前账号'}</span>
        </button>}
        <button type="button" className="back-top" aria-label="返回顶部" title="返回顶部"
          onClick={()=>document.querySelector('.app-scroll')?.scrollTo({top:0,behavior:'smooth'})}>↑</button>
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
    {(error || notice || (page==='users' && (accountError || accountNotice))) &&
      <div className="feedback">
        {error && <p role="alert" className="message error">{error}</p>}
        {notice && <p role="status" className="message">{notice}</p>}
        {page==='users' && accountError && <p role="alert" className="message error">{accountError}</p>}
        {page==='users' && accountNotice && <p role="status" className="message">{accountNotice}</p>}
        <button type="button" className="chip" aria-label="关闭提示" onClick={()=>{
          setError('');setNotice('')
          if(page==='users'){setAccountError('');setAccountNotice('')}
        }}>×</button>
      </div>}
    {desktop && !maximized && (['w','e','n','nw','ne','s','sw','se'] as const).map((edge,index)=>
      <div key={edge} aria-hidden="true" className={'resize-edge edge-'+edge}
        style={{cursor:edge+'-resize'}} onMouseDown={event=>{
          if(event.button!==0)return
          event.preventDefault()
          // Windows HTLEFT through HTBOTTOMRIGHT are contiguous (10–17).
          desktop.postMessage('window:resize:'+(10+index))
        }}/>)}
    <div className="app-scroll">
    <main>
      {page === 'users' ? <>
        <div className="page-heading account-heading">
          <h1>用户账号</h1>
          <div className="account-actions">
            <button type="button" className="button secondary" disabled={working} onClick={() => {
              setNewUser(''); setUserError(''); showPickerDialog(userDialog.current)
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
                  aria-label={`为 ${user.name} 导入抓包文件`} onClick={() => {
                    importTarget.current = user
                    fileInput.current?.click()
                  }}>导入抓包文件</button>}
                <button type="button" className={user.is_demo ? 'button secondary' : 'button secondary account-delete'}
                  disabled={working || user.is_demo}
                  aria-label={`删除账号 ${user.name}`} onClick={async () => {
                    if (!await askPlayer(`删除本地账号「${user.name}」？已保存的队伍计划会保留。`)) return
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
                gameData?.running ? '同步中…' :
                gameData?.stage === 'done' && gameData.detail ? gameData.detail :
                gameData?.updated_at ? `资料更新于 ${new Date(gameData.updated_at).toLocaleString('zh-CN')}` : '正在使用随附资料'}
              {gameData?.checked_at && !gameData.error && !gameData.running && ` · 上次检查 ${new Date(gameData.checked_at).toLocaleString('zh-CN')}`}
            </span>
          </p>
          {refreshFailure && <p className="message error">刷新失败 · {refreshFailure}
            <button className="chip" onClick={()=>setRefreshFailure('')}>重试刷新</button></p>}
          {gameData?.report && !gameData.running && !gameData.error && <div className="update-report">
            <strong>最近更新 · {new Date(gameData.updated_at!).toLocaleDateString('zh-CN')}</strong>
            {!Object.keys(gameData.report).length && <span>翻译更新</span>}
            {Object.entries(gameData.report).map(([region,row])=>{
              const changes = [['新增从者',row.servants],['新增羁绊礼装',row.equips],['新增灵衣',row.forms],
                ['特性变更',row.traits],['礼装效果变更',row.effects]].filter(([,n])=>n).map(([name,n])=>name+' '+n)
              return <span key={region}>{region==='JP'?'日服':'国服'} · {changes.join(' · ')||'无羁绊相关变更'}</span>
            })}
          </div>}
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
                : null}
            </span>
          </p>
        </section>
      </> : !account || !scenario ? <section className="welcome panel">
        <h1>规划下一次羁绊升级</h1>
        <p>{selectedUser == null ? '先新建本地用户，再导入抓包文件。' : '请导入抓包文件。'}</p>
        <button className="button primary" onClick={() => setPage('users')}>前往用户账号</button>
      </section> : <>
        <div className="page-heading">
          <div><h1>{{crowns:'账号从者',long:'终章规划', party: '羁绊计算器', solver: '自动组队', roster: '账号从者'}[page]}</h1>
          <p>{account.id === activeSnapshotId && users.find(user => user.id === selectedUser)?.name &&
            <>{users.find(user => user.id === selectedUser)?.name} · </>}
            {account.region === 'JP' ? '日服' : '国服'} · {account.roster.length} 位从者
            {account.source_time ? ` · ${new Date(account.source_time * 1000).toLocaleString('zh-CN')}` : ''}</p></div>
          {page==='party' && <PlanManager rows={saved} busy={working} open={openPlan} refresh={async()=>setSaved(await api<Saved[]>('/api/plans'))}/>}
        </div>
        {(page==='roster'||page==='crowns')&&<div className="mode-line" role="group" aria-label="账号从者子页面">
          <button className="chip" aria-pressed={page==='roster'} onClick={()=>setPage('roster')}>从者列表</button>
          <button className="chip" aria-pressed={page==='crowns'} onClick={()=>setPage('crowns')}>冠位管理</button>
        </div>}
        {page === 'crowns' && <CrownSettings limit={extraLimit(account.region)} scenario={scenario} owned={owned} change={configureCrowns}/>}
        {page !== 'roster' && page !== 'crowns' && <div className="mode-line" data-mode={mode}>
          {page==='long'?<strong className="finale-label">终章</strong>:<div className="chips" role="group" aria-label="战斗模式">
            {(Object.keys(battleModes) as (keyof typeof battleModes)[]).map(id =>
              <button key={id} data-mode={id} className="chip" aria-pressed={mode===id} onClick={()=>changeMode(id)}>{battleModes[id]}</button>)}
          </div>}
          {mode==='multi' && <label className="check"><input type="checkbox" checked={doubleSupport}
            onChange={e=>changeMode('multi',scenario.grand_ids,e.target.checked)}/>助战冠位</label>}
          <button className="chip" onClick={()=>setPage('crowns')}>管理名单 · {scenario.grand_ids?.length||0}/{7+extraLimit(account.region)}</button>
          {(page==='solver'||(page==='long'&&editor&&!manual)) && <SearchPresets finaleOnly={page==='long'} key={account.id} items={account.settings?.presets ?? []} onStore={items=>persist('presets',items)} save={()=>({
            filters,locks:positionLocks,settings:{quest:scenario.quest,bond15:scenario.bond15,grand_class:scenario.grand_class,
              grand_battle:!!scenario.grand_battle,multi_grand:!!scenario.multi_grand,double_support:scenario.double_support!==false,bond15_overrides:scenario.bond15_overrides||{}}
          })} load={item=>{
            const f=item.filters
            if([...f.required_servants,...f.excluded_servants].some(id=>!roster.has(id))) {
              setError('此预设包含当前账号没有的从者，请重新配置。');return
            }
            const {multi_grand,grand_battle,double_support,quest,bond15} = item.settings
            const next = multi_grand ? 'multi' : grand_battle ? 'grand' : 'normal'
            const overrides=Object.fromEntries(Object.entries(item.settings.bond15_overrides||{}).filter(([id])=>roster.get(Number(id))?.level===15))
            // Only restore current controls. Old presets may contain retired limits.
            const restored = Object.fromEntries(Object.entries(f).filter(([k])=>Object.hasOwn(defaultFilters,k)))
            if (!equips.length) {setError('礼装资料尚未加载，请稍后再载入预设。');return}
            const valid = new Set(equips.map(ce=>ce.id))
            const aids = new Set(selectableSupportEquips.map(ce=>ce.id))
            const clean = {...defaultFilters,...restored}
            const before = JSON.stringify(clean)
            clean.required_equips = clean.required_equips.filter(id=>valid.has(id))
            clean.excluded_equips = clean.excluded_equips.filter(id=>valid.has(id))
            clean.excluded_support = clean.excluded_support.filter(id=>aids.has(id))
            if (!aids.has(clean.support_ce) || item.locks.some((slot,i)=>slot?.support_type==='friend' && clean.fixed_costs[i+1]!=null)) clean.support_ce=0
            if (!aids.has(clean.extra_support_ce) || next==='normal' || (next==='multi' && double_support===false)) clean.extra_support_ce=0
            if(page==='long' && next!==mode){setError('预设战斗模式不匹配。');return}
            changeMode(next, scenario.grand_ids, double_support !== false)
            setFilters(clean)
            setPositionLocks(item.locks)
            if(page!=='long')update({grand_class:grand_battle?groupOf(item.settings.grand_class??roster.get(f.required_servants[0])?.class_id??f.classes[0])[0]:undefined,quest:quest ? {...quest,ap:quest.ap || defaultAP,seconds:0} : scenario.quest,bond15:bond15 ?? true,bond15_overrides:overrides})
            setNotice('已载入预设「'+item.name+'」'+(before===JSON.stringify(clean)?'':'，已跳过不适用的礼装限制。'))
          }}/>}
        </div>}
        {mode==='grand'&&(page==='solver'||page==='party')&&
          <div className="mode-line grand-groups" role="group" aria-label="冠位战职阶">
            <b>冠位战职阶</b>
            {grandGroups.map(group=><button key={group[0]} className="chip" aria-pressed={grandScope===group}
              title={group.map(className).join('、')} aria-label={group.map(className).join('、')}
              onClick={()=>void selectGrandGroup(group)}>
              {group.map(id=><ClassIcon key={id} id={id} selected={grandScope===group}/>)}
              {group.length===1?className(group[0]):group[0]===9?'Extra Ⅰ':'Extra Ⅱ'}
            </button>)}
          </div>}
        {page === 'roster' ? <section className="panel">
          <div className="roster-filters">
            <label className="field">查找从者<input value={query} onChange={event => setQuery(event.target.value)} placeholder="从者名、图鉴编号或 ID"/></label>
            <MultiFilter classIcons label="职阶" options={jobOptions} value={rosterClass} onChange={setRosterClass}/>
            <MultiFilter label="星级" options={rarityOptions} value={rosterRarity} onChange={setRosterRarity}/>
            <MultiFilter label="羁绊进度" options={[{id: 0, name: '全部'}, {id:belowNine,name:'羁绊 9 以下'}, ...stateNames.map((name, i) => ({id: i + 1, name})),
              {id: -1, name: '资料缺失'}]} value={rosterState} onChange={setRosterState}/>
            <SkillFilters value={rosterSkills} onChange={setRosterSkills}/>
          </div>
          <div className="roster-sort">
            <Choices label="排序依据" options={[...rosterSortOptions]} value={rosterSort} onChange={setRosterSort}/>
            <button type="button" className="button secondary" aria-label={`排序方向：${rosterDescending ? '降序' : '升序'}`}
              onClick={() => setRosterDescending(value => !value)}>{rosterDescending ? '↓ 降序' : '↑ 升序'}</button>
            <span className="hint" role="status">显示 {shown.length} / {account.roster.length} 位从者</span>
          </div>
          {shown.length ? <div className="roster-cards">{shown.slice(0,visibleCount).map(row => {
            const target = row.level == null ? null : Math.max(10, row.level + 1)
            const remaining = bondTargetRemaining(row)
            const maxed = bondStatus({...row,id:row.servant_id})==='max'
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
                {rosterSkillsHits && <small className="skill-match">{rosterSkillsHits.get(row.servant_id)}</small>}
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
          <div ref={moreRows}>{shown.length>visibleCount && <button className="chip" onClick={()=>setVisibleCount(n=>n+60)}>显示更多</button>}</div>
        </section> : <>
          <div className={page==='long'?'route-layout':'route-pass'}>
          {page==='long' && <aside className="panel route-rail" role="navigation" aria-label="终章规划导航">
            <button className="route-link" aria-current={routeView==='overview'?'page':undefined}
              disabled={editor} onClick={()=>showRoute('overview')}>规划总览<span>{rows.length} {manual?'队':'组'}</span></button>
            {scenario.multi_grand && <>
              <div className="rail-caption">终章关卡<span>开启 {plan.enabled.length} / 8</span></div>
              {quests.map(id=>{
                const active=plan.enabled.includes(id)
                const count=rows.filter(r=>r.job===id).length
                return <div key={id} className="quest-link" data-current={routeView===id}>
                  <button className="quest-open" disabled={editor} aria-current={routeView===id?'page':undefined}
                    aria-label={className(id)+'详情'} onClick={()=>showRoute(id)}>
                    <ClassIcon id={id} selected={active}/>{className(id)}<span>{count||''}</span>
                  </button>
                  <button className="quest-toggle" role="switch" aria-checked={active} aria-label={className(id)+'关卡'}
                    onClick={()=>toggleQuest(id)}>{active?'开':'关'}</button>
                </div>
              })}
            </>}
            <button className="route-link" aria-current={routeView==='result'?'page':undefined} disabled={editor}
              onClick={()=>showRoute('result')}>规划结果<span>{longResult?fmt(longResult.data.runs)+' 场':''}</span></button>
          </aside>}
          <div className={page==='long'?'route-detail':'route-pass'}>
          {page==='long' && longRequest && <>
            <section className="panel route-controls">
              <div className="section-header">
                <div className="chips">{[['schedule','自动规划'],['queue','手动队列']].map(([key,title])=>
                  <button key={key} className="chip" disabled={editor} aria-pressed={plan.mode===key} onClick={()=>{setPlan({...plan,mode:key});if(routeView==='result')setRouteView('overview')}}>{title}</button>)}</div>
                <div className="preset-row">
                  <select aria-label="终章方案" value={routeName} disabled={editor} onChange={e=>setRouteName(e.target.value)}>
                    <option value="">选择终章方案</option>{routes.filter(r=>r.scenario.multi_grand).map(r=><option key={r.name}>{r.name}</option>)}
                  </select>
                  <button className="chip" disabled={!routeName||editor} onClick={()=>{
                    const r=routes.find(r=>r.name===routeName)
                    if(!r?.scenario.multi_grand)return
                    const restored=withCrowns(finaleRoute({...r.scenario,snapshot_id:account.id}),scenario.grand_ids||[])
                    setRouteView('overview')
                    setScenario(cnLong?cnRoute(restored):restored)
                    setPlan({...r.plan,queue:r.plan.queue.map(q=>({...q,slots:withCrowns({...restored,slots:q.slots},restored.grand_ids||[]).slots}))})
                    setLongResult(null)
                  }}>载入</button>
                  <button className="chip" disabled={editor} onClick={async()=>{
                    const name=(await askPlayer('保存终章方案',routeName||'周回计划'))?.trim()
                    if(!name || (routes.some(r=>r.name===name)&&!await askPlayer('覆盖「'+name+'」？')))return
                    persist('routes',[...routes.filter(r=>r.name!==name),{name,plan,scenario}])
                    setRouteName(name)
                  }}>保存方案</button>
                  <button className="chip" disabled={!routeName||editor} onClick={async()=>{
                    if(await askPlayer('删除「'+routeName+'」？')){persist('routes',routes.filter(r=>r.name!==routeName));setRouteName('')}
                  }}>删除</button>
                  <button className="chip" onClick={async()=>{
                    if((rows.length||plan.queue.length||plan.templates.length||editor)&&!await askPlayer('新建规划并清空当前草稿？'))return
                    setPlan(newRoute());setRouteView('overview');setRouteName('');setEditor(false);setLongResult(null);setQuestJob(quests[0])
                    update({slots:Array(6).fill(null),fixed_costs:{},goals:[],bond15_overrides:{}})
                  }}>新建</button>
                </div>
              </div>
              {routeView==='overview'&&!editor&&<>
              <div className="route-fields">
                <Count label="目标场次" max={1000000} value={plan.runs} onChange={runs=>setPlan({...plan,runs})}/>
                <Count label="关卡基础羁绊" max={1000000} value={scenario.quest.base} onChange={base=>update({quest:{...scenario.quest,base}})}/>
                <div className="field">每场 AP<output className="solver-region">{finaleAP}</output></div>
                {!manual && <label className="field">换人策略<select value={plan.strategy} onChange={e=>setPlan({...plan,strategy:e.target.value})}>
                  <option value="gain">收益优先 · 重新组队</option><option value="local">尽量保留原队员</option></select></label>}
                <label className="field">梦火 {fmt(account.planning_inventory?.lantern)}{!cnLong && <> · 大梦火 {fmt(account.planning_inventory?.great_lantern)}</>}
                  <select value={plan.shortage} onChange={e=>setPlan({...plan,shortage:e.target.value})}>
                    <option value="stock">{manual?'按库存依次使用':'按库存自动分配'}</option><option value="future">按原计划 · 标出缺口</option>
                  </select></label>
              </div>
              <div className="section-header"><h3>目标从者 · {scenario.goals.length}</h3>
                {!manual&&<label className="check"><input type="checkbox" checked={plan.strict} onChange={e=>setPlan({...plan,strict:e.target.checked})}/>仅从目标名单补位</label>}
                <CharacterPicker compact label="目标从者" options={owned.filter(o=>{
                  const r=roster.get(o.id)!
                  return r.level!=null&&r.level<r.growth_max&&!scenario.goals.some(g=>g.id===o.id)
                })} onChange={()=>{}} onBatch={ids=>update({goals:[...scenario.goals,...ids.map(id=>{
                  const r=roster.get(id)!
                  return {id,level:Math.min(r.growth_max,Math.max((r.level||0)+1,r.unlocked_cap||10))}
                })]})}/>
              </div>
              {!manual && scenario.goals.length>0 && <p className="hint">目标权重仅用于选队，按实际入账羁绊乘以权重比较。非目标从者按 ×1 计算。</p>}
              <div className="route-fields">{scenario.goals.map(g=>{
                const r=roster.get(g.id)
                return <div className="field" key={g.id}><span>{scenario.grand_ids?.includes(g.id)&&<GrandBadge/>}{r?.name||g.id} · 当前 {r?.level}</span>
                  <select aria-label={(r?.name||g.id)+" 目标羁绊"} value={g.level} onChange={e=>setGoal(g.id,Number(e.target.value))}>
                    <option value={0}>移除目标</option>
                    {Array.from({length:r?.growth_max||(cnLong?15:16)},(_,i)=>i+1).filter(n=>n>(r?.level||0)||n===g.level)
                      .map(n=><option key={n} value={n}>{n} 级{n>(r?.unlocked_cap||10)?' · 允许解锁':''}</option>)}
                  </select>
                  {!manual && <select aria-label={(r?.name||g.id)+" 目标权重"} value={g.weight ?? 2}
                    onChange={e=>update({goals:scenario.goals.map(goal=>goal.id===g.id?{...goal,weight:Number(e.target.value)}:goal)})}>
                    {[1,2,3,5].map(w=><option key={w} value={w}>权重 ×{w}{w===1?' · 同普通从者':w===2?' · 默认':''}</option>)}
                  </select>}
                </div>
              })}</div>
              </>}
              {routeView!=='result'&&!editor&&(manual||selectedQuest!==null)&&<>
              <div className="section-header">
                <h3 className="route-title">{selectedQuest!==null&&<><ClassIcon id={selectedQuest} selected={plan.enabled.includes(selectedQuest)}/>
                  {className(selectedQuest)} · {!plan.enabled.includes(selectedQuest)&&<small>已关闭 · </small>}</>}
                  {manual?'周回顺序':'编队模板'} · {visibleRows.length}</h3>
                <button className="button secondary" disabled={editor} onClick={()=>beginEdit()}>＋ {manual?'添加队伍':'添加模板'}</button>
              </div>
              {!visibleRows.length&&<div className="solver-empty">尚未添加{manual?'队伍':'模板'}</div>}
              {visibleRows.map(i=>{
                const r=rows[i]
                const ids=manual?r.slots.flatMap(s=>s?.support_type==='own'?[s.id]:[]):r.filters.required_servants
                const patch=(v:Partial<Lineup>)=>setRows(rows.map((x,j)=>i===j?{...x,...v}:x))
                return <div className="route-entry" key={i}>
                  {manual&&<b>第 {i+1} 队</b>}
                  {scenario.multi_grand&&selectedQuest===null&&<label className="field">{plan.enabled.includes(r.job)?'开启':'已关闭'}
                    <select disabled={editor} value={r.job} onChange={e=>patch({job:Number(e.target.value)})}>
                      {quests.map(j=><option key={j} value={j}>{className(j)}</option>)}</select></label>}
                  <label className="field">名称<input value={r.name} disabled={editor} onChange={e=>patch({name:e.target.value})}/></label>
                  <span>{!manual&&'必选 · '}{ids.length?ids.map((id,n)=><span key={id}>{n>0&&'、'}{scenario.grand_ids?.includes(id)&&<GrandBadge/>}{roster.get(id)?.name||id}</span>):'不限'}</span>
                  {manual&&<Count label="场次 · 0 至首个节点" value={r.runs} max={1000000} onChange={runs=>patch({runs})}/>}
                  <div className="chips">
                    {manual&&selectedQuest===null&&[-1,1].map(d=><button className="chip" key={d} disabled={editor||!rows[i+d]} onClick={()=>{
                      const next=[...rows];next.splice(i,1);next.splice(i+d,0,r);setRows(next)
                    }}>{d<0?'上移':'下移'}</button>)}
                    <button className="chip" disabled={editor} onClick={()=>beginEdit(i)}>编辑</button>
                    <button className="chip" disabled={editor} onClick={()=>setRows([...rows.slice(0,i+1),{...r,name:r.name+' 副本'},...rows.slice(i+1)])}>复制</button>
                    <button className="chip" disabled={editor} onClick={()=>setRows(rows.filter((_,j)=>j!==i))}>移除</button>
                  </div>
                </div>
              })}
              </>}
              {editor&&<div className="section-header" id="lineup-editor">
                <h3>{editing<0?'新增':rows[editing]?.name} · {manual?'固定队伍':'组队条件'}</h3>
                {scenario.multi_grand&&<select aria-label="模板关卡" value={questJob} onChange={e=>setQuestJob(Number(e.target.value))}>
                  {quests.map(id=><option key={id} value={id}>{className(id)}</option>)}</select>}
              </div>}
            </section>
            {!editor && routeView==='result' && <section id="long-output"  className="panel long-output" aria-live="polite">
              <div className="section-header"><h2>全程收益</h2>
                {!manual && longResult && !!longResult.data.stages.length &&
                  <button className="button secondary" disabled={working || longResult.key!==JSON.stringify(longRequest)} onClick={async()=>{
                    if(plan.queue.length && !await askPlayer('用本次规划结果替换手动队列？'))return
                    const queue=longResult.data.stages.map((stage,i)=>({
                      name:(i+1)+' · '+stage.name,job:stage.job||quests[0],runs:stage.end-stage.start+1,
                      slots:stage.slots.map(s=>s&&{...emptySlot(),...s}),fixed_costs:stage.fixed_costs,
                      filters:{...defaultFilters,locked:[],position_only:true}
                    }))
                    setPlan({...plan,mode:'queue',queue})
                    setRouteView('overview')
                    setLongResult(null)
                    document.querySelector('.app-scroll')?.scrollTo(0,0)
                  }}>转为手动队列</button>}
              </div>
              {!longResult ? <p className="solver-empty">{working?'正在规划…':'暂无规划结果'}</p> : <>
                {longResult.key!==JSON.stringify(longRequest)&&<p className="message">设置已变化，下方为上次规划结果。</p>}
                {!!(longResult.data.shortage||longResult.data.great_shortage) && plan.shortage==='future' &&
                  <p className="message">{manual?'可切换到自动规划并配置模板，按现有库存分配梦火。':'可选择「按库存自动分配」重新规划，比较当前库存下的收益。'}</p>}
                <LongReport characters={[...catalog,...owned]} key={longResult.key} data={longResult.data} crowns={longResult.crowns} equips={equips} apply={(slots,fixed)=>{
                  const ids=new Set(slots.filter(s=>s&&(!s.support_type||s.support_type==='own')).map(s=>s!.id))
                  setScenario({...scenario,slots:slots.map(s=>s&&{...emptySlot(),...s}),fixed_costs:fixed,goals:scenario.goals.filter(g=>ids.has(g.id))},'party')
                  setResult(null)
                  setPage('party')
                }} disabled={working || longResult.key!==JSON.stringify(longRequest)}/>
              </>}
            </section>}
          </>}
          {(page === 'party'||(page==='long'&&editor&&manual)) && <div className="workspace">
            <section className="panel">
              <div className="section-header"><h2>编队</h2>
                <button className="chip" onClick={()=>update({fixed_costs:{},slots:scenario.slots.map(s=>s&&{...s,ce_id:0,extra_ce_id:0})})}>清空礼装</button>
                <button className="chip" onClick={async()=>{if(await askPlayer('清空当前队伍、礼装及目标？'))update({slots:Array(6).fill(null),fixed_costs:{},goals:page==='long'?scenario.goals:[]})}}>清空队伍</button>
              </div>
              {scenario.grand_battle && grandChoices.length > 1 && <label className="field grand-battle-choice">自出冠位
                <select value={scenario.slots.find(s=>s?.support_type==='own'&&s.grand)?.id??grandChoices[0].id}
                  onChange={e=>update({slots:assignGrand(scenario.slots,scenario.grand_ids??[],Number(e.target.value))})}>
                  {grandChoices.map(({id,position})=><option key={id} value={id}>{position} 号位 · {roster.get(id)?.name||id}</option>)}
                </select>
              </label>}
              <div className="metrics live-metrics" aria-live="polite">
                <div><span>自出 COST</span><strong className={(preview?.cost||0)>filters.cost?'negative':''}>{preview?.cost??'—'} / {filters.cost}</strong></div>
                <div><span>单场理论</span><strong>{preview?fmt(preview.per_run.reduce((v,g)=>v+g.theoretical,0)):'—'}</strong></div>
                <div><span>实际入账</span><strong>{preview?preview.per_run.some(g=>g.credited==null)?'未知':fmt(preview.per_run.reduce((v,g)=>v+(g.credited||0),0)):'—'}</strong></div>
                <div><span>未入账</span><strong>{preview?preview.per_run.some(g=>g.credited==null)?'未知':fmt(preview.per_run.reduce((v,g)=>v+g.theoretical-(g.credited||0),0)):'—'}</strong></div>
              </div>
              {previewError && <p className="message error">{previewError}</p>}
              {swap!==null && <p className="hint">位置 {swap+1} → 请选择目标位置</p>}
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
                  const available = (slot.support_type === 'own'
                    ? owned.filter(row => row.name && !scenario.slots.some((other, position) =>
                      position !== index && other?.support_type === 'own' && other.id === row.id))
                    : scenario.multi_grand ? catalog.map(r=>r.id===mashId?{...r,rarity:5}:r) : catalog).filter(row=>!grandScope.length||grandScope.includes(row.class_id??0))
                  const anonymous = isAnonymousSupport(entry)
                  const anonymousOption = {id: -1, name: '未指定从者的助战', forms: {}}
                  const selected = anonymous ? anonymousOption : available.find(row => row.id === slot.id)
                  const progress = slot.support_type === 'own' ? roster.get(slot.id) : undefined
                  const taken = new Set(scenario.slots.flatMap((s,j)=>s && j!==index &&
                    (s.support_type==='own')===(slot.support_type==='own') ? [s.ce_id,s.extra_ce_id] : []))
                  const chosenEquips = equips.filter(ce => !taken.has(ce.id) && (slot.support_type !== 'own' || account.owned_equips === null || canPlanEquip(ce)))
                  const gain=progress && preview?.per_run.find(g=>g.id===slot.id)
                  const fixedCost=scenario.fixed_costs?.[index+1]
                  return <article className={'slot formation-card'+(slot.grand?' slot-grand':'')+(swap===index?' moving':'')} key={index}
                    draggable={!!selected} onDragStart={e=>{e.dataTransfer.setData('application/x-fgo-slot',String(index));e.dataTransfer.effectAllowed='move'}}
                    onDragOver={e=>{if(e.dataTransfer.types.includes('application/x-fgo-slot'))e.preventDefault()}}
                    onDrop={e=>{e.preventDefault();const from=e.dataTransfer.getData('application/x-fgo-slot');if(/^[0-5]$/.test(from))moveMember(Number(from),index)}}>
                    <div className="slot-header"><strong className="slot-pos-badge">位置 {index + 1}{slot.grand && <span className="grand-tag">冠位</span>}</strong>
                      <button className="chip" disabled={!selected && swap===null} onClick={()=>swap===null?setSwap(index):swap===index?setSwap(null):moveMember(swap,index)}>
                        {swap===index?'取消':swap===null?'换位':'移到这里'}</button>
                      {scenario.multi_grand && slot.support_type === 'own' ?
                        <small className="crown-mark">{slot.grand ? '冠位 · 额外槽 0 COST' : '普通'}</small> :
                      scenario.grand_battle && selected && slot.support_type!=='own' && <label className="check"><input type="checkbox" checked={!!slot.grand}
                        onChange={event => setSlot(index, event.target.checked
                          ? {grand: true} : {grand: false, extra_ce_id: 0, extra_mlb: false})}/>
                        助战冠位</label>}
                    </div>
                    <Choices<Slot['support_type']> label={`位置 ${index + 1} 来源`} value={slot.support_type}
                      options={[{id: 'own', name: '自出'}, {id: 'friend', name: '助战'}, {id: 'guest', name: '剧情支援'}]}
                      onChange={support_type => {
                        if (support_type !== slot.support_type) {
                          setSlot(index, {...emptySlot(), support_type, anonymous_support: false})
                        }
                      }}/>
                    <CharacterPicker label="从者" classScope={grandScope}
                      options={slot.support_type === 'friend' ? [anonymousOption, ...available] : available}
                      value={anonymous ? anonymousOption.id : slot.id} onChange={id =>
                        setSlot(index, {...emptySlot(), support_type: slot.support_type,
                          ce_id: slot.ce_id, mlb: slot.mlb,
                          grand: slot.grand, extra_ce_id: slot.extra_ce_id, extra_mlb: slot.extra_mlb,
                          id: Math.max(0, id), anonymous_support: id === anonymousOption.id})}/>
                    {selected && <>
                      {progress && <p className="hint">羁绊 {fmt(progress.level)} · 上限 {fmt(progress.unlocked_cap)}
                        {!progress.at_cap && progress.remaining != null &&
                          <span> · 还需 {fmt(progress.remaining)}</span>}</p>}
                       {slot.id===mashId && scenario.multi_grand ? <small>{progress ? finaleMash : '五星 · 无助战加成'}</small> :
                       !anonymous && hasDifferentBondForms(selected) && <Choices searchable label="灵基或灵衣" value={slot.form} options={groupBondForms(selected, slot.form).map(({id, names}) => ({
                        id, name: names.join(" / "), detail: 'form_bond_traits' in selected && <FormTraits character={selected} form={String(id)}/>
                      }))}
                        onChange={form => setSlot(index, {form})}/>}
                    </>}
                    {selected && <Choices searchable previewSlot={{scenario,index,extra:false,aid:slot.support_type!=='own'}} label="基础礼装"
                      value={fixedCost!=null?placeholderCE:slot.ce_id}
                      options={[{id:0,name:'未指定'},{id:placeholderCE,name:'占位礼装'},...chosenEquips.filter(ce=>ce.id!==slot.extra_ce_id)]}
                      onChange={id=>setBaseEquip(index,id)}/>}
                    {selected && fixedCost!=null && slot.support_type==='own' &&
                      <Count label="占位礼装 COST" value={fixedCost} max={99} onChange={cost=>update({fixed_costs:{...scenario.fixed_costs,[index+1]:cost}})}/>}
                    {selected && slot.grand &&
                        <Choices searchable previewSlot={{scenario,index,extra:true,aid:slot.support_type!=='own'}} label="额外羁绊加成礼装" value={slot.extra_ce_id ?? 0}
                          options={[{id: 0, name: '未指定'}, ...chosenEquips.filter(ce => ce.id !== slot.ce_id)]}
                          onChange={extra_ce_id => setSlot(index, {extra_ce_id, extra_mlb: !!extra_ce_id})}/>}
                    {selected && <>
                      {gain && <small>本场理论 +{fmt(gain.theoretical)} · 入账 {fmt(gain.credited)}</small>}
                      {progress && <Choices label="目标羁绊" value={scenario.goals.find(goal => goal.id === slot.id)?.level || 0}
                        onChange={level => setGoal(slot.id, level)} options={[{id: 0, name: '无个人目标'},
                          ...Array.from({length: progress.growth_max}, (_, i) => i + 1).filter(level => level > (progress.level || 0))
                            .map(id => ({id, name: `${id} 级`}))]}/>}
                      {progress && <details className="slot-extra"><summary>关卡或活动加成</summary>
                        <Count label="加成百分比" value={slot.event_rate / 10} max={1000} step={0.1}
                          onChange={value => setSlot(index, {event_rate: Math.round(value * 10)})}/>
                        <Count label="固定羁绊" value={slot.event_flat} max={1000000} onChange={event_flat=>setSlot(index,{event_flat})}/>
                      </details>}
                    </>}
                  </article>
                })}</div>
              </div>)}
            </section>
            <aside className="panel settings">
              <h2>关卡与库存</h2>
              <Count label="关卡基础羁绊" value={scenario.quest.base} max={1_000_000}
                onChange={base => update({quest: {...scenario.quest, base}})}/>
              {page==='party'&&<Count label="每场 AP" max={999} value={scenario.quest.ap} onChange={ap => update({quest: {...scenario.quest, ap}})}/>}
              <dl className="planning-inventory">
                <div><dt>体力上限</dt><dd>{fmt(account.ap_max)}</dd></div>
                {planningItems.filter(([key])=>!cnLong||key!=='great_lantern').map(([key, name, icon]) =>
                  <div key={key} className="planning-item" title={name}>
                    <dt><img src={icon} alt={name} width={32} height={32}/></dt>
                    <dd>{fmt(account.planning_inventory?.[key])}</dd>
                  </div>)}
              </dl>
              <label className="check"><input type="checkbox" checked={scenario.bond15}
                onChange={event => update({bond15: event.target.checked})}/> 使用羁绊 15 的队伍加成</label>
              {page==='party' && <><button className="button primary wide" disabled={!hasTeam || working} onClick={() => calculate()}>计算羁绊与场次</button>
              {scenario.multi_grand&&<button className="button secondary wide" disabled={!hasTeam||working} onClick={()=>sendTeam(scenario)}>加入终章队列</button>}</>}
            </aside>
          </div>}
          {(page === 'solver'||(page==='long'&&editor&&!manual)) && <div className="solver-workspace">
          <section className={`panel solver${scenario.grand_battle ? ' solver-grand-active' : ''}`}>
            <h2 className="solver-panel-title">限制条件</h2>
            <div className="solver-primary">
              <Count label="COST 上限" value={filters.cost} max={999} onChange={value => setFilter('cost', value)}/>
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
            {!scenario.grand_battle&&<fieldset className="class-filter"><legend>允许职阶</legend>
              <button className="class-icon-button" aria-pressed={!filters.classes.length} onClick={() => setFilter('classes', [])}><ClassIcon id={0} label="全部" selected={!filters.classes.length}/></button>
              {classOptions.map(job => <button key={job.id} className="class-icon-button" aria-pressed={filters.classes.includes(job.id)}
                onClick={() => setFilter('classes', filters.classes.includes(job.id)
                  ? filters.classes.filter(id => id !== job.id) : [...filters.classes, job.id])}><ClassIcon id={job.id} label={job.name} selected={filters.classes.includes(job.id)}/></button>)}
            </fieldset>}
            <div className="selection-pair">
              <PickMany board tone="required" label="必选从者" options={requiredCandidates} servants={requiredCandidates} classScope={solverScope}
                value={searchRequest?.filters.required_servants ?? []} chooseForm={chooseRequiredForm} onChange={changeRequired} cardDetail={id => {
                  const servant = eligible.find(row => row.id === id)
                  return <><select className="required-weight" aria-label={(servant?.name||id)+' 必选权重'} value={filters.required_weights?.[id]??0.5}
                    onChange={e=>setFilter('required_weights',{...filters.required_weights,[id]:Number(e.target.value)})}>
                    {[-0.5,0,0.5,1,2,3,5].map(w=><option key={w} value={w}>权重 ×{w}</option>)}
                  </select>
                  {id===mashId && mode==='multi' ? <small>{finaleMash}</small> :
                    servant && hasDifferentBondForms(servant) && <button type="button" className="chip" aria-label={`修改 ${servant.name} 的形态`}
                    onClick={() => setPendingForm(servant)}>{servant.forms[String(filters.required_forms[id])] || '任意'}</button>}</>
                }}/>
              <PickMany board tone="excluded" label="排除从者" options={exclusionCandidates} servants={exclusionCandidates} classScope={solverScope}
                headingAction={<button type="button" className="chip nine-toggle" aria-pressed={!!filters.exclude_nine}
                  onClick={()=>setFilters(current=>({...current,exclude_nine:!current.exclude_nine,nine_exempt:[]}))}>{filters.exclude_nine?'✓ 排除羁绊 9':'排除羁绊 9'}</button>}
                value={displayedExclusions} automatic={autoExcluded} onChange={changeExcluded} cardDetail={id => {
                  const row = roster.get(id)
                  return row && <><small>羁绊 {row.level ?? '未知'}</small>
                    <button type="button" className="chip" onClick={() => setAccountEdit(row)}>修改羁绊</button></>
                }}/>
            </div>
            <div className="selection-pair">
              <PickMany board tone="required" search label="必选羁绊加成礼装" options={equips.filter(canPlanEquip)}
                value={filters.required_equips} onChange={value => setFilter('required_equips', value)}/>
              <PickMany board tone="excluded" search label="排除羁绊加成礼装" options={equips.filter(ce => account.owned_equips?.[ce.id])} value={filters.excluded_equips} onChange={value => setFilter('excluded_equips', value)}/>
            </div>
            <section aria-label="助战礼装限制">
              <h3>助战礼装限制</h3>
              <div className="selection-pair">
                <div className="selection-board">
                  {supportReserved && <p className="hint">助战普通槽已固定</p>}
                  {(doubleSupport ? ['support_ce', 'extra_support_ce'] as const : ['support_ce'] as const).map((key, index) =>
                    key==='support_ce' && supportReserved ? null : <Choices key={key} searchable label={doubleSupport ? `锁定助战羁绊加成礼装 ${index + 1}` : '锁定助战羁绊加成礼装'}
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
              fixed={filters.fixed_costs} onFixed={fixed_costs=>setFilters(current=>({...current, fixed_costs,
                support_ce:supportPosition >= 0 && fixed_costs[supportPosition+1]!=null ? 0 : current.support_ce}))}
              onSelect={lockPosition} onSwap={swapPositions}/>
            <section className="solver-group"><h3>羁绊 15</h3>
              <label className="check"><input type="checkbox" checked={scenario.bond15}
                onChange={event => update({bond15: event.target.checked})}/> 使用羁绊 15 的队伍加成</label>
              {!cnLong && <><PickMany board label="羁绊 15 从者" options={bond15Candidates} servants={bond15Candidates} classScope={solverScope}
                value={Object.keys(scenario.bond15_overrides || {}).map(Number)}
                onChange={ids => {
                  const previous = new Set(Object.keys(scenario.bond15_overrides || {}).map(Number))
                  const added = ids.filter(id => !previous.has(id))
                  setFilters(current => ({...current,
                    excluded_servants: current.excluded_servants.filter(id => !added.includes(id)),
                    allow_capped_servants: [...new Set([
                      ...current.allow_capped_servants.filter(id =>
                        !previous.has(id) || ids.includes(id) || current.required_servants.includes(id)),
                      ...added
                    ])]
                  }))
                  update({bond15: true, bond15_overrides: Object.fromEntries(ids.map(id =>
                    [String(id), scenario.bond15_overrides?.[id] ?? !!roster.get(id)?.at_cap]))})
                }}/>
              {Object.entries(scenario.bond15_overrides || {}).map(([id, full]) =>
                <label className="check" key={id}><input type="checkbox" checked={full}
                  onChange={event => update({bond15_overrides: {...scenario.bond15_overrides, [id]: event.target.checked}})}/>
                  {roster.get(Number(id))?.name || id} · 已满</label>)}</>}
            </section>
          </section>
          {currentSearch && recommendations && <NineContext.Provider value={!!currentSearch.request.filters.exclude_nine}><section id="recommendations" className="panel solver-results" aria-live="polite">
            <div className="section-header"><h2>推荐队伍</h2><small>{recommendations.results.length} / 5 组</small></div>
            {currentSearch.key!==searchKey && <p className="hint">{currentSearch.key==='progress-changed'?'账号进度已修改，原方案得分可能已过期':'条件已更改，以下方案仍按上次求解条件计算'} · 基础羁绊 {fmt(currentSearch.request.scenario.quest.base)}</p>}
            <div className="recommendations">
              {currentSearch.key===searchKey && !recommendations.results.some(t=>t.original) && <SearchSummary data={recommendations}/>}
              {!recommendations.results.length && <p className="message">{recommendations.proof?.status === 'infeasible'
                ? '当前限制下无可行队伍。' : '在当前搜索范围内未找到满足条件的队伍。'}</p>}
              {recommendations.results.map((team, rank) => <article className={`candidate${rank === 0 && !team.original ? ' candidate-best' : ''}`} key={rank}>
                <header className="section-header candidate-header"><div className="candidate-score">
                  <h3>方案 {rank + 1}</h3>{team.original && <span className="candidate-rank-badge">已调整</span>}{rank === 0 && !team.original && currentSearch.key===searchKey && <span className="candidate-rank-badge">{recommendations.proof?.status==='optimal'?'得分最优':'首选'}</span>}<strong>{fmt(team.score)} 理论羁绊</strong>{team.weighted_score!=null && team.weighted_score!==team.score && <small>加权得分 {fmt(team.weighted_score)}</small>}<small>自出 COST {team.cost} / {currentSearch?.request.filters.cost}</small></div>
                  {team.original && <button className="chip" disabled={working} onClick={()=>replaceResult(team,team.original!)}>恢复原方案</button>}
                  <button className="button secondary" disabled={working} onClick={() => applyRecommendation(team)}>
                    套用并计算场次</button>
                  {currentSearch.request.scenario.multi_grand&&<button className="button secondary" disabled={working} onClick={()=>sendTeam({...currentSearch.request.scenario,slots:team.slots.map(s=>s&&{...emptySlot(),...s}),fixed_costs:team.fixedCosts??currentSearch.request.filters.fixed_costs},currentSearch.request.filters)}>加入终章队列</button>}</header>
                <details className="search-summary">
                  <summary>收益明细 · {team.per_run.filter(g => g.score > 0).length} 人计分</summary>
                  <p>基础 {fmt(team.per_run.reduce((n,g) => n + (g.score ? g.base : 0), 0))}
                   　站位 +{fmt(team.per_run.reduce((n,g) => n + (g.score ? g.after_position - g.base : 0), 0))}
                   　百分比 +{fmt(team.per_run.reduce((n,g) => n + (g.score ? g.after_rates - g.after_position : 0), 0))}
                   　固定 +{fmt(team.per_run.reduce((n,g) => n + (g.score ? g.flat : 0), 0))}
                   </p>
                </details>
                <section className="team-lineup" aria-label="从者站位">
                <div className="team-section-heading"><h3>从者站位</h3></div>
                <div className="candidate-slots">{team.slots.map((slot, index) => {
                  const posClass = index < 3 ? 'candidate-slot-front' : 'candidate-slot-back'
                  if (!slot) return <span className={`candidate-empty ${posClass}`} key={index}>{index < 3 ? '前排' : '后排'} · 空位</span>
                  const isSupport = slot.support_type && slot.support_type !== 'own'
                  const member = (isSupport ? catalog : owned).find(row => row.id === slot.id)
                  const gains = isSupport ? undefined : team.per_run.find(row => row.id === slot.id)
                  const shownGain = gains?.score
                  const fixedCost=(team.fixedCosts??currentSearch.request.filters.fixed_costs)[index+1]
                  return <div key={index} className={`${posClass}${isSupport ? ' candidate-slot-support' : ''}${slot.grand ? ' candidate-slot-grand' : ''}`}><small>{index < 3 ? '前排' : '后排'} {index % 3 + 1}{slot.grand && <> · <span className="grand-tag">冠位</span></>}</small>
                    <select className="result-position" aria-label={`方案 ${rank+1} 第 ${index+1} 位换位`} disabled={working} value="" onChange={e=>editResult(team,index,Number(e.target.value))}>
                      <option value="" disabled>换位</option>
                      {team.slots.map((dest,i)=>i!==index && <option key={i} value={i}>{i<3?'前排':'后排'} {i%3+1} · {!dest?'空位':dest.support_type && dest.support_type!=='own'?'助战':roster.get(dest.id)?.name}</option>)}
                    </select>
                    <div className="candidate-member"><ServantPortrait character={member} priority form={slot.form}/><b>{isSupport ? '助战' : member?.name || slot.id}</b></div>
                    {fixedCost!=null && <small>{isSupport?'助战固定礼装':'固定礼装 · COST '+fixedCost}</small>}
                    {!isSupport && <div className="member-gain"><strong>+{fmt(shownGain)}</strong>
                      <small>{slot.id===mashId ? (currentSearch.request.scenario.multi_grand?finaleMash:mashLabel(slot.form)) : member?.forms[String(slot.form)]}</small></div>}
                    {!!gains?.replacements?.length && <details className="swap-list">
                      <summary>可替换 · {gains.replacements.length} 人</summary>
                      <div>{gains.replacements.map(({id,form,cost})=>{
                        const other=roster.get(id)
                        return <div key={id}><ServantPortrait character={other} form={form}/>
                          <button type="button" className="result-replace" disabled={working} onClick={()=>editResult(team,index,{id,form})}>
                            <b>{other?.name||id} · 替换</b>
                            <small>羁绊 {other?.level??'未知'} · {other?.forms[String(form)]||('灵基 '+form)}</small>
                            <NextBondRuns progress={other} gain={gains}/>
                            <small>全队 COST {cost}</small>
                          </button>
                        </div>
                      })}</div>
                    </details>}
                    {gains && <NextBondRuns progress={roster.get(gains.id)} gain={gains}/>}
                    {gains && <details className="trait-details"><summary>羁绊结算</summary>
                      <dl className="member-calculation">
                        <dt>基础</dt><dd>{fmt(gains.base)}</dd><dt>站位</dt><dd>+{gains.position_rate / 10}%</dd>
                        <dt>百分比</dt><dd>+{gains.total_rate / 10}%</dd><dt>固定</dt><dd>+{fmt(gains.flat)}</dd>
                        <dt>倍率</dt><dd>×{gains.multiplier}</dd>
                        {gains.score !== gains.theoretical && <><dt>已满</dt><dd>计 0</dd></>}
                      </dl>
                    </details>}
                    {member && !!member.form_bond_traits?.[String(slot.form)]?.length &&
                      <details className="trait-details"><summary>加成礼装特性</summary>
                        <FormTraits character={member} form={String(slot.form)} hits={gains?.hit_labels??[]}/>
                    </details>}</div>
                })}</div>
                </section>
                <RecommendedEquips cards={team.equips.filter(card => !card.support)} catalog={equips} support={false}/>
                <RecommendedEquips cards={team.equips.filter(card => card.support)} catalog={equips} support/>
              </article>)}
            </div>
          </section></NineContext.Provider>}
          </div>}
          </div></div>
          {page === 'party' && result && <section ref={results} className="panel result">
            <div className="section-header"><h2>结算与阶段计划</h2>
              <button className="button secondary" onClick={() => setReference(result)}>保留为对照</button>
            </div>
            {result.reason && <p className="message">{result.reason}</p>}
            {result.status === 'preview' && <p className="hint">设置目标后可计算场次。</p>}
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
              <p><NextBondRuns progress={roster.get(gain.id)} gain={{score:gain.credited}}/></p>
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
    {job ? <ComputeBar id={job} key={job}/> : account && scenario && <>
      {page === 'solver' && (
        <div className="solver-action">
          {!scenario.quest.base ? <p className="hint">填写关卡基础羁绊后可求解。</p> :
            !filters.diverse && <span className="hint solver-context">{battleModes[mode]} · 基础羁绊 {fmt(scenario.quest.base)} · COST 上限 {filters.cost}</span>}
          <label>搜索预算<select value={filters.seconds} onChange={e => setFilter('seconds', Number(e.target.value))}>
            <option value={1}>极速 · 1 秒</option><option value={5}>标准 · 5 秒</option>
            <option value={15}>精确 · 15 秒</option><option value={60}>深度 · 60 秒</option>
          </select></label>
          <label>推荐策略<select value={Number(filters.diverse)} onChange={e => setFilter('diverse', e.target.value === '1')}>
            <option value={0}>收益优先</option><option value={1}>多样性优先</option>
          </select></label>
          {filters.diverse && <>
            <label>允许损失<select value={filters.loss} onChange={e => setFilter('loss', Number(e.target.value))}>
              {[0,5,10,30,50].map(n => <option key={n} value={n}>{n/10}%</option>)}
            </select></label>
            <label>至少更换<select value={filters.changes} onChange={e => setFilter('changes', Number(e.target.value))}>
              <option value={0}>可仅换礼装</option>
              {[1,2,3,4,5].map(n => <option key={n} value={n}>{n} 人</option>)}
            </select></label>
            <label className="check"><input type="checkbox" checked={filters.form_variants}
              onChange={e => setFilter('form_variants', e.target.checked)}/> 形态变化算换人</label>
          </>}
          <button className="button secondary" disabled={working} onClick={() => {
            setFilters({...defaultFilters, cost: account.cost_max ?? defaultFilters.cost})
            setPositionLocks(Array(6).fill(null)); setError('')
          }}>重置限制</button>
          <button className="button primary" disabled={working || !scenario.quest.base} onClick={solve}>
            {working ? '正在计算…' : '开始求解'}</button>
        </div>
      )}
      {page === 'long' && longRequest && <div className="solver-action plan-action">
        <span className="hint">{!plan.runs || !scenario.quest.base ? '请填写目标场次和关卡基础羁绊。' :
          (!editor && !rows.length && !manual ? '从左侧选择关卡，添加编队模板' :
           !editor && rows.length && !activeRows.length ? '请开启已配置队伍的关卡' :
           '目标 ' + fmt(plan.runs) + ' 场 · 每场基础羁绊 ' + fmt(scenario.quest.base)+(scenario.multi_grand?' · '+activeRows.length+(manual?' 队参与':' 个模板参与'):''))}</span>
        {editor?<><button className="chip" onClick={()=>{if(beforeEdit && beforeEdit.snapshot_id===account.id)setScenario(withCrowns(beforeEdit,scenario.grand_ids||[]));setEditor(false)}}>取消编辑</button>
          <button className="button primary" disabled={manual&&!hasTeam} onClick={commitLineup}>保存{manual?'队伍':'模板'}</button></>:<button id="plan-start" className="button primary" disabled={working || !activeRows.length || !plan.runs || !scenario.quest.base} onClick={()=> {
          const request = longRequest
          void perform(async()=> {
            const data = await compute<LongResult>('/api/long-plan',request)
            requestAnimationFrame(()=>document.getElementById('long-output')?.scrollIntoView({block:'start'}))
            setRouteView('result')
            setLongResult({key:JSON.stringify(request),data,crowns:request.scenario.grand_ids??[]})
          })
        }}>{working ? '正在比较路线…' : '开始终章规划'}</button>}
      </div>}
    </>}
    <DesktopDialog ref={queueDialog} className="picker-dialog queue-target" aria-label="加入终章队列" onClose={()=>{queueDraft.current=null}}>
      <div className="section-header"><h2>终章规划 · 手动队列</h2>
        <button className="button secondary" onClick={()=>queueDialog.current?.close()}>关闭</button>
      </div>
      <p>{plan.enabled.length?'选择关卡，追加为第 '+(plan.queue.length+1)+' 队':'请先在终章规划中开启关卡。'}</p>
      <div className="queue-options">{quests.filter(id=>plan.enabled.includes(id)).map(id=>
        <button key={id} className="button secondary" onClick={()=>appendQueue(id)}><ClassIcon id={id}/>{className(id)}</button>
      )}</div>
    </DesktopDialog>
    <DesktopDialog ref={userDialog} className="picker-dialog account-editor" aria-label="新建本地用户">
      <form onSubmit={event => {
        event.preventDefault()
        setUserError('')
        setWorking(true)
        void api<UserState>('/api/users', {name: newUser}).then(state => {
          loadUsers(state)
          setPage('users')
          userDialog.current?.close()
          setAccountError('')
          setAccountNotice('本地用户已创建，可以导入抓包文件。')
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
    </DesktopDialog>
    {account && selectedUser != null && accountEdit && <AccountEditor account={account} userId={selectedUser} row={accountEdit}
      onClose={() => setAccountEdit(null)} onSaved={applyAccountRevision}/>}
    <DesktopDialog className="picker-dialog" ref={formDialog} aria-label="选择必选从者形态"
      onClose={() => {draftAccept.current=null;setPendingForm(null)}}>
      {pendingForm && <>
        <div className="section-header"><h2>{pendingForm.name} · 选择形态</h2>
          <button type="button" className="button secondary" onClick={() => formDialog.current?.close()}>取消</button></div>
        <div className="picker-grid">
          <button type="button" className="picker-option" onClick={() => confirmForm(null)}>任意</button>
          {groupBondForms(pendingForm, filters.required_forms[pendingForm.id]).map(({id, names}) =>
            <button type="button" className="picker-option" key={id} onClick={() => confirmForm(id)}>
              <span><b>{names.join(' / ')}</b><FormTraits character={pendingForm} form={String(id)}/></span>
            </button>)}
        </div>
      </>}
    </DesktopDialog>
  </BondEquipContext.Provider></CnLongContext.Provider></NineContext.Provider>
}

createRoot(document.getElementById('root')!).render(<App/>)
function SearchSummary({data}: {data: SearchResult}) {
  const {proof, timing} = data
  const upper = proof?.upper_bound
  const score = data.results[0]?.weighted_score ?? data.results[0]?.score
  return <details className="search-summary">
    <summary>{proof?.status === 'optimal' ? '首选得分已证最优' : proof?.status === 'infeasible' ? '已证无解' : '未证最优'}
      {upper != null && score != null && <> · 上界 {fmt(upper)} · 差距 ≤ {fmt(upper-score)}
        {upper > 0 && <> · 至少达到 {Math.floor(score*10000/upper)/100}%</>}</>} · {(timing.total/1000).toFixed(2)} 秒</summary>
    <p>仅验证首选得分。{proof?.status === 'unavailable' && ' 精确求解器不可用。'}</p>
  </details>
}

type LongMember = {id:number; name:string; credited:number; theoretical:number; level:number}
type LongResult = {
  runs:number; ap:number; seconds:number; tea:number; lanterns:number; great:number; changes:number
  credited:number; theoretical:number; baseline:number|null; candidates:number; reason:string; warnings:string[]; shortage:number; great_shortage:number; requested:number
  goals:{id:number; name:string; level:number; run:number|null}[]
  members:(LongMember & {start:number; percent:number; remaining:number; appearances:number})[]
  stages:{name:string;job:number;fixed_costs:Filters['fixed_costs'];start:number; end:number; changed:boolean; slots:Scenario['slots']; cost:number; tea:boolean
    events:string[]; unlocks:string[]; credited:number; theoretical:number; members:LongMember[]}[]
}

function LongReport({characters, data, crowns, equips, apply, disabled}: {characters:Character[]; data:LongResult; crowns:number[]; equips:Equip[]; apply:(slots:Scenario['slots'],fixed:Filters['fixed_costs'])=>void; disabled:boolean}) {
  const cnLong=useContext(CnLongContext)
  const byId = new Map(characters.map(c=>[c.id,c]))
  const identity = (id:number, name:string, grand=crowns.includes(id)) =>
    <span className="report-member">{id>0 && <Portrait face={byId.get(id)?.face}/>}
      <span>{grand && <GrandBadge/>}{name}</span></span>
  const complete = data.goals.length>0 && data.goals.every(g=>g.run!==null)
  const cards = new Map(equips.map(e=>[e.id,e.name]))
  const [order,setOrder]=useState('credited')
  const [reverse,setReverse]=useState(false)
  const [filter,setFilter]=useState('all')
  const [focus,setFocus]=useState(0)
  function value(m:LongResult['members'][number]){
    if(order==='appearances')return m.appearances
    if(order==='loss')return m.theoretical-m.credited
    if(order==='level')return m.level-m.start
    if(order==='percent')return m.percent
    return m.credited
  }
  const members=[...data.members].sort((a,b)=>(value(b)-value(a))*(reverse?-1:1))
  const matches=(s:LongResult['stages'][number])=>filter==='all'||(filter==='swap'?s.changed:
    s.events.some(e=>e.includes('达到目标')))
  function jump(i:number){
    setFocus(i)
    const panel=document.getElementById('stage-'+i) as HTMLDetailsElement|null
    if(panel){panel.open=true;panel.scrollIntoView({block:'nearest'})}
  }
  return <>
    <div className="metrics">{[
      ['实际入账',data.credited],['理论总量',data.theoretical],['未入账',data.theoretical-data.credited],
      ['完成场次',data.runs]
    ].map(([label,n])=><div key={label}><span>{label}</span><strong>{fmt(Number(n))}</strong></div>)}</div>
    <p>共 {fmt(data.runs)} 场 · 换队 {data.changes} 次 · {fmt(data.ap)} AP</p>
    <p className="hint">未入账占比 {data.theoretical ? ((data.theoretical-data.credited)*100/data.theoretical).toFixed(3) : 0}%</p>
    <p>梦火 × {data.lanterns}{!cnLong && <> · 大梦火 × {data.great}</>}</p>
    {!!(data.shortage||data.great_shortage)&&<p className="message">还需梦火 {data.shortage} 个{!cnLong && <> · 大梦火 {data.great_shortage} 个</>}</p>}
    {complete && <p className="positive">{data.runs ? '第 '+fmt(data.runs)+' 场达成全部目标' : '全部目标已达成，无需周回'}</p>}
    {data.reason&&<p className="message">剩余 {fmt(data.requested-data.runs)} 场 · {data.reason}</p>}
    {data.warnings.map((w,i)=><p className="hint" key={i}>{w}</p>)}
    {data.goals.map((g,i)=><p key={i} className="message">{identity(g.id,g.name)} · 羁绊 {g.level} 级 · {g.run===null?'本计划内未达成':g.run===0?'已达成':'第 '+fmt(g.run)+' 场达成'}</p>)}
    <div className="section-header"><h3>从者累计收益</h3><div className="preset-row">
      <select value={order} aria-label="累计收益排序" onChange={e=>setOrder(e.target.value)}>
        <option value="credited">实际入账</option><option value="loss">未入账</option><option value="appearances">出场次数</option>
        <option value="level">等级提升</option><option value="percent">当前等级进度</option>
      </select><button className="chip" onClick={()=>setReverse(!reverse)}>{reverse?'↑ 升序':'↓ 降序'}</button>
    </div></div>
    <div className="long-table"><table><thead><tr><th>从者</th><th>场次</th><th>等级与进度</th><th>理论</th><th>实际入账</th><th>未入账</th></tr></thead>
      <tbody>{members.map(m=><tr key={m.id}><td>{identity(m.id,m.name)}</td><td>{fmt(m.appearances)}</td>
        <td>{m.start} → {m.level} · {m.percent}%<progress aria-label={m.name+'等级进度'} value={m.percent} max={100}/>
          <small>{m.remaining?'距下级 '+fmt(m.remaining):'已达上限'}</small></td>
        <td>{fmt(m.theoretical)}</td><td className="positive">{fmt(m.credited)}</td><td className={m.theoretical>m.credited?'negative':''}>{fmt(m.theoretical-m.credited)}</td>
      </tr>)}</tbody></table></div>
    <div className="section-header"><h3>阶段时间轴</h3>
      <select aria-label="阶段筛选" value={filter} onChange={e=>setFilter(e.target.value)}>
        <option value="all">全部阶段</option><option value="swap">换队节点</option><option value="goal">目标达成</option>
      </select>
    </div>
    <div className="timeline">{data.stages.map((s,i)=>matches(s)&&<button key={i} aria-pressed={focus===i}
        onClick={()=>jump(i)} style={{flexGrow:Math.sqrt(s.end-s.start+1)}}>
        <b>{s.start}–{s.end} 场</b><small>{i===0?'起始':s.changed?'换队':'继续'}</small>
        <span>+{fmt(s.credited)}</span></button>)}
      {!data.stages.some(matches)&&<p className="hint">没有符合筛选条件的阶段。</p>}
    </div>
    <p className="hint">套用后按账号原进度计算，移除离队从者的目标。</p>
    {data.stages.map((s,i)=>{
      if(!matches(s))return null
      const gearCosts=s.fixed_costs
      const prior=data.stages[i-1]
      const prev = prior?.members || []
      const gear=(stage:typeof s)=>stage.slots.flatMap(slot=>slot?[slot.ce_id,slot.extra_ce_id]
        .filter(Boolean).map(id=>(slot.support_type && slot.support_type!=='own'?'助战 · ':'')+(cards.get(id!)||id)):[])
      const before=prior?gear(prior):[], after=gear(s)
      const removed=before.filter(n=>!after.includes(n)), added=after.filter(n=>!before.includes(n))
      const diff = (a:LongMember[],b:LongMember[]) => a.filter(m=>!b.some(x=>x.id===m.id)).map(m=><span key={m.id}>{identity(m.id,m.name)}</span>)
      const out = diff(prev,s.members), enter = diff(s.members,prev)
      return <details id={"stage-"+i} className={"long-stage"+(focus===i?" selected-stage":"")} key={i} open={i===focus || s.changed}>
        <summary>{s.job?className(s.job)+" · ":""}{s.name} · 第 {fmt(s.start)}–{fmt(s.end)} 场 · {s.changed?'换队 · ':''}入账 {fmt(s.credited)}</summary>
        {s.changed && <p>{out.length || enter.length ? <><span className="negative">{out.length?out:'空位'}</span> → <span className="positive">{enter.length?enter:'空位'}</span></> : '调整礼装、形态或位置'}</p>}
        {s.changed && !!(added.length||removed.length) && <p>礼装　<span className="negative">{removed.join('、')||'无'}</span> → <span className="positive">{added.join('、')||'无'}</span></p>}
        {s.unlocks.map(msg=><p key={msg}>{msg}</p>)}
        <ol>{s.slots.map((slot,j)=>{
          const aid = slot?.support_type && slot.support_type!=='own'
          const m = s.members.find(g=>g.id===slot?.id)
          const old=prior?.slots[j]
          const changed=prior && (old?.id!==slot?.id || old?.form!==slot?.form || old?.ce_id!==slot?.ce_id || old?.extra_ce_id!==slot?.extra_ce_id)
          return <li key={j} className={changed?'changed-slot':''}>{slot ? <>
            <strong>{identity(slot.id,aid ? (byId.get(slot.id)?.name || '助战') : (m?.name || byId.get(slot.id)?.name || '从者'),aid?!!slot.grand:crowns.includes(slot.id))}{aid && byId.has(slot.id) && ' · 助战'} {slot.form ? '· 形态 '+slot.form : ''}</strong>
            {m && !aid && <span> +{fmt(m.credited)}</span>}
            <small>{[gearCosts[String(j+1)] != null ? (slot.support_type && slot.support_type!=='own'?'助战固定礼装':'固定礼装 · COST '+gearCosts[String(j+1)]) : '',
              slot.ce_id ? cards.get(slot.ce_id)||slot.ce_id : '',
              slot.extra_ce_id ? '额外 · '+(cards.get(slot.extra_ce_id)||slot.extra_ce_id) : ''].filter(Boolean).join(' / ') || '无羁绊礼装'}</small>
          </>:'空位'}</li>
        })}</ol>
        <p className="hint">COST {s.cost} · 未入账 {fmt(s.theoretical-s.credited)} · {s.events.join(' / ')}</p>
        <button className="button secondary" disabled={disabled} onClick={()=>apply(s.slots,gearCosts)}>套用该段阵容</button>
      </details>
    })}
  </>
}


function CrownSettings({scenario,owned,change,limit}:{
  limit:number;
  scenario:Scenario; owned:Character[]; change:(ids:number[])=>void
}) {
  const ids = scenario.grand_ids || []
  const selected = ids.map(id=>owned.find(r=>r.id===id)).filter((r):r is Character=>!!r)
  const extras = selected.filter(r=>(r.class_id || 0)>7)
  const pick = (index:number, job?:number) => {
    const current = job ? selected.find(r=>r.class_id===job) : extras[index]
    const options = owned.filter(r=>job ? r.class_id===job :
      (r.class_id || 0)>7 && !extras.some(e=>e!==current && e.class_id===r.class_id))
    const label = job ? className(job) : 'Extra '+(index+1)
    const icon = job || current?.class_id
    return <div key={label} className="crown-slot">
      <div className="crown-class">{icon ? <ClassIcon id={icon}/> : <span aria-hidden="true">✚</span>}
        {job || !current ? label : className(icon)}</div>
      <CharacterPicker crown label={label} options={options} value={current?.id}
        classScope={job ? [job] : classOptions.filter(c=>options.some(r=>r.class_id===c.id)).map(c=>c.id)}
        onChange={id=>{
          const next = current ? ids.map(old=>old===current.id ? id : old).filter(Boolean) : [...ids,id]
          change(next)
        }}/>
      {current && <button type="button" className="crown-remove" aria-label={'移除' + current.name}
        onClick={()=>change(ids.filter(i=>i!==current.id))}>移除</button>}
    </div>
  }
  return <section className="panel crown-settings">
    <header className="crown-banner">
      <h2>冠位编队</h2>
      <span>常规 {selected.length-extras.length} / 7　Extra {extras.length} / {limit}</span>
    </header>
    <div className={limit===4 ? "crown-grid crown-grid-jp" : "crown-grid"}>{[1,2,3,4,5,6,7].map(job=>pick(0,job))}{Array.from({length:limit},(_,i)=>pick(i))}</div>
  </section>
}

type Preview = {deltas?:Record<string,number>;cost:number; costs:number[]; per_run:Gain[]}
type Preset = {name:string; filters:Filters; locks:Scenario['slots']; settings:Partial<Scenario>}
function availableCrowns(snapshot:Snapshot,ids:number[]) {
  const jobs = new Set<number>()
  return ids.filter(id=>{
    const job=snapshot.roster.find(r=>r.servant_id===id)?.class_id
    if (!job || jobs.has(job) || (job>7 && [...jobs].filter(j=>j>7).length>=extraLimit(snapshot.region))) return false
    jobs.add(job)
    return true
  })
}
function ComputeBar({id}:{id:string}) {
  const [phase,setPhase]=useState('正在准备')
  const [elapsed,setElapsed]=useState(0)
  const [cancel,setCancel]=useState(false)
  const start=useRef(Date.now())
  useEffect(()=>{
    let alive=true
    let timer:number
    async function poll(){
      try {
        const info=await api<{active:boolean;stage:string}>('/api/jobs/'+id,cancel?{}:undefined)
        if(alive && info.active) setPhase(info.stage)
      } catch { if(alive) setPhase('正在重试连接') }
      if(alive) {
        setElapsed((Date.now()-start.current)/1000)
        timer=window.setTimeout(poll,350)
      }
    }
    void poll()
    return ()=>{alive=false;clearTimeout(timer)}
  },[id,cancel])
  return <div className="task-bar"><span role="status">{cancel?'正在取消':phase}</span>
    <progress aria-label="计算中"/><b>{elapsed.toFixed(1)} 秒</b>
    <button className="button secondary" disabled={cancel} onClick={()=>setCancel(true)}>取消计算</button>
  </div>
}
function PlanManager({rows,open,refresh,busy}:{rows:Saved[];open:(id:string)=>void;refresh:()=>Promise<void>;busy:boolean}) {
  const dlg=useRef<HTMLDialogElement>(null)
  const [text,setText]=useState('')
  const [failure,setFailure]=useState('')
  const [waiting,setWaiting]=useState(false)
  async function edit(row:Saved,remove:boolean){
    const name=remove?'':(await askPlayer('新的计划名称',row.name))?.trim()
    if(remove ? !await askPlayer('删除「'+row.name+'」？此操作无法撤销。') : !name) return
    setWaiting(true)
    try {await api('/api/plans/'+row.id+'/edit',remove?{action:'delete'}:{name});await refresh();setFailure('')}
    catch(e){setFailure(String(e))} finally{setWaiting(false)}
  }
  return <><button className="button secondary" disabled={busy} onClick={()=>showPickerDialog(dlg.current)}>已保存队伍计划 · {rows.length}</button>
    <DesktopDialog ref={dlg} className="picker-dialog library">
      <header className="section-header"><h2>已保存队伍计划</h2><button className="button secondary" onClick={()=>dlg.current?.close()}>关闭</button></header>
      <label className="field">搜索计划<input value={text} onChange={e=>setText(e.target.value)}/></label>
      {failure && <p role="alert">{failure}</p>}
      {!rows.length && <p>在「羁绊计算器」计算后，填写计划名称并选择「保存到本机」。</p>}
      {rows.filter(r=>r.name.includes(text.trim())).map(r=><div className="library-row" key={r.id}>
        <div><b>{r.name}</b><small>快照 #{r.snapshot_id} · {new Date(r.created_at).toLocaleString()}</small></div>
        <button className="button primary" disabled={waiting} onClick={()=>{dlg.current?.close();open(String(r.id))}}>载入</button>
        <button className="chip" disabled={waiting} onClick={()=>edit(r,false)}>改名</button>
        <button className="chip" disabled={waiting} onClick={()=>edit(r,true)}>删除</button>
      </div>)}
    </DesktopDialog></>
}
function SearchPresets({items,onStore,save,load,finaleOnly}:{finaleOnly:boolean;items:Preset[];onStore:(items:Preset[])=>void;save:()=>Omit<Preset,'name'>;load:(item:Preset)=>void}) {
  const [value,setValue]=useState('')
  const item=items.find(p=>p.name===value)
  function store(next:Preset[],choice:string){
    onStore(next)
    setValue(choice)
  }
  return <div className="preset-row">
    <select aria-label="组队条件预设" value={value} onChange={e=>setValue(e.target.value)}>
      <option value="">选择条件预设</option>{items.filter(p=>!finaleOnly||p.settings.multi_grand).map(p=><option key={p.name}>{p.name}</option>)}
    </select>
    <button className="chip" disabled={!item} onClick={()=>item&&load(item)}>载入</button>
    <button className="chip" onClick={async()=>{
      const name=(await askPlayer('保存当前组队限制、关卡与活动设置',value))?.trim()
      if(!name || (items.some(p=>p.name===name)&&!await askPlayer('覆盖同名预设？'))) return
      store([{name,...save()},...items.filter(p=>p.name!==name)],name)
    }}>保存预设</button>
    <button className="chip" disabled={!item} onClick={async()=>item&&await askPlayer('删除预设「'+value+'」？')&&store(items.filter(p=>p!==item),'')}>删除</button>
  </div>
}
