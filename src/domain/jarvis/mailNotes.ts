/**
 * V0.65 : pas de mini-note tirée d'un e-mail. L'e-mail reste dans la boîte ; une information courte va là où elle sert :
 * l'événement ou la tâche créés par le même plan, sinon une tâche existante sur le même sujet. Sans endroit pour elle,
 * elle est seulement dite. Une vraie donnée de référence (code d'accès, wifi, adresse) s'ajoute à une note du même sujet,
 * sinon reste une note à valider.
 */
import { tokenize } from '../../lib/text'
import type { Command, Ctx } from './parse'

const MAX_WORDS = 40
const KEEP = /\b(?:code|digicode|mot de passe|password|wi-?fi|adresse|address|iban|coordonn[ée]es|t[ée]l(?:[ée]phone)?)\b/i
const NOT_KEEP = /\b(?:code (?:promo|de r[ée]duction|avantage)|adresses? (?:e-?)?mail)\b/i
type NoteCommand = Extract<Command, { kind: 'note' }>

const poor = (c: Command): c is NoteCommand => c.kind === 'note' && c.body.split(/\s+/).filter((w) => /[\p{L}\d]/u.test(w)).length < MAX_WORDS && c.body.split('\n').filter((l) => /^\s*[-*•]/.test(l)).length < 4
const infoOf = (c: NoteCommand) => { const body = c.body.trim(); return !body ? c.title : body.toLowerCase().includes(c.title.toLowerCase()) ? body : `${c.title} : ${body}` }
const join = (a: string | undefined, b: string) => (a?.includes(b) ? a : [a?.trim(), b].filter(Boolean).join('\n'))

/** Le plan sans ses mini-notes ; `said` : les informations qui n'ont trouvé aucune place. */
export function foldMailNotes(commands: Command[], ctx: Pick<Ctx, 'tasks' | 'notes'>): { commands: Command[]; said: string[] } {
  const small = commands.filter(poor)
  const said: string[] = []
  if (!small.length) return { commands, said }
  const out = commands.filter((c) => !small.includes(c as NoteCommand))
  for (const n of small) {
    const info = infoOf(n)
    const i = out.findIndex((c) => c.kind === 'event')
    const j = i >= 0 ? i : out.findIndex((c) => c.kind === 'task')
    const host = out[j]
    if (host?.kind === 'event') { out[j] = { ...host, notes: join(host.notes, info) }; continue }
    if (host?.kind === 'task') { out[j] = { ...host, details: join(host.details, info) }; continue }
    const words = new Set(tokenize(info))
    // Un seul objet clairement concerné, à deux mots communs au moins
    const about = <T extends { title: string }>(list: T[]): T | undefined => {
      const near = list.map((t) => ({ t, s: new Set(tokenize(t.title).filter((w) => words.has(w))).size })).filter((x) => x.s >= 2).sort((a, b) => b.s - a.s)
      return near[0] && near[0].s > (near[1]?.s ?? 0) ? near[0].t : undefined
    }
    const task = about(ctx.tasks)
    const keep = KEEP.test(info) && !NOT_KEEP.test(info)
    const note = keep ? about(ctx.notes ?? []) : undefined
    if (task) out.push({ kind: 'edit', taskId: task.id, patch: { addDetails: info } })
    else if (note) out.push({ kind: 'noteEdit', noteId: note.id, append: info })
    else if (keep) out.push(n)
    else said.push(info)
  }
  // Un projet créé seulement pour la mini-note n'a plus de raison d'être
  const used = out.some((c) => 'newProject' in c && c.newProject)
  return { commands: used ? out : out.filter((c) => c.kind !== 'project' || !small.some((n) => n.newProject)), said }
}
