import { describe, expect, it } from 'vitest'
// @ts-expect-error module JS autonome, sans types
import { readPage } from './read.js'
// @ts-expect-error module JS autonome, sans types
import { parseMaps, sourceOf, tiktokData, youtubeId } from './readers.js'

type Route = { body?: string | object; status?: number; type?: string; to?: string }
/** Un faux réseau : la première adresse reconnue répond ; `to` : l'adresse finale après redirection. */
const net = (routes: Array<[string, Route]>) => {
  const seen: string[] = []
  const f = async (url: string) => {
    seen.push(url)
    const r = routes.find(([k]) => url.includes(k))?.[1]
    const res = new Response(typeof r?.body === 'object' ? JSON.stringify(r.body) : r?.body ?? '', { status: r ? r.status ?? 200 : 404, headers: { 'content-type': r?.type ?? (typeof r?.body === 'object' ? 'application/json' : 'text/html') } })
    if (r?.to) Object.defineProperty(res, 'url', { value: r.to })
    return res
  }
  return { f, seen }
}
const u = (x: string) => new URL(x)

describe('V0.76 : quelle source', () => {
  it('reconnaît Maps, Plans, YouTube et TikTok, et laisse le reste au lecteur de pages', () => {
    const got = (x: string) => sourceOf(u(x))
    for (const x of ['https://maps.app.goo.gl/AbC123', 'https://goo.gl/maps/xyz', 'https://www.google.com/maps/place/Louvre', 'https://www.google.fr/maps?q=Louvre', 'https://maps.google.com/?q=Louvre', 'https://maps.apple.com/?q=Louvre', 'https://maps.apple/p/abc']) expect(got(x), x).toBe('maps')
    for (const x of ['https://youtu.be/dQw4w9WgXcQ?si=1', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'https://music.youtube.com/watch?v=dQw4w9WgXcQ']) expect(got(x), x).toBe('youtube')
    for (const x of ['https://vm.tiktok.com/ZMabc/', 'https://www.tiktok.com/@a.b/video/123']) expect(got(x), x).toBe('tiktok')
    for (const x of ['https://www.google.com/search?q=maps', 'https://www.youtube.com/@chaine', 'https://faux-tiktok.com.exemple.fr/x', 'https://www.instagram.com/p/C1abcDEF/', 'https://lemonde.fr']) expect(got(x), x).toBeNull()
    expect(youtubeId(u('https://youtu.be/court'))).toBeNull()
  })
})

describe('V0.76 : Google Maps et Plans', () => {
  it('lit le nom, l’adresse et le repère dans l’adresse du lien', () => {
    expect(parseMaps('https://www.google.com/maps/place/Lohi+Keitto+Iso+Anna/@18.79,98.97,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d18.7991!4d98.9732')).toEqual({ name: 'Lohi Keitto Iso Anna', address: '', lat: 18.7991, lng: 98.9732 })
    expect(parseMaps('https://www.google.com/maps?q=Caf%C3%A9+Nong,+12+rue+du+Lac,+Annecy&ftid=0x1:0x2')).toMatchObject({ name: 'Café Nong', address: '12 rue du Lac, Annecy' })
    expect(parseMaps('https://maps.google.com/?q=45.9,6.12')).toMatchObject({ name: '', lat: 45.9, lng: 6.12 })
    expect(parseMaps('https://maps.apple.com/place?name=Le%20Phare&address=2%20quai%20Sud%2C%20Brest&coordinate=48.38,-4.49')).toEqual({ name: 'Le Phare', address: '2 quai Sud, Brest', lat: 48.38, lng: -4.49 })
    expect(parseMaps('https://maps.app.goo.gl/AbC123')).toBeNull()
  })
  it('suit un lien court, même arrêté sur la page de consentement ou un contrôle de robot', async () => {
    const final = 'https://www.google.com/maps/place/Le+Phare,+2+quai+Sud,+Brest/data=!3d48.38!4d-4.49'
    for (const route of [{ to: final }, { to: `https://consent.google.com/m?continue=${encodeURIComponent(final)}&gl=FR` }, { status: 429, to: `https://www.google.com/sorry/index?continue=${encodeURIComponent(final)}` }, { body: `<a href="${final}">Ouvrir</a>`, to: 'https://maps.app.goo.gl/AbC123' }]) {
      const r = await readPage('https://maps.app.goo.gl/AbC123', net([['maps.app.goo.gl', route]]).f)
      expect(r).toMatchObject({ kind: 'maps', title: 'Le Phare', site: 'Google Maps' })
      expect(r.text).toBe('Lieu : Le Phare\nAdresse : 2 quai Sud, Brest\nPosition : 48.38, -4.49')
    }
  })
  it('un lien refusé est dit illisible, sans rien inventer', async () => {
    expect(await readPage('https://maps.app.goo.gl/AbC123', net([['goo.gl', { status: 403 }]]).f)).toMatchObject({ source: 'maps', status: 422 })
  })
})

describe('V0.76 : YouTube', () => {
  const card = { title: '3 jours à Annecy', author_name: 'Camille Voyage', thumbnail_url: 'https://i.ytimg.com/vi/x/hq.jpg' }
  it('titre, chaîne, durée et description entière ; dit que la vidéo n’est pas écoutée', async () => {
    const page = '<meta property="og:title" content="3 jours"><script>{"videoDetails":{"lengthSeconds":"754","shortDescription":"Les adresses \\"cachées\\" :\\n00:00 Le lac et ses criques, sans la foule du mois d’août\\n04:10 Le marché"}}</script>'
    const r = await readPage('https://youtu.be/dQw4w9WgXcQ', net([['/oembed', { body: card }], ['/watch', { body: page }]]).f, { describe: async () => 'jamais' })
    expect(r).toMatchObject({ kind: 'youtube', title: '3 jours à Annecy', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', description: 'Camille Voyage' })
    expect(r.text).toContain('Durée : 12 min')
    expect(r.text).toContain('Les adresses "cachées" :\n00:00 Le lac')
    expect(r.text).toContain('n’a pas été écouté')
    expect(r.text).not.toContain('jamais')
  })
  it('page fermée : le titre public suffit, la miniature est décrite', async () => {
    const r = await readPage('https://www.youtube.com/shorts/dQw4w9WgXcQ', net([['/oembed', { body: card }], ['/watch', { status: 429 }], ['ytimg', { body: 'jpg', type: 'image/jpeg' }]]).f, { describe: async () => 'Un lac au lever du soleil.' })
    expect(r.title).toBe('3 jours à Annecy')
    expect(r.text).toContain('Un lac au lever du soleil.')
  })
  it('tout est fermé : illisible', async () => {
    expect(await readPage('https://youtu.be/dQw4w9WgXcQ', net([]).f)).toMatchObject({ source: 'youtube', status: 422 })
  })
})

describe('V0.76 : TikTok', () => {
  const video = 'https://www.tiktok.com/@camille/video/7300000000000000001'
  const embed = (item: object) => `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: item } } } })}</script>`
  it('lien court : légende, lieu et durée pris dans la page', async () => {
    const item = { desc: '5 cafés à Annecy', author: { uniqueId: 'camille' }, video: { cover: 'https://cdn.example/c.jpg', duration: 42 }, music: { original: true }, poi: { name: 'Vieille ville', address: 'Annecy' } }
    const r = await readPage('https://vm.tiktok.com/ZMabc/', net([['vm.tiktok.com', { body: embed(item), to: `${video}?_r=1` }], ['cdn.example', { body: 'jpg', type: 'image/jpeg' }]]).f, { describe: async () => 'Une tasse et la liste des cafés.' })
    expect(r).toMatchObject({ kind: 'tiktok', url: video, title: 'Vidéo TikTok de @camille' })
    expect(r.text).toContain('Légende : 5 cafés à Annecy\nLieu indiqué : Vieille ville, Annecy\nDurée : 42 s')
    expect(r.text).toContain('la liste des cafés')
  })
  it('diaporama : toutes les images sont montrées à l’IA', async () => {
    const item = { desc: 'Mes adresses', author: { uniqueId: 'camille' }, imagePost: { images: [1, 2, 3].map((n) => ({ imageURL: { urlList: [`https://cdn.example/${n}.jpg`] } })) } }
    const r = await readPage(video.replace('video', 'photo'), net([['tiktok.com', { body: embed(item), to: video.replace('video', 'photo') }], ['cdn.example', { body: 'jpg', type: 'image/jpeg' }]]).f, { describe: async () => '', describeAll: async (l: unknown[]) => `${l.length} adresses` })
    expect(r).toMatchObject({ media: 'post', title: 'Diaporama TikTok de @camille' })
    expect(r.text).toContain('3 adresses')
  })
  it('page vide : l’aperçu public donne la légende ; sinon illisible', async () => {
    const r = await readPage(video, net([['/oembed', { body: { title: 'Recette de tarte', author_unique_id: 'camille' } }], ['/video/', { body: '<html></html>', to: video }]]).f)
    expect(r.text).toContain('Légende : Recette de tarte')
    expect(await readPage(video, net([]).f)).toMatchObject({ source: 'tiktok', status: 422 })
    expect(tiktokData('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{pas du json</script>')).toBeNull()
  })
})

describe('V0.76 : publication Instagram à plusieurs images', () => {
  const post = (n: number) => {
    const node = (i: number) => ({ node: { display_url: `https://cdn.example/grand-${i}.jpg`, display_resources: [{ src: `https://cdn.example/petit-${i}.jpg`, config_width: 320 }, { src: `https://cdn.example/moyen-${i}.jpg`, config_width: 750 }] } })
    const ctx = JSON.stringify({ gql_data: { shortcode_media: { owner: { username: 'camille' }, display_url: 'https://cdn.example/grand-0.jpg', edge_media_to_caption: { edges: [{ node: { text: 'Fais défiler pour mes adresses' } }] }, edge_sidecar_to_children: { edges: Array.from({ length: n }, (_, i) => node(i)) } } } })
    return `<script>s.handle({"contextJSON":${JSON.stringify(ctx)}})</script>`
  }
  it('lit les images, six au plus, à une taille lisible, et dit combien', async () => {
    const { f, seen } = net([['/embed/captioned/', { body: post(8) }], ['cdn.example', { body: 'jpg', type: 'image/jpeg' }]])
    const r = await readPage('https://www.instagram.com/p/C1abcDEF/', f, { describe: async () => 'jamais', describeAll: async (l: unknown[]) => `${l.length} cafés avec leur adresse` })
    expect(r.text).toContain('Ce que montrent les images (6 lues sur 8) :\n6 cafés avec leur adresse')
    expect(r.text).not.toContain('jamais')
    expect(seen.filter((x) => x.includes('cdn.example')).every((x) => x.includes('moyen'))).toBe(true)
  })
})
