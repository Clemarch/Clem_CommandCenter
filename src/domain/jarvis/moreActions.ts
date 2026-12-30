/**
 * Les gestes que tu avais dans l'app et que Jarvis n'avait pas (V0.91) : rouvrir une tâche, sortir de la corbeille, corriger un
 * élément ou une liste, un suivi, répondre à une proposition de l'Inbox, trier un e-mail. Tout s'annule, sauf un e-mail
 * archivé, jeté ou signalé : celui-là attend toujours ton oui.
 */
import type { ListItemInfo, Resolution } from '../../db/types'
import type { MailAction } from '../mail'
import type { Refs } from './ai'
import type { Ctx } from './parse'

export type MailDo = Extract<MailAction, 'archive' | 'trash' | 'spam' | 'keep' | 'snooze' | 'wait'>
export type MoreCommand =
  | { kind: 'reopen'; target: { type: 'task' | 'note' | 'listItem'; id: string } }
  | { kind: 'itemEdit'; itemId: string; text?: string; notes?: string; summary?: string; url?: string; info?: ListItemInfo }
  | { kind: 'itemToTask'; itemId: string; dueAt?: string }
  | { kind: 'listEdit'; listId: string; name?: string; clearDone?: boolean; remove?: boolean }
  | { kind: 'resolutionEdit'; resolutionId: string; name?: string; description?: string; goal?: Resolution['goal'] | null; streak?: Resolution['streak'] | null; minus?: number; remove?: boolean }
  | { kind: 'inbox'; entryId: string; act: 'apply' | 'dismiss' }
  | { kind: 'mail'; ids: string[]; act: MailDo; until?: string; /** Ton oui a été donné. */ confirmed?: boolean }

const KINDS = new Set<string>(['reopen', 'itemEdit', 'itemToTask', 'listEdit', 'resolutionEdit', 'inbox', 'mail'])
export const isMore = (c: { kind: string }): c is MoreCommand => KINDS.has(c.kind)

/** Ce que l'IA peut demander, dans les commandes comme dans les réponses. */
export const MORE_ACTIONS = `- {"type":"reopen","task":"T1"} ou "note":"N1" ou "item":"I1"  (rouvrir une tâche faite ou archivée, sortir de la corbeille, décocher un élément)
- {"type":"itemEdit","item":"I1","text":"…"?,"details":"…"?,"summary":"…"?,"url":"…"?,"address":"…"?,"hours":"…"?,"price":"…"?}  (corriger un élément de liste)
- {"type":"itemToTask","item":"I1","due":"AAAA-MM-JJTHH:MM"?}  (en faire une tâche, il reste dans sa liste)
- {"type":"listEdit","list":"L1","name":"…"?,"clearDone":true?,"delete":true?}
- {"type":"resolutionEdit","resolution":"R1","name":"…"?,"description":"…"?,"goal":{"n":3,"per":"week"|"month"|"year"}|null?,"streak":{"every":2,"unit":"day"|"week"|"month"|"year"}|null?,"minus":1?,"delete":true?}  (minus : retirer des +1 notés par erreur)
- {"type":"inbox","entry":"X1","do":"apply"|"dismiss"}  (accepter la proposition d'une entrée de l'Inbox, ou l'écarter)
- {"type":"mail","mails":["C1"],"do":"archive"|"trash"|"spam"|"keep"|"snooze"|"wait","until":"AAAA-MM-JJTHH:MM"?}  (trier des e-mails vus avec look "mail" ; keep = à faire, wait = j'attends une réponse ; l'app demande confirmation)`

/** Une étape de projet, corrigée par son nom : ajoutée, datée, renommée ou retirée. */
export interface StageEdit { name: string; start?: string; end?: string; rename?: string; remove?: boolean }

const str = (v: unknown, max = 200): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
type Pick2 = (kind: keyof Refs, v: unknown) => string | undefined

/** L'action de l'IA, vérifiée. null : référence inconnue ou rien à changer. */
export function toMore(a: Record<string, unknown>, ref: Pick2, date: (v: unknown) => string | undefined): MoreCommand | null {
  switch (a.type) {
    case 'reopen': {
      const [t, n, i] = [ref('T', a.task), ref('N', a.note), ref('I', a.item)]
      return t ? { kind: 'reopen', target: { type: 'task', id: t } } : n ? { kind: 'reopen', target: { type: 'note', id: n } } : i ? { kind: 'reopen', target: { type: 'listItem', id: i } } : null
    }
    case 'itemEdit': {
      const itemId = ref('I', a.item)
      const info: ListItemInfo = {}
      for (const k of ['address', 'hours', 'price', 'author', 'when', 'where'] as const) { const v = str(a[k], 160); if (v) info[k] = v }
      const url = str(a.url, 600)
      const patch = { ...(str(a.text, 100) ? { text: str(a.text, 100) } : {}), ...(str(a.details, 4000) ? { notes: str(a.details, 4000) } : {}), ...(str(a.summary, 600) ? { summary: str(a.summary, 600) } : {}), ...(url && /^https?:\/\//.test(url) ? { url } : {}), ...(Object.keys(info).length ? { info } : {}) }
      return itemId && Object.keys(patch).length ? { kind: 'itemEdit', itemId, ...patch } : null
    }
    case 'itemToTask': { const itemId = ref('I', a.item); const due = date(a.due); return itemId ? { kind: 'itemToTask', itemId, ...(due ? { dueAt: due } : {}) } : null }
    case 'listEdit': {
      const listId = ref('L', a.list)
      const name = str(a.name, 60)
      return listId && (name || a.clearDone === true || a.delete === true) ? { kind: 'listEdit', listId, ...(name ? { name } : {}), ...(a.clearDone === true ? { clearDone: true } : {}), ...(a.delete === true ? { remove: true } : {}) } : null
    }
    case 'resolutionEdit': {
      const resolutionId = ref('R', a.resolution)
      const g = a.goal as { n?: unknown; per?: unknown } | null | undefined
      const s = a.streak as { every?: unknown; unit?: unknown } | null | undefined
      const n = (v: unknown) => (typeof v === 'number' && v >= 1 && v <= 366 ? Math.round(v) : 0)
      const patch = {
        ...(str(a.name, 80) ? { name: str(a.name, 80) } : {}), ...(str(a.description, 300) ? { description: str(a.description, 300) } : {}),
        ...(a.goal === null ? { goal: null } : g && n(g.n) && ['week', 'month', 'year'].includes(String(g.per)) ? { goal: { n: n(g.n), per: g.per as 'week' | 'month' | 'year' } } : {}),
        ...(a.streak === null ? { streak: null } : s && n(s.every) && ['day', 'week', 'month', 'year'].includes(String(s.unit)) ? { streak: { every: n(s.every), unit: s.unit as 'day' | 'week' | 'month' | 'year' } } : {}),
        ...(n(a.minus) ? { minus: Math.min(20, n(a.minus)) } : {}), ...(a.delete === true ? { remove: true } : {}),
      }
      return resolutionId && Object.keys(patch).length ? { kind: 'resolutionEdit', resolutionId, ...patch } : null
    }
    case 'inbox': { const entryId = ref('X', a.entry); return entryId && (a.do === 'apply' || a.do === 'dismiss') ? { kind: 'inbox', entryId, act: a.do } : null }
    case 'mail': {
      const ids = (Array.isArray(a.mails) ? a.mails.slice(0, 30) : []).flatMap((x) => ref('C', x) ?? [])
      const act = (['archive', 'trash', 'spam', 'keep', 'snooze', 'wait'] as const).find((x) => x === a.do)
      const until = date(a.until)
      return ids.length && act && (until || (act !== 'snooze' && act !== 'wait')) ? { kind: 'mail', ids, act, ...(until ? { until } : {}) } : null
    }
  }
  return null
}

export const MAIL_SAID: Record<MailDo, string> = { archive: 'Archiver', trash: 'Mettre à la corbeille', spam: 'Signaler comme indésirable', keep: 'Marquer à faire', snooze: 'Reporter', wait: 'Mettre en attente de réponse' }
export const PER = { week: 'semaine', month: 'mois', year: 'an' }

/** Une ligne lisible, montrée avant d'agir. */
export function sayMore(c: MoreCommand, ctx?: Ctx): string {
  const q = (s?: string) => `« ${s ?? 'élément retrouvé'} »`
  const item = (id: string) => q(ctx?.listItems.find((x) => x.id === id)?.text)
  switch (c.kind) {
    case 'reopen': return `Rouvrir ${c.target.type === 'task' ? q(ctx?.tasks.find((x) => x.id === c.target.id)?.title) : c.target.type === 'note' ? `la note ${q(ctx?.notes?.find((x) => x.id === c.target.id)?.title)}` : item(c.target.id)}`
    case 'itemEdit': return `Corriger ${item(c.itemId)} : ${[c.text ? `« ${c.text} »` : '', c.notes ? 'détails' : '', c.summary ? 'résumé' : '', c.url ?? '', ...Object.values(c.info ?? {})].filter(Boolean).join(', ')}`
    case 'itemToTask': return `Faire une tâche de ${item(c.itemId)}`
    case 'listEdit': return [c.remove ? 'Supprimer' : 'Modifier', `la liste ${q(ctx?.lists.find((x) => x.id === c.listId)?.name)}`, c.name ? `: « ${c.name} »` : '', c.clearDone ? ': retirer les éléments cochés' : ''].filter(Boolean).join(' ')
    case 'resolutionEdit': return `${c.remove ? 'Supprimer' : 'Modifier'} le suivi ${q(ctx?.resolutions.find((x) => x.id === c.resolutionId)?.name)}${[c.name ? ` : « ${c.name} »` : '', c.goal ? ` : objectif ${c.goal.n} par ${PER[c.goal.per]}` : c.goal === null ? ' : sans objectif' : '', c.streak ? ' : nouvelle série' : c.streak === null ? ' : sans série' : '', c.minus ? ` : −${c.minus}` : ''].join('')}`
    case 'inbox': return `${c.act === 'apply' ? 'Accepter la proposition' : 'Écarter'} : ${q(ctx?.inbox?.find((x) => x.id === c.entryId)?.label)}`
    case 'mail': return `${MAIL_SAID[c.act]} : ${c.ids.map((id) => q(ctx?.mails?.find((x) => x.id === id)?.label)).slice(0, 8).join(', ')}${c.ids.length > 8 ? ` et ${c.ids.length - 8} autres` : ''}`
  }
}
