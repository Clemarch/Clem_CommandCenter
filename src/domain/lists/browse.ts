/**
 * V1.00 : retrouver une liste parmi des centaines. Tout est pur, local et sans IA :
 * un thème par liste (déduit de son nom, de son projet, puis de son contenu ; corrigeable dans la liste),
 * quatre façons de ranger, et une recherche qui lit aussi le contenu des listes.
 */
import type { List, ListItem, ListItemKind, ListTheme, Project } from '../../db/types'
import { normalizePhrase } from '../../lib/text'
import { countriesIn } from '../countries'

/** `alias` : ce qu'on tape aussi pour trouver ce thème (« kdo papa »). L'ordre est celui de l'écran. */
export const THEMES: Record<ListTheme, { icon: string; name: string; alias?: string }> = {
  gifts: { icon: '🎁', name: 'Cadeaux', alias: 'cadeau kdo' },
  shopping: { icon: '🛒', name: 'Courses et achats', alias: 'shopping' },
  travel: { icon: '✈️', name: 'Voyages' },
  food: { icon: '🍽️', name: 'Restos et recettes', alias: 'restaurant cuisine' },
  culture: { icon: '📚', name: 'Lire, voir, écouter' },
  home: { icon: '🏠', name: 'Maison' },
  sport: { icon: '🏃', name: 'Sport et santé' },
  create: { icon: '🎨', name: 'Créer', alias: 'creation' },
  tools: { icon: '🧠', name: 'Outils et travail' },
  other: { icon: '🗂️', name: 'Autres' },
}
export const THEME_KEYS = Object.keys(THEMES) as ListTheme[]

/** Mots entiers, sans accents. La première règle qui répond gagne : « Cadeaux voyage » est un cadeau, « Course à pied » du sport. */
const RULES: Array<[ListTheme, RegExp]> = ([
  ['gifts', 'cadeaux?|kdos?|offrir|noel|anniversaires?|anniv|naissance|wishlist'],
  ['sport', 'course a pied|sports?|running|muscu(?:lation)?|yoga|escalade|velo|natation|fitness|sante|medicaments?'],
  ['travel', 'voyages?|vacances|itineraires?|valises?|visiter|visites?|sejours?|hotels?|week ends?|weekends?|roadtrip|bagages?'],
  ['food', 'restos?|restaurants?|recettes?|cuisin(?:e|er)|manger|bars?|cafes?|vins?|cocktails?|repas|menus?|patisseries?'],
  ['culture', 'livres?|bds?|bandes? dessinees?|mangas?|romans?|films?|series?|cine(?:ma)?|musiques?|albums?|playlists?|podcasts?|lire|lectures?|ecouter|theatre|musees?|expos?|concerts?|jeux'],
  ['home', 'maison|appart(?:ement)?|deco(?:ration)?|meubles?|travaux|bricolage|jardin|plantes?|menage|demenagement'],
  ['create', 'dessins?|dessiner|peinture|aquarelle|photos?|photographie|couture|tricot|diy|creati(?:f|on|ons|ve)|ecriture|montage'],
  ['tools', 'outils?|ia|logiciels?|apps?|applications?|sites?|tech|informatique|code|travail|boulot|bureau|reunions?|clients?|productivite'],
  ['shopping', 'courses?|achats?|acheter|shopping|supermarche|epicerie|pharmacie|materiel'],
] as Array<[ListTheme, string]>).map(([t, words]) => [t, new RegExp(`\\b(?:${words})\\b`)])

const BY_KIND: Partial<Record<ListItemKind, ListTheme>> = { book: 'culture', music: 'culture', recipe: 'food' }

function themeOfText(text: string): ListTheme | undefined {
  const t = normalizePhrase(text)
  const found = RULES.find(([, re]) => re.test(t))?.[0]
  // Un pays fait un voyage, sauf si le nom dit déjà autre chose
  return found ?? (countriesIn(text).length ? 'travel' : undefined)
}

export function guessTheme(list: Pick<List, 'name'>, project: Pick<Project, 'name'> | undefined, items: Array<Pick<ListItem, 'kind'>>): ListTheme {
  const said = themeOfText(list.name)
  if (said) return said
  for (const [kind, theme] of Object.entries(BY_KIND)) if (items.filter((i) => i.kind === kind).length * 2 > items.length) return theme
  return (project && themeOfText(project.name)) ?? 'other'
}

export interface ListCard {
  list: List
  project?: Project
  theme: ListTheme
  /** Ce qui reste dans la liste (ni coché ni supprimé), le plus récent d'abord. */
  items: ListItem[]
  kinds: Array<[ListItemKind, number]>
  photo?: string
  /** Date du dernier ajout (de la création pour une liste vide). */
  last: string
  /** Textes prêts à comparer : le nom, ce qui le complète (projet, thème), et chaque élément. */
  name: string
  about: string
  texts: string[]
}

const hay = (...s: Array<string | undefined>) => ` ${normalizePhrase(s.filter(Boolean).join(' '))}`

export function buildCards(lists: List[], items: ListItem[], projects: Project[]): ListCard[] {
  const projectOf = new Map(projects.filter((p) => !p.deletedAt).map((p) => [p.id, p]))
  const itemsOf = new Map<string, ListItem[]>()
  for (const i of items) {
    if (i.done || i.deletedAt) continue
    const has = itemsOf.get(i.listId)
    if (has) has.push(i)
    else itemsOf.set(i.listId, [i])
  }
  return lists.filter((l) => !l.deletedAt).map((list) => {
    const own = (itemsOf.get(list.id) ?? []).sort((a, b) => b.order - a.order)
    const project = list.projectId ? projectOf.get(list.projectId) : undefined
    const theme = list.theme ?? guessTheme(list, project, own)
    const kinds = new Map<ListItemKind, number>()
    for (const i of own) if (i.kind && i.kind !== 'item') kinds.set(i.kind, (kinds.get(i.kind) ?? 0) + 1)
    return {
      list, project, theme, items: own,
      kinds: [...kinds].sort((a, b) => b[1] - a[1]).slice(0, 4),
      photo: own.find((i) => i.kind === 'photo' && i.attachmentId)?.attachmentId,
      last: own.reduce((m, i) => (i.createdAt > m ? i.createdAt : m), list.createdAt),
      name: hay(list.name),
      about: hay(project?.name, theme === 'other' ? '' : THEMES[theme].name, THEMES[theme].alias),
      texts: own.map((i) => hay(i.text, i.summary, i.notes, i.info && Object.values(i.info).join(' '))),
    }
  })
}

// ───────────────────────── Ranger ─────────────────────────

export type ListOrder = 'theme' | 'recent' | 'alpha' | 'project'
export const ORDER_NAME: Record<ListOrder, string> = { theme: 'Par thème', recent: 'Derniers ajouts', alpha: 'A → Z', project: 'Par projet' }

export interface ListGroup { key: string; title: string; theme?: ListTheme; project?: Project; cards: ListCard[] }

const byName = (a: ListCard, b: ListCard) => a.list.name.localeCompare(b.list.name, 'fr', { sensitivity: 'base', numeric: true })
/** Une liste vide n'aide pas à passer à l'action : elle passe après les autres. */
const byRecent = (a: ListCard, b: ListCard) => Number(!a.items.length) - Number(!b.items.length) || b.last.localeCompare(a.last) || byName(a, b)

const DAY = 86_400_000
function age(iso: string, now: Date): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const t = Date.parse(iso)
  return t >= today ? 'Aujourd’hui' : t >= today - 6 * DAY ? 'Ces 7 derniers jours' : t >= today - 29 * DAY ? 'Ces 30 derniers jours' : 'Plus ancien'
}

export function groupCards(cards: ListCard[], order: ListOrder, now: Date): ListGroup[] {
  if (order === 'theme') return THEME_KEYS.map((t) => ({ key: t, title: THEMES[t].name, theme: t, cards: cards.filter((c) => c.theme === t).sort(byRecent) })).filter((g) => g.cards.length)
  const groups = new Map<string, ListGroup>()
  const put = (key: string, title: string, c: ListCard, project?: Project) => {
    const g = groups.get(key)
    if (g) g.cards.push(c)
    else groups.set(key, { key, title, project, cards: [c] })
  }
  if (order === 'alpha') {
    for (const c of [...cards].sort(byName)) {
      const first = c.name.trim().charAt(0).toUpperCase()
      const letter = /[A-Z]/.test(first) ? first : '#'
      put(letter, letter, c)
    }
    return [...groups.values()].sort((a, b) => Number(a.key === '#') - Number(b.key === '#'))
  }
  if (order === 'recent') {
    for (const c of [...cards].sort((a, b) => b.last.localeCompare(a.last) || byName(a, b))) { const a = age(c.last, now); put(a, a, c) }
    return [...groups.values()]
  }
  for (const c of [...cards].sort(byRecent)) put(c.project?.id ?? '', c.project ? `${c.project.emoji ? `${c.project.emoji} ` : ''}${c.project.name}` : 'Sans projet', c, c.project)
  return [...groups.values()].sort((a, b) => Number(!a.key) - Number(!b.key) || (a.project?.name ?? '').localeCompare(b.project?.name ?? '', 'fr'))
}

// ───────────────────────── Chercher ─────────────────────────

/** Mots qui n'aident pas à choisir : « la liste de cadeaux pour papa » cherche « cadeaux papa ». */
const NOISE = new Set('a au aux d de des du en et l la le les liste listes ma mes mon pour sa ses son un une'.split(' '))

export function queryWords(q: string): string[] {
  const all = normalizePhrase(q).split(' ').filter(Boolean)
  // Le dernier mot est peut-être en train d'être tapé (« le » de « legumes ») : il n'est retiré que suivi d'une espace
  const typing = !/\s$/.test(q)
  const kept = all.filter((w, i) => (typing && i === all.length - 1) || !NOISE.has(w))
  // « cadeaux » trouve « cadeau », et l'inverse : on compare des débuts de mots
  return (kept.length ? kept : all).map((w) => (w.length > 4 ? w.replace(/[sx]$/, '') : w))
}

/** `items` : les éléments qui expliquent pourquoi la liste sort (vide quand son nom, son projet ou son thème suffit). */
export interface ListHit { card: ListCard; items: ListItem[]; rank: 0 | 1 | 2 }

/** Chaque mot tapé doit commencer un mot de la liste, ou d'un même élément : « papa bd » trouve la BD de « Cadeaux Papa ». */
export function searchLists(cards: ListCard[], q: string): ListHit[] {
  const words = queryWords(q).map((w) => ` ${w}`)
  if (!words.length) return []
  const hits: ListHit[] = []
  for (const card of cards) {
    if (words.every((w) => card.name.includes(w))) { hits.push({ card, items: [], rank: 0 }); continue }
    const missing = words.filter((w) => !card.name.includes(w) && !card.about.includes(w))
    if (!missing.length) { hits.push({ card, items: [], rank: 1 }); continue }
    const items = card.items.filter((_, i) => missing.every((w) => card.texts[i].includes(w)))
    if (items.length) hits.push({ card, items, rank: 2 })
  }
  return hits.sort((a, b) => a.rank - b.rank || byRecent(a.card, b.card))
}
