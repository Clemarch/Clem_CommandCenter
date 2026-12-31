/**
 * V0.75 : une proposition de Jarvis se corrige sur place. Chaque action est découpée en texte et en « cases » :
 * les objets qu'elle vise (un projet, une liste, une tâche, une date, un titre). Toucher une case en change la valeur ;
 * le reste de l'action ne bouge pas. Avant, une seule erreur (« rangée dans Cockpit App ») obligeait à tout refuser.
 */
import { currentDb } from '../actions'
import { nowIso } from '../../lib/ids'
import { relDay } from '../../lib/format'
import { IMPORTANCE_LABELS, URGENCY_LABELS } from '../rules/matrix'
import { deWho } from '../waiting'
import { summarize } from './ai'
import { getJournal, patchJournal } from './journal'
import type { Command, Ctx, TaskPatch } from './parse'
import { describeChanges } from './proposal'
import type { Level } from './types'

export type SlotType = 'text' | 'project' | 'list' | 'task' | 'note' | 'resolution' | 'when' | 'importance' | 'urgency'
export interface Slot {
  /** Champ de l'action, relu par `withSlot`. */
  key: string
  type: SlotType
  /** Ce qui s'affiche, surligné. */
  label: string
  /** Identifiant, texte, date ISO ou niveau ; null : rien pour l'instant. */
  value: string | null
  /** Peut rester vide (« sans projet », « sans date »). */
  optional?: boolean
  /** Rien n'est choisi : la case invite à ajouter. */
  empty?: boolean
}
export type Part = string | Slot

const nameIn = (arr: Array<{ id: string }> | undefined, id: string | null | undefined, key: 'name' | 'title' | 'text'): string =>
  (id && (arr?.find((x) => x.id === id) as Record<string, string> | undefined)?.[key]) || 'à choisir'

const SNOOZE: Record<string, string> = { '+1h': 'd’une heure', tomorrow: 'à demain', later: 'de quelques jours' }

/** Une date illisible (réponse abîmée de l'IA) ne doit jamais casser l'écran : la case invite à la choisir. */
const sayDate = (iso: string) => (Number.isNaN(Date.parse(iso)) ? 'date à choisir' : relDay(iso))

/** L'action en morceaux : du texte, et des cases à toucher. `all` : le lot entier (nom du projet ou de la liste à créer). */
export function partsOf(c: Command, ctx: Ctx, all: Command[] = [c]): Part[] {
  const text = (key: string, value: string): Slot => ({ key, type: 'text', label: value, value })
  const task = (key: string, id: string): Slot => ({ key, type: 'task', label: nameIn(ctx.tasks, id, 'title'), value: id })
  const note = (key: string, id: string): Slot => ({ key, type: 'note', label: nameIn(ctx.notes, id, 'title'), value: id })
  const project = (key: string, id: string | null | undefined, optional = true, isNew = false): Slot => {
    const made = isNew && !id ? all.find((x) => x.kind === 'project') : undefined
    if (made?.kind === 'project') return { key, type: 'project', label: `${made.name} (nouveau)`, value: null, optional }
    return id ? { key, type: 'project', label: nameIn(ctx.projects, id, 'name'), value: id, optional } : { key, type: 'project', label: '＋ projet', value: null, optional, empty: true }
  }
  const list = (key: string, id: string, isNew = false): Slot => {
    const made = isNew && !id ? all.find((x) => x.kind === 'list') : undefined
    return { key, type: 'list', label: made?.kind === 'list' ? `${made.name} (nouvelle)` : isNew && !id && c.kind === 'listAdd' && c.made ? `${c.made.name} (nouvelle)` : nameIn(ctx.lists, id, 'name'), value: id || null }
  }
  const when = (key: string, iso: string | null | undefined, optional = true): Slot =>
    iso ? { key, type: 'when', label: SNOOZE[iso] ?? sayDate(iso), value: iso, optional } : { key, type: 'when', label: '＋ date', value: null, optional, empty: true }

  // « dans Maison », ou juste « ＋ projet » quand rien n'est choisi
  const add = (before: string, slot: Slot): Part[] => (slot.empty ? [' ', slot] : [before, slot])

  switch (c.kind) {
    case 'task': {
      const head = c.thread ? 'Fil : ' : c.waitingOn ? `En attente ${deWho(c.waitingOn.who)} : ` : 'Tâche : '
      const date: Part[] = c.thread ? (c.nudgeEveryDays ? [c.nudgeEveryDays === 1 ? ', relance chaque jour' : `, relance tous les ${c.nudgeEveryDays} jours`] : []) : c.hardDeadline ? add(', avant ', when('hardDeadline', c.hardDeadline)) : add(', pour ', when('dueAt', c.dueAt))
      return [head, text('title', c.title), ...add(' dans ', project('projectId', c.projectId, true, c.newProject)), ...date]
    }
    case 'note': return c.is ? ['Compléter la note ', `« ${c.title} »`] : ['Note : ', text('title', c.title), ...add(' dans ', project('projectId', c.projectId, true, c.newProject))]
    case 'list': return c.is ? [`La liste « ${c.name} » existe déjà`] : ['Créer la liste ', text('name', c.name), ...add(' dans ', project('projectId', c.projectId, true, c.newProject))]
    case 'project': return c.is ? [`Le projet « ${c.name} » existe déjà`] : ['Créer le projet ', text('name', c.name)]
    case 'listAdd': return ['Dans la liste ', list('listId', c.listId, c.newList), ' : ', ...c.items.flatMap((x, i): Part[] => [...(i ? [', '] : []), text(`item:${i}`, x)])]
    case 'complete': return ['Marquer ', task('taskId', c.taskId), ' comme faite']
    case 'snooze': return ['Reporter ', task('taskId', c.taskId), ' ', when('to', c.to, false)]
    case 'session': return ['Noter une séance de ', task('taskId', c.taskId)]
    case 'increment': return ['Ajouter ', text('n', String(c.n)), ' à ', { key: 'resolutionId', type: 'resolution', label: nameIn(ctx.resolutions, c.resolutionId, 'name'), value: c.resolutionId }]
    case 'toNote': return ['Transformer ', task('taskId', c.taskId), ' en note']
    case 'toList': return ['Passer ', task('taskId', c.taskId), ' dans la liste ', list('listId', c.listId)]
    case 'moveItem': return [`Déplacer « ${nameIn(ctx.listItems, c.itemId, 'text')} » dans la liste `, list('listId', c.listId)]
    case 'moveNote': return c.projectId ? ['Ranger la note ', note('noteId', c.noteId), ' dans ', project('projectId', c.projectId)] : ['Sortir la note ', note('noteId', c.noteId), ' de son projet']
    case 'noteEdit': {
      const what: Part[][] = []
      if (c.title !== undefined) what.push(['renommée ', text('title', c.title)])
      if (c.projectId) what.push(['rangée dans ', project('projectId', c.projectId, false)])
      else if (c.projectId === null) what.push(['sortie de son projet'])
      if (c.append) what.push(['complétée'])
      // V0.91 : passage corrigé, mots-clés, épingle : se lisent, sans se toucher
      const { title: _t, projectId: _p, append: _a, ...more } = c
      if (more.replace || more.tags || more.pinned !== undefined) what.push([summarize([more], ctx).replace(/^Note «[\s\S]*?» /, '')])
      return ['Note ', note('noteId', c.noteId), ' ', ...joined(what)]
    }
    case 'link':
      return c.b.type === 'project'
        ? ['Ranger ', c.a.type === 'task' ? task('a', c.a.id) : note('a', c.a.id), ' dans ', project('b', c.b.id, false)]
        : ['Relier ', c.a.type === 'task' ? task('a', c.a.id) : note('a', c.a.id), ' à ', c.b.type === 'task' ? task('b', c.b.id) : note('b', c.b.id)]
    case 'delete': return c.target.type === 'listItem' ? [summarize([c], ctx)] : ['Supprimer ', c.target.type === 'task' ? task('target', c.target.id) : note('target', c.target.id)]
    case 'depend': return [task('taskId', c.taskId), c.remove ? ' n’attend plus ' : ' attend ', task('on', c.on)]
    case 'event': {
      const day = (iso: string) => sayDate(iso).replace(/ \d\d:\d\d$/, '')
      if (!c.allDay) return ['Agenda : ', text('title', c.title), ', ', when('start', c.start, false)]
      return ['Agenda : ', text('title', c.title), ', ', { key: 'start', type: 'when', label: day(c.start), value: c.start }, ...(c.end && day(c.end) !== day(c.start) ? [` → ${day(c.end)}`] : [])]
    }
    case 'mergeNotes': return c.title ? [`${summarize([{ ...c, title: undefined }], ctx)} dans `, text('title', c.title), ...add(', projet ', project('projectId', c.projectId))] : [summarize([c], ctx)]
    case 'edit': {
      const { title, projectId, dueAt, hardDeadline, importance, urgency, ...rest } = c.patch
      const what: Part[][] = []
      if (title) what.push(['à renommer ', text('title', title)])
      if (projectId) what.push(['à ranger dans ', project('projectId', projectId, false)])
      else if (projectId === null) what.push(['à sortir de son projet'])
      if (dueAt) what.push(['pour ', when('dueAt', dueAt, false)])
      else if (dueAt === null) what.push(['sans date'])
      if (hardDeadline) what.push(['avant ', when('hardDeadline', hardDeadline, false)])
      else if (hardDeadline === null) what.push(['sans date limite'])
      if (importance !== undefined) what.push(['importance ', { key: 'importance', type: 'importance', label: IMPORTANCE_LABELS[importance].toLowerCase(), value: String(importance) }])
      if (urgency !== undefined) what.push(['urgence ', { key: 'urgency', type: 'urgency', label: URGENCY_LABELS[urgency].toLowerCase(), value: String(urgency) }])
      // Le reste (durée, relance, sonnerie…) se lit, sans se toucher
      if (Object.keys(rest).length) what.push([summarize([{ ...c, patch: rest }], ctx).replace(/^«[\s\S]*?» : /, '')])
      return [task('taskId', c.taskId), ' : ', ...joined(what)]
    }
    default: return [summarize([c], ctx)]
  }
}

const joined = (what: Part[][]): Part[] => what.flatMap((x, i) => [...(i ? [', '] : []), ...x])

/** L'action avec une case changée. null : vider la case (« sans projet », « sans date »). */
export function withSlot(c: Command, key: string, value: string | null): Command {
  const v = typeof value === 'string' ? value.trim() : null
  switch (c.kind) {
    case 'task': case 'note': case 'list':
      if (key === 'projectId') {
        const { newProject: _n, projectId: _p, ...rest } = c
        return { ...rest, ...(v ? { projectId: v } : {}) } as Command
      }
      if (v === null) { const { [key]: _x, ...rest } = c as unknown as Record<string, unknown>; return rest as unknown as Command }
      return v ? { ...c, [key]: v } as Command : c
    case 'listAdd': {
      if (key === 'listId') { if (!v) return c; const { newList: _n, made: _m, ...rest } = c; return { ...rest, listId: v } }
      const i = Number(key.split(':')[1])
      return v ? { ...c, items: c.items.map((x, j) => (j === i ? v : x)), ...(c.rich ? { rich: c.rich.map((r, j) => (j === i ? { ...r, text: v } : r)) } : {}) } : c
    }
    case 'edit': {
      if (key === 'taskId') return v ? { ...c, taskId: v } : c
      if (!v) return c
      const patch: TaskPatch = { ...c.patch, [key]: key === 'importance' || key === 'urgency' ? Number(v) as Level : v }
      return { ...c, patch }
    }
    case 'increment': return key === 'n' ? { ...c, n: Math.min(20, Math.max(1, Math.round(Number(v)) || c.n)) } : v ? { ...c, resolutionId: v } : c
    case 'link': return v ? { ...c, [key]: { ...c[key as 'a' | 'b'], id: v } } as Command : c
    case 'delete': return v ? { ...c, target: { ...c.target, id: v } } : c
    case 'event': {
      if (key !== 'start') return v ? { ...c, title: v } : c
      if (!v) return c
      // La durée prévue suit le nouveau début
      const shift = Date.parse(v) - Date.parse(c.start)
      return { ...c, start: v, ...(c.end ? { end: new Date(Date.parse(c.end) + shift).toISOString() } : {}) }
    }
    case 'moveNote': return key === 'projectId' ? { ...c, projectId: v } : v ? { ...c, noteId: v } : c
    default:
      if (v === null) { const { [key]: _x, ...rest } = c as unknown as Record<string, unknown>; return rest as unknown as Command }
      return v ? { ...c, [key]: v } as Command : c
  }
}

/** Les noms des objets, pour écrire les lignes et proposer des remplaçants. */
export async function lineCtx(): Promise<Ctx> {
  const db = currentDb()
  const [tasks, notes, projects, lists, listItems, resolutions] = await Promise.all([
    db.tasks.filter((t) => !t.deletedAt).toArray(), db.notes.filter((n) => !n.deletedAt).toArray(), db.projects.filter((p) => !p.deletedAt).toArray(),
    db.lists.filter((l) => !l.deletedAt).toArray(), db.listItems.filter((i) => !i.deletedAt).toArray(), db.resolutions.filter((r) => !r.deletedAt).toArray(),
  ])
  return {
    tasks: tasks.map((t) => ({ id: t.id, title: t.title, kind: t.kind, projectId: t.projectId })), notes: notes.map((n) => ({ id: n.id, title: n.title || n.body.split('\n')[0].slice(0, 60) || 'Note sans titre' })),
    projects: projects.map((p) => ({ id: p.id, name: p.name })), lists: lists.map((l) => ({ id: l.id, name: l.name, slug: l.slug })),
    listItems: listItems.map((i) => ({ id: i.id, listId: i.listId, text: i.text })), resolutions: resolutions.map((r) => ({ id: r.id, name: r.name, slug: r.slug, description: r.description })),
  }
}

/** Où vit la proposition : dans la conversation (ou l'hygiène), dans l'Inbox, ou aux deux endroits. */
export interface ProposalRef { journalId?: string; inboxId?: string }

/** Le projet (ou la liste) à créer que plus aucune action n'utilise : le garder créerait une coquille vide. */
function unused(commands: Command[], before: Command, after: Command): number {
  const uses = (c: Command, k: 'newProject' | 'newList') => Boolean((c as { newProject?: boolean; newList?: boolean })[k])
  for (const [flag, kind] of [['newProject', 'project'], ['newList', 'list']] as const) {
    if (uses(before, flag) && !uses(after, flag) && !commands.some((c) => uses(c, flag))) return commands.findIndex((c) => c.kind === kind)
  }
  return -1
}

/**
 * Enregistre la correction d'une ligne, partout où la proposition est gardée. L'application suit son chemin habituel :
 * ce sont les mêmes commandes, avec ta valeur. Un projet ou une liste corrigés servent de leçon à Jarvis.
 */
export async function amendProposal(at: ProposalRef, index: number, key: string, value: string | null): Promise<void> {
  const db = currentDb()
  const ctx = await lineCtx()
  const journal = await getJournal()
  const entry = journal.find((e) => (at.journalId ? e.id === at.journalId : Boolean(at.inboxId) && e.pending?.[0]?.inboxId === at.inboxId && e.clarify && !e.clarify.answered))
  const pending = entry?.pending?.[0]
  const inboxId = at.inboxId ?? pending?.inboxId
  const item = inboxId ? await db.inbox.get(inboxId) : undefined
  const plan = item?.aiPlan
  const commands = (plan?.commands ?? pending?.commands ?? []) as Command[]
  const before = commands[index]
  if (!before) return
  const after = withSlot(before, key, value)
  const oldLine = summarize([before], ctx)
  const line = summarize([after], ctx)
  if (JSON.stringify(after) === JSON.stringify(before)) return
  const amended = commands.map((c, i) => (i === index ? after : c))
  const drop = unused(amended, before, after)
  const edit = <T>(all: T[], mine: T): T[] => all.map((x, i) => (i === index ? mine : x)).filter((_, i) => i !== drop)
  const oldLines = commands.map((c, i) => plan?.lines?.[i] ?? entry?.clarify?.review?.[i] ?? (commands.length === 1 && pending ? pending.summary : summarize([c], ctx)))
  const lines = edit(oldLines, line)
  const kept = amended.filter((_, i) => i !== drop)
  if (item && plan) {
    const changes = describeChanges({ commands: kept, lines, summary: line }, ctx)
    // Les lignes déjà écrites gardent leur détail (avant → après) : seule celle que tu corriges change
    const old = plan.changes?.length === commands.length ? edit(plan.changes, plan.changes[index]) : undefined
    const mine = kept.indexOf(after)
    await db.inbox.update(item.id, { aiPlan: { ...plan, commands: kept, lines, changes: old ? old.map((c, i) => (i === mine ? changes[i] : c)) : changes, summary: lines.join(' + ') }, updatedAt: nowIso() })
  }
  if (entry && pending && entry.clarify && !entry.clarify.answered) {
    const plans = [{ ...pending, commands: kept, summary: lines.join(' + ') }, ...entry.pending!.slice(1)]
    const { review: _old, ...clarify } = entry.clarify
    const dropped = drop >= 0 ? oldLines[drop] : undefined
    const reply = entry.reply.split('\n').filter((l) => dropped === undefined || l !== `• ${dropped}`).join('\n').split(oldLines[index]).join(line)
    await patchJournal(entry.id, { pending: plans, clarify: { ...clarify, ...(lines.length >= 2 ? { review: lines } : {}) }, reply: drop >= 0 ? reply.replace(`${commands.length} changements`, `${kept.length} changement${kept.length > 1 ? 's' : ''}`) : reply })
    const meta = (await db.meta.get('jarvisPending'))?.value as { journalId: string } | undefined
    if (meta?.journalId === entry.id) await db.meta.put({ key: 'jarvisPending', value: { ...meta, plans } })
  }
  // V1.01 : le nom ou le projet d'une liste à créer change aussi dans les propositions qui la partagent
  if (inboxId) await import('./linked').then((m) => m.carryEdit(inboxId, commands, kept))
  if (line !== oldLine && ['projectId', 'listId', 'b'].includes(key)) {
    const { saveLesson } = await import('./run')
    const id = JSON.stringify(after)
    const about = [...(ctx.tasks ?? []), ...(ctx.notes ?? [])].find((x) => id.includes(x.id))?.title ?? (after as { title?: string }).title ?? oldLine
    await saveLesson({ said: about.slice(0, 100), wrong: oldLine, right: line, at: nowIso() })
  }
}
