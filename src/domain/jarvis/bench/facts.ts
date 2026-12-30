/**
 * Banc d'essai (V0.75) : ce que Jarvis a voulu faire, à plat (action, titre, date, projet…), et sa comparaison avec ce qui
 * était attendu. Deux notes séparées : la bonne action, puis les bons détails.
 */
import type { CockpitDB } from '../../../db/schema'
import type { Command } from '../parse'

export interface Fact {
  do: string
  title?: string
  /** AAAA-MM-JJ et HH:MM, à l'heure de l'appareil. */
  date?: string
  time?: string
  deadline?: string
  project?: string | null
  list?: string
  items?: string[]
  place?: string
  /** L'objet existant concerné (tâche terminée, note complétée…). */
  target?: string
  /** Tout le texte écrit (corps de note, détails, résumés). */
  text?: string
}

/** Attendu : `do` accepte plusieurs actions valables ; un texte est cherché dedans (« a|b » : l'un des deux). */
export interface Want extends Omit<Fact, 'do'> {
  do: string | string[]
  /** Tes exemples : un titre voisin suffit (la moitié des mots). */
  like?: string
}

export interface Names { project: (id: string) => string | undefined; list: (id: string) => string | undefined; any: (id: string) => string | undefined; /** Le projet où la note complétée est déjà rangée. */ projectOf?: (noteId: string) => string | undefined }

/** Noms des objets de la base d'essai, lus une fois. */
export async function namesOf(db: CockpitDB): Promise<Names> {
  const [projects, lists, tasks, notes, items, res, cal] = await Promise.all([
    db.projects.toArray(), db.lists.toArray(), db.tasks.toArray(), db.notes.toArray(), db.listItems.toArray(), db.resolutions.toArray(), db.meta.get('calendar'),
  ])
  const p = new Map(projects.map((x) => [x.id, x.name]))
  const l = new Map(lists.map((x) => [x.id, x.name]))
  const events = (cal?.value as { events?: Array<{ id: string; title: string }> } | undefined)?.events ?? []
  const all = new Map<string, string>([...p, ...l, ...tasks.map((x) => [x.id, x.title] as const), ...notes.map((x) => [x.id, x.title] as const), ...items.map((x) => [x.id, x.text] as const), ...res.map((x) => [x.id, x.name] as const), ...events.map((x) => [x.id, x.title] as const)])
  return { project: (id) => p.get(id), list: (id) => l.get(id), any: (id) => all.get(id), projectOf: (id) => p.get(notes.find((x) => x.id === id)?.projectId ?? '') }
}

const two = (n: number) => String(n).padStart(2, '0')
export function dayTime(iso?: string | null): { date?: string; time?: string } {
  if (!iso) return {}
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return { date: iso }
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return {}
  return { date: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, time: `${two(d.getHours())}:${two(d.getMinutes())}` }
}

/** Les actions à plat ; « NEW » (rangé dans ce qui vient d'être créé) reprend le nom du projet ou de la liste créés. */
export function factsOf(commands: Command[], n: Names): Fact[] {
  const flat = commands.flatMap(function open(c: Command): Command[] { return c.kind === 'batch' ? c.commands.flatMap(open) : [c] })
  const newProject = flat.flatMap((c) => (c.kind === 'project' ? [c.name] : []))[0]
  const newList = flat.flatMap((c) => (c.kind === 'list' ? [c.name] : []))[0]
  const project = (id?: string | null, fresh?: boolean) => (id ? n.project(id) ?? newProject ?? null : fresh ? newProject ?? null : null)
  return flat.map((c): Fact => {
    switch (c.kind) {
      case 'task': return { do: c.waitingOn ? 'waiting' : 'task', title: c.title, ...dayTime(c.dueAt), ...(c.hardDeadline ? { deadline: dayTime(c.hardDeadline).date } : {}), project: project(c.projectId, c.newProject), text: [c.title, c.details].filter(Boolean).join('\n') }
      case 'note': return { do: 'note', title: c.title, project: project(c.projectId, c.newProject), text: `${c.title}\n${c.body}` }
      case 'list': return { do: 'list', title: c.name, project: project(c.projectId, c.newProject) }
      case 'listAdd': return { do: 'listAdd', list: n.list(c.listId) ?? newList, items: c.items, text: [...c.items, ...(c.rich ?? []).flatMap((r) => (r ? [r.summary, r.notes, ...Object.values(r.info ?? {})] : []))].filter(Boolean).join('\n') }
      case 'event': return { do: 'event', title: c.title, ...(c.allDay ? { date: c.start.slice(0, 10) } : dayTime(c.start)), ...(c.location ? { place: c.location } : {}), text: [c.title, c.location, c.notes].filter(Boolean).join('\n') }
      case 'project': return { do: 'project', title: c.name }
      case 'resolution': return { do: 'resolution', title: c.name }
      case 'complete': return { do: 'complete', target: n.any(c.taskId) }
      case 'snooze': return { do: 'snooze', target: n.any(c.taskId), ...(c.to === 'tomorrow' ? { date: dayTime(new Date(Date.now() + 864e5).toISOString()).date } : dayTime(c.to)) }
      case 'edit': return { do: 'edit', target: n.any(c.taskId), ...(c.patch.title ? { title: c.patch.title } : {}), ...dayTime(c.patch.dueAt), ...(c.patch.hardDeadline ? { deadline: dayTime(c.patch.hardDeadline).date } : {}), ...(c.patch.projectId !== undefined ? { project: project(c.patch.projectId) } : {}) }
      case 'increment': return { do: 'increment', target: n.any(c.resolutionId), text: c.comment }
      case 'delete': return { do: 'delete', target: n.any(c.target.id) }
      case 'listCheck': return { do: 'listCheck', target: n.any(c.itemId) }
      case 'noteEdit': return { do: 'noteEdit', target: n.any(c.noteId), ...(c.title ? { title: c.title } : {}), project: c.projectId !== undefined ? project(c.projectId) : n.projectOf?.(c.noteId) ?? null, text: c.append }
      case 'moveNote': return { do: 'moveNote', target: n.any(c.noteId), project: project(c.projectId) }
      case 'moveAll': return { do: 'moveAll', items: c.targets.map((t) => n.any(t.id) ?? ''), project: project(c.projectId, c.newProject) }
      case 'eventEdit': return { do: 'eventEdit', target: n.any(c.eventId), ...dayTime(c.start), ...(c.title ? { title: c.title } : {}), ...(c.location ? { place: c.location } : {}) }
      case 'eventDelete': return { do: 'eventDelete', target: n.any(c.eventId) }
      case 'projectEdit': return { do: 'projectEdit', target: n.any(c.projectId), ...(c.name ? { title: c.name } : {}) }
      case 'ask': return { do: 'ask', text: c.question }
      case 'remember': return { do: 'remember', text: c.fact }
      case 'breakdown': return { do: 'breakdown', target: n.any(c.taskId), items: c.steps.map((s) => s.title) }
      case 'depend': case 'toNote': case 'toList': case 'session': return { do: c.kind, target: n.any(c.taskId) }
      default: return { do: c.kind }
    }
  })
}

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’]/g, "'").replace(/œ/g, 'oe')
const has = (text: string | undefined, want: string) => { const t = fold(text ?? ''); return want.split('|').some((w) => t.includes(fold(w).trim())) }
const words = (s: string) => new Set(fold(s).split(/[^a-z0-9]+/).filter((w) => w.length > 3))
/** Deux titres disent la même chose : au moins la moitié des mots utiles en commun. */
export const alike = (a: string, b: string): boolean => {
  const [x, y] = [words(a), words(b)]
  if (!x.size || !y.size) return fold(a).trim() === fold(b).trim()
  return [...x].filter((w) => y.has(w)).length / Math.min(x.size, y.size) >= 0.5
}

/** Chaque détail attendu, juste ou non. */
export function checks(w: Want, f: Fact): Array<{ key: string; ok: boolean }> {
  const out: Array<{ key: string; ok: boolean }> = []
  const add = (key: string, ok: boolean) => out.push({ key, ok })
  if (w.title !== undefined) add('titre', has(f.title, w.title))
  if (w.like !== undefined) add('titre', alike(w.like, f.title ?? ''))
  if (w.date !== undefined) add('date', f.date === w.date)
  if (w.time !== undefined) add('heure', f.time === w.time)
  if (w.deadline !== undefined) add('échéance', (f.deadline ?? f.date) === w.deadline)
  if (w.project !== undefined) add('projet', w.project === null ? !f.project : has(f.project ?? '', w.project))
  if (w.list !== undefined) add('liste', has(f.list, w.list))
  if (w.items !== undefined) add('éléments', w.items.every((i) => f.items?.some((x) => has(x, i))))
  if (w.place !== undefined) add('lieu', has(f.place ?? f.text, w.place))
  if (w.target !== undefined) add('cible', has(f.target, w.target))
  if (w.text !== undefined) add('contenu', has(f.text, w.text))
  return out
}

export interface Score { action: boolean; right: number; asked: number; wrong: string[] }

/** `may` : des actions en plus qui ne sont pas une faute (une note qui garde le contenu, par exemple). */
export function score(want: Want[], got: Fact[], may: string[] = []): Score {
  const left = [...got]
  let action = true, right = 0, asked = 0
  const wrong: string[] = []
  for (const w of want) {
    const kinds = Array.isArray(w.do) ? w.do : [w.do]
    const fits = left.filter((f) => kinds.includes(f.do)).map((f) => ({ f, c: checks(w, f) }))
    fits.sort((a, b) => b.c.filter((x) => x.ok).length - a.c.filter((x) => x.ok).length)
    const best = fits[0]
    if (!best) { action = false; continue }
    left.splice(left.indexOf(best.f), 1)
    asked += best.c.length
    right += best.c.filter((x) => x.ok).length
    wrong.push(...best.c.filter((x) => !x.ok).map((x) => x.key))
  }
  if (left.some((f) => !may.includes(f.do))) action = false
  return { action, right, asked, wrong: [...new Set(wrong)] }
}

const NAME: Record<string, string> = {
  task: 'tâche', waiting: 'tâche en attente de quelqu’un', note: 'note', list: 'nouvelle liste', listAdd: 'ajout à une liste', event: 'événement', project: 'nouveau projet', resolution: 'suivi',
  complete: 'tâche terminée', snooze: 'report', edit: 'tâche modifiée', increment: 'suivi noté', delete: 'suppression', listCheck: 'élément coché', noteEdit: 'note complétée', moveNote: 'note rangée', moveAll: 'objets rangés',
  eventEdit: 'événement déplacé', eventDelete: 'événement supprimé', projectEdit: 'projet modifié', ask: 'question posée', remember: 'retenu', breakdown: 'découpage', planDay: 'journée organisée',
  replan: 'journée refaite', deepWork: 'temps protégé', digest: 'bilan', question: 'réponse à une question', focusStart: 'session de concentration', cancelLast: 'annulation', mergeNotes: 'notes fusionnées',
}
export function sayFact(f: Fact | Want): string {
  const kinds = Array.isArray(f.do) ? f.do : [f.do]
  const title = f.title ?? ('like' in f ? f.like : undefined) ?? f.target
  return [
    kinds.map((k) => NAME[k] ?? k).join(' ou '), title ? `« ${title.split('|')[0].slice(0, 50)} »` : '', f.items?.map((i) => i.split('|')[0]).join(', ') ?? '', f.list ? `dans ${f.list.split('|')[0]}` : '',
    [f.date?.split('-').reverse().slice(0, 2).join('/'), f.time].filter(Boolean).join(' '), f.project ? `projet ${f.project.split('|')[0]}` : '',
  ].filter(Boolean).join(' · ')
}
export const sayFacts = (l: Array<Fact | Want>): string => l.map(sayFact).join(' + ') || 'rien à faire'
