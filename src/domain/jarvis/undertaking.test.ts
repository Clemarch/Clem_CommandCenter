import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CockpitDB } from '../../db/schema'
import * as A from '../actions'
import { parseAiReply } from './ai'
import { runJarvis } from './run'
import { asProject, isUndertaking } from './undertaking'

const NOW = new Date(2027, 2, 9, 10, 0)

describe('V1.02 : un apprentissage est un projet, pas une tâche', () => {
  it.each([
    'Débuter la guitare', 'Apprendre le finnois', 'Apprendre à nager', 'Me mettre à la poterie', 'Se remettre au sport', 'M’initier à l’aquarelle', 'Progresser en photo', 'Commencer le piano',
    'Reprendre la course à pied', 'Maîtriser le montage vidéo', 'Devenir bilingue en espagnol', 'Me lancer dans la couture', 'Préparer un marathon', 'Courir un semi-marathon', 'Écrire un roman', 'Lancer mon podcast', 'M’améliorer aux échecs', 'Apprendre la langue des signes',
  ])('projet : %s', (t) => { expect(isUndertaking(t)).toBe(true) })

  it.each([
    'Commencer le rapport', 'Démarrer la machine', 'Reprendre rendez-vous chez le dentiste', 'Reprendre le dossier de Paul', 'Apprendre ma leçon d’histoire', 'Apprendre les verbes irréguliers', 'Apprendre par cœur le poème', 'Apprendre mon texte',
    'Apprendre à Camille à nager', 'Acheter une guitare', 'Réserver un cours de poterie', 'Préparer le dîner', 'Lancer une lessive', 'Écrire à Karim', 'Découvrir le nouveau resto', 'Créer un compte', 'Faire un peu de vaisselle', 'Ouvrir un compte', 'Se mettre d’accord avec Paul', 'Me mettre à jour des impôts', 'Me lancer un rappel', 'Commencer la déclaration', 'Réviser la guitare',
  ])('tâche : %s', (t) => { expect(isUndertaking(t)).toBe(false) })

  it('une séance, un rappel, un projet choisi ou le mot « tâche » : elle reste une tâche', () => {
    const c = { kind: 'task' as const, title: 'Apprendre la guitare', tags: [] }
    const at = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString()
    expect(asProject(c, 'il faut apprendre la guitare', NOW)).toEqual({ kind: 'project', name: 'Apprendre la guitare' })
    expect(asProject({ ...c, hardDeadline: at(120), details: 'Pour jouer avec Karim' }, 'x', NOW)).toEqual({ kind: 'project', name: 'Apprendre la guitare', targetDate: at(120), description: 'Pour jouer avec Karim' })
    for (const x of [{ dueAt: at(2) }, { hardDeadline: at(4) }, { durationMin: 30 }, { projectId: 'p' }, { newProject: true }, { thread: true }]) expect(asProject({ ...c, ...x }, 'x', NOW).kind).toBe('task')
    expect(asProject(c, 'crée une tâche apprendre la guitare', NOW).kind).toBe('task')
    expect(asProject(c, 'rappelle-moi d’apprendre la guitare', NOW).kind).toBe('task')
  })

  it('l’IA écrit une tâche : le projet est proposé à la place', () => {
    const p = parseAiReply(JSON.stringify({ actions: [{ type: 'task', title: 'Débuter la poterie', importance: 1 }, { type: 'task', title: 'Acheter de la terre' }], confidence: 0.9 }), { L: [], I: [], R: [], P: [], T: [], N: [], E: [], D: [], G: [], X: [], C: [] } as never, NOW, undefined, 'je veux débuter la poterie, et acheter de la terre')
    expect(p.commands.map((c) => c.kind)).toEqual(['project', 'task'])
    expect(p.summary).toContain('Projet : Débuter la poterie')
  })

  describe('dans l’app', () => {
    let db: CockpitDB
    beforeEach(() => { db = new CockpitDB(`und-${Math.random()}`); A.useDb(db) })
    afterEach(async () => { await db.delete() })
    const open = async () => ({ projects: (await db.projects.filter((p) => !p.deletedAt).toArray()).map((p) => p.name), tasks: (await db.tasks.filter((t) => !t.deletedAt).toArray()).map((t) => t.title) })

    it('barre du Cockpit : un projet, annulable, et « non, une tâche » le corrige', async () => {
      const r = await runJarvis('me mettre à la poterie', { fallback: 'task' })
      expect(r.message).toBe('Projet créé : Me mettre à la poterie')
      const fix = await runJarvis('non, c’est une tâche')
      expect(fix.ok).toBe(true)
      expect(await open()).toEqual({ projects: [], tasks: ['Me mettre à la poterie'] })
      await fix.undo!()
      expect(await open()).toEqual({ projects: ['Me mettre à la poterie'], tasks: [] })
      await r.undo!()
      expect(await open()).toEqual({ projects: [], tasks: [] })
    })
  })
})
