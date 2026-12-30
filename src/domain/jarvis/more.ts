/** Les gestes de moreActions.ts, exécutés (V0.91), et les noms de ce que l'IA a trouvé en cherchant. */
import { nowIso } from '../../lib/ids'
import { currentDb, clearDoneItems, deleteList, dismissInbox, promoteListItem, reopenTask, updateTask } from '../actions'
import { UndoLog } from '../actions/undo'
import { actMail, cachedMail } from '../mail'
import type { Refs } from './ai'
import { MAIL_SAID, PER, type MoreCommand } from './moreActions'
import type { Ctx } from './parse'
import type { JarvisResult } from './run'

const gone = (what: string): JarvisResult => ({ ok: false, message: `Je ne retrouve plus ${what}` })

export async function runMore(cmd: MoreCommand): Promise<JarvisResult> {
  const db = currentDb()
  const log = new UndoLog()
  const undo = () => log.undo()
  const now = nowIso()
  switch (cmd.kind) {
    case 'reopen': {
      const { type, id } = cmd.target
      if (type === 'listItem') {
        const i = await db.listItems.get(id)
        if (!i) return gone('cet élément')
        await log.track(db.listItems, id)
        await db.listItems.update(id, { done: false, doneAt: undefined, deletedAt: undefined, updatedAt: now })
        return { ok: true, message: `Remis dans la liste : ${i.text}`, undo, screen: { kind: 'list', id: i.listId }, command: cmd }
      }
      if (type === 'note') {
        const n = await db.notes.get(id)
        if (!n) return gone('cette note')
        await log.track(db.notes, id)
        await db.notes.update(id, { deletedAt: undefined, updatedAt: now })
        return { ok: true, message: `Note retrouvée : ${n.title}`, undo, screen: { kind: 'note', id }, command: cmd }
      }
      const t = await db.tasks.get(id)
      if (!t) return gone('cette tâche')
      if (t.status === 'active' && !t.deletedAt) return { ok: true, message: `« ${t.title} » est déjà à faire`, command: cmd }
      await reopenTask(id, log)
      return { ok: true, message: `De nouveau à faire : ${t.title}`, undo, screen: { kind: 'task', id }, command: cmd, touched: { type: 'task', id, created: false, title: t.title } }
    }
    case 'itemEdit': {
      const i = await db.listItems.get(cmd.itemId)
      if (!i || i.deletedAt) return gone('cet élément')
      await log.track(db.listItems, i.id)
      await db.listItems.update(i.id, { ...(cmd.text ? { text: cmd.text } : {}), ...(cmd.notes ? { notes: cmd.notes } : {}), ...(cmd.summary ? { summary: cmd.summary } : {}), ...(cmd.url ? { url: cmd.url } : {}), ...(cmd.info ? { info: { ...i.info, ...cmd.info } } : {}), updatedAt: now })
      return { ok: true, message: `Élément corrigé : ${cmd.text ?? i.text}`, undo, screen: { kind: 'list', id: i.listId }, command: cmd, touched: { type: 'listItem', id: i.id, created: false, title: cmd.text ?? i.text } }
    }
    case 'itemToTask': {
      const i = await db.listItems.get(cmd.itemId)
      if (!i || i.deletedAt) return gone('cet élément')
      const old = i.promotedTaskId ? await db.tasks.get(i.promotedTaskId) : undefined
      if (old && !old.deletedAt && old.status !== 'done') return { ok: false, message: `« ${i.text} » est déjà une tâche`, screen: { kind: 'task', id: old.id } }
      const r = await promoteListItem(i.id)
      const projectId = (await db.lists.get(i.listId))?.projectId
      if (cmd.dueAt || projectId) await updateTask(r.taskId, { ...(cmd.dueAt ? { dueAt: cmd.dueAt } : {}), ...(projectId ? { projectId } : {}) })
      return { ok: true, message: `Tâche créée : ${i.text}`, undo: r.undo, screen: { kind: 'task', id: r.taskId }, command: cmd, touched: { type: 'task', id: r.taskId, created: true, title: i.text } }
    }
    case 'listEdit': {
      const l = await db.lists.get(cmd.listId)
      if (!l || l.deletedAt) return gone('cette liste')
      if (cmd.remove) {
        if (l.builtIn) return { ok: false, message: `« ${l.name} » est une liste de départ : elle ne se supprime pas` }
        return { ok: true, message: `Liste supprimée : ${l.name}`, undo: await deleteList(l.id), command: cmd }
      }
      const said: string[] = []
      const cleared = cmd.clearDone ? await clearDoneItems(l.id) : undefined
      if (cleared) said.push('éléments cochés retirés')
      if (cmd.name) { await log.track(db.lists, l.id); await db.lists.update(l.id, { name: cmd.name, updatedAt: now }); said.push(`renommée « ${cmd.name} »`) }
      return { ok: true, message: `Liste ${l.name} : ${said.join(', ')}`, undo: async () => { await log.undo(); await cleared?.() }, screen: { kind: 'list', id: l.id }, command: cmd }
    }
    case 'resolutionEdit': {
      const r = await db.resolutions.get(cmd.resolutionId)
      if (!r || r.deletedAt) return gone('ce suivi')
      await log.track(db.resolutions, r.id)
      if (cmd.remove) { await db.resolutions.update(r.id, { deletedAt: now, updatedAt: now }); return { ok: true, message: `Suivi supprimé : ${r.name}`, undo, command: cmd } }
      const said: string[] = []
      await db.resolutions.update(r.id, { ...(cmd.name ? { name: cmd.name } : {}), ...(cmd.description ? { description: cmd.description } : {}), ...(cmd.goal !== undefined ? { goal: cmd.goal ?? undefined } : {}), ...(cmd.streak !== undefined ? { streak: cmd.streak ?? undefined } : {}), updatedAt: now })
      if (cmd.name) said.push(`renommé « ${cmd.name} »`)
      if (cmd.description) said.push('description changée')
      if (cmd.goal !== undefined) said.push(cmd.goal ? `objectif ${cmd.goal.n} par ${PER[cmd.goal.per]}` : 'sans objectif')
      if (cmd.streak !== undefined) said.push(cmd.streak ? 'série réglée' : 'sans série')
      if (cmd.minus) {
        const last = (await db.resolutionEntries.where('resolutionId').equals(r.id).filter((e) => e.delta > 0).toArray()).sort((a, b) => b.at.localeCompare(a.at)).slice(0, cmd.minus)
        for (const e of last) { await log.track(db.resolutionEntries, e.id); await db.resolutionEntries.delete(e.id) }
        said.push(last.length ? `${last.length} retiré${last.length > 1 ? 's' : ''}` : 'rien à retirer')
      }
      return { ok: true, message: `Suivi ${r.name} : ${said.join(', ')}`, undo, command: cmd }
    }
    case 'inbox': {
      const i = await db.inbox.get(cmd.entryId)
      if (!i || i.status !== 'new') return { ok: false, message: 'Cette entrée de l’Inbox est déjà rangée' }
      if (cmd.act === 'apply') return i.aiPlan ? { ...(await (await import('./inbox')).applyInboxPlan(i.id)), command: cmd } : { ok: false, message: 'Pas de proposition à accepter pour cette entrée', screen: { kind: 'inbox' } }
      return { ok: true, message: `Écarté de l’Inbox : ${(i.text ?? i.url ?? 'entrée').slice(0, 80)}`, undo: await dismissInbox(i.id), command: cmd }
    }
    case 'mail': {
      const n = cmd.ids.length
      const what = `${n} e-mail${n > 1 ? 's' : ''}`
      if (!cmd.confirmed) {
        const label = `${MAIL_SAID[cmd.act]} ${what}`
        return { ok: true, message: `${label} ?`, clarify: { question: 'Je le fais ?', options: ['Oui, applique', 'Non'] }, pending: [{ summary: label, commands: [cmd] }] }
      }
      try {
        const r = await actMail(cmd.ids, cmd.act, cmd.until)
        const done = r.queued ? n : r.done.length
        if (!done) return { ok: false, message: `E-mails : ${r.failed[0]?.error ?? 'rien n’a été fait'}` }
        const back = cmd.act === 'keep' || cmd.act === 'snooze' || cmd.act === 'wait'
        return {
          ok: true, command: cmd,
          message: `${MAIL_SAID[cmd.act]} : ${done} e-mail${done > 1 ? 's' : ''}${r.queued ? ', dès le retour du réseau' : ''}${r.failed.length ? ` ; ${r.failed.length} refusé${r.failed.length > 1 ? 's' : ''} (${r.failed[0].error})` : ''}`,
          ...(back && !r.queued ? { undo: async () => { await actMail(r.done, 'restore') } } : {}),
        }
      } catch (e) { return { ok: false, message: `E-mails : ${e instanceof Error ? e.message : String(e)}` } }
    }
  }
}

/**
 * Tout ce que l'IA a vu en cherchant (tâche faite, élément coché, e-mail…) n'était pas dans le contexte de départ : on y
 * ajoute les noms, pour que la proposition dise « Rouvrir « Payer le loyer » » et jamais un code.
 */
export async function withFound(ctx: Ctx, refs: Refs): Promise<Ctx> {
  const db = currentDb()
  const missing = (ids: string[] | undefined, have: Array<{ id: string }> | undefined) => { const h = new Set((have ?? []).map((x) => x.id)); return (ids ?? []).filter((id) => !h.has(id)) }
  const get = async <T>(table: { bulkGet: (ids: string[]) => Promise<Array<T | undefined>> }, ids: string[]): Promise<T[]> => (ids.length ? (await table.bulkGet(ids)).filter((x): x is Awaited<T> & T => Boolean(x)) : [])
  const [tasks, notes, items, projects, lists, suivis, inbox] = await Promise.all([
    get(db.tasks, missing(refs.T, ctx.tasks)), get(db.notes, missing(refs.N, ctx.notes)), get(db.listItems, missing(refs.I, ctx.listItems)), get(db.projects, missing(refs.P, ctx.projects)),
    get(db.lists, missing(refs.L, ctx.lists)), get(db.resolutions, missing(refs.R, ctx.resolutions)), get(db.inbox, missing(refs.X, ctx.inbox)),
  ])
  const lostEvents = missing(refs.E, ctx.events)
  const events = lostEvents.length ? (await (await import('../calendar')).agendaEvents()).filter((e) => lostEvents.includes(e.id)) : []
  const mails = refs.C?.length ? (await Promise.all((['todo', 'important', 'waiting', 'later', 'aside', 'done'] as const).map((v) => cachedMail(v)))).flatMap((l) => l?.messages ?? []).filter((m) => refs.C!.includes(m.id)) : []
  return {
    ...ctx,
    tasks: [...ctx.tasks, ...tasks.map((t) => ({ id: t.id, title: t.title, kind: t.kind, projectId: t.projectId }))],
    notes: [...(ctx.notes ?? []), ...notes.map((n) => ({ id: n.id, title: n.title || 'Note sans titre' }))],
    listItems: [...ctx.listItems, ...items.map((i) => ({ id: i.id, listId: i.listId, text: i.text }))],
    projects: [...ctx.projects, ...projects.map((p) => ({ id: p.id, name: p.name }))],
    lists: [...ctx.lists, ...lists.map((l) => ({ id: l.id, name: l.name, slug: l.slug }))],
    resolutions: [...ctx.resolutions, ...suivis.map((r) => ({ id: r.id, name: r.name, slug: r.slug, description: r.description }))],
    events: [...(ctx.events ?? []), ...events.map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end }))],
    inbox: [...(ctx.inbox ?? []), ...inbox.map((i) => ({ id: i.id, label: (i.text ?? i.url ?? 'entrée').slice(0, 80) }))],
    mails: mails.map((m) => ({ id: m.id, label: m.subject })),
  }
}
