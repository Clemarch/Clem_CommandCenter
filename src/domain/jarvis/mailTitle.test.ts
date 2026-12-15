import { describe, expect, it } from 'vitest'
import { cleanTaskTitle } from './parse'

const DETAILS = 'E-mail reçu le 15/12 (ESSEC)\nDe : baby vc <x@y.z>\nObjet : Re: 2026 Tech Wrapped: IRL edition\n\nView this post on the web'

describe('V0.39 : la consigne d’un e-mail ne devient jamais le titre d’une tâche', () => {
  it('consigne par défaut (même coupée) → l’objet du mail', () => {
    expect(cleanTaskTitle('Jarvis crée une tâche à partir de cet e-mail (ce que je dois faire, avec la', DETAILS)).toBe('2026 Tech Wrapped: IRL edition')
    expect(cleanTaskTitle('crée une tâche à partir de cet e-mail (ce que je dois faire, avec la date limite si elle y est)', DETAILS)).toBe('2026 Tech Wrapped: IRL edition')
    expect(cleanTaskTitle('Jarvis trie cet e-mail', DETAILS)).toBe('2026 Tech Wrapped: IRL edition')
  })
  it('consigne avec précision → la précision', () => {
    expect(cleanTaskTitle('Jarvis crée une tâche à partir de cet e-mail : payer avant le 20', DETAILS)).toBe('Payer avant le 20')
  })
  it('sans objet connu → un titre neutre ; un vrai titre ne bouge pas', () => {
    expect(cleanTaskTitle('crée une tâche à partir de cet e-mail', '')).toBe('E-mail à traiter')
    expect(cleanTaskTitle('Réserver le train couchettes Bangkok → Chiang Mai', DETAILS)).toBe('Réserver le train couchettes Bangkok → Chiang Mai')
    expect(cleanTaskTitle('Répondre au mail de Sophie', DETAILS)).toBe('Répondre au mail de Sophie')
    expect(cleanTaskTitle('Crée une tâche pour appeler le plombier')).toBe('Appeler le plombier')
  })
})
