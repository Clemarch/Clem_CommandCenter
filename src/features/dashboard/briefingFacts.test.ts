import { describe, expect, it } from 'vitest'
import type { Task } from '../../db/types'
import { dayReview, radar } from '../../domain/rules/dashboard'
import { briefingFacts } from './DashboardView'

describe('V0.58 : l’accueil parle de la tâche, pas de son sujet', () => {
  it('« Réserver le bus » en retard est envoyé à l’IA comme une tâche pas terminée', () => {
    const now = new Date('2026-12-23T15:48:00')
    const at = '2026-12-20T08:00:00.000Z'
    const task = { id: 't', title: 'Réserver le bus Green Bus du 24', details: '', kind: 'task', status: 'active', importance: 3, urgency: 3, hardDeadline: '2026-12-22T12:00:00', snoozeCount: 0, tags: [], createdAt: at, updatedAt: at } as unknown as Task
    const r = radar({ tasks: [task], projects: [], resolutions: [], entries: [], now })
    const facts = briefingFacts('day', [task], { items: [], free: [] } as never, r, dayReview([task], [], [], now), 0, now)
    expect(facts).toContain('Tâches à faire en priorité : « Réserver le bus Green Bus du 24 »')
    expect(facts).toContain('la tâche « Réserver le bus Green Bus du 24 » n’est pas terminée : deadline passée depuis hier')
  })
})
