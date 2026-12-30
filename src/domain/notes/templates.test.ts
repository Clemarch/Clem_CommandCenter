import { describe, expect, it } from 'vitest'
import { extractActions } from '../rules/notes'
import { fromTemplate, NOTE_TEMPLATES } from './templates'

describe('V0.33 : modèles de notes', () => {
  it('chaque modèle donne un texte ; la réunion porte la date du jour', () => {
    expect(NOTE_TEMPLATES.map((t) => t.id)).toEqual(['meeting', 'call', 'idea', 'trip', 'read', 'checklist'])
    expect(fromTemplate('meeting', new Date('2026-12-14T10:00:00'))?.title).toBe('Réunion du lundi 14 décembre')
    expect(fromTemplate('nope')).toBeNull()
  })
  it('les actions remplies d’une note de réunion deviennent des tâches proposées', () => {
    const body = fromTemplate('meeting')!.body.replace('[ ] ', '[ ] Envoyer le compte rendu à Léa')
    expect(extractActions(body, new Date()).map((a) => a.title)).toContain('Envoyer le compte rendu à Léa')
    // Une case vide n'est pas une action
    expect(extractActions(fromTemplate('meeting')!.body, new Date())).toHaveLength(0)
  })
})
