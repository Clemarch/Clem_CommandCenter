/**
 * Note de rendez-vous (V0.36) : depuis l'agenda, une note prête pour la réunion, rangée dans son projet.
 * Même rendez-vous, même note : la retoucher plutôt qu'en créer une deuxième.
 */
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Note } from '../../db/types'
import type { CalEvent } from '../rules/dashboard'
import { guessProject, type ProjectData } from '../projectGuess'
import { NOTE_TEMPLATES } from './templates'

export function meetingNoteTitle(ev: Pick<CalEvent, 'title' | 'start'>): string {
  return `${ev.title.trim()} · ${format(new Date(ev.start), 'd MMM', { locale: fr })}`
}

/** La note déjà faite pour ce rendez-vous, s'il y en a une. */
export function findMeetingNote(ev: Pick<CalEvent, 'title' | 'start'>, notes: Note[]): Note | undefined {
  const title = meetingNoteTitle(ev).toLowerCase()
  return notes.find((n) => !n.deletedAt && n.title.trim().toLowerCase() === title)
}

/** Brouillon : en-tête (quand, où), le modèle « Réunion », et le projet deviné d'après le titre et le lieu. */
export function meetingNoteDraft(ev: CalEvent, data: ProjectData): { title: string; body: string; projectId?: string } {
  const when = ev.allDay ? format(new Date(ev.start), 'EEEE d MMMM', { locale: fr }) : `${format(new Date(ev.start), "EEEE d MMMM, HH'h'mm", { locale: fr })} – ${format(new Date(ev.end), "HH'h'mm")}`
  const head = `**Quand :** ${when}${ev.location ? `\n**Où :** ${ev.location}` : ''}\n\n`
  const tpl = NOTE_TEMPLATES.find((t) => t.id === 'meeting')!
  const guess = guessProject(`${ev.title} ${ev.location ?? ''}`, data)
  return { title: meetingNoteTitle(ev), body: head + tpl.body, ...(guess ? { projectId: guess.project.id } : {}) }
}
