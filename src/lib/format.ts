import { format, formatDistanceToNowStrict, isToday, isTomorrow, isYesterday, differenceInCalendarDays } from 'date-fns'
import { fr } from 'date-fns/locale'

export function relDay(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const hm = format(d, 'HH:mm')
  if (isToday(d)) return `aujourd'hui ${hm}`
  if (isTomorrow(d)) return `demain ${hm}`
  if (isYesterday(d)) return `hier ${hm}`
  const diff = differenceInCalendarDays(d, now)
  if (diff > 0 && diff < 7) return `${format(d, 'EEEE', { locale: fr })} ${hm}`
  return format(d, 'd MMM', { locale: fr })
}

export const ago = (iso: string) =>
  Date.now() - new Date(iso).getTime() < 60_000 ? 'à l’instant' : formatDistanceToNowStrict(new Date(iso), { locale: fr, addSuffix: true })

export const bytes = (n: number) => (n < 1024 * 1024 ? `${Math.round(n / 1024)} Ko` : `${(n / 1024 / 1024).toFixed(1)} Mo`)

export function toLocalInput(iso?: string): string {
  if (!iso) return ''
  return format(new Date(iso), "yyyy-MM-dd'T'HH:mm")
}
export function fromLocalInput(v: string): string | undefined {
  return v ? new Date(v).toISOString() : undefined
}
