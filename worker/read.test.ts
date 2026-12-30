import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
// @ts-expect-error module JS autonome, sans types
import { handle } from './mailbox.js'
// @ts-expect-error module JS autonome, sans types
import { decode, htmlText, instagramCaption, instagramData, instagramVideo, readPage, safeUrl, trimCaption } from './read.js'

function fakeD1() {
  const sql = new DatabaseSync(':memory:')
  return {
    prepare(q: string) {
      let args: unknown[] = []
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt },
        async run() { const r = sql.prepare(q).run(...(args as never[])); return { meta: { changes: Number(r.changes) } } },
        async all() { return { results: sql.prepare(q).all(...(args as never[])) } },
        async first() { return sql.prepare(q).get(...(args as never[])) ?? null },
      }
      return stmt
    },
  }
}

const PAGE = `<!doctype html><html><head><title>Festival Juhla Valo 2027 – Vanha Rauma</title>
<meta property="og:site_name" content="Finland Tourism">
<meta name="description" content="Lâcher de lanternes &amp; programme complet">
<script type="application/ld+json">{"@type":"Event","name":"Juhla Valo","startDate":"2027-11-14","location":{"name":"Iso Joki","address":{"addressLocality":"Vanha Rauma","addressCountry":"TH"}},"offers":{"price":"4500","priceCurrency":"THB"}}</script>
<script>var tracking = 1</script><style>p{}</style></head>
<body><nav>Menu Accueil</nav><main><h1>Juhla Valo</h1><p>Billets en vente jusqu’au 1er novembre.</p><p>Navette depuis la vieille ville à 16&nbsp;h.</p></main><footer>Mentions</footer></body></html>`

const EMBED = `<div class="EmbedCaption"><div class="Caption"><a class="CaptionUsername" href="#">voyage.exemple</a> Meilleur lohi keitto de Vanha Rauma 🍜 Lohi Keitto Iso Anna, ouvert 8h–15h, fermé le lundi.<br>#rauma</div><div class="CaptionComments">12 commentaires</div></div>`

const fetchFor = (routes: Record<string, { body: string; type?: string; status?: number }>) => {
  const seen: Array<{ url: string; ua: string }> = []
  const f = async (url: string, init: RequestInit) => {
    seen.push({ url, ua: String((init.headers as Record<string, string>)['User-Agent']) })
    const hit = Object.entries(routes).find(([k]) => url.includes(k))
    if (!hit) return new Response('introuvable', { status: 404 })
    return new Response(hit[1].body, { status: hit[1].status ?? 200, headers: { 'content-type': hit[1].type ?? 'text/html; charset=utf-8' } })
  }
  return { f, seen }
}

describe('V0.25 : lecteur de liens (page web, Instagram)', () => {
  it('refuse les adresses locales, privées et les autres protocoles', () => {
    for (const u of ['file:///etc/passwd', 'http://localhost:8080', 'http://192.168.1.1/admin', 'http://10.0.0.2', 'http://127.0.0.1', 'javascript:alert(1)', 'https://user:pw@site.fr', 'http://intranet', 'http://[::1]/']) expect(safeUrl(u), u).toBeNull()
    expect(safeUrl('https://www.instagram.com/p/C1abcDEF/')?.hostname).toBe('www.instagram.com')
  })

  it('page web : titre, site, description, données d’événement et texte principal, sans menus ni scripts', async () => {
    const { f } = fetchFor({ 'tourism.example': { body: PAGE } })
    const r = await readPage('https://tourism.example/juhla-valo', f)
    expect(r.kind).toBe('web')
    expect(r.title).toBe('Festival Juhla Valo 2027 – Vanha Rauma')
    expect(r.site).toBe('Finland Tourism')
    expect(r.description).toBe('Lâcher de lanternes & programme complet')
    expect(r.text).toContain('Event : Juhla Valo · début 2027-11-14 · lieu Iso Joki, Vanha Rauma, TH · prix 4500 THB')
    expect(r.text).toContain('Billets en vente jusqu’au 1er novembre.')
    expect(r.text).toContain('Navette depuis la vieille ville à 16 h.')
    expect(r.text).not.toMatch(/tracking|Menu Accueil|Mentions/)
  })

  it('Instagram : la légende de la publication (page embed), avec son auteur', async () => {
    const { f, seen } = fetchFor({ '/embed/captioned/': { body: EMBED } })
    const r = await readPage('https://www.instagram.com/reel/C9xYz_12/?igsh=abc', f)
    expect(seen[0].url).toBe('https://www.instagram.com/p/C9xYz_12/embed/captioned/')
    expect(r.kind).toBe('instagram')
    expect(r.description).toBe('@voyage.exemple')
    expect(r.text).toContain('Lohi Keitto Iso Anna, ouvert 8h–15h, fermé le lundi.')
    expect(r.text).not.toContain('commentaires')
  })

  it('Instagram sans légende lisible : les balises de partage, sinon une erreur claire', async () => {
    const og = '<meta property="og:title" content="Chez Iso Anna"><meta property="og:description" content="1 200 j’aime – « Le meilleur lohi keitto »">'
    const { f, seen } = fetchFor({ '/embed/': { body: '<div>Rien</div>' }, 'instagram.com/p/AbCdE1/': { body: og } })
    const r = await readPage('https://instagram.com/p/AbCdE1/', f)
    expect(r.text).toBe('1 200 j’aime – « Le meilleur lohi keitto »')
    expect(r.title).toBe('Chez Iso Anna')
    expect(seen[1].ua).toMatch(/facebookexternalhit/)
    const none = await readPage('https://instagram.com/p/Zzzzz9/', fetchFor({}).f)
    expect(none.status).toBe(422)
  })

  it('Reel : l’audio de la vidéo est transcrit, l’image décrite quand il y a peu de texte (V0.26)', async () => {
    const embed = `<div class="Caption"><a class="CaptionUsername">chef.exemple</a> Recette 👇</div><img class="EmbeddedMediaImage" src="https://cdn.example/p.jpg"><script>{"video_url":"https:\\/\\/cdn.example\\/r.mp4?a=1\\u0026b=2"}</script>`
    expect(instagramVideo(embed, '')).toBe('https://cdn.example/r.mp4?a=1&b=2')
    const { f, seen } = fetchFor({ '/embed/captioned/': { body: embed }, 'cdn.example/r.mp4': { body: 'video', type: 'video/mp4' }, 'cdn.example/p.jpg': { body: 'jpg', type: 'image/jpeg' } })
    const heard: string[] = []
    const r = await readPage('https://www.instagram.com/reel/AbC123x/', f, {
      transcribe: async (_b: ArrayBuffer, type: string) => { heard.push(type); return 'Faites revenir l’ail, puis le basilic finnois.' },
      describe: async () => 'Un wok de pad kra pao.',
    })
    expect(heard).toEqual(['video/mp4'])
    expect(r.media).toBe('reel')
    expect(r.transcribed).toBe(true)
    expect(r.title).toBe('Reel de @chef.exemple')
    expect(r.text).toContain('Légende : Recette 👇')
    expect(r.text).toContain('Transcription de l’audio du Reel : Faites revenir l’ail'.replace('’', "'"))
    expect(r.text).toContain('Ce que montre l’image : Un wok'.replace('’', "'"))
    expect(seen.some((x) => x.url.includes('r.mp4'))).toBe(true)
    // Sans outils (pas de clé) : la page seule, sans téléchargement
    const { f: f2, seen: s2 } = fetchFor({ '/embed/captioned/': { body: embed } })
    const plain = await readPage('https://www.instagram.com/reel/AbC123x/', f2)
    expect(plain.transcribed).toBeUndefined()
    expect(s2.some((x) => x.url.includes('r.mp4'))).toBe(false)
  })

  it('outils : entités HTML, légende, texte', () => {
    expect(decode('L&#39;&eacute;t&eacute; &#x1F334; &amp; co')).toBe('L\'été 🌴 & co')
    expect(instagramCaption(EMBED).user).toBe('voyage.exemple')
    expect(htmlText('<ul><li>Un</li><li>Deux</li></ul>')).toBe('• Un\n• Deux')
  })

  it('route /read : clé exigée, JSON en entrée, lecture comptée', async () => {
    const env = { TOKEN: 'k', DB: fakeD1() }
    const { f } = fetchFor({ 'tourism.example': { body: PAGE } })
    const post = (body: string, auth = 'Bearer k') => new Request('https://box.example/read', { method: 'POST', body, headers: { Authorization: auth, 'Content-Type': 'application/json' } })
    expect((await handle(post('{"url":"https://tourism.example/x"}', 'Bearer non'), env, f)).status).toBe(401)
    expect((await handle(post('pas du json'), env, f)).status).toBe(400)
    expect((await handle(post('{"url":"http://127.0.0.1/"}'), env, f)).status).toBe(400)
    const ok = await handle(post('{"url":"https://tourism.example/x"}'), env, f)
    expect(ok.status).toBe(200)
    expect((await ok.json()).title).toContain('Juhla Valo')
    const n = await env.DB.prepare("SELECT n FROM ai_usage WHERE kind = 'lecture-lien'").first() as { n: number }
    expect(n.n).toBe(1)
  })

  it('V0.26 : Instagram fermé au serveur → Claude lit ou cherche la publication sur le web (outils web, Haiku)', async () => {
    const env = { TOKEN: 'k', DB: fakeD1(), ANTHROPIC_KEY: 'sk-ant' }
    const bodies: Array<{ tools?: Array<{ type: string }>; model: string }> = []
    const f = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('instagram.com')) return new Response('login', { status: 403 })
      const body = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : '{}')))
      bodies.push(body)
      return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text: '@chef.exemple : recette du pad kra pao, street food de Helsinki (Soi 38).' }], usage: { input_tokens: 10, output_tokens: 5 } }), { headers: { 'content-type': 'application/json' } })
    }
    const res = await handle(new Request('https://box.example/read', { method: 'POST', body: '{"url":"https://www.instagram.com/reel/ABC123/"}', headers: { Authorization: 'Bearer k' } }), env, f)
    expect(res.status).toBe(200)
    const r = await res.json()
    expect(r.text).toContain("D'après le web : @chef.exemple")
    expect(r.media).toBe('reel')
    expect(bodies[0].model).toBe('claude-haiku-5-5')
    expect(bodies[0].tools?.map((t) => t.type)).toEqual(['web_fetch_20260318', 'web_search_20260318'])
  })
})

/** Page embed d'Instagram telle qu'elle arrive en 2026 : les données de la publication dans « contextJSON », échappées deux fois. */
function embedWith(media: Record<string, unknown>, blocked: boolean) {
  const ctx = JSON.stringify({ context: { type: 'GraphVideo', shortcode: 'DAbc123', copyright_blocked: blocked }, gql_data: { shortcode_media: { __typename: 'GraphVideo', is_video: true, product_type: 'clips', ...media } } })
  return `<div class="Caption"><a class="CaptionUsername">x</a> légende HTML</div><script>s.handle({"contextJSON":${JSON.stringify(ctx)}})</script>`
}

describe('V0.47 : Reels lus depuis les données de la page embed', () => {
  const media = {
    owner: { username: 'lyon.food' },
    edge_media_to_caption: { edges: [{ node: { text: 'Le meilleur bouchon de Lyon 🍷\nDaniel et Denise, 156 rue de Créqui\nMenu à 39 €\n\n#lyon #bouchon #food #foodie #france #restaurant #miam #gastronomie #lyonnais #weekend' } }] },
    display_url: 'https://cdn.example/cover.jpg',
    video_duration: 31.5,
    clips_music_attribution_info: { song_name: 'Original audio', artist_name: 'lyon.food', uses_original_audio: true },
  }

  it('données : auteur, légende complète, vidéo, musique', () => {
    const d = instagramData(embedWith({ ...media, video_url: 'https://cdn.example/r.mp4?a=1&b=2' }, false))
    expect(d.user).toBe('lyon.food')
    expect(d.caption).toContain('156 rue de Créqui')
    expect(d.video).toBe('https://cdn.example/r.mp4?a=1&b=2')
    expect(d.blocked).toBe(false)
    expect(d.song).toBe('')
    expect(instagramData('<div>rien</div>')).toBeNull()
    expect(instagramData('"contextJSON":"pas du json"')).toBeNull()
  })

  it('légende : la traîne de hashtags est raccourcie, le texte gardé', () => {
    expect(trimCaption('Le bouchon 🍷\nMenu à 39 €\n\n#a #b #c #d #e #f #g #h #i #j')).toBe('Le bouchon 🍷\nMenu à 39 €\n#a #b #c #d #e #f #g #h')
    expect(trimCaption('Super spot #a #b #c #d #e')).toBe('Super spot\n#a #b #c #d #e')
    expect(trimCaption('Va au #Louvre le soir')).toBe('Va au #Louvre le soir')
  })

  it('Reel à voix off : la vidéo du JSON est écoutée, la couverture pas décrite si l’audio suffit', async () => {
    const embed = embedWith({ ...media, video_url: 'https://cdn.example/r.mp4' }, false)
    const { f, seen } = fetchFor({ '/embed/captioned/': { body: embed }, 'cdn.example/r.mp4': { body: 'video', type: 'video/mp4' }, 'cdn.example/cover.jpg': { body: 'jpg', type: 'image/jpeg' } })
    const r = await readPage('https://www.instagram.com/reel/DAbc123/?igsh=xyz', f, {
      transcribe: async () => 'Ici on mange le meilleur tablier de sapeur de Lyon, réservez deux jours avant, c’est toujours plein le samedi soir.',
      describe: async () => 'Une assiette de quenelles.',
    })
    expect(r.title).toBe('Reel de @lyon.food')
    expect(r.transcribed).toBe(true)
    expect(r.audio).toBe('transcribed')
    expect(r.text).toContain('Daniel et Denise, 156 rue de Créqui')
    expect(r.text).toContain('Transcription de l\'audio du Reel : Ici on mange')
    expect(r.text).not.toContain('#weekend')
    expect(seen.some((x) => x.url.includes('cover.jpg'))).toBe(false)
  })

  it('Reel avec une musique : pas de vidéo, la couverture est décrite et l’IA sait pourquoi', async () => {
    const embed = embedWith({ ...media, clips_music_attribution_info: { song_name: 'Womxn', artist_name: 'Låpsley', uses_original_audio: false } }, true)
    const { f } = fetchFor({ '/embed/captioned/': { body: embed }, 'instagram.com/reel/': { body: '<meta property="og:title" content="Lyon Food on Instagram: &quot;Le meilleur bouchon…&quot;">' }, 'cdn.example/cover.jpg': { body: 'jpg', type: 'image/jpeg' } })
    const r = await readPage('https://www.instagram.com/reel/DAbc123/', f, { transcribe: async () => 'rien', describe: async () => 'Texte à l’écran : « TOP 3 bouchons de Lyon ».' })
    expect(r.audio).toBe('blocked')
    expect(r.transcribed).toBeUndefined()
    expect(r.title).toBe('Reel de @lyon.food')
    expect(r.text).toContain('« Womxn — Låpsley »')
    expect(r.text).toContain('Ce que montre l\'image : Texte à l’écran')
  })
})

describe('V0.55 : balises de partage d’Instagram', () => {
  it('« 12 likes, 0 comments - compte le … » est retiré, la légende qui suit reste', async () => {
    const og = (d: string) => `<meta property="og:description" content="${d}"><meta property="og:title" content="LOCAL Clay sur Instagram">`
    const read = async (d: string) => (await readPage('https://www.instagram.com/p/AbCdE1/', async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input)
      return new Response(url.includes('/embed/') ? '<div>Rien</div>' : og(d), { headers: { 'content-type': 'text/html' } })
    })) as { text?: string; error?: string }
    expect((await read('12 likes, 0 comments - club.poterie le  June 2, 2026')).text).toBe('')
    expect((await read('1,234 likes, 56 comments - chef.exemple on March 3, 2026: &quot;Le meilleur soupe finnoise de Helsinki&quot;')).text).toBe('Le meilleur soupe finnoise de Helsinki')
  })
})

