import { describe, expect, it } from 'vitest'
import { parseCommand, stripWake, isJarvisText, type Ctx } from './parse'
import { findDate } from './dates'

const now = new Date('2026-12-06T10:00:00') // dimanche
const ctx: Ctx = {
  lists: [{ id: 'L1', name: 'Courses', slug: 'courses' }, { id: 'L2', name: 'Cadeaux Inoushka', slug: 'cadeaux-inoushka' }, { id: 'L3', name: 'Valise roadtrip', slug: 'valise-roadtrip' }],
  listItems: [{ id: 'I1', listId: 'L1', text: 'Lait' }, { id: 'I2', listId: 'L1', text: 'Pain complet' }],
  resolutions: [
    { id: 'R0', name: 'Le Fil du Cockpit', slug: 'fil-du-cockpit', description: '', autoTrack: 'appUsage' },
    { id: 'R1', name: 'Sport', slug: 'sport', description: 'Course, escalade…' },
    { id: 'R2', name: 'Culture', slug: 'culture', description: 'Cinéma, théâtre, musées…' },
    { id: 'R3', name: 'Liens & Proches', slug: 'liens-proches', description: 'Contacter ou voir les personnes' },
    { id: 'R4', name: 'Lecture', slug: 'lecture', description: 'Livres, articles longs…' },
  ],
  projects: [{ id: 'P1', name: 'Roadtrip Asie 26-27' }],
  tasks: [
    { id: 'T1', title: 'Appeler le plombier', kind: 'task' },
    { id: 'T2', title: 'Réserver le vol pour Bangkok', kind: 'task' },
    { id: 'T3', title: 'Trier les photos', kind: 'thread' },
    { id: 'T4', title: 'Déclarer les impôts', kind: 'task' },
  ],
}
const p = (t: string) => parseCommand(t, ctx, now)

describe('Jarvis : mot d’appel', () => {
  it('reconnaît et retire « Jarvis »', () => {
    expect(isJarvisText('Jarvis, ajoute du lait')).toBe(true)
    expect(isJarvisText('jarvis ajoute du lait')).toBe(true)
    expect(isJarvisText('Acheter du lait')).toBe(false)
    expect(stripWake('Jarvis, ajoute du lait aux courses s’il te plaît')).toBe('ajoute du lait aux courses')
  })
})

describe('Jarvis : listes', () => {
  it('ajoute un ou plusieurs éléments', () => {
    expect(p('Ajoute du lait aux courses')).toEqual({ kind: 'listAdd', listId: 'L1', items: ['Lait'] })
    expect(p('Jarvis, rajoute des œufs, du beurre et de la farine à la liste de courses')).toEqual({ kind: 'listAdd', listId: 'L1', items: ['Œufs', 'Beurre', 'Farine'] })
    expect(p('mets un livre de cuisine dans cadeaux inoushka')).toEqual({ kind: 'listAdd', listId: 'L2', items: ['Livre de cuisine'] })
    expect(p('Valise roadtrip : crème solaire, adaptateur')).toEqual({ kind: 'listAdd', listId: 'L3', items: ['Crème solaire', 'Adaptateur'] })
  })
  it('coche un élément de liste', () => {
    expect(p("J'ai acheté le lait")).toEqual({ kind: 'listCheck', itemId: 'I1' })
    expect(p('coche pain complet dans les courses')).toEqual({ kind: 'listCheck', itemId: 'I2' })
  })
})

describe('Jarvis : tâches', () => {
  it('crée une tâche datée', () => {
    const c = p('Rappelle-moi d’appeler Paul demain à 18h')
    expect(c).toMatchObject({ kind: 'task', title: 'Appeler Paul' })
    expect(new Date((c as { dueAt: string }).dueAt).toString()).toContain('Mon Dec 07 2026 18:00')
  })
  it('deadline, niveaux, tags et projet', () => {
    const c = p('il faut que je réserve l’hôtel à Hanoï avant le 20, c’est important #voyage pour le projet roadtrip asie')
    expect(c).toMatchObject({ kind: 'task', title: "Réserve l'hôtel à Hanoï", importance: 2, tags: ['voyage'], projectId: 'P1' })
    expect((c as { hardDeadline: string }).hardDeadline).toBeTruthy()
  })
  it('phrase avec une date = tâche implicite', () => {
    expect(p('appeler le garagiste vendredi')).toMatchObject({ kind: 'task', title: 'Appeler le garagiste' })
  })
  it('coche une tâche', () => {
    expect(p("J'ai fini de déclarer les impôts")).toEqual({ kind: 'complete', taskId: 'T4' })
    expect(p('plombier c’est fait')).toEqual({ kind: 'complete', taskId: 'T1' })
  })
  it('reporte une tâche', () => {
    expect(p('Reporte le plombier à demain')).toMatchObject({ kind: 'snooze', taskId: 'T1' })
    expect(p('repousse le vol pour Bangkok à plus tard')).toEqual({ kind: 'snooze', taskId: 'T2', to: 'later' })
    const c = p('décale les impôts à lundi')
    expect(c).toMatchObject({ kind: 'snooze', taskId: 'T4' })
    expect(new Date((c as { to: string }).to).getDay()).toBe(1)
  })
  it('fil continu', () => {
    expect(p('nouveau fil : apprendre le thaï')).toMatchObject({ kind: 'task', title: 'Apprendre le thaï', thread: true })
    expect(p("séance photos : album 2019")).toEqual({ kind: 'session', taskId: 'T3', note: 'Album 2019' })
    expect(p("j'ai avancé sur le tri des photos")).toMatchObject({ kind: 'session', taskId: 'T3' })
  })
})

describe('Jarvis : suivis, notes, projets', () => {
  it('+1 et synonymes', () => {
    expect(p('+1 sport')).toEqual({ kind: 'increment', resolutionId: 'R1', n: 1, comment: undefined })
    expect(p('+1 escalade en salle')).toMatchObject({ kind: 'increment', resolutionId: 'R1' })
    expect(p('+2 lecture')).toMatchObject({ kind: 'increment', resolutionId: 'R4', n: 2 })
    expect(p("j'ai fait de l'escalade")).toMatchObject({ kind: 'increment', resolutionId: 'R1' })
    expect(p('un point en culture')).toMatchObject({ kind: 'increment', resolutionId: 'R2' })
  })
  it('note', () => {
    expect(p('Note : idée cadeau pour Inoushka, un livre de cuisine thaï')).toMatchObject({ kind: 'note', title: 'Idée cadeau pour Inoushka, un livre de cuisine thaï' })
  })
  it('projet', () => {
    expect(p('nouveau projet déménagement')).toMatchObject({ kind: 'project', name: 'Déménagement' })
  })
  it('incompris → null', () => {
    expect(p('blablabla')).toBeNull()
    expect(p('quel temps fait-il ?')).toBeNull()
  })
})

describe('dates', () => {
  const d = (s: string) => findDate(s, now)!
  it('expressions courantes', () => {
    expect(d('demain 18h').date.toString()).toContain('Mon Dec 07 2026 18:00')
    expect(d('vendredi').date.getDay()).toBe(5)
    expect(d('dans 3 jours').date.getDate()).toBe(9)
    expect(d('le 20 décembre à 14h30').date.toString()).toContain('Dec 20 2026 14:30')
    expect(d('avant le 15').deadline).toBe(true)
    expect(d('le 1er').date.getMonth()).toBe(0)
    expect(d('après-demain matin').date.toString()).toContain('Tue Dec 08 2026 09:00')
    expect(findDate('rien ici', now)).toBeNull()
  })
})

describe('retours du 6 décembre', () => {
  it('« rappelle moi de mettre mes lentilles de vue demain matin 8h30 »', () => {
    const c = p('rappelle moi de mettre mes lentilles de vue demain matin 8h30')
    expect(c).toMatchObject({ kind: 'task', title: 'Mettre mes lentilles de vue' })
    expect(new Date((c as { dueAt: string }).dueAt).toString()).toContain('Mon Dec 07 2026 08:30')
  })
  it('suffixe absolu de la synchro prioritaire sur « demain »', () => {
    const c = p('rappelle moi de mettre mes lentilles demain matin 8h30 (le 09/12 à 07:45)')
    expect(c).toMatchObject({ kind: 'task', title: 'Mettre mes lentilles' })
    expect(new Date((c as { dueAt: string }).dueAt).toString()).toContain('Wed Dec 09 2026 07:45')
    expect(new Date(findDate('Mettre mes lentilles (le 07/12)', now)!.date).toString()).toContain('Mon Dec 07 2026 09:00')
  })
  it('relance et alarme', () => {
    expect(p('rappelle-moi de prendre le médicament à 21h avec relance 5 min après')).toMatchObject({ kind: 'task', title: 'Prendre le médicament', followUpMin: 5 })
    expect(p('réveil demain 7h avec alarme pour le train')).toMatchObject({ kind: 'task', alarm: true })
    expect(p('8h du soir appeler maman')).toMatchObject({ kind: 'task', title: 'Appeler maman' })
    expect(new Date((p('appeler maman 8h du soir') as { dueAt: string }).dueAt).getHours()).toBe(20)
  })
})
describe('niveaux dans la phrase', () => {
  it('« important et urgent » quitte le titre', () => {
    expect(p('appeler la banque mardi 10h, important et urgent')).toMatchObject({ title: 'Appeler la banque', importance: 2, urgency: 2 })
    expect(p('rappelle-moi de payer le loyer le 1er, c’est très important')).toMatchObject({ title: 'Payer le loyer', importance: 3 })
  })
})

describe('relances et nuit', () => {
  const ctx = { lists: [], listItems: [], resolutions: [], projects: [], tasks: [] }
  it('« rappel 5min après » devient une relance, « rappel 5 min avant » avance l’heure', async () => {
    const { parseCommand } = await import('./parse')
    const now = new Date(2026, 11, 6, 20, 0)
    const a = parseCommand('Mette lentilles de vue demain 8h30, rappel 5min après', ctx, now) as { title: string; followUpMin?: number; dueAt?: string }
    expect(a.title).toBe('Mette lentilles de vue')
    expect(a.followUpMin).toBe(5)
    const b = parseCommand('mettre lentilles demain 8h30 rappel 5 min avant', ctx, now) as { title: string; dueAt?: string }
    expect(b.title).toBe('Mettre lentilles')
    expect(new Date(b.dueAt!).getMinutes()).toBe(25)
    const c = parseCommand('rappelle moi dans 10 min de sortir le linge', ctx, now) as { followUpMin?: number; dueAt?: string }
    expect(c.followUpMin).toBeUndefined()
    expect(new Date(c.dueAt!).getMinutes()).toBe(10)
  })
  it('après minuit, « demain matin » veut dire ce matin', async () => {
    const { parseCommand } = await import('./parse')
    const night = new Date(2026, 11, 7, 1, 30)
    const t = parseCommand('rappelle moi de mettre mes lentilles demain matin 8h30', ctx, night) as { dueAt?: string }
    expect(new Date(t.dueAt!).getDate()).toBe(7)
    const day = parseCommand('rappelle moi de mettre mes lentilles demain matin 8h30', ctx, new Date(2026, 11, 7, 10)) as { dueAt?: string }
    expect(new Date(day.dueAt!).getDate()).toBe(8)
  })
})
