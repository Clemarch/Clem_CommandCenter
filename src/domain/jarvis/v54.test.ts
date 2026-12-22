import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { fallbackNote, localCapture, sharedNote } from './capture'
import { pageAsContent } from './link'
import { isLoginWall, rereadLink, rereadNote } from '../notes/reread'
import type { Ctx } from './parse'

const REEL = `[Reel Instagram : https://www.instagram.com/reel/DAbc123/]
Titre : Reel de @atelier.crayon
Site : Instagram
Récap :
# Portrait au crayon : la méthode
- Tracer d'abord l'ovale et l'axe des yeux
- Placer les ombres avec un crayon 4B, estomper au doigt
- Exercice : 10 min par jour sur des photos
Fin du récap.
Légende : ✏️✏️ Apprends à dessiner un portrait en 3 étapes !! #dessin #art #portrait #drawing
Transcription de l'audio du Reel : alors aujourd'hui on va voir comment faire un portrait…`

const ctx: Ctx = { lists: [], listItems: [], resolutions: [], projects: [{ id: 'P1', name: 'Loisir' }], tasks: [], notes: [] }

describe('V0.54 : un Reel partagé devient un récap, pas la légende recopiée', () => {
  it('sharedNote : titre du récap, puces utiles et source ; jamais la légende ni les hashtags', () => {
    const n = sharedNote(REEL)!
    expect(n.title).toBe('Portrait au crayon : la méthode')
    expect(n.body).toContain('- Tracer d\'abord l\'ovale')
    expect(n.body).toContain('Source : @atelier.crayon · https://www.instagram.com/reel/DAbc123/')
    expect(n.body).not.toContain('#dessin')
    expect(n.body).not.toContain('Légende')
    expect(sharedNote('Juste un texte')).toBeNull()
  })
  it('sans récap : le titre de la page, sans les lignes techniques', () => {
    const n = sharedNote('[Page web : https://exemple.fr/a]\nTitre : Les plus beaux spots\nSite : Exemple\nTexte de la page')!
    expect(n.title).toBe('Les plus beaux spots')
    expect(n.body).toBe('Texte de la page\n\nSource : https://exemple.fr/a')
  })
  it('note de secours et « note ça » : le récap aussi', () => {
    expect(fallbackNote({ consigne: '', contenu: REEL }, ctx)).toMatchObject({ title: 'Portrait au crayon : la méthode' })
    expect((fallbackNote({ consigne: '', contenu: REEL }, ctx) as { body: string }).body).not.toContain('#art')
    const c = localCapture({ consigne: 'note ça', contenu: REEL }, ctx)
    expect(c).toMatchObject({ kind: 'note', title: 'Portrait au crayon : la méthode' })
  })
  it('le récap lu par la boîte aux lettres passe dans le contenu', () => {
    expect(pageAsContent({ url: 'https://www.instagram.com/p/X1/', kind: 'instagram', title: 'Publication de @a', text: 'Légende : x', recap: '# Plage\n- Belle' }))
      .toContain('Récap :\n# Plage\n- Belle\nFin du récap.')
  })
})

describe('V0.54 : ranger à la main et relire une note', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v54-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('bouton Note sur un Reel partagé : titre du récap, pas « Jarvis --- [Reel Instagram : … »', async () => {
    const id = await A.captureInbox({ kind: 'text', text: `Jarvis dessin\n---\n${REEL}` })
    const r = await A.triageInboxMany(id, [{ target: 'note' }])
    const note = (await db.notes.get(r.created[0].id))!
    expect(note.title).toBe('Portrait au crayon : la méthode')
    expect(note.body.startsWith('Consigne : dessin\n\n- Tracer')).toBe(true)
    expect(note.body).not.toContain('Jarvis')
    expect(note.body).not.toContain('#drawing')
  })
  it('bouton Tâche sur un partage : le titre du contenu, le lien en détail', async () => {
    const id = await A.captureInbox({ kind: 'text', text: `Jarvis \n---\n${REEL}` })
    const r = await A.triageInboxMany(id, [{ target: 'task' }])
    const t = (await db.tasks.get(r.created[0].id))!
    expect(t.title).toBe('Portrait au crayon : la méthode')
    expect(t.details).toBe('https://www.instagram.com/reel/DAbc123/')
  })

  const WALL = "# Écran Instagram : voir la publication dans l'appli\nVoir cette publication dans l'appli\nUtilisez l'appli pour voir tous les commentaires et découvrir d'autres publications.\nOuvrir Instagram (bouton grisé)\nS'inscrire (lien bleu)\n\nhttps://www.instagram.com/p/DZFCTRIj9GF/?evlk=Y2hn"
  it('note réduite à l’écran de connexion d’Instagram : « Relire la publication » la remplace par le récap', async () => {
    expect(isLoginWall(WALL)).toBe(true)
    expect(rereadLink({ title: 'Écran Instagram : voir la publication', body: WALL })).toBe('https://www.instagram.com/p/DZFCTRIj9GF/?evlk=Y2hn')
    expect(rereadLink({ title: 'Plongée', body: 'Super spot https://www.instagram.com/p/X1/' })).toBeUndefined()
    const pid = await A.createProject({ name: 'Maldives' })
    const n = await A.saveNote({ title: 'Écran Instagram : voir la publication', body: WALL, projectId: pid })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      expect(url).toBe('https://box.example/read')
      return new Response(JSON.stringify({ url: 'https://www.instagram.com/p/DZFCTRIj9GF/', kind: 'instagram', title: 'Publication de @finsdiverasdhoo', description: '@finsdiverasdhoo', text: "Ce que montre l'image : centre de plongée PADI à Rasdhoo", media: 'post', recap: '# Plongée et hôtel à Rasdhoo\n- Centre PADI avec hôtel, atoll de Rasdhoo\n- Plongées avec raies manta' }), { status: 200 })
    }))
    const r = await rereadNote(n.id, { url: 'https://box.example', token: 'k' })
    expect(r.ok).toBe(true)
    const fresh = (await db.notes.get(n.id))!
    expect(fresh.title).toBe('Plongée et hôtel à Rasdhoo')
    expect(fresh.body).toContain('raies manta')
    expect(fresh.body).toContain('Source : @finsdiverasdhoo · https://www.instagram.com/p/DZFCTRIj9GF/')
    expect(fresh.projectId).toBe(pid)
    await r.undo!()
    expect((await db.notes.get(n.id))!.body).toBe(WALL)
  })
  it('lien toujours illisible : la note ne bouge pas et le message le dit', async () => {
    const n = await A.saveNote({ title: 'x', body: WALL })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('illisible', { status: 422 })))
    const r = await rereadNote(n.id, { url: 'https://box.example', token: 'k' })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('illisible')
    expect((await db.notes.get(n.id))!.body).toBe(WALL)
  })
})
