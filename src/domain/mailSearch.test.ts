import { describe, expect, it } from 'vitest'
import { matchMail, swipeActions, type MailMsg } from './mail'

const m: MailMsg = { id: '1', acc: 'imap', box: 'La Poste', at: '', from: 'Société Générale <info@sg.fr>', sender: 'sg.fr', subject: 'Votre relevé de décembre', snippet: 'Échéance du prêt', kind: 'jarvis', cat: 'action', seen: false, state: 'new' }

describe('V0.32 : recherche et balayages des e-mails', () => {
  it('cherche sans accents ni majuscules, tous les mots', () => {
    expect(matchMail(m, 'societe releve')).toBe(true)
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
})
