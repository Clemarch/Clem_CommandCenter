/**
 * V0.49 (vague 3) : compte rendu après un rendez-vous.
 *
 * Quand une réunion se termine, l'accueil propose « Dicter le compte rendu » (et une notification, si elles sont
 * activées). Jarvis s'ouvre avec « Compte rendu de « Point équipe » (lundi 21 déc.) : », tu dictes au micro du clavier,
 * et l'IA en tire une note « CR · Point équipe · 21 déc. » (décisions, à faire, en attente), tes tâches datées et les
 * relances de ce que les autres doivent rendre. Sans IA, la dictée devient la note, rien ne se perd.
 */
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { CalEvent } from './rules/dashboard'
import { stripAccents } from '../lib/text'

/** Mots d'un rendez-vous dont on tire un compte rendu (réunion, point, appel…), pas d'un dentiste ou d'un footing. */
const MEETING = /\b(reunion|point|meeting|call|visio|zoom|teams|meet|entretien|comite|copil|codir|atelier|workshop|seminaire|kick[- ]?off|weekly|daily|hebdo|bilan|revue|review|sync|1[:-]1|one[- ]to[- ]one|rdv|rendez[- ]vous|rencontre|dejeuner avec|dej avec|cafe avec|appel|conf call|presentation|demo|briefing|debrief|onboarding|recrutement|client|fournisseur|banque|notaire|avocat|architecte|comptable|agence)\b/
const NOT_MEETING = /\b(sport|footing|running|escalade|yoga|piscine|muscu|dentiste|medecin|kine|osteo|coiffeur|anniversaire|ferie|vacances|conge|vol|train|avion|cinema|concert|theatre|diner|apero|soiree)\b/

const fold = (s: string) => stripAccents(s.toLowerCase())

/** Un rendez-vous dont il vaut la peine de garder un compte rendu. */
export function isMeetingLike(e: Pick<CalEvent, 'id' | 'title' | 'start' | 'end' | 'allDay'>): boolean {
  if (e.allDay || e.id.startsWith('deep:') || e.id.startsWith('task:')) return false
  const min = (new Date(e.end).getTime() - new Date(e.start).getTime()) / 60_000
  if (!(min >= 15 && min <= 300)) return false
  const t = fold(e.title)
  return MEETING.test(t) && !NOT_MEETING.test(t)
}

/** Fenêtre après la fin pendant laquelle l'accueil propose le compte rendu. */
export const DEBRIEF_WINDOW_H = 6

/** Rendez-vous terminés depuis moins de 6 h, sans compte rendu ni refus, le plus récent d'abord. */
export function toDebrief(events: CalEvent[], now: Date, done: string[] = []): CalEvent[] {
  const skip = new Set(done)
  const from = now.getTime() - DEBRIEF_WINDOW_H * 3600_000
  return events
    .filter((e) => { const end = new Date(e.end).getTime(); return end <= now.getTime() && end >= from })
    .filter((e) => isMeetingLike(e) && !skip.has(debriefKey(e)))
    .sort((a, b) => b.end.localeCompare(a.end))
}

/** Clé d'un rendez-vous (son id ne suffit pas : une récurrence garde le même). */
export const debriefKey = (e: Pick<CalEvent, 'id' | 'start'>) => `${e.id}@${e.start.slice(0, 16)}`

/** Début de la phrase à dicter : « Compte rendu de « Point équipe » (lundi 21 déc.) : ». */
export function debriefPrefix(e: Pick<CalEvent, 'title' | 'start'>): string {
  return `Compte rendu de « ${e.title.trim()} » (${format(new Date(e.start), 'EEEE d MMM', { locale: fr })}) : `
}

/** La phrase est un compte rendu (« Compte rendu de… », « CR réunion… », « Debrief du call… »). */
export function isDebrief(text: string): boolean {
  // « cr » seul (pas « crée », « créer ») : jamais suivi d'une lettre, accentuée ou non
  return /^(?:jarvis[\s,:]+)?(?:compte[- ]rendu|cr|d[ée]brief(?:ing)?)(?![\p{L}\d])(?!\s*(?:\?|$))/iu.test(text.trim()) && text.trim().length >= 25
}

/** Titre du rendez-vous cité (« « Point équipe » »), sinon les premiers mots. */
export function debriefSubject(text: string): string {
  const q = text.match(/«\s*([^»]{2,80}?)\s*»/) ?? text.match(/"([^"]{2,80})"/)
  if (q) return q[1].trim()
  const m = text.replace(/^(?:jarvis[\s,:]+)?(?:compte[- ]rendu|cr|d[ée]brief(?:ing)?)(?![\p{L}\d])\s*(?:de la |du |de l'|des |de |d')?/iu, '').split(/[:\n.,]/)[0].trim()
  return (m || 'rendez-vous').split(/\s+/).slice(0, 6).join(' ')
}

/** Sans IA : la dictée devient la note, titrée comme le ferait l'IA. */
export function localDebriefNote(text: string, now: Date = new Date()): { title: string; body: string } {
  const subject = debriefSubject(text)
  const body = text.replace(/^(?:jarvis[\s,:]+)?(?:compte[- ]rendu|cr|d[ée]brief(?:ing)?)(?![\p{L}\d])[^:\n]*[:\n]\s*/iu, '').trim() || text.trim()
  return { title: `CR · ${subject[0].toUpperCase() + subject.slice(1)} · ${format(now, 'd MMM', { locale: fr })}`, body: `## Notes\n${body}` }
}
