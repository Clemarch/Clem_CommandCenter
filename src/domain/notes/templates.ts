/**
 * Modèles de notes (V0.33) : une structure prête pour les notes qui reviennent (réunion, appel, voyage…).
 * Les cases « [ ] » d'une note deviennent des tâches proposées sous la note, comme toute action repérée.
 */
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'

export interface NoteTemplate { id: string; label: string; emoji: string; title: (now: Date) => string; body: string }

const day = (now: Date) => format(now, 'EEEE d MMMM', { locale: fr })

export const NOTE_TEMPLATES: NoteTemplate[] = [
  { id: 'meeting', label: 'Réunion', emoji: '👥', title: (n) => `Réunion du ${day(n)}`, body: '## Participants\n- \n\n## Points\n- \n\n## Décisions\n- \n\n## Actions\n[ ] ' },
  { id: 'call', label: 'Appel', emoji: '📞', title: (n) => `Appel du ${day(n)}`, body: '**Avec :** \n**Sujet :** \n\n## Ce qui a été dit\n- \n\n## À faire\n[ ] ' },
  { id: 'idea', label: 'Idée', emoji: '💡', title: () => 'Idée : ', body: '## L’idée\n\n\n## Pourquoi\n- \n\n## Prochaine étape\n[ ] ' },
  { id: 'trip', label: 'Voyage', emoji: '✈️', title: () => 'Voyage : ', body: '## Dates\n- Aller : \n- Retour : \n\n## Réservations\n- \n\n## À emporter\n[ ] Passeport\n[ ] Chargeurs\n[ ] \n\n## À voir\n- ' },
  { id: 'read', label: 'Lecture', emoji: '📚', title: () => 'Lecture : ', body: '**Auteur :** \n\n## Idées clés\n- \n\n## Citations\n> \n\n## Ce que j’en retiens\n' },
  { id: 'checklist', label: 'Liste', emoji: '☑️', title: () => '', body: '[ ] ' },
]

/** Titre et texte d'une note tirée d'un modèle. */
export function fromTemplate(id: string, now: Date = new Date()): { title: string; body: string } | null {
  const t = NOTE_TEMPLATES.find((x) => x.id === id)
  return t ? { title: t.title(now), body: t.body } : null
}
