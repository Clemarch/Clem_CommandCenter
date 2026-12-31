/**
 * V1.01 : les propositions en attente se tiennent au courant. Deux Reels qui vont dans la même nouvelle liste ne la créent
 * qu'une fois : la première proposition la crée, les suivantes le disent et s'y rattachent dès qu'elle existe.
 * Rien n'est réécrit pour l'afficher : l'état se lit à chaque fois dans tes données. Annuler, jeter ou supprimer la première
 * suffit pour que la suivante propose de nouveau la création. Même chose pour un projet ou une note.
 */
import type { InboxItem } from '../../db/types'
import { currentDb } from '../actions'
import { nowIso } from '../../lib/ids'
import { summarize } from './ai'
import { lineCtx } from './editable'
import { getJournal } from './journal'
import type { Command, Ctx } from './parse'
import { changesOf, describeChanges, type Change } from './proposal'
import { nameKey, sameList, sameName } from './sameList'

type Plan = NonNullable<InboxItem['aiPlan']>
type Of<K extends Command['kind']> = Extract<Command, { kind: K }>
export interface Known {
  lists: Array<{ id: string; name: string; projectId?: string }>
  projects: Array<{ id: string; name: string; done?: boolean }>
  notes: Array<{ id: string; title: string; projectId?: string; body: string }>
}

export async function known(): Promise<Known> {
  const db = currentDb()
  const [lists, projects, notes] = await Promise.all([
    db.lists.filter((l) => !l.deletedAt).toArray(), db.projects.filter((p) => !p.deletedAt).toArray(), db.notes.filter((n) => !n.deletedAt).toArray(),
  ])
  return { lists, notes, projects: projects.map((p) => ({ id: p.id, name: p.name, done: p.status === 'done' })) }
}

const alive = <T extends { id: string }>(all: T[], id?: string): T | undefined => (id ? all.find((x) => x.id === id) : undefined)
const without = <T extends object>(c: T, ...keys: string[]): T => Object.fromEntries(Object.entries(c).filter(([k]) => !keys.includes(k))) as T

/** Les mêmes actions, dans le même ordre, avec ce qui existe déjà à la place de ce qui était à créer. */
export function settle(commands: Command[], k: Known): Command[] {
  let project: string | undefined
  let list: string | undefined
  return commands.map((c0): Command => {
    let c = c0
    if ('newProject' in c && c.newProject && !c.projectId && project) c = { ...without(c, 'newProject'), projectId: project } as Command
    switch (c.kind) {
      case 'project': {
        const open = k.projects.filter((p) => !p.done)
        project = (alive(k.projects, c.is) ?? sameName(open, c.name))?.id
        return project ? { ...c, is: project } : without(c, 'is')
      }
      case 'list': {
        list = (alive(k.lists, c.is) ?? (c.newProject ? undefined : sameList(k.lists, c.name, c.projectId)))?.id
        return list ? { ...c, is: list } : without(c, 'is')
      }
      case 'note': return alive(k.notes, c.is) ? c : without(c, 'is')
      case 'listAdd': {
        if (c.newList && !c.listId && list) return { ...without(c, 'newList'), listId: list }
        // La liste visée a disparu (création annulée) : elle redevient « à créer »
        if (!c.made || !c.listId || alive(k.lists, c.listId)) return c
        const again = sameList(k.lists, c.made.name, c.made.projectId)
        return again ? { ...c, listId: again.id } : { ...c, listId: '', newList: true }
      }
      default: return c
    }
  })
}

const uses = (all: Command[], kind: 'list' | 'project') => (kind === 'list'
  ? all.some((c) => c.kind === 'listAdd' && c.newList && !c.listId)
  : all.some((c) => 'newProject' in c && c.newProject && !c.projectId))

/** Prêt à appliquer : on ne recrée pas ce qui existe, et la note déjà créée par une proposition jumelle est complétée. */
export async function readyToApply(commands: Command[]): Promise<Command[]> {
  const k = await known()
  const out = settle(commands, k).flatMap((c): Command[] => {
    if ((c.kind === 'list' || c.kind === 'project') && c.is && uses(commands, c.kind)) return []
    if (c.kind === 'listAdd' && c.newList && !c.listId && c.made && !commands.some((x) => x.kind === 'list')) {
      const projectId = alive(k.projects, c.made.projectId)?.id
      return [{ kind: 'list', name: c.made.name, ...(projectId ? { projectId } : {}) }, c]
    }
    if (c.kind === 'note' && c.is) {
      const old = alive(k.notes, c.is)!
      return [{ kind: 'noteEdit', noteId: old.id, ...(c.body.trim() && !old.body.includes(c.body.trim()) ? { append: c.body.trim() } : {}) }]
    }
    return [c]
  })
  return out.length ? out : commands
}

/** Où va une liste à créer : un projet, un projet lui aussi à créer, ou nulle part. */
const placeOf = (c: Of<'list'> | Of<'note'>, all: Command[]): string => {
  if (c.projectId) return c.projectId
  const made = c.newProject ? all.find((x) => x.kind === 'project') : undefined
  return made?.kind === 'project' ? `new:${nameKey(made.name)}` : ''
}
/** La création de `others` qui ferait double emploi avec `c`. */
function twinOf(c: Command, mine: Command[], others: Command[]): number {
  if (c.kind === 'project') return others.findIndex((x) => x.kind === 'project' && nameKey(x.name) === nameKey(c.name))
  if (c.kind !== 'list' && c.kind !== 'note') return -1
  const at = placeOf(c, mine)
  const name = nameKey(c.kind === 'list' ? c.name : c.title)
  return others.findIndex((x) => {
    if (x.kind !== c.kind || nameKey(x.kind === 'list' ? x.name : (x as Of<'note'>).title) !== name) return false
    const there = placeOf(x as Of<'list'>, others)
    return there === at || (c.kind === 'list' && ((!at && !there.startsWith('new:')) || (!there && !at.startsWith('new:'))))
  })
}

export const waitingPlans = async (): Promise<InboxItem[]> =>
  (await currentDb().inbox.where('status').equals('new').filter((i) => !i.deletedAt && Boolean(i.aiPlan?.commands.length)).toArray())
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))

const labelOf = (i: InboxItem): string => {
  const add = (i.aiPlan!.commands as Command[]).find((c) => c.kind === 'listAdd')
  return (i.aiPlan!.fiche?.title ?? (add?.kind === 'listAdd' ? add.items[0] : undefined) ?? i.aiPlan!.summary).split('\n')[0].slice(0, 60)
}

export interface LivePlan {
  commands: Command[]
  changes: Change[]
  /** Les actions à montrer : ce qui existe déjà, ou qu'une autre proposition crée, n'est plus proposé. */
  shown: number[]
  /** Pourquoi une création n'est pas montrée. */
  notes: string[]
}

/** Une proposition telle qu'elle est maintenant, compte tenu de tes données et de celles qui attendent avant elle. */
export function livePlan(plan: Pick<Plan, 'commands' | 'changes' | 'lines' | 'summary'>, k: Known, ctx: Ctx, earlier: InboxItem[] = []): LivePlan {
  const stored = plan.commands as Command[]
  const commands = settle(stored, k)
  const old = changesOf(plan as Plan)
  const lines = commands.map((c) => summarize([c], ctx))
  const fresh = describeChanges({ commands, lines, summary: plan.summary }, ctx)
  const changes = commands.map((c, i) => (!('is' in c && c.is) && JSON.stringify(c) === JSON.stringify(stored[i]) && old[i] ? old[i] : fresh[i]))
  const notes: string[] = []
  const shown = commands.flatMap((c, i): number[] => {
    if ((c.kind !== 'list' && c.kind !== 'project') || !uses(stored, c.kind)) return [i]
    if (c.is) return []
    const first = earlier.find((e) => twinOf(c, commands, settle(e.aiPlan!.commands as Command[], k)) >= 0)
    if (!first) return [i]
    notes.push(`${c.kind === 'list' ? 'La liste' : 'Le projet'} « ${c.name} » est déjà proposé${c.kind === 'list' ? 'e' : ''} avec « ${labelOf(first)} » : ${c.kind === 'list' ? 'elle ne sera créée' : 'il ne sera créé'} qu’une fois.`)
    return []
  })
  return { commands, changes, shown, notes }
}

/** `inboxId` : l'élément qui garde la proposition ; ceux arrivés avant lui passent d'abord. */
export async function liveProposal(plan: Parameters<typeof livePlan>[0], inboxId?: string): Promise<LivePlan> {
  const [k, ctx, waiting] = await Promise.all([known(), lineCtx(), waitingPlans()])
  const me = waiting.findIndex((w) => w.id === inboxId)
  return livePlan(plan, k, ctx, me > 0 ? waiting.slice(0, me) : [])
}

/** Une proposition ouverte dans la conversation : ses numéros de ligne y sont aussi gardés, on n'y touche pas d'ici. */
async function otherPlans(itemId: string): Promise<InboxItem[]> {
  const talked = new Set((await getJournal()).flatMap((e) => (e.clarify && !e.clarify.answered && e.pending?.[0]?.inboxId ? [e.pending[0].inboxId] : [])))
  return (await waitingPlans()).filter((w) => w.id !== itemId && !talked.has(w.id))
}

/** Une proposition vient d'être acceptée : ses jumelles retiennent l'objet créé, même s'il est renommé ou déplacé ensuite. */
export async function pinTwins(itemId: string, applied: Command[], since: string): Promise<void> {
  const makers = applied.filter((c) => c.kind === 'list' || c.kind === 'project' || c.kind === 'note')
  if (!makers.length) return
  const db = currentDb()
  const k = await known()
  const now = settle(applied, k)
  const newNotes = await db.notes.filter((n) => !n.deletedAt && n.createdAt >= since).toArray()
  const idOf = (c: Command): string | undefined => {
    const at = applied.indexOf(c)
    const s = now[at]
    if (s.kind === 'list' || s.kind === 'project') return s.is ?? (s.kind === 'list' ? sameList(k.lists, s.name, s.projectId)?.id : undefined)
    return s.kind === 'note' ? s.is ?? newNotes.find((n) => n.title === s.title.trim())?.id : undefined
  }
  const pin = (cmds: Command[]): Command[] => {
    let out = cmds
    for (const m of makers) {
      const i = twinOf(m, applied, cmds)
      const id = i >= 0 ? idOf(m) : undefined
      if (id) out = out.map((c, j) => (j === i ? { ...c, is: id } as Command : c))
    }
    return out
  }
  for (const w of await otherPlans(itemId)) {
    const plan = w.aiPlan!
    const commands = pin(plan.commands as Command[])
    const choices = plan.choices?.map((c) => ({ ...c, commands: pin(c.commands as Command[]) }))
    if (JSON.stringify([commands, choices]) === JSON.stringify([plan.commands, plan.choices])) continue
    await db.inbox.update(w.id, { aiPlan: { ...plan, commands, ...(choices ? { choices } : {}) }, updatedAt: nowIso() })
  }
}

/** Tu corriges le nom ou le projet d'une liste à créer (ou le nom d'un projet) : les propositions liées suivent. */
export async function carryEdit(itemId: string, before: Command[], after: Command[]): Promise<void> {
  const pairs = (['list', 'project'] as const).flatMap((kind) => {
    const [a, b] = [before.filter((c) => c.kind === kind), after.filter((c) => c.kind === kind)]
    if (a.length !== b.length) return []
    return a.flatMap((x, i) => (JSON.stringify(x) === JSON.stringify(b[i]) ? [] : [{ from: x as Of<'list'> | Of<'project'>, to: b[i] as Of<'list'> | Of<'project'> }]))
  })
  if (!pairs.length) return
  const ctx = await lineCtx()
  const made = after.find((c) => c.kind === 'project')
  for (const w of await otherPlans(itemId)) {
    const plan = w.aiPlan!
    const start = plan.commands as Command[]
    let cmds = start
    for (const { from, to } of pairs) {
      const i = twinOf(from, before, start)
      if (i < 0) continue
      const mine = start[i]
      const at = cmds.indexOf(mine)
      if (at < 0) continue
      if (to.kind === 'project') { cmds = cmds.map((c, j) => (j === at ? { ...c, name: to.name } as Command : c)); continue }
      const own = cmds.find((c) => c.kind === 'project')
      // Elle crée déjà un autre projet pour le reste : on ne mélange pas les deux
      if (to.newProject && (!made || (own?.kind === 'project' && made.kind === 'project' && nameKey(own.name) !== nameKey(made.name)))) continue
      const next = { ...without(mine as Of<'list'>, 'projectId', 'newProject'), name: to.name, ...(to.projectId ? { projectId: to.projectId } : {}), ...(to.newProject ? { newProject: true } : {}) }
      cmds = cmds.map((c, j) => (j === at ? next : c))
      if (to.newProject && !own) cmds = [made!, ...cmds]
      if (own && !uses(cmds, 'project')) cmds = cmds.filter((c) => c !== own)
    }
    if (cmds === start) continue
    const lines = cmds.map((c) => { const i = start.indexOf(c); return (i >= 0 && plan.lines?.[i]) || summarize([c], ctx) })
    const old = changesOf(plan)
    const fresh = describeChanges({ commands: cmds, lines, summary: plan.summary }, ctx)
    const changes = cmds.map((c, j) => { const i = start.indexOf(c); return i >= 0 ? old[i] : fresh[j] })
    await currentDb().inbox.update(w.id, { aiPlan: { ...plan, commands: cmds, lines, changes, summary: lines.join(' + ') }, updatedAt: nowIso() })
  }
}

/** Ce que l'Inbox propose déjà de créer, pour que l'IA reprenne le même nom au lieu d'en inventer un voisin. */
export function pendingNew(waiting: InboxItem[]): NonNullable<Ctx['pendingNew']> {
  const seen = new Set<string>()
  return waiting.flatMap((w) => ((w.aiPlan?.commands ?? []) as Command[]).flatMap((c, _i, all) => {
    if ((c.kind !== 'list' && c.kind !== 'project') || c.is) return []
    const key = `${c.kind}:${nameKey(c.name)}:${c.kind === 'list' ? placeOf(c, all) : ''}`
    if (seen.has(key)) return []
    seen.add(key)
    const made = c.kind === 'list' && c.newProject ? all.find((x) => x.kind === 'project') : undefined
    return [{ from: w.id, kind: c.kind, name: c.name, ...(c.kind === 'list' && c.projectId ? { projectId: c.projectId } : {}), ...(made?.kind === 'project' ? { newProject: made.name } : {}) }]
  })).slice(0, 12)
}
