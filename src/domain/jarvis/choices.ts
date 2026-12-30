/**
 * V0.77 : apprendre de tes choix. Quand Jarvis hésitait ou s'est trompé et que tu ranges trois fois de suite le même genre
 * de contenu au même endroit, il propose d'en faire une règle. Rien n'est retenu sans ton oui ; les règles se lisent, se
 * corrigent et s'effacent dans Réglages. Elles partent avec les contenus reçus, pas avec le reste.
 */
import type { InboxItem } from '../../db/types'
import { getMeta, setMeta } from '../actions'
import { nowIso } from '../../lib/ids'
import type { FicheKind } from './fiche'
import type { Command, Ctx } from './parse'

export interface ChoiceRule { id: string; text: string }
interface Choice { kind: FicheKind; dest: string; /** Jarvis hésitait, ou voulait ranger ailleurs. */ taught: boolean }
export interface RuleAsk { key: string; text: string }

export const RULES = 'choiceRules'
export const LOG = 'choiceLog'
export const NO = 'choiceNo'
const TIMES = 3

const KIND: Record<FicheKind, string> = {
  lieu: 'Un lieu', evenement: 'Un événement', reco: 'Une reco', produit: 'Un produit', recette: 'Une recette', billet: 'Un billet',
  conversation: 'Une conversation', conseils: 'Un contenu de conseils', note: 'Une note en vrac', autre: 'Un autre contenu',
}

type Names = Pick<Ctx, 'lists' | 'projects'>
/** Où une proposition range l'essentiel, dit comme dans une règle. */
export function destOf(commands: Command[], names: Names): string {
  const project = (c: { projectId?: string }) => { const p = c.projectId && names.projects.find((x) => x.id === c.projectId)?.name; return p ? `, dans le projet « ${p} »` : '' }
  const add = commands.find((c) => c.kind === 'listAdd')
  if (add?.kind === 'listAdd') {
    const made = commands.find((c) => c.kind === 'list')
    const name = add.newList && made?.kind === 'list' ? made.name : names.lists.find((l) => l.id === add.listId)?.name
    return name ? `la liste « ${name} »` : ''
  }
  if (commands.some((c) => c.kind === 'event')) return 'l’agenda'
  const note = commands.find((c) => c.kind === 'note')
  if (note?.kind === 'note') return `une note${project(note)}`
  const task = commands.find((c) => c.kind === 'task')
  return task?.kind === 'task' ? `les tâches${project(task)}` : ''
}

/** La règle à proposer, s'il y en a une : les trois derniers rangements de ce genre, tous choisis par toi, vont au même endroit. */
export function ruleToAsk(log: Choice[], refused: string[]): RuleAsk | null {
  for (const kind of new Set(log.map((c) => c.kind))) {
    const last = log.filter((c) => c.kind === kind).slice(0, TIMES)
    const key = `${kind}:${last[0].dest}`
    if (last.length === TIMES && last.every((c) => c.taught && c.dest === last[0].dest) && !refused.includes(key)) return { key, text: `${KIND[kind]} va dans ${last[0].dest}` }
  }
  return null
}

/** Retient où tu as rangé un contenu. Rend la règle à proposer, le cas échéant. */
export async function noteChoice(plan: InboxItem['aiPlan'], dest: string): Promise<RuleAsk | null> {
  if (!plan?.fiche || plan.first === undefined || !dest) return null
  const log = [{ kind: plan.fiche.kind, dest, taught: plan.first !== dest }, ...((await getMeta<Choice[]>(LOG)) ?? [])].slice(0, 60)
  await setMeta(LOG, log)
  const ask = ruleToAsk(log, (await getMeta<string[]>(NO)) ?? [])
  return ask?.key.startsWith(`${plan.fiche.kind}:`) ? ask : null
}

/** Un rangement annulé n'apprend rien. */
export async function forgetLastChoice(): Promise<void> {
  await setMeta(LOG, ((await getMeta<Choice[]>(LOG)) ?? []).slice(1))
}

export const getChoiceRules = async (): Promise<ChoiceRule[]> => (await getMeta<ChoiceRule[]>(RULES)) ?? []
const clean = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, 200)

export async function saveChoiceRule(text: string, id?: string): Promise<void> {
  const all = await getChoiceRules()
  const t = clean(text)
  if (id) return setMeta(RULES, t ? all.map((r) => (r.id === id ? { ...r, text: t } : r)) : all.filter((r) => r.id !== id))
  if (t) await setMeta(RULES, [{ id: nowIso(), text: t }, ...all.filter((r) => r.text !== t)].slice(0, 30))
}
export const removeChoiceRule = (id: string): Promise<void> => saveChoiceRule('', id)

/** Ta réponse à « j'en fais une règle ? ». Dans les deux cas, la question ne revient pas. */
export async function answerRule(ask: RuleAsk, yes: boolean): Promise<void> {
  if (yes) await saveChoiceRule(ask.text)
  await setMeta(NO, [...new Set([...((await getMeta<string[]>(NO)) ?? []), ask.key])])
}
