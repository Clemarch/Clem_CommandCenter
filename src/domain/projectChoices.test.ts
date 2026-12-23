import { describe, expect, it } from 'vitest'
import type { List, ListItem, Note, Project, Task } from '../db/types'
import { projectChoices } from './projectGuess'
import { retargetCommands, planProject } from './jarvis/inbox'
import type { Command } from './jarvis/parse'

const project = (id: string, name: string) => ({ id, name, status: 'active', description: '', order: 0, createdAt: '', updatedAt: '' }) as Project
const note = (projectId: string, body: string) => ({ id: `n${body.length}${projectId}`, title: '', body, projectId, tags: [], attachmentIds: [], keywords: [], createdAt: '', updatedAt: '' }) as unknown as Note
const data = {
  projects: [project('th', 'Thaïlande'), project('la', 'Laos'), project('lo', 'Loisirs')],
  notes: [note('th', 'Bangkok, Chiang Mai, temples, marchés de nuit, slow boat vers la frontière'), note('la', 'Luang Prabang, slow boat sur le Mékong, Pakbeng'), note('lo', 'Dessin, aquarelle, croquis au crayon')],
  tasks: [] as Task[], lists: [] as List[], listItems: [] as ListItem[],
}

describe('V0.60 : plusieurs projets possibles quand ce n’est pas sûr', () => {
  it('un sujet partagé par deux projets : les deux sont proposés, aucun n’est imposé', () => {
    const r = projectChoices('Traverser la frontière par le Mékong', data)
    expect(r.sure).toBe(false)
    expect(r.choices.map((c) => c.project.id).sort()).toEqual(['la', 'th'])
  })
  it('un projet clair passe en premier, marqué sûr', () => {
    const r = projectChoices('Croquis au crayon et aquarelle de Luang Prabang', data)
    expect(r.choices.length).toBeGreaterThanOrEqual(1)
    expect(r.choices.length).toBeLessThanOrEqual(3)
    const pk = projectChoices('Pakbeng et Luang Prabang', data)
    expect(pk.sure).toBe(true)
    expect(pk.choices[0].project.id).toBe('la')
  })
  it('rien de commun : aucune proposition', () => {
    expect(projectChoices('Acheter du pain', data).choices).toEqual([])
  })
})

describe('V0.60 : changer le projet d’une proposition de Jarvis', () => {
  const plan: Command[] = [
    { kind: 'project', name: 'Dessin' },
    { kind: 'note', title: 'Requin en 5 traits', body: 'x', tags: [], newProject: true },
    { kind: 'list', name: 'Tutos dessin', newProject: true },
    { kind: 'task', title: 'Acheter un feutre', tags: [], projectId: 'th' },
  ]
  it('vers un projet existant : le projet à créer disparaît, ce qui allait dedans suit', () => {
    expect(planProject(plan)).toEqual({ newName: 'Dessin' })
    const out = retargetCommands(plan, { id: 'lo' })
    expect(out.some((c) => c.kind === 'project')).toBe(false)
    expect(out.find((c) => c.kind === 'note')).toMatchObject({ projectId: 'lo' })
    expect(out.find((c) => c.kind === 'note')).not.toHaveProperty('newProject')
    expect(out.find((c) => c.kind === 'list')).toMatchObject({ projectId: 'lo' })
    // une tâche déjà rangée ailleurs ne bouge pas
    expect(out.find((c) => c.kind === 'task')).toMatchObject({ projectId: 'th' })
  })
  it('vers un nouveau projet', () => {
    const out = retargetCommands([{ kind: 'note', title: 'a', body: 'b', tags: [], projectId: 'lo' }], { newName: 'Dessin' })
    expect(out[0]).toEqual({ kind: 'project', name: 'Dessin' })
    expect(out[1]).toMatchObject({ newProject: true })
    expect(out[1]).not.toHaveProperty('projectId')
  })
  it('une proposition sans projet : tout va dans celui choisi', () => {
    const out = retargetCommands([{ kind: 'note', title: 'a', body: 'b', tags: [] }], { id: 'lo' })
    expect(out[0]).toMatchObject({ projectId: 'lo' })
  })
})
