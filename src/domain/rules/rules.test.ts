import { describe, expect, it } from 'vitest'
import type { Task } from '../../db/types'
import { applyMatrixRules, quietUntil, threadGauges, threadOfDay, sectionOf, setImportance, urgencyFromDates, nudgeProfile, threadIsDue, compareTasks } from './matrix'
import { applySnooze, shouldGhost, snoozeTarget } from './snooze'
import { nextOccurrence, buildNextOccurrence } from './recurrence'
import { computeLinks } from './linking'
import { suggestTriage } from './inboxRules'

const NOW = new Date(2026, 11, 6, 10, 0) // 6 déc. 2026 10:00 locale

function task(p: Partial<Task> = {}): Task {
  return {
    id: 't1', kind: 'task', title: 'Test', status: 'active', importance: 0, importanceSource: 'rule',
    urgency: 0, urgencySource: 'rule', snoozeCount: 0, tags: [],
    createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), ...p,
  }
}

describe('matrice Important × Urgent', () => {
  it('une deadline obligatoire monte l’importance à 2 au moins', () => {
    const t = applyMatrixRules(task({ hardDeadline: new Date(2026, 11, 20).toISOString() }), NOW)
    expect(t.importance).toBe(2)
    expect(t.urgency).toBe(1) // une échéance lointaine reste « Bientôt »
  })
  it('urgence calculée depuis l’échéance : < 24 h → 3, < 72 h → 2, plus loin → 1', () => {
    expect(urgencyFromDates({ hardDeadline: new Date(2026, 11, 7, 8).toISOString() }, NOW)).toBe(3)
    expect(urgencyFromDates({ hardDeadline: new Date(2026, 11, 8, 18).toISOString() }, NOW)).toBe(2)
    expect(urgencyFromDates({ hardDeadline: new Date(2026, 11, 11).toISOString() }, NOW)).toBe(1)
    expect(urgencyFromDates({ hardDeadline: new Date(2026, 11, 30).toISOString() }, NOW)).toBe(1)
    expect(urgencyFromDates({ hardDeadline: new Date(2026, 11, 1).toISOString() }, NOW)).toBe(3)
  })
  it('ne baisse JAMAIS l’importance, même posée par une règle', () => {
    const t = applyMatrixRules(task({ importance: 3, importanceSource: 'rule' }), NOW)
    expect(t.importance).toBe(3)
    const user = applyMatrixRules(setImportance(task(), 3), NOW)
    expect([user.importance, user.importanceSource]).toEqual([3, 'user'])
  })
  it('ne touche pas une urgence posée par l’utilisateur', () => {
    const t = task({ urgency: 3, urgencySource: 'user', hardDeadline: new Date(2027, 0, 1).toISOString() })
    expect(applyMatrixRules(t, NOW).urgency).toBe(3)
  })
  it('16 cases : profil de relance et tri par pression', () => {
    expect(nudgeProfile({ importance: 3, urgency: 3 }).priority).toBe('high')
    expect(nudgeProfile({ importance: 2, urgency: 1 }).priority).toBe('medium')
    expect(nudgeProfile({ importance: 1, urgency: 2 }).priority).toBe('low')
    expect(nudgeProfile({ importance: 1, urgency: 1 }).label).toBe('Relance légère')
    const a = task({ id: 'a', importance: 3, urgency: 1 })
    const b = task({ id: 'b', importance: 1, urgency: 3 })
    expect([b, a].sort(compareTasks)[0].id).toBe('a')
  })
  it('fil continu : remonte seulement après N jours sans séance', () => {
    const th = task({ kind: 'thread', nudgeEveryDays: 7, lastSessionAt: new Date(2026, 11, 1).toISOString() })
    expect(threadIsDue(th, NOW)).toBe(false)
    expect(sectionOf(th, NOW)).toBe('threadsIdle')
    const old = { ...th, lastSessionAt: new Date(2026, 10, 20).toISOString() }
    expect(sectionOf(old, NOW)).toBe('threads')
    expect(applyMatrixRules({ ...old, hardDeadline: new Date(2026, 11, 6, 12).toISOString() }, NOW).urgency).toBe(0)
  })
  it('fils : jauges triées par retard, et un fil du jour différent chaque jour', () => {
    const th = (id: string, day: number, every: number, p: Partial<Task> = {}) => task({ id, kind: 'thread', nudgeEveryDays: every, lastSessionAt: new Date(2026, 11, day, 18).toISOString(), ...p })
    const g = threadGauges([th('ok', 5, 10), th('a', 3, 3), th('b', 1, 1), th('snz', 1, 1, { dueAt: new Date(2026, 11, 9, 9).toISOString() }), th('fini', 1, 1, { status: 'done' })], NOW)
    expect(g.map((x) => [x.task.id, x.late, x.days])).toEqual([['b', true, 5], ['a', true, 3], ['ok', false, 1], ['snz', false, 5]])
    expect(g[2].fill).toBeCloseTo(0.1)
    const days = [0, 1, 2, 3].map((i) => threadOfDay(g, new Date(2026, 11, 6 + i, 10))!.task.id)
    expect(new Set(days.slice(0, 2)).size).toBe(2)
    expect(days.slice(2)).toEqual(days.slice(0, 2))
    expect(threadOfDay(g.filter((x) => !x.late), NOW)).toBeUndefined()
  })
  it('une échéance lointaine n’est pas « aujourd’hui » : elle remonte 3, 7 ou 14 jours avant selon l’importance', () => {
    const jan31 = new Date(2027, 0, 31, 12).toISOString()
    const far = (p: Partial<Task>) => task({ hardDeadline: jan31, urgency: 1, ...p })
    for (const importance of [0, 1, 2, 3] as const) expect(sectionOf(far({ importance }), NOW)).toBe('planned')
    expect([1, 2, 3].map((i) => quietUntil(far({ importance: i as 1 | 2 | 3 }), NOW)!.getDate())).toEqual([28, 24, 17])
    // La veille elle est encore « Bientôt », le jour dit elle est là
    expect(sectionOf(far({ importance: 1 }), new Date(2027, 0, 27, 10))).toBe('soon')
    expect(sectionOf(far({ importance: 1 }), new Date(2027, 0, 28, 0, 0))).toBe('today')
    expect(sectionOf(far({ importance: 2 }), new Date(2027, 0, 24, 9))).toBe('today')
    // Passée, elle reste visible ; une urgence haute ou un report arrivé à terme passent devant la règle
    expect(sectionOf(far({ importance: 1 }), new Date(2027, 1, 2))).toBe('today')
    expect(sectionOf(far({ importance: 1, urgency: 2, urgencySource: 'user' }), NOW)).toBe('today')
    expect(sectionOf(far({ importance: 1, dueAt: new Date(2026, 11, 6, 9).toISOString() }), NOW)).toBe('today')
    // Fenêtre future : même règle ; fenêtre ouverte : visible
    expect(sectionOf(task({ importance: 1, urgency: 1, windowStart: jan31 }), NOW)).toBe('planned')
    expect(sectionOf(applyMatrixRules(task({ windowStart: new Date(2026, 11, 1).toISOString(), windowEnd: jan31 }), NOW), NOW)).toBe('today')
  })
  it('range les tâches dans les bonnes sections', () => {
    expect(sectionOf(task({ importance: 2, urgency: 2 }), NOW)).toBe('now')
    expect(sectionOf(task({ importance: 1, urgency: 3 }), NOW)).toBe('now')
    expect(sectionOf(task({ importance: 2 }), NOW)).toBe('today')
    expect(sectionOf(task({ importance: 1 }), NOW)).toBe('today')
    expect(sectionOf(task(), NOW)).toBe('soon')
    expect(sectionOf(task({ dueAt: new Date(2026, 11, 6, 15).toISOString() }), NOW)).toBe('today')
    expect(sectionOf(task({ dueAt: new Date(2026, 11, 8).toISOString() }), NOW)).toBe('soon')
    expect(sectionOf(task({ dueAt: new Date(2026, 11, 30).toISOString() }), NOW)).toBe('planned')
    expect(sectionOf(task({ status: 'drift' }), NOW)).toBe('drift')
    expect(sectionOf(task({ status: 'ghost' }), NOW)).toBe('hidden')
  })
})

describe('reports', () => {
  it('calcule +1h, Demain 9 h, Plus tard (J+3 9 h)', () => {
    expect(snoozeTarget('+1h', NOW).getHours()).toBe(11)
    const tom = snoozeTarget('tomorrow', NOW)
    expect([tom.getDate(), tom.getHours()]).toEqual([7, 9])
    const later = snoozeTarget('later', NOW)
    expect([later.getDate(), later.getHours()]).toEqual([9, 9])
  })
  it('compte les reports et fait dériver une tâche ni importante ni urgente au 3e', () => {
    let t = task()
    for (let i = 0; i < 2; i++) t = applySnooze(t, 'tomorrow', NOW).task
    expect(t.status).toBe('active')
    const r = applySnooze(t, 'tomorrow', NOW)
    expect(r.task.snoozeCount).toBe(3)
    expect(r.drifted).toBe(true)
    expect(r.task.status).toBe('drift')
  })
  it('une tâche importante ne dérive jamais, et propose de la découper au 5e report', () => {
    let t = task({ importance: 2, importanceSource: 'user' })
    let ask = false
    for (let i = 0; i < 5; i++) { const r = applySnooze(t, '+1h', NOW); t = r.task; ask = r.askSplit }
    expect(t.status).toBe('active')
    expect(ask).toBe(true)
  })
  it('archive en douceur une tâche seulement urgente dont la fenêtre est passée', () => {
    const t = task({ urgency: 2, windowEnd: new Date(2026, 11, 5).toISOString() })
    expect(shouldGhost(t, NOW)).toBe(true)
    expect(shouldGhost({ ...t, importance: 2 }, NOW)).toBe(false)
  })
})

describe('récurrences', () => {
  it('fixe : saute les occurrences manquées sans les empiler', () => {
    const scheduled = new Date(2026, 11, 1, 9)
    const next = nextOccurrence({ mode: 'fixed', every: 1, unit: 'day' }, scheduled, NOW)
    expect([next.getDate(), next.getHours()]).toEqual([7, 9])
  })
  it('fixe mensuel : le 31 tombe au dernier jour du mois sans dériver', () => {
    const jan31 = new Date(2027, 0, 31, 9)
    const feb = nextOccurrence({ mode: 'fixed', every: 1, unit: 'month' }, jan31, new Date(2027, 0, 31, 12))
    expect([feb.getMonth(), feb.getDate()]).toEqual([1, 28])
    const mar = nextOccurrence({ mode: 'fixed', every: 1, unit: 'month' }, jan31, new Date(2027, 1, 28, 12))
    expect([mar.getMonth(), mar.getDate()]).toEqual([2, 31])
  })
  it('après validation : date réelle + délai, à l’heure d’origine', () => {
    const next = nextOccurrence({ mode: 'afterCompletion', every: 2, unit: 'week' }, new Date(2026, 10, 1, 18, 30), NOW)
    expect([next.getMonth(), next.getDate(), next.getHours(), next.getMinutes()]).toEqual([11, 20, 18, 30])
  })
  it('construit l’occurrence suivante avec le même seriesId et un compteur remis à zéro', () => {
    const t = task({ recurrence: { mode: 'afterCompletion', every: 3, unit: 'day' }, seriesId: 's1', snoozeCount: 4, dueAt: new Date(2026, 11, 5, 9).toISOString() })
    const n = buildNextOccurrence(t, NOW, 'n1')
    expect(n.seriesId).toBe('s1')
    expect(n.snoozeCount).toBe(0)
    expect(new Date(n.dueAt!).getDate()).toBe(9)
  })
})

describe('auto-liaison des notes', () => {
  it('relie par mention exacte et par similarité', () => {
    const links = computeLinks(
      { type: 'note', id: 'n1', name: 'Idées vacances', text: 'Partir en Bretagne, randonnée côtière et escalade près de Crozon.' },
      [
        { type: 'note', id: 'n2', name: 'Escalade', text: 'Les falaises de Crozon pour grimper en escalade.' },
        { type: 'note', id: 'n3', name: 'Recette', text: 'Tarte aux pommes et cannelle.' },
        { type: 'resolution', id: 'r1', name: 'Sport', text: 'Course, escalade' },
      ],
    )
    const ids = links.map((l) => l.toId)
    expect(ids).toContain('n2')
    expect(ids).not.toContain('n3')
  })
})

describe('suggestions d’Inbox', () => {
  const ctx = {
    lists: [{ id: 'L1', slug: 'courses', name: 'Courses' }, { id: 'L2', slug: 'cadeaux-inoushka', name: 'Cadeaux Inoushka' }],
    resolutions: [{ id: 'R1', slug: 'sport', name: 'Sport' }, { id: 'R2', slug: 'lecture', name: 'Lecture' }, { id: 'R3', slug: 'culture', name: 'Culture' }, { id: 'R4', slug: 'liens-proches', name: 'Liens & Proches' }],
  }
  it.each([
    ['Acheter du lait', 'list', 'L1'],
    ['Offrir un livre à Inoushka', 'list', 'L2'],
    ['Escalade ce soir 2h', 'resolution', 'R1'],
    ['Vu Anora au cinéma', 'resolution', 'R3'],
    ['Appelé Julie hier soir', 'resolution', 'R4'],
    ['courses : lait, œufs', 'list', 'L1'],
  ])('« %s » → %s', (text, target, ref) => {
    const s = suggestTriage({ kind: 'text', text }, ctx)
    expect(s?.target).toBe(target)
    expect(s?.refId).toBe(ref)
  })
  // V0.47.2 : sans signal net, pas de bouton bleu (avant : « Cadeaux Inoushka » dès qu'on parlait d'elle ou de Noël)
  it.each([
    'Appeler le garagiste',
    'Réserver le resto avec Inoushka samedi',
    'Préparer le repas de Noël chez mes parents',
    'Anniversaire de Paul le 3 janvier',
    'Cafe Chill à Ella : rooftop, curry délicieux. Prévoir du liquide, train Kandy–Ella en 2e classe.',
    'Prendre rendez-vous chez le dentiste',
    'Vu le plombier pour la fuite',
    'Offrir des fleurs à maman',
    'idée cadeau pour Paul',
  ])('« %s » → aucune suggestion', (text) => {
    expect(suggestTriage({ kind: 'text', text }, ctx)).toBeUndefined()
  })
  it('une liste nommée est proposée', () => {
    const c = { ...ctx, lists: [...ctx.lists, { id: 'L3', slug: 'reco-thai', name: 'Recommandations Thaïlande' }] }
    expect(suggestTriage({ kind: 'text', text: 'Restaurant Khao Soi Mae Manee, à mettre dans recommandations Thaïlande' }, c)?.refId).toBe('L3')
  })
  it('un lien seul → note', () => {
    expect(suggestTriage({ kind: 'link', text: 'https://exemple.fr/article', url: 'https://exemple.fr/article' }, ctx)?.target).toBe('note')
  })
})
