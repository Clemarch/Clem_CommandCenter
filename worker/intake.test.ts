import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
import { fakeD1 } from './testkit'
import { CockpitDB } from '../src/db/schema'
import { seed } from '../src/db/seed'
import * as A from '../src/domain/actions'
import { getCards, listDocs } from '../src/domain/docs'
import { getIntake, queueMailFiles, retryIntake, runIntake, trackLocal, worthKeeping } from '../src/domain/intake'
import { runJarvis, runPendingJarvisInbox } from '../src/domain/jarvis/run'
import { getTrips } from '../src/domain/tripImport'
import { knownEvents } from '../src/domain/calendar'

const NOW = new Date(2026, 11, 25, 9, 0)
const finnois = (v: number, last = 26) => `# Itinéraire Finlande, 22 au ${last} décembre 2026
du 22 au ${last} décembre 2026
Version ${v} du ${v} décembre 2026

MARDI 22 DÉCEMBRE — Vanha Rauma
Une journée tranquille dans la vieille ville, ses temples et ses marchés, sans rien réserver.
On dort : Vanha Rauma.

VENDREDI 25 DÉCEMBRE — Vanha Porvoo
Le temple blanc, puis la maison noire et le marché de nuit, avec un tuk-tuk pris sur place.
On dort : Vanha Porvoo.

SAMEDI 26 DÉCEMBRE — ${v === 15 ? 'Iso Salo' : 'Repos à Vanha Porvoo'}
${v === 15 ? '• 9h · Minivan Vanha Porvoo → Iso Salo, 1h30' : 'Une journée sans route, au bord de la rivière.'}
• 14h · Bus Vanha Porvoo → Vanha Vaasa, 2h
On dort : Vanha Vaasa.
`
const MAROC = `Itinéraire Maroc, 27 au 31 décembre 2026
du 27 au 31 décembre 2026
Version 2 du 20 décembre 2026

À RÉSERVER OU VÉRIFIER
• En bref : deux jours de Draa, quatre jours à Beni Mellal avec le réveillon, la Oued Ziz.
• Avant le 27 : prévoir des dollars pour le visa.

DIMANCHE 27 DÉCEMBRE — La frontière, puis le bateau
• 8h · Navette Vanha Vaasa → Souk Larba, 1h
• 11h · Bateau lent Souk Larba → Tafraout, 6h
On dort : Tafraout.

LUNDI 28 DÉCEMBRE — Beni Mellal
• 9h · Bateau lent Tafraout → Beni Mellal, 7h
On dort : Beni Mellal.
`

/** Le vrai Worker avec sa base en mémoire, et l'app : tout le trajet d'un fichier est joué. */
describe('V0.71 : aucun fichier perdu', () => {
  let env: { TOKEN: string; SHORTCUT_TOKEN: string; DB: ReturnType<typeof fakeD1> }
  let down = false
  let mail: (index: number) => Response
  const send = (form: FormData, key = 's') => handle(new Request('https://box.example/capture', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form }), env) as Promise<Response>
  const file = (name: string, type: string, data: BlobPart, fields: Record<string, string> = {}) => {
    const f = new FormData()
    for (const [k, v] of Object.entries(fields)) f.append(k, v)
    f.append('fichier', new Blob([data], { type }), name)
    return f
  }
  const waiting = async () => (await handle(new Request('https://box.example/inbound', { headers: { Authorization: 'Bearer k' } }), env)).json() as Promise<unknown[]>
  const titles = async () => (await listDocs(NOW)).map((d) => d.title).sort()

  beforeEach(async () => {
    env = { TOKEN: 'k', SHORTCUT_TOKEN: 's', DB: fakeD1() }
    down = false
    mail = () => new Response('Message introuvable', { status: 422 })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (down) throw new TypeError('Failed to fetch')
      if (String(url).endsWith('/mail/attachment')) return mail((JSON.parse(String(init!.body)) as { index: number }).index)
      return handle(new Request(url, init), env)
    }))
    const db = new CockpitDB(`in-${Math.random()}`)
    A.useDb(db)
    await seed(db)
    await A.setMeta('syncUrl', 'https://box.example')
    await A.setMeta('syncToken', 'k')
    await A.setMeta('aiEnabled', false)
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('un gros PDF partagé arrive entier dans Documents, puis quitte la boîte aux lettres', async () => {
    const bytes = new Uint8Array(3_000_000).map((_, i) => i % 251)
    bytes.set([0x25, 0x50, 0x44, 0x46])
    const r = await send(file('Notice four.pdf', 'application/pdf', bytes, { texte: 'Notice du four\nMode d’emploi' }))
    expect(await r.text()).toContain('« Notice four.pdf »')
    expect(await waiting()).toMatchObject([{ parts: 3, size: 3_000_000 }])
    await runIntake(() => NOW)
    const [d] = await listDocs(NOW)
    expect(d).toMatchObject({ title: 'Notice four', type: 'manual' })
    expect(new Uint8Array(await new Response((await A.currentDb().attachments.get(d.id))!.blob).arrayBuffer())).toEqual(bytes)
    expect(await waiting()).toEqual([])
    expect(await getIntake()).toMatchObject([{ step: 'done', docId: d.id }])
    // Le même, partagé deux fois : gardé une fois
    await send(file('Notice four.pdf', 'application/pdf', bytes, { texte: 'Notice du four\nMode d’emploi' }))
    await runIntake(() => NOW)
    expect(await titles()).toEqual(['Notice four'])
  })

  it('l’itinéraire du raccourci devient un voyage avec son document, sans fausse tâche ni note en double', async () => {
    await send(file('Itinéraire Maroc.pdf', 'application/pdf', '%PDF-1.4', { texte: MAROC }))
    await runIntake(() => NOW)
    expect(await titles()).toEqual(['Itinéraire Maroc, 27 au 31 décembre 2026'])
    const tasks = (await A.currentDb().tasks.toArray()).map((t) => t.title)
    expect(tasks.some((t) => /Draa/.test(t))).toBe(false)
    expect(tasks.some((t) => /dollars/.test(t))).toBe(true)
  })

  it('« d’après le PDF du Maroc » se sert du Maroc, jour demandé seulement, jamais d’un autre voyage', async () => {
    await send(file('finnois.pdf', 'application/pdf', '%PDF-1', { texte: finnois(15) }))
    await runIntake(() => NOW)
    const none = await runJarvis('Ajoute les événements du 27 décembre dans le calendrier d’après le PDF du Maroc', { now: NOW })
    expect(none.message).toContain('pas d’itinéraire pour : Maroc')
    await send(file('maroc.pdf', 'application/pdf', '%PDF-22', { texte: MAROC }))
    await runIntake(() => NOW)
    const r = await runJarvis('Ajoute les événements du 27 décembre dans le calendrier d’après le PDF du Maroc', { now: NOW })
    expect(r.message).toContain('Souk Larba')
    expect(r.message).not.toMatch(/Vanha Porvoo|28 déc/)
  })

  it('une version au titre et aux dates différents remplace l’ancienne : un seul voyage, ses anciens trajets retirés', async () => {
    await send(file('v15.pdf', 'application/pdf', '%PDF-15', { texte: finnois(15) }))
    await runIntake(() => NOW)
    await runJarvis('oui', { now: NOW })
    const cal = async () => (await knownEvents()).map((e) => e.title)
    expect((await cal()).join()).toContain('Iso Salo')
    await send(file('v16.pdf', 'application/pdf', '%PDF-161', { texte: finnois(16, 27) }))
    await runIntake(() => NOW)
    const trips = Object.values(await getTrips())
    expect(trips).toHaveLength(1)
    expect(trips[0]).toMatchObject({ version: 16, end: '2026-12-27' })
    expect(trips[0].before).toHaveLength(1)
    expect((await cal()).join()).not.toContain('Iso Salo')
    expect((await cal()).join()).toContain('Vanha Vaasa')
  })

  it('hors réseau rien n’est perdu ni compté ; un échec s’affiche, se réessaie et se relance', async () => {
    await send(file('contrat.docx', '', 'pas un vrai zip', { texte: 'Contrat de location\nBailleur' }))
    down = true
    await runIntake(() => NOW)
    expect(await waiting()).toHaveLength(1)
    down = false
    env.DB.prepare('DELETE FROM inbound_parts').bind().run()
    await runIntake(() => NOW)
    const [bad] = await getIntake()
    expect(bad).toMatchObject({ step: 'error', tries: 1 })
    expect(bad.next! > NOW.toISOString()).toBe(true)
    await runIntake(() => NOW)
    expect((await getIntake())[0].tries).toBe(1)
    await handle(new Request(`https://box.example/inbound/${bad.id}/ack`, { method: 'POST', headers: { Authorization: 'Bearer k' } }), env)
    await retryIntake(bad.id)
    expect((await getIntake())[0].error).toContain('partage-le à nouveau')
  })

  it('un fichier que l’app ne sait pas lire est gardé, avec le texte envoyé à côté', async () => {
    await send(file('contrat.docx', '', 'pas un vrai zip', { texte: 'Contrat de location\nBailleur et locataire' }))
    await send(file('plan.dwg', 'application/octet-stream', 'binaire'))
    await runIntake(() => NOW)
    expect(await titles()).toEqual(['contrat', 'plan'])
    expect((await listDocs(NOW)).find((d) => d.title === 'contrat')?.type).toBe('contract')
  })

  it('les pages d’un PDF tirées en images ne sont pas lues par l’IA ; un papier de santé est verrouillé', async () => {
    const f = file('Ordonnance.pdf', 'application/pdf', '%PDF-1.4', { texte: 'Ordonnance\nDocteur Martin\nPatient', consigne: 'crée les tâches' })
    f.append('image', new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: 'image/jpeg' }), 'page1.jpg')
    env = { ...env, ANTHROPIC_KEY: 'x' } as never
    expect((await send(f)).status).toBe(200)
    await A.setMeta('aiEnabled', true)
    await runIntake(() => NOW)
    const [d] = await listDocs(NOW)
    expect((await getCards())[d.id].locked).toBe(true)
    const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]))
    expect(urls.some((u) => u.includes('/ai/'))).toBe(false)
  })

  it('la clé des raccourcis dépose mais ne relève pas ; un texte ou un lien partagés ne font pas de document', async () => {
    expect((await handle(new Request('https://box.example/inbound', { headers: { Authorization: 'Bearer s' } }), env)).status).toBe(403)
    await send(file('Texte.txt', 'text/plain', 'Penser au pain'))
    expect(await waiting()).toEqual([])
    expect((await (await handle(new Request('https://box.example/box/to-cockpit', { headers: { Authorization: 'Bearer k' } }), env)).text())).toContain('Penser au pain')
  })

  it('e-mail : la pièce jointe va dans Documents même si Jarvis n’en tire rien, et les pièces manquées suivent', async () => {
    const ref = 'De : Compagnie <a@bus.example>\nObjet : Vos billets\n\nBon voyage\n[cockpit-mail m1 0:application%2Fpdf:bus.pdf 1:image%2Fpng:logo.png]'
    const files = [{ index: 0, name: 'bus.pdf', type: 'application/pdf', size: 9 }, { index: 1, name: 'logo.png', type: 'image/png', size: 9 }, { index: 2, name: 'suivi.csv', type: 'text/csv', size: 9 }]
    mail = (i) => new Response(JSON.stringify({ name: files[i].name, type: files[i].type, data: btoa(i ? 'a;b' : '%PDF-1.4'), files }))
    await A.captureInbox({ kind: 'text', text: `Jarvis trie cet e-mail\n---\n${ref}`, source: 'reminders' })
    await runPendingJarvisInbox()
    await runIntake(() => NOW)
    expect(await queueMailFiles(ref, NOW)).toBe(1)
    expect((await getIntake()).map((x) => [x.name, x.step])).toEqual([['bus.pdf', 'done'], ['suivi.csv', 'done']])
    expect(await listDocs(NOW)).toHaveLength(2)
    expect(worthKeeping({ index: 0, name: 'photo.jpg', type: 'image/jpeg', size: 0 }, 'Coucou')).toBe(false)
    expect(worthKeeping({ index: 0, name: 'photo.jpg', type: 'image/jpeg', size: 0 }, 'Ton billet')).toBe(true)
  })

  it('un ajout dans l’app raté reste affiché avec sa raison', async () => {
    await expect(trackLocal('x.pdf', async () => { throw new Error('Fichier trop lourd') })).rejects.toThrow('trop lourd')
    expect(await getIntake()).toMatchObject([{ name: 'x.pdf', step: 'error', error: 'Fichier trop lourd' }])
  })
})
