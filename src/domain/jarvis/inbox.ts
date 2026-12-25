/**
 * Inbox de Jarvis (découpé de run.ts) : rangement automatique des captures, partages, photos, liens seuls,
 * mémos vocaux, e-mails et carnets de voyage, et propositions à cocher.
 */
import { describeChanges } from './proposal'
import { nowIso } from '../../lib/ids'
import { working } from '../../lib/busy'
import { currentDb, getMeta, setMeta } from '../actions'
import { UndoLog } from '../actions/undo'
import { findLink, pageAsContent, readLink } from './link'
import { parseCommand, stripWake, isJarvisText, type Command } from './parse'
import { askAi, looksMulti, summarize, transcribeAudio, AiError, type AiPlan } from './ai'
import { fallbackNote, fillContent, localCapture, MAIL_CONSIGNE, onlyPhotoName, splitCapture, type Capture } from './capture'
import { noteTitle, quickNote, quickNoteBody } from '../notes/organize'
import { foldMailNotes } from './mailNotes'
import { attachMailFiles, stripMailRef } from '../mailFiles'
import {
  aiEndpoint, buildCtx, bumpAiCount, execute, executePlan, getAutonomy, held, heldText, inboxPlan, journalOutside, logJarvis,
  noteAiError, rememberLast, runJarvis, short, sureFor, validated, type JarvisResult, type JarvisSource,
} from './run'
/** Applique la proposition IA gardée sur une capture de l'Inbox. */
export async function applyInboxPlan(itemId: string, pick?: number[]): Promise<JarvisResult> {
  const db = currentDb()
  const item = await db.inbox.get(itemId)
  if (!item?.aiPlan) return { ok: false, message: 'Plus de proposition' }
  const all = item.aiPlan.commands as Command[]
  const since = nowIso()
  const r = await executePlan({ commands: validated(pick ? withDeps(all, pick) : all) })
  if (!r.ok) return r
  await linkMailFiles(item.text ?? '', since, r, pick ? withDeps(all, pick) : all)
  await db.inbox.update(itemId, { status: 'triaged', updatedAt: nowIso() })
  const u = r.undo
  r.undo = async () => { await u?.(); await db.inbox.update(itemId, { status: 'new', updatedAt: nowIso() }) }
  await logJarvis(item.text ?? '', 'inbox', r)
  return r
}

/** V0.60 : le projet de destination d'une proposition (existant, ou créé par elle). */
export function planProject(cmds: Command[]): { id?: string; newName?: string } | null {
  const made = cmds.find((c): c is Extract<Command, { kind: 'project' }> => c.kind === 'project')
  const into = cmds.find((c) => (c.kind === 'note' || c.kind === 'task' || c.kind === 'list') && (c.projectId || c.newProject)) as { projectId?: string; newProject?: boolean } | undefined
  if (!into) return null
  return into.projectId ? { id: into.projectId } : made ? { newName: made.name } : null
}

/**
 * V0.60 : changer le projet d'une proposition avant de la valider (Jarvis hésitait, ou s'est trompé) :
 * un projet existant, ou un nouveau à créer. Les éléments rangés dans l'ancien projet suivent.
 */
export function retargetCommands(cmds: Command[], to: { id: string } | { newName: string }): Command[] {
  const from = planProject(cmds)
  const withoutMade = cmds.filter((c) => c.kind !== 'project' || !from?.newName || c.name !== from.newName)
  const moved = withoutMade.map((c) => {
    if (c.kind !== 'note' && c.kind !== 'task' && c.kind !== 'list') return c
    const inOld = from?.id ? c.projectId === from.id : c.newProject && !c.projectId
    if (from && !inOld) return c
    const { newProject: _n, projectId: _p, ...rest } = c
    return 'id' in to ? { ...rest, projectId: to.id } as Command : { ...rest, newProject: true } as Command
  })
  return 'id' in to ? moved : [{ kind: 'project', name: to.newName }, ...moved]
}

/** V0.60 : les projets possibles pour un élément de l'Inbox (3 au plus), d'après ce que chaque projet contient. */
export async function inboxProjectChoices(text: string): Promise<Array<{ id: string; name: string; emoji?: string }>> {
  const db = currentDb()
  const { projectChoices } = await import('../projectGuess')
  const [projects, tasks, notes, lists, listItems] = await Promise.all([
    db.projects.filter((p) => !p.deletedAt && p.status !== 'done').toArray(), db.tasks.filter((t) => !t.deletedAt && !!t.projectId).toArray(),
    db.notes.filter((n) => !n.deletedAt && !!n.projectId).toArray(), db.lists.filter((l) => !l.deletedAt && !!l.projectId).toArray(), db.listItems.toArray(),
  ])
  return projectChoices(text, { projects, tasks, notes, lists, listItems }).choices.map((g) => ({ id: g.project.id, name: g.project.name, emoji: g.project.emoji }))
}

export async function retargetInboxPlan(itemId: string, to: { id: string } | { newName: string }): Promise<void> {
  const db = currentDb()
  const item = await db.inbox.get(itemId)
  if (!item?.aiPlan) return
  const commands = retargetCommands(item.aiPlan.commands as Command[], to)
  const ctx = await buildCtx()
  const said = { commands, lines: commands.map((x) => summarize([x], ctx)), summary: summarize(commands, ctx) }
  await db.inbox.update(itemId, { aiPlan: { ...item.aiPlan, ...said, changes: describeChanges(said, ctx) }, updatedAt: nowIso() })
}

/** V0.28 : actions cochées + ce dont elles dépendent (liste ou projet « à créer » décochés par erreur). */
export function withDeps(all: Command[], pick: number[]): Command[] {
  const keep = new Set(pick)
  const needList = all.some((c, i) => keep.has(i) && c.kind === 'listAdd' && c.newList && !c.listId)
  const needProject = all.some((c, i) => keep.has(i) && (c.kind === 'note' || c.kind === 'task' || c.kind === 'list') && c.newProject && !c.projectId)
  all.forEach((c, i) => {
    if (needList && c.kind === 'list') keep.add(i)
    if (needProject && c.kind === 'project') keep.add(i)
  })
  return all.filter((_, i) => keep.has(i))
}

/** V0.45 : « Jarvis, » (ou « Jarvis. », « Dis Jarvis ») sans un mot derrière, sans lien ni pièce jointe : rien à faire. */
export function isEmptyJarvis(item: { text?: string; url?: string; attachmentId?: string }): boolean {
  if (!isJarvisText(item.text) || item.url || item.attachmentId) return false
  return !/[\p{L}\p{N}]/u.test(stripWake(item.text!))
}

/** V0.47 : le contenu d'un partage n'est qu'un lien (quelques mots autour au plus), pas encore lu : ce lien. */
export function loneLink(contenu: string): string | undefined {
  const t = contenu.trim()
  if (!t || t.startsWith('[')) return undefined
  const link = findLink(t)
  if (!link || (t.match(/https?:\/\//gi)?.length ?? 0) > 1) return undefined
  return t.replace(link, ' ').split(/\s+/).filter(Boolean).length <= 12 ? link : undefined
}

/** Réglage « Ranger automatiquement les captures claires » (activé par défaut). */
export async function autoFileEnabled(): Promise<boolean> {
  return ((await currentDb().meta.get('autoFile'))?.value as boolean | undefined) !== false
}

/**
 * Rangement automatique de l'Inbox (une fois par capture) :
 * - « Jarvis … » (Siri, Rappels, capture) : toujours exécuté ;
 * - une capture claire (« mettre mes lentilles demain 8h30 », « courses : lait », « +1 sport ») :
 *   exécutée si le réglage est activé, avec Annuler qui la remet dans l'Inbox ;
 * - le reste attend dans l'Inbox, avec une suggestion.
 */
let queue: Promise<unknown> = Promise.resolve()
/** Un seul passage à la fois (ouverture, synchro et capture peuvent se croiser). */
export function runPendingJarvisInbox(onlyId?: string): Promise<JarvisResult[]> {
  const run = queue.then(() => working('Jarvis range tes entrées…', () => runPendingOnce(onlyId)))
  queue = run.catch(() => {})
  return run
}

async function runPendingOnce(onlyId?: string): Promise<JarvisResult[]> {
  const db = currentDb()
  const auto = await autoFileEnabled()
  // Mémos vocaux : transcrits d'abord (si l'IA est là), puis traités comme du texte
  await transcribePendingAudio(onlyId)
  // V0.26 : photos et captures d'écran de l'Inbox lues (dates, heures, lieux, références), puis rangées comme un partage
  if (auto) await readPendingPhotos(onlyId)
  const { looksLikeTrip: isTrip } = await import('../trip')
  // Un carnet de voyage déjà dans l'Inbox (arrivé avant la V0.12) est rangé lui aussi
  const pending = await db.inbox.filter((i) => i.status === 'new' && Boolean(i.text) && (!i.autoTried || isTrip(i.text) || isEmptyJarvis(i)) && (!onlyId || i.id === onlyId)).toArray()
  const out: JarvisResult[] = []
  // Un carnet de voyage rangé en tâche avant la V0.12 (texte géant dans le titre) : on le range en voyage
  if (!onlyId) {
    const skip = new Set((await getMeta<string[]>('tripRescueSkip')) ?? [])
    const giant = await db.tasks.filter((t) => !t.deletedAt && t.status !== 'done' && (t.title?.length ?? 0) > 400 && !skip.has(t.id)).toArray()
    for (const t of giant) {
      if (!isTrip(t.title)) continue
      const r = await runTripImport(t.id, [t.title, t.details].filter(Boolean).join('\n'), 'task')
      if (r) out.push(r)
    }
  }
  for (const item of pending.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    UndoLog.recorder = null
    const jarvis = isJarvisText(item.text)
    // V0.45 : raccourci de dictée lancé par erreur : « Jarvis, » sans rien derrière (audio vide) : supprimé d'office
    if (isEmptyJarvis(item)) {
      await db.inbox.update(item.id, { status: 'dismissed', autoTried: true, updatedAt: nowIso() })
      out.push({ ok: true, message: 'Dictée vide « Jarvis, » supprimée', undo: async () => { await db.inbox.update(item.id, { status: 'new', updatedAt: nowIso() }) } })
      continue
    }
    // V0.48.1 : seul le nom d'une photo est arrivé (« IMG_4827 ») : l'IA n'a rien à lire et inventait un rangement.
    // L'élément reste dans l'Inbox avec l'explication.
    if (onlyPhotoName(item)) {
      await db.inbox.update(item.id, { autoTried: true, updatedAt: nowIso() })
      continue
    }
    // Feuille de partage : « Jarvis <consigne> --- <contenu> »
    const shared = jarvis ? splitCapture(item.text) : item.kind === 'photo' && item.transcribeTried ? photoCapture(item.text!) : null
    // Carnet de voyage (PDF d'itinéraire), par la feuille de partage ou par Rappels : rangé jour par jour
    const tripText = shared ? shared.contenu : item.text
    if (isTrip(tripText)) {
      const r = await runTripImport(item.id, tripText!)
      if (r) out.push(r)
      continue
    }
    // V0.31 : « Note rapide » (raccourci, Siri) : une vraie note tout de suite, sans IA ni proposition
    const noteBody = shared ? quickNoteBody(shared.consigne, shared.contenu) : jarvis ? quickNoteBody(stripWake(item.text!)) : null
    if (noteBody) {
      const n = await quickNote(noteBody)
      if (item.attachmentId) await currentDb().notes.update(n.id, { attachmentIds: [item.attachmentId] })
      await db.inbox.update(item.id, { status: 'triaged', autoTried: true, updatedAt: nowIso() })
      // V0.45 : une note dictée arrive avec un vrai titre (Haiku, ou la première phrase hors ligne)
      const { autoTitleNote } = await import('../notes/autoTitle')
      const named = await autoTitleNote(n.id).catch(() => null)
      out.push({ ok: true, message: `Note créée : ${named?.title ?? noteTitle(n)}`, screen: { kind: 'note', id: n.id } })
      continue
    }
    if (shared) {
      // V0.28 : une photo, ou un partage sans consigne, devient une proposition à cocher (note, liste, tâche…)
      const propose = item.kind === 'photo' || !shared.consigne.trim()
      // V0.47 : un lien seul arrivé par la feuille de partage sans être lu (ancienne boîte aux lettres, page fermée) : lu ici
      const link = item.kind !== 'photo' ? loneLink(shared.contenu) : undefined
      let capture = shared
      if (link) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) continue
        const ep = await aiEndpoint()
        const page = ep ? await readLink(ep, link) : null
        if (page) capture = { ...shared, contenu: pageAsContent(page) }
      }
      // Lien déjà lu par la boîte aux lettres : « [Reel Instagram : https://…] » en tête
      const url = link ?? shared.contenu.match(/^\[(?:Reel Instagram|Publication Instagram|Page web) : (https?:\/\/\S+)\]/)?.[1]
      const r = await runCapture(item.id, capture, { propose, ...(url ? { url } : {}), ...(item.kind === 'photo' && item.attachmentId ? { attachmentId: item.attachmentId } : {}) })
      if (r) out.push(r)
      continue
    }
    // V0.28 : un lien seul (Instagram, Google Maps, page web) arrivé par Rappels : lu, résumé, rangé sur proposition
    const lone = item.url && !jarvis ? item.url : undefined
    if (lone && auto && (item.text ?? '').replace(lone, '').trim().split(/\s+/).filter(Boolean).length <= 8) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) continue
      const ep = await aiEndpoint()
      if (!ep) { await db.inbox.update(item.id, { autoTried: true }); continue }
      const page = await readLink(ep, lone)
      const said = (item.text ?? '').replace(lone, '').trim()
      const contenu = page && page.text.trim().length >= 60 ? pageAsContent(page) : `${page ? pageAsContent(page) : `[Lien : ${lone}]`}\n(contenu non lu : la page n’a pas pu être lue ; déduis ce que tu peux de l’adresse, sans inventer)`
      const r = await runCapture(item.id, { consigne: said || 'range ce lien', contenu }, { propose: true, url: lone })
      if (r) out.push(r)
      continue
    }
    const clean = stripWake(item.text!)
    const fileable = item.kind === 'text' || item.kind === 'audio'
    if (!jarvis && (!auto || !fileable || item.url)) { await db.inbox.update(item.id, { autoTried: true }); continue }
    // « Jarvis, j'ai quoi demain ? » dicté à Siri : la réponse s'affiche à l'ouverture de l'app
    if (jarvis && clean) {
      const { isQuestionFor } = await import('./answer')
      if (await isQuestionFor(clean)) {
        await db.inbox.update(item.id, { status: 'triaged', autoTried: true, text: clean, updatedAt: nowIso() })
        const q: JarvisResult = { ok: true, message: `Question : ${clean}`, question: clean }
        await logJarvis(clean, 'siri', q)
        out.push(q)
        continue
      }
    }
    const ctx = await buildCtx()
    const cmd = clean ? parseCommand(clean, ctx, new Date()) : null
    // V0.21 : une consigne « Jarvis … » (raccourci, Siri, Rappels) passe par le même Jarvis que dans l'app :
    // mêmes règles, même IA, et elle apparaît dans la conversation
    if (jarvis && clean) {
      // Hors ligne et rien de clair : on réessaiera au prochain passage
      if (!cmd && typeof navigator !== 'undefined' && navigator.onLine === false) continue
      const src: JarvisSource = item.source === 'app' ? 'capture' : 'shortcut'
      const jr = await runJarvis(clean, { source: src, keepIfMissed: false, inboxId: item.id })
      if (jr.ok) {
        await db.inbox.update(item.id, { status: 'triaged', autoTried: true, updatedAt: nowIso() })
        const u = jr.undo
        if (u) jr.undo = async () => { await u(); await db.inbox.update(item.id, { status: 'new', text: clean, updatedAt: nowIso() }) }
      } else {
        await db.inbox.update(item.id, { autoTried: true, text: clean, updatedAt: nowIso() })
        if (!jr.apply) jr.message = `${jr.message} · « ${short(clean, 40)} » reste dans l’Inbox`
        jr.screen = jr.screen ?? { kind: 'inbox' }
      }
      out.push(jr)
      continue
    }
    let r: JarvisResult | null = null
    UndoLog.recorder = []
    if (clean && (!cmd || looksMulti(clean))) {
      const ep = await aiEndpoint()
      if (ep) {
        let plan: AiPlan | null = null
        try { plan = await askAi(ep, clean, ctx, new Date(), fetch, undefined, undefined, 'commande'); await bumpAiCount() } catch (e) {
          await noteAiError(e)
          // Réseau coupé : on réessaiera au prochain passage, sans rien annoncer
          if (!cmd && !(e instanceof AiError && e.status)) continue
        }
        if (plan?.commands.length && !held(plan) && plan.confidence >= sureFor(await getAutonomy()) && (plan.commands.length > 1 || !cmd)) r = await executePlan(plan)
        else if (plan?.commands.length && (!cmd || held(plan))) {
          await db.inbox.update(item.id, { autoTried: true, text: clean, aiPlan: inboxPlan(plan, ctx), updatedAt: nowIso() })
          const p: JarvisResult = { ok: false, ai: true, message: `${held(plan) ? '⚠️ ' : ''}À valider dans l’Inbox : ${plan.summary}${heldText(plan)}`, screen: { kind: 'inbox' }, proposal: item.id, apply: () => applyInboxPlan(item.id) }
          await logJarvis(clean, 'inbox', p)
          out.push(p)
          continue
        }
      }
    }
    if (!r && cmd) r = await execute(cmd)
    if (!r) {
      await db.inbox.update(item.id, { autoTried: true, text: jarvis ? clean || item.text : item.text, updatedAt: nowIso() })
      if (jarvis) {
        const m: JarvisResult = { ok: false, message: `Pas compris : « ${clean} » reste dans l’Inbox`, screen: { kind: 'inbox' } }
        await logJarvis(clean, 'siri', m)
        out.push(m)
      }
      continue
    }
    await db.inbox.update(item.id, { status: 'triaged', autoTried: true, updatedAt: nowIso() })
    const undoCmd = r.undo
    r.undo = async () => { await undoCmd?.(); await db.inbox.update(item.id, { status: 'new', text: clean, updatedAt: nowIso() }) }
    if (!jarvis) r.message = r.ai ? r.message.replace('Jarvis IA · ', 'Rangé par l’IA · ') : `Rangé · ${r.message}`
    else await rememberLast(clean, r)
    const snaps = UndoLog.recorder ?? undefined
    UndoLog.recorder = null
    await journalOutside(clean, 'auto', r, snaps)
    await logJarvis(clean, item.source === 'app' ? 'capture' : 'siri', r)
    out.push(r)
  }
  UndoLog.recorder = null
  return out
}

/** Carnet de voyage : un projet, une note par jour et par partie, des tâches datées ; mis à jour à chaque version. */
async function runTripImport(itemId: string, text: string, from: 'inbox' | 'task' = 'inbox'): Promise<JarvisResult | null> {
  const db = currentDb()
  const { parseTrip } = await import('../trip')
  const { importTrip } = await import('../tripImport')
  const trip = parseTrip(text)
  if (!trip) return null
  const r = await importTrip(trip)
  let undo: (() => Promise<void>) | undefined
  if (from === 'task') {
    // Le carnet était devenu une tâche géante (avant la V0.12) : on la retire, Annuler la remet
    const { deleteTask } = await import('../actions')
    const undoDelete = await deleteTask(itemId)
    undo = async () => {
      await r.undo?.(); await undoDelete()
      // Annulé : on ne la reprend plus d'office
      const skip = (await getMeta<string[]>('tripRescueSkip')) ?? []
      await setMeta('tripRescueSkip', [...skip, itemId])
    }
  } else {
    await db.inbox.update(itemId, { status: 'triaged', autoTried: true, updatedAt: nowIso() })
    undo = r.undo ? async () => { await r.undo!(); await db.inbox.update(itemId, { status: 'new', updatedAt: nowIso() }) } : undefined
  }
  // V0.71 : seul le texte est arrivé (raccourci sans le champ « fichier ») : le document manque, il faut le dire
  const res: JarvisResult = { ok: r.ok, message: r.ok && from === 'inbox' ? `${r.message}. Seul le texte est arrivé : ajoute le PDF dans Documents, ou le champ « fichier » à ton raccourci (Réglages › Raccourcis et guides)` : r.message, undo, screen: r.projectId ? { kind: 'project', id: r.projectId } : { kind: 'inbox' } }
  await journalOutside(`Carnet de voyage : ${trip.title}`, 'trip', res)
  await logJarvis(trip.title, 'trip', res)
  return res
}


/**
 * Capture partagée (photos lues, e-mail, lien…) avec sa consigne.
 * Consigne claire (« note ça pour la Thaïlande ») : faite sur place. Sinon l'IA lit le contenu
 * (tâches à extraire, rangement). Sans IA : le contenu devient une note, rien n'est perdu.
 * null : hors ligne, on réessaiera.
 */
/** Ce que la capture apporte aux éléments de liste proposés : la photo elle-même, ou le lien d'origine. */
function withSource(cmds: Command[], src: { attachmentId?: string; url?: string }): Command[] {
  if (!src.attachmentId && !src.url) return cmds
  return cmds.map((c) => {
    if (c.kind !== 'listAdd') return c
    const rich = c.items.map((_, i) => {
      const r = c.rich?.[i] ?? {}
      // Une seule source pour tous les éléments : la photo va à chacun, le lien seulement s'il n'y en a qu'un
      return { ...r, ...(src.attachmentId && !r.attachmentId ? { attachmentId: src.attachmentId } : {}), ...(src.url && !r.url && c.items.length === 1 ? { url: src.url } : {}) }
    })
    return { ...c, rich }
  })
}

/** V0.46 : l'action crée une note ou écrit dans une note existante. */
export const writesNote = (c: Command): boolean => c.kind === 'note' || (c.kind === 'noteEdit' && Boolean(c.append)) || (c.kind === 'batch' && c.commands.some(writesNote))

/** V0.31.2 : billet ou confirmation d'un e-mail joints à l'événement et aux tâches que Jarvis vient d'en tirer. */
async function linkMailFiles(text: string, since: string, r: JarvisResult, commands: Command[]): Promise<void> {
  const edited = commands.flatMap((c) => (c.kind === 'eventEdit' ? [c.eventId] : []))
  const f = await attachMailFiles(text, since, edited).catch(() => ({ count: 0, project: undefined, undo: undefined }))
  if (f.count) r.message += ` · 📎 ${f.count} fichier${f.count > 1 ? 's' : ''} joint${f.count > 1 ? 's' : ''}${f.project ? `, projet ${f.project}` : ''}`
  // V0.65 : l'e-mail change l'heure d'un trajet du voyage : la suite de la journée est à revoir
  if (f.count || edited.length) {
    const [{ findShifts }, { listDocs }] = await Promise.all([import('../tickets'), import('../docs')])
    const docs = await listDocs()
    // Seulement ce que cet e-mail change, pas un décalage déjà proposé
    const s = (await findShifts(docs).catch(() => [])).find((x) => (x.doc ? docs.some((d) => d.id === x.doc!.id && d.addedAt >= since) : edited.length > 0))
    if (s) r.message += ` · ${new Date(`${s.day}T12:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })} : ta journée est à décaler, vois l’accueil`
  }
  if (f.undo) { const before = r.undo; r.undo = async () => { await before?.(); await f.undo?.() } }
}

async function runCapture(itemId: string, capture: Capture, opts: { propose?: boolean; attachmentId?: string; url?: string } = {}): Promise<JarvisResult | null> {
  const r = await readCapture(itemId, capture, opts)
  // V0.71 : les pièces jointes d'un e-mail vont dans Documents, que Jarvis en ait tiré quelque chose ou non
  if (r) await import('../intake').then(async (i) => { if (await i.queueMailFiles(capture.contenu)) void i.runIntake().catch(() => {}) }).catch(() => {})
  return r
}

async function readCapture(itemId: string, capture: Capture, opts: { propose?: boolean; attachmentId?: string; url?: string }): Promise<JarvisResult | null> {
  // La ligne technique des pièces jointes ne va jamais à l'IA ni dans les notes
  const c: Capture = { ...capture, contenu: stripMailRef(capture.contenu) }
  const since = nowIso()
  const db = currentDb()
  const ctx = await buildCtx()
  const label = c.consigne === MAIL_CONSIGNE ? 'E-mail' : c.consigne ? `Partage « ${c.consigne} »` : 'Partage'
  let r: JarvisResult | null = null
  let done: Command[] = []
  // V0.28 : une proposition (photo, lien seul) passe toujours par l'IA, qui lit et résume le contenu
  const local = opts.propose ? null : localCapture(c, ctx)
  if (local) r = await execute(local)
  else {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null
    const ep = await aiEndpoint()
    if (ep) {
      let plan: AiPlan | null = null
      try { plan = await askAi(ep, c.consigne, ctx, new Date(), fetch, c.contenu, undefined, c.consigne === MAIL_CONSIGNE ? 'mail-jarvis' : 'partage'); await bumpAiCount() } catch (e) {
        await noteAiError(e)
        if (!(e instanceof AiError && e.status)) return null
      }
      if (plan && c.consigne === MAIL_CONSIGNE) {
        const f = foldMailNotes(plan.commands, ctx)
        if (f.commands !== plan.commands) plan = { ...plan, commands: f.commands, lines: undefined, summary: f.commands.length ? summarize(f.commands, ctx) : plan.summary, ...(f.said.length ? { say: [plan.say, ...f.said.filter((x) => !plan!.say?.includes(x))].filter(Boolean).join(' · ') } : {}) }
      }
      if (plan?.commands.length) {
        const commands = withSource(fillContent(plan.commands, c.contenu), opts)
        plan = { ...plan, commands, lines: commands.map((x) => summarize([x], ctx)) }
        // V0.28 : plusieurs actions tirées d'une photo ou d'un lien : à cocher ; une seule, sûre : faite directement
        // V0.46 : une note tirée d'un e-mail attend toujours ton accord (un résumé de chaque e-mail ne sert à rien)
        const mailNote = c.consigne === MAIL_CONSIGNE && commands.some(writesNote)
        if (!mailNote && !(opts.propose && commands.length > 1) && !held(plan) && plan.confidence >= sureFor(await getAutonomy())) { r = await executePlan({ commands }); done = commands }
        else {
          await db.inbox.update(itemId, { autoTried: true, aiPlan: inboxPlan(plan, ctx), updatedAt: nowIso() })
          const p: JarvisResult = { ok: false, ai: true, message: `${held(plan) ? '⚠️ ' : ''}${label} · à valider dans l’Inbox : ${plan.summary}${heldText(plan)}`, screen: { kind: 'inbox' }, proposal: itemId, apply: () => applyInboxPlan(itemId) }
          await logJarvis(c.consigne, 'share', p)
          return p
        }
      } else if (plan && c.consigne === MAIL_CONSIGNE && !plan.warning) {
        // Simple information (expédition en cours, pub) : rien à faire, l'e-mail sort de l'Inbox
        await db.inbox.update(itemId, { status: 'triaged', autoTried: true, updatedAt: nowIso() })
        const info: JarvisResult = { ok: true, ai: true, message: `E-mail · ${plan.say ?? 'rien à faire'}` }
        await logJarvis(c.consigne, 'share', info)
        return info
      }
    }
    // Un e-mail que l'IA n'a pas pu lire reste dans l'Inbox (pas une note par e-mail)
    if (!r?.ok && (c.consigne === MAIL_CONSIGNE || opts.propose)) {
      await db.inbox.update(itemId, { autoTried: true, updatedAt: nowIso() })
      return { ok: false, message: `${c.consigne === MAIL_CONSIGNE ? 'E-mail' : label} gardé dans l’Inbox (IA indisponible)`, screen: { kind: 'inbox' } }
    }
    if (!r?.ok) r = await execute(fallbackNote(c, ctx))
  }
  if (!r.ok) {
    await db.inbox.update(itemId, { autoTried: true, updatedAt: nowIso() })
    return { ...r, message: `${label} : ${r.message} (gardé dans l’Inbox)`, screen: { kind: 'inbox' } }
  }
  await db.inbox.update(itemId, { status: 'triaged', autoTried: true, updatedAt: nowIso() })
  const undoCmd = r.undo
  r.undo = async () => { await undoCmd?.(); await db.inbox.update(itemId, { status: 'new', updatedAt: nowIso() }) }
  r.message = `${label} · ${r.message.replace('Jarvis IA · ', '')}`
  if (capture.contenu !== c.contenu) await linkMailFiles(capture.contenu, since, r, done)
  await rememberLast(c.consigne || 'partage', r)
  await journalOutside(c.consigne || `Partage : ${c.contenu.slice(0, 80)}`, 'share', r)
  await logJarvis(c.consigne, 'share', r)
  return r
}

/** Transcrit les mémos vocaux de l'Inbox qui n'ont pas encore de texte. */
export async function transcribePendingAudio(onlyId?: string): Promise<number> {
  const db = currentDb()
  const items = await db.inbox.filter((i) => i.status === 'new' && i.kind === 'audio' && !i.text && !!i.attachmentId && !i.transcribeTried && (!onlyId || i.id === onlyId)).toArray()
  if (!items.length) return 0
  const ep = await aiEndpoint()
  if (!ep) return 0
  let n = 0
  for (const item of items) {
    const att = await db.attachments.get(item.attachmentId!)
    if (!att) { await db.inbox.update(item.id, { transcribeTried: true }); continue }
    try {
      const text = await transcribeAudio(ep, att.blob)
      await db.inbox.update(item.id, { text: text || undefined, transcribeTried: true, updatedAt: nowIso() })
      if (text) n++
    } catch (e) {
      await noteAiError(e)
      if (e instanceof AiError && e.status && e.status !== 429 && e.status !== 503) await db.inbox.update(item.id, { transcribeTried: true })
      break
    }
  }
  return n
}

const PHOTO_SEP = '\n— lu sur l’image —\n'
/** Texte d'une photo lue : « légende — lu sur l'image — texte lu » ; la légende sert de consigne. */
function photoCapture(text: string): Capture {
  const i = text.indexOf(PHOTO_SEP)
  return i < 0 ? { consigne: '', contenu: text } : { consigne: text.slice(0, i).trim(), contenu: text.slice(i + PHOTO_SEP.length).trim() }
}

/** Lit les photos de l'Inbox (une seule fois chacune) : le texte lu s'ajoute sous la légende. */
export async function readPendingPhotos(onlyId?: string): Promise<number> {
  const db = currentDb()
  // Seulement les photos récentes : celles d'avant la V0.26 restent comme elles sont
  const since = new Date(Date.now() - 7 * 86400000).toISOString()
  const items = await db.inbox.filter((i) => i.status === 'new' && i.kind === 'photo' && !!i.attachmentId && !i.transcribeTried && i.createdAt >= since && (!onlyId || i.id === onlyId)).toArray()
  if (!items.length) return 0
  const ep = await aiEndpoint()
  if (!ep) return 0
  const { readImage } = await import('./ai')
  let n = 0
  for (const item of items.slice(0, 5)) {
    const att = await db.attachments.get(item.attachmentId!)
    if (!att) { await db.inbox.update(item.id, { transcribeTried: true }); continue }
    try {
      const read = await readImage(ep, att.blob)
      await bumpAiCount()
      const text = read ? `${item.text?.trim() ?? ''}${PHOTO_SEP}${read}` : item.text
      await db.inbox.update(item.id, { text, transcribeTried: true, autoTried: false, updatedAt: nowIso() })
      if (read) n++
    } catch (e) {
      await noteAiError(e)
      if (e instanceof AiError && e.status && e.status !== 429 && e.status !== 503) await db.inbox.update(item.id, { transcribeTried: true })
      break
    }
  }
  return n
}
