import index from './cn-support.json'

export const skillLabels = {
  '充能':'充能','获得暴击星':'获得暴击星','攻击力提升':'攻击力提升','宝具威力提升':'宝具威力提升',
  '红卡性能提升':'红放','蓝卡性能提升':'蓝放','绿卡性能提升':'绿放','敌方防御力下降':'降防',
  '敌方红卡耐性下降':'降红耐','敌方蓝卡耐性下降':'降蓝耐','敌方绿卡耐性下降':'降绿耐',
  '对天之力特攻':'天特攻','对地之力特攻':'地特攻','对人之力特攻':'人特攻','对人类威胁特攻':'人类威胁特攻',
  '宝具威力提升促进':'宝威提升促进','全体充能':'全体充能','单体充能':'单体充能','除自身外全体充能':'除自身外全体充能'
}
type Totals = Record<string,number>
export type SkillFilter = {minimum:Record<string,string>; conditional:boolean}
export const emptySkills:SkillFilter={minimum:{},conditional:false}
export const unit=(key:string)=>key==='获得暴击星'?'个':'%'

// Convert the same CN display rows once. Mutually exclusive casts form separate profiles.
function profiles(skills:Record<string,string[]>) {
  const base:Totals={}
  const extra:Totals={}
  const choices=new Map<string,Totals>()
  for(const text of Object.values(skills).flat()){
    const match=/^([^ ]+) ([\d.]+)(?:%| 个)(.*)$/.exec(text)
    if(!match || !(match[1] in skillLabels))continue
    const [,key,amount,note]=match
    let branch=''
    if(note.includes('灵基')||note.includes('新选组')||note.includes('随机五选一'))branch=text
    if(note.includes('三色择一'))branch=key
    if(/天堂|地狱/.test(note))branch=note
    if(branch && !choices.has(branch))choices.set(branch,{})
    const target=branch?choices.get(branch)!:(!note||/另有|注意蓝卡封印/.test(note))?base:extra
    const n=Number(amount)
    for(const k of key.endsWith('充能')?[key,'充能']:[key])target[k]=(target[k]??0)+n
    if(note.includes('另有4次'))extra[key]=4*n
    if(note.includes('每位其他持有灵衣'))extra[key]=2*n
  }
  const possible=[...choices.values()]
  return {base,variants:(possible.length?possible:[{}]).map(choice=>{
    const sum={...base}
    for(const m of [extra,choice])for(const [key,n] of Object.entries(m))sum[key]=(sum[key]??0)+n
    return sum
  })}
}
const catalog=new Map(Object.entries(index).map(([id,skills])=>[Number(id),profiles(skills)]))
export function skillMatches(filter:SkillFilter){
  const criteria=Object.entries(filter.minimum)
  if(!criteria.length)return null
  const matching=new Map<number,string>()
  for(const [id,{base,variants}] of catalog){
    const row=(filter.conditional?variants:[base]).find(v=>criteria.every(([k,min])=>v[k]>0 && v[k]>=Number(min)))
    if(row)matching.set(id,criteria.map(([k])=>skillLabels[k as keyof typeof skillLabels]+' '+Number(row[k].toFixed(2))+unit(k)+(row[k]>(base[k]??0)?'（条件）':'')).join(' · '))
  }
  return matching
}
