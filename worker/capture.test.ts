import { beforeEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error module JS autonome, sans types
import { handle, isLoginWall } from './mailbox.js'

function fakeD1() {
  const sql = new DatabaseSync(':memory:')
  return {
    prepare(q: string) {
      let a: unknown[] = []
      const s = {
        bind(...x: unknown[]) { a = x; return s },
        async run() { const r = sql.prepare(q).run(...(a as never[])); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } } },
        async all() { return { results: sql.prepare(q).all(...(a as never[])) } },
        async first() { return sql.prepare(q).get(...(a as never[])) ?? null },
      }
      return s
    },
  }
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
let env: Record<string, unknown>
let calls: Array<{ url: string; body: { model: string; messages: Array<{ content: Array<{ type: string; source?: { data: string; media_type: string } }> }> } }>
const groq = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.endsWith('/audio/transcriptions')) return new Response(JSON.stringify({ text: 'Rappelle Paul pour le devis' }))
  const body = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : '{}')))
  calls.push({ url, body })
  const n = body.messages[0].content.filter((c: { type: string }) => c.type === 'image').length
  return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text: `# Tarifs ferry\n${n} image(s) lue(s)` }], usage: { input_tokens: 10, output_tokens: 5 } }), { headers: { 'content-type': 'application/json' } })
}
const WALL = "# Écran Instagram : voir la publication dans l'appli\nVoir cette publication dans l'appli\nUtilisez l'appli pour voir tous les commentaires et découvrir d'autres publications.\nOuvrir Instagram (bouton grisé)\nS'inscrire (lien bleu)"
/** Claude qui ne voit que le mur de connexion d'Instagram dans l'image, et ne trouve rien sur le web. */
const wallAi = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.includes('anthropic')) return groq(input, init)
  const body = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : '{}')))
  calls.push({ url, body })
  // Seul l'aperçu partagé (le JPEG) est le mur ; la photo de la publication montre la plage
  const text = body.tools ? 'RIEN' : JSON.stringify(body).includes(Buffer.from(JPEG).toString('base64')) ? WALL : 'Banc de sable et eau turquoise'
  return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } })
}
const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  handle(new Request('https://w.dev/capture', { method: 'POST', body, headers: { Authorization: 'Bearer k', ...headers } }), env, groq)
const box = async () => (await (await handle(new Request('https://w.dev/box/to-cockpit?format=json', { headers: { Authorization: 'Bearer k' } }), env)).json()).entries.map((e: { text: string }) => e.text)

beforeEach(() => { env = { TOKEN: 'k', DB: fakeD1(), GROQ_KEY: 'g', ANTHROPIC_KEY: 'sk-ant' }; calls = [] })

describe('POST /capture (feuille de partage)', () => {
  it('lit les photos (3 par appel) et dépose « Jarvis consigne --- contenu »', async () => {
    const form = new FormData()
    form.append('consigne', 'Jarvis, note ça pour la Finlande')
    for (let i = 0; i < 4; i++) form.append('image', new Blob([JPEG], { type: 'image/jpeg' }), `p${i}.jpg`)
    const res = await post(form)
    expect(res.status).toBe(200)
    expect(await res.text()).toMatch(/^Envoyé au Cockpit ✓ \(4 images lues\)\nConsigne : note ça pour la Finlande/)
    expect(calls.length).toBe(2)
    expect(calls[0].body.model).toBe('claude-haiku-5-5')
    expect(calls[0].body.messages[0].content[0].source).toMatchObject({ media_type: 'image/jpeg' })
    expect(calls[0].body.messages[0].content[0].source?.data.startsWith('/9j/')).toBe(true)
    const [entry] = await box()
    expect(entry.split('\n---\n')[0]).toBe('Jarvis note ça pour la Finlande')
    expect(entry).toContain('3 image(s) lue(s)')
    expect(entry).toContain('1 image(s) lue(s)')
  })
  it('texte d’un e-mail sans consigne, fichier reconnu même sans type', async () => {
    const form = new FormData()
    form.append('texte', 'Merci de renvoyer le contrat signé avant vendredi.\n---\nSignature')
    form.append('image', new Blob([JPEG]), 'x')
    await post(form)
    const [entry] = await box()
    expect(entry.startsWith('Jarvis \n---\n')).toBe(true)
    expect(entry).toContain('Merci de renvoyer le contrat')
    expect(entry.match(/\n---\n/g)?.length).toBe(1)
  })
  it('sans clé Claude : rien n’est perdu ; HEIC signalé ; JSON et texte brut acceptés', async () => {
    env.ANTHROPIC_KEY = undefined
    const form = new FormData()
    form.append('image', new Blob([JPEG], { type: 'image/jpeg' }), 'a.jpg')
    form.append('image', new Blob([new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70])], { type: 'image/heic' }), 'b.heic')
    await post(form)
    await post(JSON.stringify({ consigne: 'crée les tâches', texte: 'RDV dentiste mardi 9h' }), { 'Content-Type': 'application/json' })
    await post('https://example.com/article', { 'Content-Type': 'text/plain' })
    const [a, b, c] = await box()
    expect(a).toContain('non lue(s) : ajoute le secret ANTHROPIC_KEY')
    expect(a).toContain('HEIC')
    expect(b).toBe('Jarvis crée les tâches\n---\nRDV dentiste mardi 9h')
    expect(c).toBe('Jarvis \n---\nhttps://example.com/article')
  })
  it('vocal partagé (WhatsApp, Dictaphone) : transcrit', async () => {
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/ogg' }), 'PTT-2026.opus')
    const res = await post(form)
    expect(await res.text()).toMatch(/1 vocal transcrit/)
    expect((await box())[0]).toBe('Jarvis \n---\nVocal : Rappelle Paul pour le devis')
  })
  it('V0.29 : champ « fichier » (entrée brute) : l’audio est transcrit, une image en double est ignorée', async () => {
    const form = new FormData()
    form.append('image', new Blob([JPEG], { type: 'image/jpeg' }), 'a.jpg')
    form.append('fichier', new Blob([new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70])], { type: 'image/heic' }), 'IMG_1.heic')
    const res = await post(form)
    expect(await res.text()).toMatch(/1 image lue/)
    expect((await box())[0]).not.toContain('HEIC')
    const voice = new FormData()
    // Un mémo .m4a commence par « ftyp » comme un HEIC : il passe quand même
    voice.append('fichier', new Blob([new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70])], { type: 'audio/x-m4a' }), 'Memo.m4a')
    expect(await (await post(voice)).text()).toMatch(/1 vocal transcrit/)
  })
  it('V0.47 : un Reel partagé seul est lu tout de suite, la notification dit ce qui a été compris', async () => {
    const ctx = JSON.stringify({ context: { copyright_blocked: false }, gql_data: { shortcode_media: { is_video: true, product_type: 'clips', owner: { username: 'lyon.food' }, edge_media_to_caption: { edges: [{ node: { text: 'Le meilleur bouchon de Lyon : Daniel et Denise, 156 rue de Créqui' } }] }, video_url: 'https://cdn.example/r.mp4', display_url: 'https://cdn.example/c.jpg' } } })
    const embed = `<script>{"contextJSON":${JSON.stringify(ctx)}}</script>`
    const ig = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/embed/captioned/')) return new Response(embed, { headers: { 'content-type': 'text/html' } })
      if (url.includes('instagram.com/reel/')) return new Response('<html></html>', { headers: { 'content-type': 'text/html' } })
      if (url.endsWith('r.mp4')) return new Response('video', { headers: { 'content-type': 'video/mp4' } })
      if (url.endsWith('/audio/transcriptions')) return new Response(JSON.stringify({ text: 'Réservez deux jours avant, le tablier de sapeur est incroyable.' }))
      return groq(input, init)
    }
    const form = new FormData()
    form.append('texte', 'https://www.instagram.com/reel/DAbc123/?igsh=MWx0')
    const res = await handle(new Request('https://w.dev/capture', { method: 'POST', body: form, headers: { Authorization: 'Bearer k' } }), env, ig)
    const msg = await res.text()
    expect(msg).toMatch(/^Envoyé au Cockpit ✓ \(Reel lu, audio écouté\)/)
    expect(msg).toContain('« Le meilleur bouchon de Lyon')
    const [entry] = await box()
    expect(entry.startsWith('Jarvis \n---\n[Reel Instagram : https://www.instagram.com/reel/DAbc123/?igsh=MWx0]')).toBe(true)
    expect(entry).toContain('Titre : Reel de @lyon.food')
    expect(entry).toContain('Transcription de l\'audio du Reel : Réservez deux jours avant')
  })
  it('V0.48 : capture d’écran d’un Reel + son lien copié : les deux sont lus, sans décrire la couverture', async () => {
    const ctx = JSON.stringify({ context: { copyright_blocked: false }, gql_data: { shortcode_media: { is_video: true, product_type: 'clips', owner: { username: 'lanka.trip' }, edge_media_to_caption: { edges: [{ node: { text: 'Nos 5 adresses préférées au Népal' } }] }, video_url: 'https://cdn.example/r.mp4', display_url: 'https://cdn.example/c.jpg' } } })
    const embed = `<script>{"contextJSON":${JSON.stringify(ctx)}}</script>`
    const seen: string[] = []
    const ig = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      seen.push(url)
      if (url.includes('/embed/captioned/')) return new Response(embed, { headers: { 'content-type': 'text/html' } })
      if (url.includes('instagram.com/reel/')) return new Response('<html></html>', { headers: { 'content-type': 'text/html' } })
      if (url.endsWith('r.mp4')) return new Response('video', { headers: { 'content-type': 'video/mp4' } })
      if (url.endsWith('c.jpg')) throw new Error('la couverture ne doit pas être téléchargée')
      if (url.endsWith('/audio/transcriptions')) return new Response(JSON.stringify({ text: 'Le train de Pokhara à Lukla, réservez la deuxième classe.' }))
      return groq(input, init)
    }
    const form = new FormData()
    form.append('consigne', 'Népal')
    form.append('texte', 'https://www.instagram.com/reel/DNepal9/')
    form.append('image', new Blob([JPEG], { type: 'image/jpeg' }), 'ecran.jpg')
    const res = await handle(new Request('https://w.dev/capture', { method: 'POST', body: form, headers: { Authorization: 'Bearer k' } }), env, ig)
    const msg = await res.text()
    expect(msg).toMatch(/^Envoyé au Cockpit ✓ \(Reel lu, audio écouté \+ 1 image lue\)/)
    const [entry] = await box()
    expect(entry.startsWith('Jarvis Népal\n---\n')).toBe(true)
    expect(entry).toContain('[Reel Instagram : https://www.instagram.com/reel/DNepal9/]')
    expect(entry).toContain('Le train de Pokhara à Lukla')
    expect(seen.some((u) => u.endsWith('c.jpg'))).toBe(false)
  })
  it('V0.48.1 : seul le nom de la photo arrive (champ image vide) : refus clair, rien dans le casier', async () => {
    const form = new FormData()
    form.append('consigne', '')
    form.append('texte', 'IMG_4827')
    form.append('image', '')
    const res = await post(form)
    expect(res.status).toBe(422)
    expect(await res.text()).toMatch(/^Photo non reçue : seul son nom \(IMG_4827\) est arrivé/)
    expect(await box()).toEqual([])
    expect(calls.length).toBe(0)
  })
  it('V0.48.1 : photo seulement dans « fichier » : lue si JPEG, refus clair si HEIC ; le nom ne part pas dans le contenu', async () => {
    const jpeg = new FormData()
    jpeg.append('texte', 'IMG_4827.JPG')
    jpeg.append('fichier', new Blob([JPEG], { type: 'image/jpeg' }), 'IMG_4827.JPG')
    expect(await (await post(jpeg)).text()).toMatch(/1 image lue/)
    expect((await box())[0]).not.toContain('IMG_4827')
    const heic = new FormData()
    heic.append('texte', 'IMG_4828')
    heic.append('fichier', new Blob([new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70])], { type: 'image/heic' }), 'IMG_4828.HEIC')
    const res = await post(heic)
    expect(res.status).toBe(422)
    expect((await box()).length).toBe(1)
  })
  it('V0.48.3 : publication Instagram partagée avec l’aperçu de la page : la publication est lue, le mur de connexion n’est pas gardé', async () => {
    const ctx = JSON.stringify({ context: { copyright_blocked: false }, gql_data: { shortcode_media: { is_video: false, owner: { username: 'canaries.spots' }, edge_media_to_caption: { edges: [{ node: { text: 'Les 5 plus beaux bancs de sable des Canaries, accessibles depuis Corralejo en bateau (40 USD).' } }] }, display_url: 'https://cdn.example/p.jpg' } } })
    const embed = `<script>{"contextJSON":${JSON.stringify(ctx)}}</script>`
    const ig = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/embed/captioned/')) return new Response(embed, { headers: { 'content-type': 'text/html' } })
      if (url.includes('instagram.com/p/')) return new Response('<html></html>', { headers: { 'content-type': 'text/html' } })
      if (url.endsWith('p.jpg')) return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]), { headers: { 'content-type': 'image/png' } })
      return wallAi(input, init)
    }
    const form = new FormData()
    form.append('texte', 'https://www.instagram.com/p/AbCdEfGh123/?evlk=Y2hn')
    form.append('image', new Blob([JPEG], { type: 'image/jpeg' }), 'page.jpg')
    const res = await handle(new Request('https://w.dev/capture', { method: 'POST', body: form, headers: { Authorization: 'Bearer k' } }), env, ig)
    expect(await res.text()).toMatch(/^Envoyé au Cockpit ✓ \(publication lue\)/)
    const [entry] = await box()
    expect(entry.startsWith('Jarvis \n---\n[Publication Instagram : https://www.instagram.com/p/AbCdEfGh123/?evlk=Y2hn]')).toBe(true)
    expect(entry).toContain('bancs de sable des Canaries')
    expect(entry).not.toContain('Voir cette publication')
  })
  it('V0.48.3 : publication illisible, l’aperçu n’est que le mur « Voir cette publication dans l’appli » : il n’est pas gardé', async () => {
    const ig = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('instagram.com')) return new Response('login', { status: 403 })
      return wallAi(input, init)
    }
    const form = new FormData()
    form.append('texte', 'https://www.instagram.com/p/AbCdEfGh123/')
    form.append('image', new Blob([JPEG], { type: 'image/jpeg' }), 'page.jpg')
    const res = await handle(new Request('https://w.dev/capture', { method: 'POST', body: form, headers: { Authorization: 'Bearer k' } }), env, ig)
    expect(await res.text()).toContain('Instagram demande l’appli')
    const [entry] = await box()
    expect(entry).toBe('Jarvis \n---\nhttps://www.instagram.com/p/AbCdEfGh123/')
  })
  it('V0.48.3 : une capture d’écran avec un lien d’un autre site reste lue comme avant', async () => {
    const form = new FormData()
    form.append('texte', 'https://example.com/billet')
    form.append('image', new Blob([JPEG], { type: 'image/jpeg' }), 'c.jpg')
    expect(await (await post(form)).text()).toMatch(/1 image lue/)
    expect((await box())[0]).toContain('1 image(s) lue(s)')
  })

  it('V0.76 : une image seule attend l’app, qui la relève grâce à la ligne laissée dans la capture', async () => {
    const form = new FormData()
    form.append('image', new Blob([JPEG], { type: 'image/jpeg' }), 'c.jpg')
    await post(form)
    const id = (await box())[0].match(/\n\n\[image gardée : ([A-Za-z0-9]{24})\]$/)?.[1]
    const list = await (await handle(new Request('https://w.dev/inbound', { headers: { Authorization: 'Bearer k' } }), env)).json()
    expect(list).toMatchObject([{ id, type: 'image/jpeg', kind: 'image', parts: 1 }])
  })
  it('mur de connexion reconnu, contenu utile gardé', () => {
    expect(isLoginWall('# Publication Instagram\nMUR')).toBe(true)
    expect(isLoginWall("Voir cette publication dans l'appli")).toBe(true)
    expect(isLoginWall('# Tarifs ferry\n| Aller | 30 € |')).toBe(false)
  })
  it('V0.55 : un Reel lu arrive avec son récap (titre parlant, puces utiles) en plus de ce qui a été lu', async () => {
    const ctx = JSON.stringify({ context: { copyright_blocked: false }, gql_data: { shortcode_media: { is_video: true, product_type: 'clips', owner: { username: 'atelier.crayon' }, edge_media_to_caption: { edges: [{ node: { text: '✏️ Apprends à dessiner un portrait en 3 étapes : ovale, axe des yeux, ombres au 4B. #dessin #art' } }] }, display_url: 'https://cdn.example/c.jpg' } } })
    const embed = `<script>{"contextJSON":${JSON.stringify(ctx)}}</script>`
    const recaps: string[] = []
    const ig = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/embed/captioned/')) return new Response(embed, { headers: { 'content-type': 'text/html' } })
      if (url.includes('instagram.com/reel/')) return new Response('<html></html>', { headers: { 'content-type': 'text/html' } })
      if (url.includes('anthropic')) {
        const body = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : '{}')))
        const sys = JSON.stringify(body.system ?? '')
        if (sys.includes('récap')) { recaps.push(JSON.stringify(body.messages)); expect(sys).toContain('Appel de l\'auteur') }
        const text = sys.includes('récap') ? '# Portrait au crayon : la méthode\n- Ovale et axe des yeux\n- Ombres au crayon 4B' : 'Un crayon sur une feuille'
        return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } })
      }
      return groq(input, init)
    }
    const form = new FormData()
    form.append('consigne', 'dessin')
    form.append('texte', 'https://www.instagram.com/reel/DAbc123/')
    await handle(new Request('https://w.dev/capture', { method: 'POST', body: form, headers: { Authorization: 'Bearer k' } }), env, ig)
    expect(recaps.length).toBe(1)
    expect(recaps[0]).toContain('Apprends à dessiner un portrait')
    const [entry] = await box()
    expect(entry).toContain('Récap :\n# Portrait au crayon : la méthode\n- Ovale et axe des yeux\n- Ombres au crayon 4B\nFin du récap.')
    expect(entry.startsWith('Jarvis dessin\n---\n[Reel Instagram : https://www.instagram.com/reel/DAbc123/]')).toBe(true)
  })
  it('clé exigée, capture vide refusée', async () => {
    expect((await handle(new Request('https://w.dev/capture', { method: 'POST', body: 'x' }), env)).status).toBe(401)
    expect((await post(new FormData())).status).toBe(400)
  })
})

describe('POST /ai/read-image (V0.26, capture jointe dans la discussion)', () => {
  const read = (body: BodyInit) => handle(new Request('https://w.dev/ai/read-image', { method: 'POST', body, headers: { Authorization: 'Bearer k', 'Content-Type': 'image/jpeg' } }), env, groq)
  it('retranscrit l’image (Haiku) et demande les repères (dates, heures, lieux, références)', async () => {
    const res = await read(new Blob([JPEG]))
    expect(res.status).toBe(200)
    expect((await res.json()).text).toBe('# Tarifs ferry\n1 image(s) lue(s)')
    expect(calls[0].body.model).toBe('claude-haiku-5-5')
    expect(JSON.stringify(calls[0].body)).toContain('Repères')
  })
  it('format inconnu ou clé absente : refus clair', async () => {
    expect((await read(new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])]))).status).toBe(415)
    env.ANTHROPIC_KEY = undefined
    expect((await read(new Blob([JPEG]))).status).toBe(503)
  })
})
