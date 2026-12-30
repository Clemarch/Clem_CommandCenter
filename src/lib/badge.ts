import { db } from '../db/schema'
import { sectionOf } from '../domain/rules/matrix'

type BadgeNav = Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> }

export const badgeSupported = (): boolean => typeof navigator !== 'undefined' && 'setAppBadge' in navigator && typeof Notification !== 'undefined'

/** Badge = tâches « Maintenant » (Important + Urgent dues) + éléments à trier. iOS l'exige après autorisation des notifications. */
export async function refreshBadge(now = new Date()): Promise<void> {
  if (!badgeSupported() || Notification.permission !== 'granted') return
  const nav = navigator as BadgeNav
  const tasks = await db.tasks.where('status').equals('active').filter((t) => !t.deletedAt).toArray()
  const count = tasks.filter((t) => sectionOf(t, now) === 'now').length + (await db.inbox.where('status').equals('new').count())
  try {
    if (count > 0) await nav.setAppBadge?.(count)
    else await nav.clearAppBadge?.()
  } catch {
    /* ignoré */
  }
}

export async function enableBadge(): Promise<boolean> {
  if (!badgeSupported()) return false
  const p = await Notification.requestPermission()
  if (p === 'granted') await refreshBadge()
  return p === 'granted'
}
