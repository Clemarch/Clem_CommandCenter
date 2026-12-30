import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CockpitDB } from '../../db/schema'
import { seed } from '../../db/seed'
import * as A from '../actions'
import { resetGraphCache } from '../network'
import { isRawShare, needsRepair, noteSource, repairSharedNote, repairSharedNotes } from './recap'
import { inboxState } from '../jarvis/inboxState'

// La note telle qu'elle est dans les données (rangée avec le bouton Note avant la V0.55)
const RAW = `Jarvis
---
[Reel Instagram : https://www.instagram.com/reel/AbCd-EfGh45/?dmpr=M]
Titre : Reel de @paul.automatise
Site : Instagram
Description : @paul.automatise
Légende : iOS 27.3 arrive avec trois réglages Safari que personne n'active : le mode sombre adaptatif, la désactivation d'une extension site par site, et le Contrôle global de la confidentialité. Commente SAFARI et je t'envoie les trois chemins pas à pas en DM, et abonne-toi sinon le DM n'arrive pas. #ios27 #safari #iphone
Transcription de l'audio du Reel : iOS 27.3 vient de sortir et Safari a changé en silence. Et il y a un réglage tout en bas qu'Apple laisse désactivé par défaut…`

const RECAP = `# 3 réglages Safari d'iOS 27.3
En bref : trois réglages cachés de Safari à activer après la mise à jour.
## À retenir
- Mode sombre adaptatif
- Désactiver une extension site par site
- Contrôle global de la confidentialité : demande aux sites de ne pas vendre tes données
Appel de l'auteur : commenter SAFARI pour recevoir le pas-à-pas en DM.`

describe('V0.57 : notes de Reels lisibles', () => {
  let db: CockpitDB
  beforeEach(async () => {
    db = new CockpitDB(`v57-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    resetGraphCache()
  })
  afterEach(() => { vi.unstubAllGlobals() })

  const ep = { url: 'https://box.example', token: 'k' }
  const ai = (answer: string) => {
    const sent: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(String(init.body))
      return new Response(JSON.stringify({ content: answer }), { status: 200 })
    }))
    return sent
  }

  it('repère les notes brutes, pas les notes propres', () => {
    expect(isRawShare({ title: 'Jarvis --- [Reel Instagram : Titre : Reel de @paul.automatise', body: RAW })).toBe(true)
    expect(isRawShare({ title: 'Safari', body: '[Reel Instagram : https://www.instagram.com/reel/A1/]\nTitre : Reel de @x\nLégende : ok' })).toBe(true)
    expect(needsRepair({ title: '3 réglages Safari', body: 'En bref : …\n\nSource : @paul.automatise · https://www.instagram.com/reel/A1/' })).toBe(false)
    expect(needsRepair({ title: 'Courses', body: 'lait, œufs' })).toBe(false)
  })

  it('remet au propre : titre lisible, récap court, appel de l’auteur en une ligne, source ; projet gardé ; Annuler', async () => {
    const pid = await A.createProject({ name: 'Cockpit App' })
    const n = await A.saveNote({ title: 'Jarvis --- [Reel Instagram : Titre : Reel de @paul.automatise', body: RAW, projectId: pid })
    const sent = ai(RECAP)
    const r = (await repairSharedNote(n.id, ep))!
    expect(sent[0]).toContain('Commente SAFARI') // l'IA reçoit ce qui a été lu, avec la consigne du récap
    expect(sent[0]).toContain('Appel de l\'auteur')
    const fresh = (await db.notes.get(n.id))!
    expect(fresh.title).toBe('3 réglages Safari d\'iOS 27.3')
    expect(fresh.body.startsWith('En bref : trois réglages')).toBe(true)
    expect(fresh.body).toContain('Appel de l\'auteur : commenter SAFARI')
    expect(fresh.body).not.toContain('abonne-toi')
    expect(fresh.body).not.toContain('Transcription')
    expect(fresh.body).not.toContain('#ios27')
    expect(fresh.body.endsWith('Source : @paul.automatise · https://www.instagram.com/reel/AbCd-EfGh45/?dmpr=M')).toBe(true)
    expect(fresh.projectId).toBe(pid)
    await r.undo()
    expect((await db.notes.get(n.id))!.body).toBe(RAW)
  })

  it('sans IA : rien ne bouge (réessayé plus tard) ; deux échecs : plus retentée', async () => {
    const n = await A.saveNote({ title: 'Jarvis dessin --- [Reel Instagram : T', body: RAW })
    expect(await repairSharedNote(n.id, null)).toBeNull()
    ai('RIEN')
    expect((await repairSharedNotes(ep)).repaired).toHaveLength(0)
    expect((await repairSharedNotes(ep)).repaired).toHaveLength(0)
    const sent = ai(RECAP)
    expect((await repairSharedNotes(ep)).repaired).toHaveLength(0)
    expect(sent).toHaveLength(0)
  })

  it('plusieurs notes d’un coup, Annuler les remet toutes', async () => {
    const a = await A.saveNote({ title: 'Jarvis --- [Reel', body: RAW })
    const b = await A.saveNote({ title: 'Jarvis dessin --- [Reel', body: RAW.replace('Jarvis\n', 'Jarvis dessin\n') })
    ai(RECAP)
    const r = await repairSharedNotes(ep)
    expect(r.repaired.map((x) => x.id).sort()).toEqual([a.id, b.id].sort())
    await r.undo()
    expect((await db.notes.get(a.id))!.title).toBe('Jarvis --- [Reel')
  })

  it('la source se montre en fiche, hors du texte', () => {
    const s = noteSource('En bref : x\n\n- a\n\nSource : @paul.automatise · https://www.instagram.com/reel/A1/')!
    expect(s).toEqual({ author: '@paul.automatise', url: 'https://www.instagram.com/reel/A1/', kind: 'reel', rest: 'En bref : x\n\n- a' })
    expect(noteSource('Source : https://exemple.fr/a')).toMatchObject({ kind: 'web', url: 'https://exemple.fr/a' })
    expect(noteSource('Pas de source')).toBeNull()
  })
})

describe('V0.57 : état de Jarvis sur une carte de l’Inbox', () => {
  const env = { busy: false, online: true }
  it('en cours, en attente, hors ligne, puis à toi', () => {
    expect(inboxState({ kind: 'text', text: 'Jarvis\n---\nx' }, { ...env, busy: true })).toBe('working')
    expect(inboxState({ kind: 'text', text: 'x' }, env)).toBe('queued')
    expect(inboxState({ kind: 'text', text: 'x' }, { ...env, online: false })).toBe('offline')
    expect(inboxState({ kind: 'text', text: 'x', autoTried: true, aiPlan: { commands: [{ kind: 'tidy' }], summary: 's', confidence: 0.5 } }, env)).toBe('proposal')
    expect(inboxState({ kind: 'text', text: 'x', autoTried: true, aiPlan: { commands: [], summary: '', confidence: 0, say: 'Tu le gardais pour quoi ?' } }, env)).toBe('yours')
    expect(inboxState({ kind: 'text', text: 'x', autoTried: true }, env)).toBe('yours')
    expect(inboxState({ kind: 'photo' }, env)).toBe('yours')
  })
})
