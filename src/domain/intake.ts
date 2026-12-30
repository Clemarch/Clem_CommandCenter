/**
 * L'arrivée des fichiers (V0.71) : raccourci « Vers Cockpit », pièces jointes d'e-mails, ajouts dans l'app. Un seul
 * chemin : reçu → gardé → lu → rangé, avec un suivi visible sur la page Documents et une relance en cas d'échec.
 *
 * Le suivi est dans meta « intake ». Rien n'est effacé de la boîte aux lettres avant d'être rangé sur l'iPhone : un
 * passage coupé reprend au suivant, et le même fichier n'est gardé qu'une fois.
 */
import { getSyncConfig, type SyncConfig } from '../bridge/mailbox'
import { nowIso, uid } from '../lib/ids'
import { working } from '../lib/busy'
import { mimeOf } from '../lib/fileText'
import { currentDb, getMeta } from './actions'
import { docType, readDoc } from './docRead'
import type { MailAttachment } from './mail'
import type { JarvisResult } from './jarvis/run'

export type IntakeStep = 'received' | 'download' | 'read' | 'done' | 'error'
export interface IntakeItem {
  id: string
  name: string
  from: 'share' | 'mail' | 'app'
  at: string
  step: IntakeStep
  /** Part du fichier déjà reçue, de 0 à 1. */
  part?: number
  tries: number
  /** Prochain essai automatique. */
  next?: string
  error?: string
  docId?: string
  /** Ce qui a été fait (« itinéraire rangé », « déjà dans tes documents »). */
  said?: string
  mail?: { id: string; index: number; type: string; subject: string; from: string }
}

const KEY = 'intake'
const KEEP_H = 24
const MAX = 40
/** Après un échec : 1 min, 5 min, 30 min, puis toutes les 3 h ; au bout de 6 essais, à toi de relancer. */
const WAIT_MIN = [1, 5, 30, 180, 180]
const TRIES = WAIT_MIN.length + 1

export const getIntake = async (): Promise<IntakeItem[]> => (await getMeta<IntakeItem[]>(KEY)) ?? []

/** Lit et écrit d'un seul tenant : deux arrivées en même temps ne s'effacent pas. */
async function edit(fn: (all: IntakeItem[]) => IntakeItem[]): Promise<void> {
  const db = currentDb()
  await db.transaction('rw', db.meta, async () => { await db.meta.put({ key: KEY, value: fn(((await db.meta.get(KEY))?.value as IntakeItem[] | undefined) ?? []) }) })
}
const patch = (id: string, p: Partial<IntakeItem>) => edit((all) => all.map((x) => (x.id === id ? { ...x, ...p } : x)))

/** Ajoute des arrivées (celles déjà connues ne bougent pas) et oublie les anciennes réussies. */
async function add(items: IntakeItem[], now: Date): Promise<void> {
  if (!items.length) return
  const old = new Date(now.getTime() - KEEP_H * 36e5).toISOString()
  await edit((all) => {
    const fresh = items.filter((x) => !all.some((y) => y.id === x.id))
    const kept = [...all.filter((x) => x.step !== 'done' || x.at > old), ...fresh]
    // Trop d'arrivées : ce sont les réussies qui partent, jamais une en attente
    const extra = kept.length - MAX
    return extra > 0 ? kept.filter((x, i) => x.step !== 'done' || kept.slice(0, i).filter((y) => y.step === 'done').length >= extra) : kept
  })
}

export const dismissIntake = (id: string) => edit((all) => all.filter((x) => x.id !== id))
/** « Réessayer » : tout de suite, avec de nouveaux essais automatiques. */
export async function retryIntake(id: string): Promise<void> {
  await edit((all) => all.map((x) => (x.id === id ? { ...x, step: 'received', tries: 0, next: undefined, error: undefined } : x)))
  await runIntake()
}

const isImage = (f: MailAttachment) => /^image\//i.test(f.type) || /\.(?:png|jpe?g|heic|webp|gif)$/i.test(f.name)
const PAPER = /billet|ticket|r[ée]servation|booking|boarding|embarquement|facture|invoice|re[çc]u|receipt|voucher|\bqr\b|pass\b/i
/** Une pièce jointe à ranger : tout fichier, sauf l'invitation d'un agenda, une clé de signature, ou une image de décor. */
export const worthKeeping = (f: MailAttachment, subject: string): boolean =>
  !/\.(?:ics|vcf|p7s|asc|sig|dat)$/i.test(f.name) && !/calendar|pkcs7|pgp/i.test(f.type)
  && (!isImage(f) || (!/^(?:logo|signature|icone?|banner|image\d{3})\b/i.test(f.name) && PAPER.test(`${f.name} ${subject}`)))

const mailKey = (id: string, index: number) => `mail:${id}:${index}`

/** Les pièces jointes d'un e-mail compris par Jarvis : rangées même s'il n'en a tiré ni événement ni tâche. */
export async function queueMailFiles(contenu: string, now: Date = new Date()): Promise<number> {
  const { mailRef } = await import('./mailFiles')
  const ref = mailRef(contenu)
  if (!ref) return 0
  const subject = /^Objet ?: (.+)$/m.exec(contenu)?.[1]?.trim() ?? 'E-mail'
  const from = /^De ?: (.+)$/m.exec(contenu)?.[1]?.trim() ?? ''
  const files = ref.files.filter((f) => worthKeeping(f, subject))
  await add(files.map((f) => ({ id: mailKey(ref.id, f.index), name: f.name, from: 'mail', at: now.toISOString(), step: 'received', tries: 0, mail: { id: ref.id, index: f.index, type: f.type, subject, from } })), now)
  return files.length
}
/** Une pièce jointe déjà rangée avec l'événement qu'elle accompagne : montrée comme faite. */
export async function noteMailFile(mailId: string, f: MailAttachment, docId: string | undefined): Promise<void> {
  const id = mailKey(mailId, f.index)
  await add([{ id, name: f.name, from: 'mail', at: nowIso(), step: 'received', tries: 0 }], new Date())
  await patch(id, { step: 'done', part: 1, error: undefined, ...(docId ? { docId } : {}) })
}

interface Inbound { id: string; name: string; type: string; size: number; parts: number; at: string; kind: 'doc' | 'image'; consigne: string; text: string }

async function box(cfg: SyncConfig, path: string, method = 'GET'): Promise<Response> {
  const r = await fetch(`${cfg.url}${path}`, { method, cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}` } })
  if (!r.ok) throw Object.assign(new Error(r.status === 401 ? 'Clé refusée par la boîte aux lettres' : `Boîte aux lettres : erreur ${r.status}`), { status: r.status })
  return r
}

async function download(cfg: SyncConfig, f: Inbound, onPart: (done: number) => Promise<void>): Promise<Blob> {
  const chunks: Array<Uint8Array<ArrayBuffer>> = []
  for (let i = 0; i < f.parts; i++) {
    chunks.push(Uint8Array.from(atob(await (await box(cfg, `/inbound/${f.id}/${i}`)).text()), (c) => c.charCodeAt(0)))
    await onPart((i + 1) / f.parts)
  }
  const blob = new Blob(chunks, { type: f.type || mimeOf('', f.name) })
  if (blob.size !== f.size) throw new Error('Fichier reçu incomplet')
  return blob
}

let running: Promise<void> | null = null
let again = false
/** Range ce qui attend. Un seul passage à la fois ; hors ligne, tout attend le suivant. */
export function runIntake(now: () => Date = () => new Date()): Promise<void> {
  if (running) { again = true; return running }
  running = (async () => { do { again = false; await pass(now) } while (again) })().finally(() => { running = null })
  return running
}

async function pass(now: () => Date): Promise<void> {
  // Un ajout dans l'app coupé (app fermée pendant la lecture) : le fichier n'est plus là, il faut le redonner
  const stale = new Date(now().getTime() - 10 * 60_000).toISOString()
  if ((await getIntake()).some((x) => x.from === 'app' && x.step !== 'done' && x.step !== 'error' && x.at < stale)) {
    await edit((all) => all.map((x) => (x.from === 'app' && x.step !== 'done' && x.step !== 'error' && x.at < stale ? { ...x, step: 'error', tries: TRIES, error: 'L’app s’est fermée pendant la lecture : ajoute-le à nouveau' } : x)))
  }
  const cfg = await getSyncConfig()
  if (!cfg || (typeof navigator !== 'undefined' && navigator.onLine === false)) return
  // Une boîte aux lettres pas encore à jour ne connaît pas cette adresse : rien à relever
  const listed = await box(cfg, '/inbound').then((r) => r.json() as Promise<Inbound[]>).catch(() => null)
  const inbound = Array.isArray(listed) ? listed : []
  // L'image d'un billet n'est annoncée que si c'en est un ; les autres repartent sans bruit
  const wanted: Inbound[] = []
  // V0.76 : une image partagée attend d'abord que l'Inbox la relève (jarvis/sharedImage.ts) ; oubliée, elle part au bout d'un jour
  const old = new Date(now().getTime() - 24 * 36e5).toISOString()
  for (const f of inbound) {
    if (f.kind === 'image' && !paperImage(f.text)) { if (f.at < old) await box(cfg, `/inbound/${f.id}/ack`, 'POST').catch(() => null) }
    else wanted.push(f)
  }
  await add(wanted.map((f) => ({ id: f.id, name: f.kind === 'image' ? titleOf(f.text) : f.name, from: 'share', at: f.at, step: 'received', tries: 0 })), now())
  const due = (await getIntake()).filter((x) => x.from !== 'app' && (x.from !== 'share' || Array.isArray(listed)) && x.step !== 'done' && x.tries < TRIES && (!x.next || x.next <= now().toISOString()))
  // Rangé, mais l'accusé n'était pas parti : on ne le range pas une deuxième fois
  for (const x of (await getIntake()).filter((y) => y.from === 'share' && y.step === 'done' && wanted.some((f) => f.id === y.id))) await box(cfg, `/inbound/${x.id}/ack`, 'POST').catch(() => null)
  if (!due.length) return
  await working('Je range tes documents…', async () => {
    for (const x of due) {
      try {
        if (x.from === 'mail') await fromMail(x, now)
        else {
          const f = wanted.find((y) => y.id === x.id)
          if (!f) throw new Error('Ce fichier n’est plus dans la boîte aux lettres : partage-le à nouveau')
          await fromShare(cfg, x, f, now)
        }
      } catch (e) {
        const tries = x.tries + 1
        const wait = WAIT_MIN[tries - 1]
        await patch(x.id, { step: 'error', tries, error: e instanceof Error ? e.message : 'Échec inconnu', next: wait ? new Date(now().getTime() + wait * 60_000).toISOString() : undefined })
      }
    }
  })
  // V0.72 : le nouveau document devient cherchable tout de suite
  void import('./docIndex').then((m) => m.refreshDocs()).catch(() => {})
}

const PAPERS = new Set(['ticket', 'booking', 'invoice'])
/** L'image partagée est-elle un billet, une réservation ou une facture datés ? D'après ce qui y a été lu. */
export function paperImage(text: string): boolean {
  if (!text.trim()) return false
  const f = readDoc(text, '', new Date())
  return PAPERS.has(f.type) && f.dates.length > 0
}
const titleOf = (text: string) => /^#\s+(.+)$/m.exec(text)?.[1].trim().slice(0, 100) || docType(readDoc(text, '', new Date()).type).label

async function fromShare(cfg: SyncConfig, x: IntakeItem, f: Inbound, now: () => Date): Promise<void> {
  await patch(x.id, { step: 'download', part: 0, error: undefined })
  const blob = await download(cfg, f, (part) => patch(x.id, { part }))
  await patch(x.id, { step: 'read', part: 1 })
  if (f.kind === 'image') {
    const { importDocPdf } = await import('./docPdf')
    const r = await importDocPdf(blob, `${titleOf(f.text)}.${f.name.split('.').pop()}`, f.text, { once: true, title: titleOf(f.text) })
    await patch(x.id, { step: 'done', docId: r.docId, said: r.message })
    await box(cfg, `/inbound/${f.id}/ack`, 'POST').catch(() => null)
    return
  }
  const { addPdf } = await import('./jarvis/docCommands')
  const r = await addPdf(blob, f.name, now(), undefined, undefined, { once: true, hint: f.text })
  if (!r.ok) throw new Error(r.message)
  const docId = r.screen?.kind === 'doc' ? r.screen.id : undefined
  await patch(x.id, { step: 'done', ...(docId ? { docId } : {}), said: r.message.split('\n')[0] })
  await box(cfg, `/inbound/${f.id}/ack`, 'POST').catch(() => null)
  // Le document est à l'abri : ce qui suit peut échouer sans le perdre
  await follow(r, docId, f.consigne, now).catch(() => undefined)
}

/** Après le rangement : ta consigne, ou ce qu'un billet demande (son horaire dans l'agenda). */
async function follow(r: JarvisResult, docId: string | undefined, consigne: string, now: () => Date): Promise<void> {
  const { announce, runJarvis } = await import('./jarvis/run')
  // Un itinéraire a déjà sa question pour le Calendrier
  if (!docId) announce([r])
  const card = docId ? (await import('./docs')).getCards().then((c) => c[docId]) : undefined
  const { type, dates, locked } = (await card) ?? { type: 'trip' as const, dates: [], locked: false }
  if (!consigne && !(PAPERS.has(type) && type !== 'invoice' && dates.length)) return
  if (locked) { announce([{ ok: true, message: `${r.message}. Je n’ai pas suivi ta consigne : l’IA ne lit pas ce genre de papier sans ton accord, donné sur sa fiche.`, ...(r.screen ? { screen: r.screen } : {}) }]); return }
  const noteId = r.attached?.noteId
  const { noteContent } = await import('./jarvis/noteText')
  const note = noteId ? await currentDb().notes.get(noteId) : undefined
  if (!note) return
  const text = await noteContent(note, 40_000)
  announce([await runJarvis(consigne || 'Lis ce billet : crée son événement, avec son début et sa fin, et rien d’autre', { source: 'share', now: now(), attached: { kind: 'pdf', label: r.attached!.label, noteId: note.id, text } })])
}

async function fromMail(x: IntakeItem, now: () => Date): Promise<void> {
  const m = x.mail!
  await patch(x.id, { step: 'download', part: 0, error: undefined })
  const { fileMailAttachment } = await import('./mail')
  const r = await fileMailAttachment({ id: m.id, subject: m.subject, from: m.from, at: x.at }, { index: m.index, name: x.name, type: m.type, size: 0 })
  await patch(x.id, { step: 'done', part: 1, docId: r.attachmentId })
  // Le gros message avait d'autres pièces, trop loin pour être vues à la relève
  const more = (r.files ?? []).filter((f) => worthKeeping(f, m.subject))
  if (more.length) { await add(more.map((f) => ({ ...x, id: mailKey(m.id, f.index), name: f.name, step: 'received' as const, tries: 0, mail: { ...m, index: f.index, type: f.type } })), now()); if ((await getIntake()).some((y) => y.mail?.id === m.id && y.step === 'received')) again = true }
  // Un itinéraire reçu par e-mail devient un voyage, comme par les autres chemins
  const { adoptTripNote, tripInNote } = await import('./jarvis/tripCalendar')
  if (await tripInNote(r.noteId).catch(() => null)) (await import('./jarvis/run')).announce([await adoptTripNote(r.noteId, now())])
}

/** Un fichier ajouté dans l'app : même suivi. L'erreur reste affichée, et remonte à qui l'a demandé. */
export async function trackLocal<T extends { ok: boolean; message: string; screen?: unknown }>(name: string, fn: () => Promise<T>): Promise<T> {
  const id = uid()
  await add([{ id, name, from: 'app', at: nowIso(), step: 'read', part: 1, tries: 0 }], new Date())
  try {
    const r = await fn()
    if (!r.ok) throw new Error(r.message)
    await dismissIntake(id)
    void import('./docIndex').then((m) => m.refreshDocs()).catch(() => {})
    return r
  } catch (e) {
    await patch(id, { step: 'error', tries: TRIES, error: e instanceof Error ? e.message : 'Fichier illisible' })
    throw e
  }
}
