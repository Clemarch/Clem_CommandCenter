import { describe, expect, it, vi } from 'vitest'
import type { Note, Project, Task } from '../db/types'
import { canReply, draftReply, localReply, replyAddress, replyMailto, replySubject } from './mailReply'
import { findMeetingNote, meetingNoteDraft, meetingNoteTitle } from './notes/meeting'
import { projectPushes, planPushes, PUSH_DEFAULT } from './push'
import { LONG_NOTE_WORDS, triageNote } from './notes/triage'

const note = (id: string, over: Partial<Note>): Note => ({ id, title: '', body: '', tags: [], attachmentIds: [], keywords: [], createdAt: '', updatedAt: '', ...over }) as Note
const task = (id: string, over: Partial<Task>): Task => ({ id, title: id, status: 'active', kind: 'task', importance: 1, snoozeCount: 0, createdAt: '', updatedAt: '', ...over }) as Task
const finnois = { id: 'th', name: 'Finlande', emoji: '✈️', status: 'active', description: '', order: 0, createdAt: '', updatedAt: '', targetDate: new Date(2026, 11, 20).toISOString(), stages: [{ id: 's', name: 'Vanha Rauma' }] } as Project

describe('V0.36 : répondre à un e-mail', () => {
  const lea = { from: 'Léa Martin <lea@exemple.fr>', subject: 'Projet de groupe', cat: 'personne' as const }
  it('trouve l’adresse, refuse les robots et les newsletters', () => {
    expect(replyAddress(lea.from)).toBe('lea@exemple.fr')
    expect(replyAddress('lea@exemple.fr')).toBe('lea@exemple.fr')
    expect(canReply(lea)).toBe(true)
    expect(canReply({ from: 'FlixBus <noreply@flixbus.fr>', cat: 'action' })).toBe(false)
    expect(canReply({ from: 'Ventes <news@ventes.fr>', cat: 'newsletter' })).toBe(false)
  })
  it('prépare l’app Mail : destinataire, « Re: » une seule fois, texte encodé', () => {
    expect(replySubject('Re: Projet')).toBe('Re: Projet')
    const url = replyMailto(lea, 'Ok pour mardi & merci')!
    expect(url.startsWith('mailto:lea@exemple.fr?subject=Re%3A%20Projet%20de%20groupe&body=')).toBe(true)
    expect(decodeURIComponent(url.split('body=')[1])).toBe('Ok pour mardi & merci')
  })
  it('rédige avec Haiku (fonction « reponse-mail »), et sans IA donne une trame', async () => {
    const fetchImpl = vi.fn(async (_u: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body)) as { feature: string; tier: string; messages: Array<{ content: string }> }
      expect(b).toMatchObject({ feature: 'reponse-mail', tier: 'fast' })
      expect(b.messages[1].content).toContain('Consigne pour la réponse : ok pour mardi')
      return new Response(JSON.stringify({ content: 'Salut Léa,\n\nOk pour mardi !\n\nÀ plus,' }))
    })
    const r = await draftReply({ url: 'https://box', token: 't' }, lea, 'On se voit mardi ?', 'ok pour mardi', fetchImpl as unknown as typeof fetch)
    expect(r).toEqual({ text: 'Salut Léa,\n\nOk pour mardi !\n\nÀ plus,', ai: true })
    expect(await draftReply(null, lea, '', 'ok pour mardi')).toEqual({ text: localReply(lea, 'ok pour mardi'), ai: false })
    expect(localReply(lea)).toBe('Bonjour Léa,\n\n[à compléter]\n\nBelle journée,')
  })
})

describe('V0.36 : note de rendez-vous', () => {
  const ev = { id: 'e1', title: 'Point massage Vanha Rauma', start: new Date(2026, 11, 16, 14).toISOString(), end: new Date(2026, 11, 16, 15).toISOString(), location: 'Sauna Luna Spa' }
  it('modèle réunion, quand et où, rangée dans le projet deviné', () => {
    const d = meetingNoteDraft(ev, { projects: [finnois] })
    expect(d.title).toBe('Point massage Vanha Rauma · 16 déc.')
    expect(d.body).toMatch(/^\*\*Quand :\*\* mercredi 16 décembre, 14h00 – 15h00\n\*\*Où :\*\* Sauna Luna Spa/)
    expect(d.body).toContain('## Décisions')
    expect(d.projectId).toBe('th')
  })
  it('même rendez-vous, même note', () => {
    const n = note('n', { title: meetingNoteTitle(ev) })
    expect(findMeetingNote(ev, [note('x', { title: 'Autre' }), n])?.id).toBe('n')
  })
})

describe('V0.36 : fin de projet', () => {
  const tasks = [task('Réserver le train', { projectId: 'th' }), task('Valise', { projectId: 'th', status: 'done' })]
  it('prévient 3 jours avant à 9h, avec ce qui reste', () => {
    const now = new Date(2026, 11, 16, 20)
    const [p] = projectPushes([finnois], tasks, now, new Date(now.getTime() + 36 * 3600e3))
    expect(p).toMatchObject({ title: '✈️ Finlande : fin dans 3 jours', body: '1 tâche encore ouverte : Réserver le train', url: '?go=project&id=th' })
    expect(new Date(p.at).getHours()).toBe(9)
  })
  it('le lendemain de la fin, le bilan ; rien pour un projet clos', () => {
    const now = new Date(2026, 11, 20, 22)
    const items = planPushes({ events: [], tasks, projects: [finnois], briefing: () => '', digest: () => '', conflicts: () => [] }, { ...PUSH_DEFAULT, on: true, digest: false }, now)
    expect(items.map((i) => i.title)).toEqual(['✈️ Finlande est terminé : le bilan'])
    expect(items[0].body).toBe('1 tâche faite, 1 ouverte (Réserver le train). Clos le projet ou repousse la fin.')
    expect(projectPushes([{ ...finnois, status: 'done' }], tasks, now, new Date(now.getTime() + 36 * 3600e3))).toEqual([])
  })
})

describe('V0.36 : résumé des notes longues', () => {
  it('propose un résumé au-delà de 250 mots, plus une fois résumée', () => {
    const long = Array.from({ length: LONG_NOTE_WORDS + 5 }, (_, i) => `mot${i}`).join(' ')
    expect(triageNote(note('a', { body: long }), [], { projects: [] }).long).toBe(LONG_NOTE_WORDS + 5)
    expect(triageNote(note('a', { body: `## Résumé (Jarvis)\n- x\n\n---\n\n${long}` }), [], { projects: [] }).long).toBeUndefined()
    expect(triageNote(note('a', { body: 'court' }), [], { projects: [] }).long).toBeUndefined()
  })
})
