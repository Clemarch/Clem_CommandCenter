import { addNow } from '../../domain/calendar'

/** « Ajouter maintenant » : dépose les événements puis ouvre Scriptable ; une erreur s'affiche au lieu d'ouvrir Scriptable pour rien. */
export async function sendNow(show: (msg: string) => void, opts: { confirmDrafts?: boolean } = {}): Promise<void> {
  try {
    await addNow(opts)
  } catch (e) {
    show(e instanceof Error ? `${e.message}. Rien n’est perdu : réessaie dans un instant.` : 'Envoi vers le Calendrier impossible')
  }
}
