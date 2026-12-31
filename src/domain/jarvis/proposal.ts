/**
 * V0.63 : une proposition de Jarvis, dite en clair. Chaque action devient « quoi faire, sur quoi, avant → après » ;
 * le bandeau en montre l'essentiel en deux lignes, la fiche montre tout.
 */
import type { InboxItem } from '../../db/types'
import type { AiPlan, Refs } from './ai'
import type { Command, Ctx } from './parse'

export interface ChangeRow { label: string; from?: string; to: string }
export interface Change {
  /** « Changer l’horaire », « Créer une tâche »… */
  action: string
  /** L'objet concerné : « Bus Vanha Rauma → Vanha Porvoo ». */
  subject?: string
  detail?: string
  rows?: ChangeRow[]
  /** L'événement retiré existe en double. */
  dupe?: boolean
}
type StoredPlan = NonNullable<InboxItem['aiPlan']>

const p2 = (n: number) => String(n).padStart(2, '0')
const hour = (iso: string) => { const d = new Date(iso); return `${p2(d.getHours())}h${p2(d.getMinutes())}` }
const day = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })
const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString()
const same = (a = '', b = '') => a.trim().toLowerCase() === b.trim().toLowerCase()
const TRIP = /\b(bus|train|vol|avion|ferry|bateau|navette|minivan|van|taxi|grab|tgv|métro)\b|→/i

/** « Tâche : Appeler maman » → « Tâche » et « Appeler maman ». */
function fromLine(line: string): Change {
  const i = line.indexOf(' : ')
  return i > 0 && i < 40 ? { action: line.slice(0, i), subject: line.slice(i + 3) } : { action: line }
}

function change(c: Command, line: string, all: Command[], ctx?: Ctx): Change {
  const event = (id: string) => ctx?.events?.find((e) => e.id === id)
  switch (c.kind) {
    case 'eventEdit': {
      const e = event(c.eventId)
      if (!e) return fromLine(line)
      const trip = TRIP.test(e.title)
      const rows: ChangeRow[] = []
      const time = (label: string, from: string, to?: string) => {
        if (!to || Date.parse(from) === Date.parse(to)) return
        const moved = !sameDay(from, to)
        const say = (iso: string) => (e.allDay || c.allDay ? day(iso) : moved ? `${day(iso)} ${hour(iso)}` : hour(iso))
        rows.push({ label, from: say(from), to: say(to) })
      }
      time(trip ? 'Départ' : 'Début', e.start, c.start)
      time(trip ? 'Arrivée' : 'Fin', e.end, c.end)
      const timed = rows.length > 0
      if (c.title && !same(c.title, e.title)) rows.push({ label: 'Titre', to: c.title })
      if (c.location) rows.push({ label: 'Lieu', to: c.location })
      return { action: timed && rows.length <= 2 && !c.title && !c.location ? 'Changer l’horaire' : 'Modifier l’événement', subject: e.title, detail: day(e.start), ...(rows.length ? { rows } : {}) }
    }
    case 'eventDelete': {
      const e = event(c.eventId)
      if (!e) return fromLine(line)
      const gone = new Set(all.flatMap((x) => (x.kind === 'eventDelete' ? [x.eventId] : [])))
      // Un double : même titre, même jour, et l'autre reste
      const dupe = Boolean(ctx?.events?.some((x) => x.id !== e.id && !gone.has(x.id) && same(x.title, e.title) && sameDay(x.start, e.start)))
      return dupe
        ? { action: 'Retirer le doublon', subject: e.title, detail: 'Il est deux fois dans ton Calendrier.', dupe }
        : { action: 'Retirer du Calendrier', subject: e.title, detail: `${day(e.start)}${e.allDay ? '' : ` à ${hour(e.start)}`}` }
    }
    case 'tripPlace': return { action: c.back ? 'Remettre dans le voyage' : 'Retirer du voyage', subject: c.places.join(', '), detail: c.back ? 'Le programme les reprend.' : 'Programme, Calendrier et tâches du guide.' }
    case 'event': return { action: 'Ajouter au Calendrier', subject: c.title, detail: `${day(c.start)}${c.allDay ? '' : ` à ${hour(c.start)}`}` }
    case 'task': {
      const at = c.hardDeadline ?? c.dueAt
      return { action: c.thread ? 'Créer un fil' : 'Créer une tâche', subject: c.title, ...(at ? { detail: `${c.hardDeadline ? 'avant le ' : ''}${day(at)}` } : {}) }
    }
    case 'list': case 'project': return c.is ? { action: c.kind === 'list' ? 'Liste déjà créée' : 'Projet déjà créé', subject: c.name } : fromLine(line)
    case 'note': return c.is ? { action: 'Compléter la note', subject: c.title } : { action: 'Créer une note', subject: c.title }
    case 'listAdd': return { action: `Ajouter à ${c.newList ? 'la nouvelle liste' : ctx?.lists.find((l) => l.id === c.listId)?.name ?? 'une liste'}`, subject: c.items.join(', ') }
    default: return fromLine(line)
  }
}

export const describeChanges = (plan: Pick<AiPlan, 'commands' | 'lines' | 'summary'>, ctx?: Ctx): Change[] =>
  plan.commands.map((c, i) => change(c, plan.lines?.[i] ?? plan.summary, plan.commands, ctx))

/** Une proposition gardée avant la V0.63 n'a que ses lignes de texte. */
export function changesOf(plan: StoredPlan): Change[] {
  if (plan.changes?.length === plan.commands.length) return plan.changes
  const lines = plan.lines?.length === plan.commands.length ? plan.lines : [plan.summary]
  return lines.map(fromLine)
}

/** Le sujet commun à toutes les actions, s'il y en a un. */
export const commonSubject = (changes: Change[]): string | undefined =>
  changes[0]?.subject && changes.every((c) => same(c.subject, changes[0].subject)) ? changes[0].subject : undefined

export interface Headline { title: string; row?: ChangeRow; text?: string }

/** Les deux lignes du bandeau : le sujet, puis l'essentiel de ce qui change. */
export function headline(changes: Change[]): Headline {
  const subject = commonSubject(changes)
  if (!subject) {
    if (changes.length === 1) return { title: changes[0].action, text: changes[0].detail }
    return { title: `${changes.length} changements`, text: changes.map((c) => c.subject ?? c.action).join(' · ') }
  }
  const row = changes.find((c) => c.rows)?.rows?.[0]
  const rowOwner = changes.findIndex((c) => c.rows)
  const rest = changes.filter((_, i) => i !== rowOwner)
  const dupes = rest.filter((c) => c.dupe).length
  const text = [
    ...rest.filter((c) => !c.dupe).map((c) => (changes.length === 1 && c.detail ? `${c.action} · ${c.detail}` : c.action)),
    ...(dupes ? [`${dupes} doublon${dupes > 1 ? 's' : ''} à retirer`] : []),
  ].join(' · ')
  return { title: subject, ...(row ? { row } : {}), ...(text ? { text } : {}) }
}

/** Ce qu'il faut savoir avant d'accepter : l'alerte, puis les doutes. */
export const notesOf = (plan: StoredPlan): string[] => [plan.warning, ...(plan.doubts ?? [])]
  .filter((x): x is string => Boolean(x))
  // Avant la V0.63, les codes de l'IA étaient gardés tels quels, sans moyen de retrouver l'objet
  .map((x) => (plan.changes ? x : x.replace(/,\s*E\d{1,2}\b/g, '').replace(/(^|[.!?]\s+)E\d{1,2}\b/g, '$1Cet événement').replace(/\bE\d{1,2}\b/g, 'cet événement')))

/** D'où vient la proposition : « d’après l’e-mail « Your 12Go booking » ». */
export function sourceOf(text = ''): string | undefined {
  const subject = text.match(/^Objet : (.+)$/m)?.[1]?.trim()
  return subject ? `d’après l’e-mail « ${subject.length > 48 ? `${subject.slice(0, 47).trim()}…` : subject} »` : undefined
}

/** Un « T2 » ou un « P1 » qui n'est pas un code de l'IA : appartement T2, parking P1, terminal T1, nationale N7… */
const REAL_BEFORE = /(?:appartement|appart|studio|terminal|parking|niveau|porte|quai|ligne|bus|route|nationale|départementale|vitamine|sortie|zone|salle|bâtiment|place|siège|taille|format)\s*$/i

/**
 * Les codes que l'IA utilise pour désigner tes objets (E3, T12) n'ont aucun sens pour toi :
 * en apposition (« arrivée à 11h00, E27 ») ils disparaissent, ailleurs ils deviennent le nom de l'objet.
 */
export function plainRefs(text: string, refs: Refs, ctx: Ctx | undefined, said = ''): string {
  const nameOf = (k: string, id: string): string | undefined => {
    const find = <T extends { id: string }>(arr: T[] | undefined) => arr?.find((x) => x.id === id)
    switch (k) {
      case 'E': return find(ctx?.events)?.title
      case 'T': return find(ctx?.tasks)?.title
      case 'L': return find(ctx?.lists)?.name
      case 'I': return find(ctx?.listItems)?.text
      case 'R': return find(ctx?.resolutions)?.name
      case 'P': return find(ctx?.projects)?.name
      case 'N': return find(ctx?.notes)?.title
      case 'D': return find(ctx?.docs)?.title
      case 'G': return find(ctx?.kept)?.label
      case 'X': return find(ctx?.inbox)?.label
      case 'C': return find(ctx?.mails)?.label
    }
  }
  return text.replace(/(\s*\(\s*|,\s*|\s*)\b([LIRPTNEDGXC])(\d{1,3})\b(\s*\))?/g, (all, lead: string, k: keyof Refs, n: string, close = '', at: number) => {
    const id = refs[k]?.[Number(n) - 1]
    const bare = !/[(,]/.test(lead)
    if (!id || (bare && REAL_BEFORE.test(text.slice(0, at))) || new RegExp(`\\b${k}${n}\\b`).test(said)) return all
    const opened = lead.includes('(')
    // « le bus (E3) » : la parenthèse entière s'en va
    if (opened && close) return ''
    if (lead.includes(',')) return close
    const name = nameOf(k, id)
    return name ? `${lead}« ${name} »${close}` : all
  }).trim()
}
