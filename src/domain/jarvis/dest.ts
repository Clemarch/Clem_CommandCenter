/**
 * V0.44 : « où ça va ». Dans la capture et dans l'Inbox, tu choisis toi-même la destination
 * (Tâche, Agenda, Note) au lieu de laisser Jarvis deviner. La phrase garde tout son sens :
 * « dîner chez Paul samedi 20h » + Agenda donne un événement, + Tâche une tâche datée.
 *
 * - Tâche : lecture locale (date, niveaux, relance), affinée par Haiku si l'IA est là ; jamais « Tâche : » dans le titre.
 * - Agenda : lecture locale si la phrase a une date ; sinon Haiku cherche la date, une seule fois.
 *   Sans date trouvée, rien n'est créé : Jarvis demande quand.
 * - Note : une note tout de suite, sans IA.
 */
import { parseEvent, parseTask, cleanTaskTitle, type Command } from './parse'
import { askAi, AiError } from './ai'
import { aiEndpoint, buildCtx, bumpAiCount, execute, executePlan, noteAiError, type JarvisResult } from './run'
import { currentDb, deleteNote } from '../actions'
import { nowIso } from '../../lib/ids'

export type Dest = 'task' | 'event' | 'note'
export const DEST_LABEL: Record<Dest, string> = { task: 'Tâche', event: 'Agenda', note: 'Note' }

/** Ce que Haiku doit produire pour chaque destination (une seule sorte d'action, jamais autre chose). */
const ORDER: Record<Exclude<Dest, 'note'>, string> = {
  task: 'Crée UNE tâche (pas d’événement, pas de note) à partir de cette capture. Titre = l’action seule',
  event: 'Mets ceci dans l’agenda : un ou plusieurs événements du Calendrier (pas de tâche, pas de note). Une date sans heure = journée entière',
}

async function aiFor(dest: Exclude<Dest, 'note'>, text: string, now: Date): Promise<Command[]> {
  const ep = await aiEndpoint()
  if (!ep) return []
  try {
    const ctx = await buildCtx(now)
    // Haiku suffit : la destination est déjà choisie, il ne reste qu'à lire la date et le titre
    const plan = await askAi(ep, `${ORDER[dest]} : ${text}`, ctx, now, fetch, undefined, 'fast', 'commande')
    await bumpAiCount()
    const kind = dest === 'task' ? 'task' : 'event'
    return plan.commands.filter((c) => c.kind === kind)
  } catch (e) {
    if (e instanceof AiError) await noteAiError(e)
    return []
  }
}

/** Range une phrase vers la destination choisie. */
export async function routeTo(text: string, dest: Dest, opts: { now?: Date; inboxId?: string } = {}): Promise<JarvisResult> {
  const now = opts.now ?? new Date()
  const t = text.trim()
  if (!t) return { ok: false, message: 'Rien à ranger' }
  let r: JarvisResult
  if (dest === 'note') {
    const { quickNote } = await import('../notes/organize')
    const n = await quickNote(t)
    const { autoTitleNote } = await import('../notes/autoTitle')
    const named = await autoTitleNote(n.id).catch(() => null)
    r = { ok: true, message: `Note créée : ${named?.title || n.title || t.slice(0, 40)}`, screen: { kind: 'note', id: n.id }, undo: async () => { await deleteNote(n.id) } }
  } else if (dest === 'task') {
    const ctx = await buildCtx(now)
    const local = parseTask(t, ctx, now)
    const [ai] = await aiFor('task', t, now)
    const cmd: Command = ai ?? local ?? { kind: 'task', title: cleanTaskTitle(t), tags: [] }
    r = await execute(cmd)
  } else {
    // « dîner chez Paul samedi 20h » : la lecture locale suffit (gratuite, hors ligne)
    const local = parseEvent(`agenda ${t}`, now)
    const cmds = local ? [local] : await aiFor('event', t, now)
    if (!cmds.length) return { ok: false, keepText: true, message: `Je n’ai pas trouvé de date dans « ${t.slice(0, 50)} » : dis-moi quand (ex. « samedi 20h », « le 12 mars »).` }
    r = cmds.length === 1 ? await execute(cmds[0]) : await executePlan({ commands: cmds })
  }
  if (r.ok && opts.inboxId) {
    const db = currentDb()
    await db.inbox.update(opts.inboxId, { status: 'triaged', updatedAt: nowIso() })
    const u = r.undo
    r.undo = async () => { await u?.(); await db.inbox.update(opts.inboxId!, { status: 'new', updatedAt: nowIso() }) }
  }
  return r
}
