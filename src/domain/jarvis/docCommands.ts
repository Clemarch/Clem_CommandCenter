/**
 * Documents et programme du voyage dans la conversation (V0.52) : ce que Jarvis comprend sans IA, et la proposition
 * « voici ce que je peux mettre dans ton agenda et tes tâches » tirée des dates d'un PDF, quel que soit son sujet.
 */
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { stripAccents } from '../../lib/text'
import { currentDb } from '../actions'
import { aiBlocked } from '../docLock'
import { knownEvents } from '../calendar'
import { UndoLog } from '../actions/undo'
import { docType, readDoc, typeInWords } from '../docRead'
import { docInWords, getCards, VERSION, listDocs, patchDoc, readMissing, renameDoc, type DocEntry } from '../docs'
import { sameMoment } from '../program'
import { programPhrase } from '../programEdit'
import { usualMinutes, withHours } from '../eventTime'
import { placePhrase } from '../tripPlace'
import { arrivalReminder } from './arrival'
import { findDate } from './dates'
import { oneRequest, plainCommand } from './gate'
import type { JournalEntry } from './journal'
import type { Command, Ctx } from './parse'
import { OPT_NO, OPT_YES, type JarvisResult } from './run'

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'").replace(/\s+/g, ' ').trim()
const dayLabel = (day: string) => format(new Date(`${day}T12:00`), 'EEE d MMM', { locale: fr })
const clock = (t: string) => t.replace(/^0/, '').replace(':', 'h').replace(/h00$/, 'h')

/** Corrige la fiche d'un document et dit ce qui a changé. */
export async function editDoc(cmd: Extract<Command, { kind: 'docEdit' }>): Promise<JarvisResult> {
  const d = (await listDocs()).find((x) => x.id === cmd.docId)
  if (!d) return { ok: false, message: 'Je ne retrouve plus ce document' }
  if (d.trip && (cmd.type || cmd.date)) return { ok: false, message: `« ${d.title} » est un itinéraire : dis-moi plutôt quel moment changer (« le bus est à 9h »).` }
  const renamed = cmd.title ? await renameDoc(d, cmd.title) : null
  const patched = !cmd.type && !cmd.amount && !cmd.date && cmd.done === undefined && cmd.locked === undefined ? null : await patchDoc(d.id, { type: cmd.type, amount: cmd.amount, done: cmd.done, locked: cmd.locked, date: cmd.date })
  const undo = async () => { await patched?.(); await renamed?.() }
  const said = [
    cmd.title ? `renommé « ${cmd.title} »` : '',
    cmd.type ? `classé en ${docType(cmd.type).label.toLowerCase()}` : '', cmd.date ? `date du ${dayLabel(cmd.date.day)}${cmd.date.time ? ` à ${clock(cmd.date.time)}` : ''}` : '', cmd.amount ? `montant ${cmd.amount}` : '',
    cmd.done ? ((cmd.type ?? d.type) === 'invoice' ? 'payée' : 'traité') : cmd.done === false ? 'à traiter' : '', cmd.locked ? 'verrouillé, l’IA ne le lira pas' : cmd.locked === false ? 'de nouveau lisible par l’IA' : '',
  ].filter(Boolean).join(', ')
  return { ok: true, message: `« ${d.title} » : ${said}`, undo, command: cmd, screen: { kind: 'doc', id: d.id }, ...(d.noteId ? { touched: { type: 'note' as const, id: d.noteId, created: false, title: cmd.title ?? d.title } } : {}) }
}

/** « Supprime ce document » : dit ce qui en vient et demande ; rien ne part sans ta réponse. */
export async function deleteDoc(cmd: Extract<Command, { kind: 'docDelete' }>, now: Date = new Date()): Promise<JarvisResult> {
  const d = (await listDocs(now)).find((x) => x.id === cmd.docId)
  if (!d) return { ok: false, message: 'Je ne retrouve plus ce document' }
  const { leftovers, removeDoc, removedLine } = await import('../docDelete')
  const { tasks, events } = await leftovers(d, now)
  if (cmd.with) {
    const all = cmd.with === 'all'
    const r = await removeDoc(d, all ? { tasks: tasks.map((t) => t.id), events: events.map((e) => e.id) } : {})
    return { ok: true, message: `« ${d.title} » : ${removedLine(all ? tasks.length : 0, all ? events.length - r.refused.length : 0).toLowerCase()}`, undo: r.undo, command: cmd }
  }
  const lines = [...tasks.map((t) => `Tâche : ${t.title}`), ...events.map((e) => `Calendrier : ${e.title}, ${dayLabel(format(new Date(e.start), 'yyyy-MM-dd'))}`)]
  const only = 'Seulement le document'
  const everything = 'Tout supprimer'
  return {
    ok: true, screen: { kind: 'doc', id: d.id },
    message: `Je supprime « ${d.title} »${d.trip ? ', avec son programme et ses notes' : ''} ?${lines.length ? `\nCe qui en vient :\n${lines.map((l) => `• ${l}`).join('\n')}` : ''}`,
    clarify: { question: lines.length ? 'Je supprime quoi ?' : 'Je le supprime ?', options: lines.length ? [everything, only, OPT_NO] : [OPT_YES, OPT_NO] },
    pending: [
      { summary: lines.length ? everything : `Supprimer « ${d.title} »`, commands: [{ kind: 'docDelete', docId: d.id, with: 'all' }] },
      ...(lines.length ? [{ summary: only, commands: [{ kind: 'docDelete' as const, docId: d.id, with: 'none' as const }] }] : []),
    ],
  }
}

/** Une date de document devient un événement, ou une tâche si c'est une échéance. */
function commandOf(d: DocEntry, x: DocEntry['dates'][number]): Extract<Command, { kind: 'event' | 'task' }> {
  const words = x.text.match(/\p{L}{3,}/gu)?.length ?? 0
  const title = (words < 3 && !plain(x.text).includes(plain(d.title)) ? `${x.text} : ${d.title}` : x.text).slice(0, 120)
  if (x.deadline) {
    const bill = d.type === 'invoice'
    return {
      kind: 'task', title: bill ? `Payer ${/^factur/i.test(d.title) ? `la ${d.title[0].toLowerCase()}${d.title.slice(1)}` : d.title}` : title, hardDeadline: new Date(`${x.day}T${x.time ?? '18:00'}`).toISOString(), tags: [],
      details: [`Document : ${d.title}`, d.amount ? `Montant : ${d.amount}` : '', d.ref ? `Référence : ${d.ref}` : '', bill ? '' : x.text].filter(Boolean).join('\n'), ...(d.projectId ? { projectId: d.projectId } : {}),
    }
  }
  const start = new Date(`${x.day}T${x.time ?? '00:00'}`)
  const end = x.end && x.end > (x.time ?? '') ? new Date(`${x.day}T${x.end}`) : x.time ? new Date(start.getTime() + usualMinutes(title) * 60_000) : start
  return withHours({ kind: 'event', title, start: start.toISOString(), end: end.toISOString(), ...(x.time ? {} : { allDay: true }), noAutoTasks: true, notes: [`Document : ${d.title}`, d.ref ? `Référence : ${d.ref}` : ''].filter(Boolean).join('\n') })
}

/** Tout ce que le document a de daté et d'à venir, à cocher. Rien n'est ajouté sans accord, rien en double. */
export async function docProposal(id: string, now: Date = new Date()): Promise<JarvisResult> {
  await readMissing(now, [id])
  const d = (await listDocs(now)).find((x) => x.id === id)
  if (!d) return { ok: false, message: 'Je ne retrouve plus ce document' }
  if (d.trip) {
    const { tripProposal } = await import('./tripCalendar')
    return tripProposal(d.trip, now)
  }
  const screen = { kind: 'doc' as const, id }
  const base = { screen, command: { kind: 'docDates' as const, docId: id }, ...(d.noteId ? { touched: { type: 'note' as const, id: d.noteId, created: false, title: d.title } } : {}) }
  if (d.card.scan && !d.dates.length) return { ...base, ok: true, message: `« ${d.title} » est ${d.card.image ? 'une image' : 'un scan'} sans texte lisible : je ne peux pas en tirer de dates. Dis-moi ce qu’il contient (« l’échéance est le 12 janvier »).` }
  const today = format(now, 'yyyy-MM-dd')
  const [events, tasks] = await Promise.all([knownEvents(), currentDb().tasks.filter((t) => !t.deletedAt).toArray()])
  const list = d.dates.filter((x) => x.day >= today && !(d.card.done && x.deadline)).map((x) => ({ x, c: commandOf(d, x) })).filter(({ c }) => (c.kind === 'task'
    ? !tasks.some((t) => plain(t.title) === plain(c.title) && (t.status !== 'done' || t.hardDeadline?.slice(0, 10) === c.hardDeadline?.slice(0, 10)))
    : !events.some((e) => (c.allDay ? plain(e.title) === plain(c.title) && new Date(e.start).toDateString() === new Date(c.start).toDateString() : sameMoment(e, c))))).slice(0, 30)
  if (!list.length) return { ...base, ok: true, message: d.dates.some((x) => x.day >= today) ? `Les dates de « ${d.title} » sont déjà dans ton agenda et tes tâches.` : `Je n’ai pas trouvé de date à venir dans « ${d.title} ».` }
  const lines = list.map(({ x, c }) => `${dayLabel(x.day)}${x.time ? `, ${clock(x.time)}${x.end ? ` à ${clock(x.end)}` : ''}` : c.kind === 'event' && !c.allDay ? `, vers ${clock(format(new Date(c.start), 'HH:mm'))} (heure à vérifier)` : ''} : ${c.title}${c.kind === 'task' ? ' (tâche, date limite)' : ''}`)
  const many = list.length > 1
  return {
    ...base, ok: true,
    message: `J’ai lu « ${d.title} » (${docType(d.type).label.toLowerCase()}${d.amount ? `, ${d.amount}` : ''}). Je propose :\n${lines.map((l) => `• ${l}`).join('\n')}`,
    clarify: { question: many ? 'Je les ajoute ?' : 'Je l’ajoute ?', options: [OPT_YES, OPT_NO], ...(many ? { review: lines } : {}) },
    pending: [{ summary: lines.join(' ; '), commands: list.map((y) => y.c) }],
  }
}

/** Le PDF d'une note qui vient d'arriver, sans IA : null s'il n'a rien de daté. */
export async function proposalForNote(noteId: string, now: Date): Promise<JarvisResult | null> {
  const n = await currentDb().notes.get(noteId)
  const id = n?.attachmentIds.at(-1)
  if (!id) return null
  const r = await docProposal(id, now)
  return r.pending?.length ? r : null
}

/** Un fichier choisi ou reçu (capture, page Documents, raccourci V0.71) : un itinéraire devient un voyage, le reste un document avec sa fiche. */
export async function addPdf(file: Blob, name: string, now: Date = new Date(), toText?: (b: Blob) => Promise<string>, projectId?: string, opts: { once?: boolean; /** Texte déjà extrait par l'expéditeur, si le fichier ne se lit pas ici. */ hint?: string } = {}): Promise<JarvisResult> {
  const { PDF_MAX, importDocPdf, isImageFile } = await import('../docPdf')
  if (isImageFile(file, name)) {
    // Assez fine pour qu'un code-barres reste lisible au contrôle
    const light = file.size > 2_000_000 || !/^image\/(?:png|jpe?g|webp)$/i.test(file.type)
    const blob = light ? await import('../../lib/image').then((m) => m.compressImage(file, 2600, 0.88)).then((r) => r.blob).catch(() => file) : file
    const r = await importDocPdf(blob, name, undefined, { ...(projectId ? { projectId } : {}), ...(opts.once ? { once: true } : {}) })
    return { ok: true, message: r.message, undo: r.undo, screen: { kind: 'doc', id: r.docId! } }
  }
  if (file.size > PDF_MAX) throw new Error('Fichier trop lourd (30 Mo au plus)')
  const { fileText, mimeOf } = await import('../../lib/fileText')
  const mime = mimeOf(file.type, name)
  if (mime !== file.type) file = new Blob([file], { type: mime })
  const text = (await (toText ?? ((b: Blob) => fileText(b, name)))(file).catch(() => '')) || (opts.hint ?? '')
  const { parseTrip } = await import('../trip')
  const bare = name.replace(/\.[a-z][a-z0-9]{1,7}$/i, '')
  if (text && parseTrip(text)) {
    const { receiveTrip } = await import('./tripCalendar')
    return receiveTrip(file, bare, text, `Itinéraire : ${bare}`, now)
  }
  const r = await importDocPdf(file, name, text, { ...(projectId ? { projectId } : {}), ...(opts.once ? { once: true } : {}) })
  return { ok: true, message: r.message, undo: r.undo, screen: { kind: 'doc', id: r.docId! }, attached: { kind: 'pdf', label: `Document « ${r.title ?? bare} »`, ...(r.noteId ? { noteId: r.noteId } : {}) } }
}

/** V0.65 : lit un billet en image avec l'IA, à ta demande : son texte est gardé et sa fiche se remplit. */
export async function readImageDoc(id: string, now: Date = new Date()): Promise<JarvisResult> {
  const { aiEndpoint, bumpAiCount } = await import('./run')
  if ((await aiBlocked()).files.has(id)) return { ok: false, message: 'Ce document est verrouillé : l’IA n’a pas le droit de le lire' }
  const db = currentDb()
  const a = await db.attachments.get(id)
  if (!a) return { ok: false, message: 'Je ne retrouve plus cette image' }
  const ep = await aiEndpoint()
  if (!ep) return { ok: false, message: 'Il me faut l’IA pour lire une image (hors ligne, ou coupée dans Réglages › Jarvis)' }
  const text = await (await import('./ai')).readImage(ep, a.blob).catch(() => '')
  await bumpAiCount()
  if (!text) return { ok: false, message: 'Je n’ai pas réussi à lire cette image. Dis-moi ce qu’elle contient et je complète sa fiche.' }
  const log = new UndoLog()
  await log.track(db.meta as never, 'docs')
  const before = (await getCards())[id]
  const facts = readDoc(text, a.name ?? '', now)
  await db.attachments.update(id, { text })
  const { addToCard } = await import('../docFiling')
  await addToCard(id, { v: VERSION, ...facts, type: facts.type === 'other' && before ? before.type : facts.type, scan: false, image: true })
  return { ok: true, ai: true, message: facts.dates.length ? 'Image lue : sa fiche est à jour' : 'Image lue, sans date trouvée dedans', undo: async () => { await log.undo(); await db.attachments.update(id, { text: a.text }) } }
}

/** Résumé d'un document par l'IA, gardé sur sa fiche (pas dans la note). */
export async function summarizeDoc(id: string): Promise<JarvisResult> {
  const { attachmentText } = await import('./noteText')
  const { aiEndpoint, bumpAiCount } = await import('./run')
  if ((await aiBlocked()).files.has(id)) return { ok: false, message: 'Ce document est verrouillé : l’IA n’a pas le droit de le lire' }
  const t = await attachmentText(id)
  if (!t?.text) return { ok: false, message: 'Ce PDF n’a pas de texte lisible (scan ?)' }
  const ep = await aiEndpoint()
  if (!ep) return { ok: false, message: 'Il me faut l’IA pour résumer (hors ligne, ou coupée dans Réglages › Jarvis)' }
  const { synthesize } = await import('./notesAi')
  const r = await synthesize(ep, t.name, t.text, 'summary')
  await bumpAiCount()
  if (!r.ai || !r.md) return { ok: false, message: 'Résumé impossible pour le moment, réessaie plus tard' }
  const undo = await patchDoc(id, { summary: r.md })
  return { ok: true, ai: true, message: 'Résumé ajouté à la fiche', undo }
}

const THIS = /\b(?:ce|cette|cet|du|le|la|mon|ma)\s+(?:document|doc|pdf|fichier|facture|billet|contrat|devis|reservation|notice|planning|ordonnance|papier)\b/
const DELETE = /^(?:supprime|efface|jette|vire|enleve|retire)[rz]?\s+(?:moi\s+)?(?:(?:ce|cette|cet|le|la|mon|ma|l'ancien(?:ne)?|le vieux|la vieille)\s+|l')(?:document|doc|pdf|fichier|facture|billet|contrat|devis|itineraire|guide|notice)\b/
const PRONOUN = /^(?:c'est|ce n'est|en fait|non|plutot|l'echeance|la date|le montant|elle|il|range[- ]l|classe[- ]l|renomme[- ]l|la facture)\b/

/** Le document de la conversation : celui de l'objet ouvert ou cité, sinon des trois derniers échanges (24 h). */
function threadNote(journal: JournalEntry[], focus: Array<{ type: string; id: string }>, now: Date): string | undefined {
  const open = focus.find((f) => f.type === 'note')
  if (open) return open.id
  for (const e of [...journal].reverse().slice(0, 3)) {
    if (now.getTime() - new Date(e.at).getTime() > 864e5) return undefined
    if (e.attached?.noteId) return e.attached.noteId
    if (e.touched?.type === 'note' && !e.undoneAt) return e.touched.id
  }
  return undefined
}

/** Phrase sur un document ou sur le programme du voyage, comprise sans IA. null : elle suit le chemin normal. */
export async function localPhrase(text: string, ctx: Ctx, journal: JournalEntry[], focus: Array<{ type: string; id: string }>, now: Date, aiReady = false): Promise<Command | null> {
  const t = plain(text)
  if (ctx.docs?.length && DELETE.test(t)) {
    const d = docInWords(text, await listDocs(now), threadNote(journal, focus, now))
    if (d) return { kind: 'docDelete', docId: d.id }
  }
  const about = THIS.test(t)
  if (ctx.docs?.length && t.length < 160 && (about || PRONOUN.test(t) || /\b(?:paye|payee|regle|reglee)\b/.test(t))) {
    const docs = await listDocs(now)
    const d = docInWords(text, docs, threadNote(journal, focus, now))
    if (d) { const c = onDoc(t, text, d, ctx, about, now); if (c) return c }
  }
  const single = oneRequest(text)
  // V0.91 : plusieurs demandes, ou une nuance quand l'IA est là : la règle n'en lirait qu'un bout
  return (await arrivalReminder(text, now)) ?? (single ? await placePhrase(text, now) : null)
    ?? (single && (!aiReady || plainCommand(text, { kind: 'eventEdit' })) ? programPhrase(text, ctx, now) : null)
}

function onDoc(t: string, text: string, d: DocEntry, ctx: Ctx, about: boolean, now: Date): Command | null {
  if (about && /\b(?:mets|ajoute|cree|propose|genere|note|inscris)\w*\b/.test(t) && /\b(?:dates?|agenda|calendrier|evenements?|taches?|echeances?)\b/.test(t) && !findDate(text, now)) return { kind: 'docDates', docId: d.id }
  if (about && /\b(?:verrouille|cache|ne (?:montre|envoie|lis|donne) pas)\b/.test(t)) return { kind: 'docEdit', docId: d.id, locked: true }
  if (about && /\bdeverrouille\b/.test(t)) return { kind: 'docEdit', docId: d.id, locked: false }
  if (d.trip) return null
  // « C'est payé » : si une tâche « Payer … » porte les mêmes mots, c'est elle qu'on coche (chemin normal)
  const paid = /^(?:c'est|elle est|il est|la facture(?: .{1,40})? est|cette facture est|j'ai) (?:deja |bien )?(?:paye|payee|regle|reglee)s?\b/.test(t)
  if (paid && !/\b(?:pas|combien)\b/.test(t)) return ctx.tasks.some((x) => /^(?:payer|regler)\b/.test(plain(x.title)) && plain(x.title).includes(plain(d.title).replace(/^factures? /, ''))) ? null : { kind: 'docEdit', docId: d.id, done: true }
  const project = /\b(?:range|classe|mets|deplace)\b/.test(t) && !/\b(?:agenda|calendrier)\b/.test(t) ? ctx.projects.filter((p) => t.includes(plain(p.name))).sort((a, b) => b.name.length - a.name.length)[0] : undefined
  if (project && d.own && d.noteId) return { kind: 'noteEdit', noteId: d.noteId, projectId: project.id }
  const name = text.trim().match(/^renomme(?:[- ](?:le|la)|\s+(?:ce|cette|le|la)\s+\S+)?\s+(?:en\s+)?[«"“]?\s*(.{3,80}?)\s*[»"”]?\.?$/i)
  if (name) return { kind: 'docEdit', docId: d.id, title: name[1][0].toUpperCase() + name[1].slice(1) }
  const kind = t.match(/^(?:non,? )?(?:en fait,? )?(?:ce document,? )?(?:c'est|plutot|classe[- ]l[ae]? (?:en|comme)|range[- ]l[ae]? (?:en|comme))\s+(?:plutot |en fait )?(?:une?|du|la|le)?\s*([\p{L}' ]{4,30})\.?$/u)
  const type = kind ? typeInWords(kind[1]) : undefined
  if (type && type !== 'trip') return { kind: 'docEdit', docId: d.id, type }
  if (/\b(?:echeance|date limite|date|a payer|a regler)\b/.test(t) && /\b(?:est|c'est|avant|au|pour|jusqu'au|change|corrige|le)\b/.test(t) && !/\b(?:rappelle|tache|quelle?|quand)\b/.test(t)) {
    const f = findDate(text.replace(/\b\d{1,2}\s?(?:h|:)\s?\d{0,2}(?!\p{L})/giu, ' '), now)
    if (f) return { kind: 'docEdit', docId: d.id, date: { day: format(f.date, 'yyyy-MM-dd') } }
  }
  const money = /\b(?:montant|total|prix)\b/.test(t) && !/\bquel/.test(t) ? text.match(/(\d[\d  .,]*)\s?(€|euros?|\$|THB|bahts?|LKR|USD|CHF|£)/i) : null
  if (money) return { kind: 'docEdit', docId: d.id, amount: `${money[1].trim()} ${money[2].replace(/^euros?$/i, '€').replace(/^bahts?$/i, 'THB')}` }
  return null
}
