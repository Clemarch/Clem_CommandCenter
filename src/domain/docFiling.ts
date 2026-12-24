/**
 * Ranger un document tout seul (V0.64) : lui trouver un nom clair et son projet. Sans IA, sur l'iPhone.
 * Le projet n'est choisi d'office que s'il est évident (pays du billet, voyage à ces dates, ou mots propres au projet) ;
 * sinon la fiche propose les projets possibles.
 */
import type { ID, Project } from '../db/types'
import { currentDb, getMeta, saveNote, setMeta, setNoteMeta } from './actions'
import { getDrafts } from './calendar'
import { countriesIn, fitsProject, projectOfCountry } from './countries'
import { VERSION, type DocCard } from './docs'
import { docType, readDoc, type DocDate, type DocType } from './docRead'
import { projectChoices } from './projectGuess'
import { getTrips } from './tripImport'

export interface DocSubject { title: string; type: DocType; dates: DocDate[]; text?: string }

const TRAVEL = new Set<DocType>(['ticket', 'booking', 'trip'])
const HEAD = 4000

/** Le projet évident d'un document, ou les projets possibles (le plus probable d'abord). */
export async function projectForDoc(d: DocSubject): Promise<{ project?: Project; choices: Project[] }> {
  const db = currentDb()
  const projects = await db.projects.filter((p) => !p.deletedAt && p.status !== 'done').toArray()
  const said = [d.title, ...d.dates.slice(0, 12).map((x) => x.text)].join('\n')
  if (TRAVEL.has(d.type)) {
    // Le nom et les dates d'abord ; le texte entier (adresse de l'agence, conditions) seulement s'ils ne disent aucun pays
    const text = countriesIn(said).length ? said : `${said}\n${(d.text ?? '').slice(0, HEAD)}`
    const countries = countriesIn(text)
    const own = [...new Set(countries.flatMap((c) => projectOfCountry(c, projects) ?? []))]
    if (own.length === 1) return { project: own[0], choices: own }
    // Passage de frontière, ou pays sans projet : le voyage en cours à cette date, le plus court d'abord
    const days = d.dates.map((x) => x.day)
    const trip = countries.length ? Object.values(await getTrips())
      .filter((t) => t.start && t.end && days.some((x) => t.start! <= x && x <= t.end!))
      .sort((a, b) => span(a) - span(b))
      .map((t) => projects.find((p) => p.id === t.projectId)).find((p) => p && (own.length ? own.includes(p) : fitsProject(text, p))) : undefined
    if (trip) return { project: trip, choices: [trip] }
    if (own.length) return { choices: own.slice(0, 3) }
  }
  const [tasks, notes, lists, listItems] = await Promise.all([db.tasks.toArray(), db.notes.toArray(), db.lists.toArray(), db.listItems.toArray()])
  const r = projectChoices(said, { projects, tasks, notes, lists, listItems })
  return { ...(r.sure && r.choices[0] ? { project: r.choices[0].project } : {}), choices: r.choices.map((c) => c.project) }
}
const span = (t: { start?: string; end?: string }) => Date.parse(t.end!) - Date.parse(t.start!)

const REPLY = /^\s*(?:(?:fwd?|tr|re|rv|aw|wg)\s*:\s*)+/i
/** « Fwd: Booking confirmation #AB12CD » → « Booking confirmation ». */
export const cleanSubject = (s: string) => s.replace(/^📎\s*/, '').replace(REPLY, '').replace(/[[(]?(?:#|n°\s*)[\w-]{4,}[\])]?/gi, ' ').replace(/\s+/g, ' ').replace(/^[\s:,–-]+|[\s:,–-]+$/g, '').trim()
export const isForward = (s: string) => REPLY.test(s.replace(/^📎\s*/, ''))

/** Des mots qui ne disent pas de quoi il s'agit : « Booking confirmation », « Votre billet électronique ». */
const VAGUE = new Set('a an and are booking booked confirmation confirmed confirm confirmee your our order ticket tickets eticket e receipt reservation reservations votre vos notre le la les de du des d l un une et est confirmee billet billets electronique commande document documents facture invoice pdf piece jointe details detail information informations is the for of pour voici'.split(' '))
const vague = (s: string) => !s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^\p{L}\d]+/u).some((w) => w && !VAGUE.has(w) && !/\d{4,}/.test(w))

/** Le nom d'un document reçu par e-mail : ce que Jarvis en a tiré, sinon l'objet s'il est parlant, sinon son trajet ou son fichier. */
export function docTitle(d: { subject: string; file: string; type: DocType; dates: DocDate[]; text?: string; made?: string }): string {
  const subject = cleanSubject(d.subject)
  // Le trajet : une ligne courte « Départ → Arrivée », dans ses dates ou son texte
  const route = [...d.dates.map((x) => x.text), ...(d.text ?? '').slice(0, HEAD).split('\n')].map((t) => t.replace(/\s+/g, ' ').trim()).find((t) => /^\p{Lu}[^\d→:]{1,40}\s?(?:→|->)\s?\p{Lu}[^\d→:]{1,40}$/u.test(t))
  const file = d.file.replace(/\.\w{2,4}$/, '').replace(/[_-]+/g, ' ').replace(/\b\d{5,}\b/g, ' ').replace(/\s+/g, ' ').trim()
  const pick = d.made?.trim() || (!vague(subject) ? subject : '') || route || (!vague(file) ? `${docType(d.type).label} ${file.replace(/\b(?:booking|confirmation|ticket|receipt|reservation|billet)\b/gi, ' ').replace(/\s+/g, ' ').trim()}` : '') || subject || docType(d.type).label
  return pick.trim().slice(0, 100)
}

const OLD = /^Pièce jointe « (.+) » de l’e-mail de (.+) du (\d{1,2}(?:er)? \p{L}+ \d{4})\.$/u
/**
 * Les notes « Pièce jointe « x.pdf » de l'e-mail de… » créées avant la V0.64 redeviennent de simples documents : la phrase
 * passe sur la fiche, le nom devient clair, et le projet est choisi s'il est évident. Une note où tu as écrit ne bouge pas.
 */
export async function tidyMailNotes(now: Date = new Date()): Promise<number> {
  const db = currentDb()
  const notes = await db.notes.filter((n) => !n.deletedAt && n.attachmentIds?.length === 1 && OLD.test(n.body.trim())).toArray()
  if (!notes.length) return 0
  const events = await getDrafts()
  let done = 0
  for (const n of notes) {
    const id = n.attachmentIds[0]
    const a = await db.attachments.get(id)
    const image = Boolean(a && /^image\//i.test(a.mime))
    if (!a || (!image && !/pdf/i.test(a.mime))) continue
    const [, file, from] = OLD.exec(n.body.trim())!
    const subject = n.title.replace(/^📎\s*/, '')
    const facts = a.text ? readDoc(a.text, a.name ?? file, now) : { type: image ? readDoc('', `${subject} ${file}`, now).type : 'other' as const, dates: [] }
    const made = events.find((e) => e.notes?.includes(`📎 ${file}`))?.title
    const title = n.title.startsWith('📎') ? docTitle({ subject, file, ...facts, ...(a.text ? { text: a.text } : {}), ...(made ? { made } : {}) }) : n.title
    await addToCard(id, { mail: { subject, at: n.createdAt, ...(isForward(subject) ? {} : { from }) }, ...(image ? { v: VERSION, type: facts.type, image: true, scan: true } : {}) })
    const saved = await saveNote({ id: n.id, title, body: '' })
    if (!saved.projectId) {
      const { project } = await projectForDoc({ title, ...facts, ...(a.text ? { text: a.text } : {}) })
      if (project) await setNoteMeta(n.id, { projectId: project.id })
    }
    done++
  }
  return done
}

export interface DocMail { subject: string; at: string; from?: string }
/** Complète la fiche d'un document (e-mail d'origine, trajet tiré de l'e-mail, image). */
export async function addToCard(id: ID, patch: Partial<DocCard>): Promise<void> {
  const cards = (await getMeta<Record<ID, DocCard>>('docs')) ?? {}
  await setMeta('docs', { ...cards, [id]: { ...(cards[id] ?? { v: 0, type: 'other', dates: [] }), ...patch } })
}
