import { describe, expect, it } from 'vitest'
import { matchMail, snoozeChoices, swipeActions, type MailMsg } from './mail'

const m: MailMsg = { id: '1', acc: 'imap', box: 'La Poste', at: '', from: 'Banque Exemple <info@banque.example>', sender: 'banque.example', subject: 'Votre relevé de décembre', snippet: 'Échéance du prêt', kind: 'jarvis', cat: 'action', seen: false, state: 'new' }

describe('V0.32 : recherche et balayages des e-mails', () => {
  it('cherche sans accents ni majuscules, tous les mots', () => {
    expect(matchMail(m, 'banque releve')).toBe(true)
    expect(matchMail(m, 'ECHEANCE')).toBe(true)
    expect(matchMail(m, 'la poste')).toBe(true)
    expect(matchMail(m, 'releve impots')).toBe(false)
    expect(matchMail(m, '  ')).toBe(true)
  })
  it('balayages selon l’onglet', () => {
    expect(swipeActions('todo')).toEqual({ left: 'archive', right: 'toRead' })
    expect(swipeActions('aside')).toEqual({ left: 'archive', right: 'toInbox' })
    expect(swipeActions('done')).toEqual({})
  })

  it('V0.33 : choix de report selon le moment', () => {
    const tue = snoozeChoices(new Date('2026-12-15T10:00:00'))
    expect(tue.map((c) => c.label)).toEqual(['Ce soir', 'Demain matin', 'Lundi', 'Ce week-end', 'Dans une semaine'])
    expect(new Date(tue[2].until).getDay()).toBe(1)
    expect(new Date(tue[3].until).getDay()).toBe(6)
    const sunEvening = snoozeChoices(new Date('2026-12-13T20:00:00'))
    expect(sunEvening.map((c) => c.label)).toEqual(['Demain matin', 'Dans une semaine'])
  })
})
