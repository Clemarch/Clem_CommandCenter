/**
 * V0.57 : où en est Jarvis avec un élément de l'Inbox, pour le dire clairement sur sa carte :
 * il lit et va ranger lui-même, ou c'est fini et c'est à toi de choisir.
 */
import type { InboxItem } from '../../db/types'

export type InboxState = 'working' | 'queued' | 'offline' | 'proposal' | 'yours'

export function inboxState(item: Pick<InboxItem, 'autoTried' | 'aiPlan' | 'text' | 'kind' | 'attachmentId'>, env: { busy: boolean; online: boolean }): InboxState {
  const readable = Boolean(item.text?.trim()) || ((item.kind === 'photo' || item.kind === 'audio') && Boolean(item.attachmentId))
  if (!item.autoTried && readable) return !env.online ? 'offline' : env.busy ? 'working' : 'queued'
  return item.aiPlan ? 'proposal' : 'yours'
}

export const INBOX_STATE: Record<InboxState, { icon: string; label: string; hint: string; mine: boolean }> = {
  working: { icon: '⏳', label: 'Jarvis analyse', hint: 'Il range seul ce qui est clair, sinon il te proposera quoi faire.', mine: false },
  queued: { icon: '⏳', label: 'Jarvis va l’analyser', hint: 'Au prochain passage (ouverture de l’app, ou toutes les 5 minutes).', mine: false },
  offline: { icon: '⏸', label: 'En attente du réseau', hint: 'Jarvis l’analysera dès que tu seras en ligne.', mine: false },
  proposal: { icon: '✋', label: 'À toi de valider', hint: 'Jarvis a fini : il propose ci-dessous. Valide, décoche, ou range autrement.', mine: true },
  yours: { icon: '✋', label: 'À toi de choisir', hint: 'Jarvis a fini sans pouvoir ranger seul : choisis tâche, note, liste, agenda…', mine: true },
}
