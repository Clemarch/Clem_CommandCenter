import { describe, expect, it } from 'vitest'
import { fallbackNote, fillContent, localCapture, splitCapture, titleFrom } from './capture'
import type { Ctx } from './parse'

const now = new Date('2026-12-07T10:00:00')
const ctx: Ctx = {
  lists: [{ id: 'L1', name: 'Courses', slug: 'courses' }], listItems: [], resolutions: [],
  projects: [{ id: 'P1', name: 'Thaïlande' }, { id: 'P2', name: 'Appartement Lyon' }],
  tasks: [], notes: [],
}
const grille = '| Trajet | Prix |\n| --- | --- |\n| Bangkok → Chiang Mai | 1 200 THB |'

describe('captures partagées', () => {
  it('découpe consigne et contenu', () => {
    expect(splitCapture(`Jarvis note ça pour la Thaïlande\n---\n${grille}`)).toEqual({ consigne: 'note ça pour la Thaïlande', contenu: grille })
    expect(splitCapture(`Jarvis\n---\nBonjour`)).toEqual({ consigne: '', contenu: 'Bonjour' })
    expect(splitCapture('Jarvis note : le code est 1234')).toBeNull()
    expect(splitCapture('note ça\n---\nx')).toBeNull()
  })
  it('« note ça pour la Thaïlande » : note dans le projet, contenu complet', () => {
    const c = localCapture({ consigne: 'note ça pour la Thaïlande', contenu: grille }, ctx, now)
    expect(c).toEqual({ kind: 'note', title: 'Trajet Prix', body: grille, projectId: 'P1', tags: [] })
  })
  it('titre donné dans la consigne', () => {
    expect(localCapture({ consigne: 'note les tarifs du train pour le projet Thaïlande', contenu: grille }, ctx, now))
      .toMatchObject({ kind: 'note', title: 'Les tarifs du train', projectId: 'P1' })
  })
  it('V0.48 : « garde », « range » ou un projet seul passent par l’IA (liste d’adresses et note d’astuces)', () => {
    expect(localCapture({ consigne: 'appartement Lyon', contenu: 'Bail signé' }, ctx, now)).toBeNull()
    expect(localCapture({ consigne: 'garde ça pour la Thaïlande', contenu: grille }, ctx, now)).toBeNull()
    expect(localCapture({ consigne: 'range', contenu: grille }, ctx, now)).toBeNull()
    // Sans IA, rien n'est perdu : la note de secours garde le projet
    expect(fallbackNote({ consigne: 'Thaïlande', contenu: grille }, ctx, now)).toMatchObject({ kind: 'note', projectId: 'P1' })
  })
  it('les tâches et l’absence de consigne passent par l’IA', () => {
    expect(localCapture({ consigne: 'crée les tâches de ce mail', contenu: 'Merci de renvoyer le contrat avant vendredi' }, ctx, now)).toBeNull()
    expect(localCapture({ consigne: '', contenu: 'x' }, ctx, now)).toBeNull()
  })
  it('consigne-tâche : le contenu va dans les détails', () => {
    expect(localCapture({ consigne: 'rappelle-moi de payer cette facture vendredi', contenu: 'Facture EDF 82 €' }, ctx, now))
      .toMatchObject({ kind: 'task', details: 'Facture EDF 82 €' })
  })
  it('note de secours et marqueur @contenu', () => {
    expect(fallbackNote({ consigne: 'crée les tâches pour la Thaïlande', contenu: 'Visa à faire' }, ctx, now))
      .toEqual({ kind: 'note', title: 'Visa à faire', body: 'Consigne : crée les tâches pour la Thaïlande\n\nVisa à faire', projectId: 'P1', tags: [] })
    expect(fillContent([{ kind: 'note', title: 'Ferry', body: '@contenu', tags: [] }, { kind: 'task', title: 'Payer', tags: [], details: 'voir @contenu' }], 'TEXTE'))
      .toEqual([{ kind: 'note', title: 'Ferry', body: 'TEXTE', tags: [] }, { kind: 'task', title: 'Payer', tags: [], details: 'voir TEXTE' }])
    expect(titleFrom('[2 images ignorées]\n\n# Horaires du ferry Koh Tao', now)).toBe('Horaires du ferry Koh Tao')
    expect(titleFrom('', now)).toBe('Capture du 07/12')
  })
})

describe('V0.48.1 : seul le nom d’une photo est arrivé', () => {
  it('reconnaît « IMG_4827 », partagé ou par Rappels, mais pas un vrai texte', async () => {
    const { isPhotoName, onlyPhotoName } = await import('./capture')
    for (const t of ['IMG_4827', 'IMG_4827.HEIC', 'IMG_E1234.JPG', 'FullSizeRender.jpg', 'PXL_20261221_120301', 'IMG_1\nIMG_2']) expect(isPhotoName(t)).toBe(true)
    for (const t of ['acheter des piles', 'IMG_4827 pour Inoushka', 'mahjong 12 €', '']) expect(isPhotoName(t)).toBe(false)
    expect(onlyPhotoName({ text: 'IMG_4827' })).toBe(true)
    expect(onlyPhotoName({ text: 'Jarvis \n---\nIMG_4827' })).toBe(true)
    expect(onlyPhotoName({ text: 'Jarvis note ça\n---\n# Jeu de mahjong\nPrix 40 €' })).toBe(false)
    expect(onlyPhotoName({ text: 'IMG_4827', attachmentId: 'a1' })).toBe(false)
  })
})
