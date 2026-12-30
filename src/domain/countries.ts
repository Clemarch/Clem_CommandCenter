/**
 * De quel pays parle ce texte ? (V0.54) Sans IA ni réseau : le nom du pays, ses adjectifs et ses étapes courantes.
 * Sert à ne pas mélanger les pays : « Tafraout » est au Maroc, il n'a rien à faire dans le projet Finlande.
 * Un lieu inconnu ne dit rien : dans le doute, on ne déplace pas et on n'exclut pas.
 */
import type { Project } from '../db/types'
import { stripAccents } from '../lib/text'

/** Nom affiché → mots reconnus (sans accents, en minuscules). Les mots ambigus en français sont laissés de côté. */
const COUNTRIES: Record<string, string> = {
  'Thaïlande': 'thailande|thailand|thai|thais|thailandais(?:e|es)?|bangkok|chiang (?:mai|rai|dao|khong)|mae (?:salong|chan|sai|hong son)|pai canyon|doi (?:inthanon|suthep)|ayutthaya|sukhothai|phuket|krabi|koh [a-z]+|ko (?:lipe|lanta|samui|tao|phangan|phi phi|chang)|khao sok|surat thani|hat yai|trang|kanchanaburi|hua hin|railay',
  Laos: 'laos|lao|laotien(?:ne)?s?|huay xai|houay xay|houei sai|pak ?beng|luang prabang|vientiane|vang vieng|nong khiaw|muang ngoi|luang namtha|pakse|si phan don|don det|thakhek|kuang si',
  Vietnam: 'vietnam|vietnamien(?:ne)?s?|hanoi|ho chi minh|saigon|hoi an|da nang|danang|hue|halong|ha long|ninh binh|sapa|ha giang|phu quoc|dalat',
  Cambodge: 'cambodge|cambodgien(?:ne)?s?|khmers?|phnom penh|siem reap|angkor|battambang|kampot|koh rong|sihanoukville',
  Birmanie: 'birmanie|myanmar|birman(?:e|es|s)?|yangon|rangoun|mandalay|bagan|lac inle',
  Malaisie: 'malaisie|malaisien(?:ne)?s?|kuala lumpur|langkawi|penang|george town|malacca|perhentian|tioman|cameron highlands|kota kinabalu|sabah|sarawak',
  Singapour: 'singapour|singapore|singapourien(?:ne)?s?|sentosa',
  'Indonésie': 'indonesie|indonesien(?:ne)?s?|bali|lombok|gili|ubud|jakarta|yogyakarta|komodo|flores|sumatra|raja ampat|canggu',
  Philippines: 'philippines|philippin(?:e|s)?|manille|palawan|el nido|cebu|siargao|bohol',
  'Sri Lanka': 'sri lanka|sri lankais(?:e|es)?|colombo|kandy|sigiriya|mirissa|galle|nuwara eliya|arugam bay|trincomalee|dambulla',
  Maldives: 'maldives?|maldivien(?:ne)?s?|dhigurah|maafushi|thulusdhoo|ukulhas|fulidhoo|hulhumale|baa atoll|ari atoll',
  'Émirats': 'emirats|dubai|abu dhabi',
  Inde: 'inde|indien(?:ne)?s?|new delhi|delhi|mumbai|goa|jaipur|kerala|varanasi|agra',
  'Népal': 'nepal|nepalais(?:e|es)?|katmandou|kathmandu|pokhara|annapurna|bhaktapur|patan|lukla',
  Japon: 'japon|japonais(?:e|es)?|tokyo|kyoto|osaka|hiroshima|hokkaido|okinawa|nara',
  'Corée du Sud': 'coree|coreen(?:ne)?s?|seoul|busan|jeju',
  Chine: 'chine|chinois(?:e|es)?|pekin|shanghai|hong kong|chengdu',
  Portugal: 'portugal|portugais(?:e|es)?|lisbonne|porto|algarve|sintra|madere|acores',
  Espagne: 'espagne|espagnol(?:e|es|s)?|madrid|barcelone|seville|valence espagne|grenade espagne|canaries|arrecife|corralejo|teguise|tejeda|betancuria|baleares|majorque|ibiza',
  Italie: 'italie|italien(?:ne)?s?|rome|milan|naples|venise|florence italie|sicile|sardaigne|toscane|pouilles',
  'Grèce': 'grece|athenes|crete|santorin|mykonos|corfou',
  Finlande: 'finlande|finland|finnois(?:es?)?|finlandais(?:es?)?|helsinki|tampere|kotka|oulu|rovaniemi|vanha (?:rauma|porvoo|vaasa|turku)|iso (?:salo|anna|joki|mari|aho)|cap (?:hanko|uto|emasalo|porkkala(?: sud)?)|lac inari|mont (?:saana|kallio)|savon linna|seina joki|laponie',
  'Norvège': 'norvege|norvegien(?:ne)?s?|oslo|bergen|tromso|lofoten',
  Turquie: 'turquie|turcs?|turques?|istanbul|ankara|bodrum|cappadoce',
  'Pérou': 'perou|peruvien(?:ne)?s?|lima|cuzco|arequipa|machu picchu|rio ica|san blas|ilo|rio colca',
  Maroc: 'maroc|marocain(?:e|es|s)?|marrakech|fes|casablanca|essaouira|agadir|chefchaouen|rabat|beni mellal|tafraout|souk larba|ait baha|oued zem|sidi ifni',
}
const RE = Object.entries(COUNTRIES).map(([name, w]) => ({ name, re: new RegExp(`(?<![a-z0-9])(?:${w})(?![a-z0-9])`) }))

/** Les pays dont parle ce texte, dans l'ordre de la table. */
export function countriesIn(text: string): string[] {
  const t = stripAccents(text.toLowerCase()).replace(/[-’']/g, ' ')
  return RE.filter((c) => c.re.test(t)).map((c) => c.name)
}

const WHOLE = RE.map((c) => new RegExp(`^(?:${c.re.source})$`))
/** V0.73 : ce texte n'est-il que le nom d'un pays, d'une ville ou d'une étape courante ? */
export function isPlaceName(text: string): boolean {
  const t = stripAccents(text.toLowerCase()).replace(/[-’']/g, ' ').replace(/\s+/g, ' ').trim()
  return WHOLE.some((re) => re.test(t))
}

type Placed = Pick<Project, 'name' | 'stages' | 'also'>
/** Les pays du projet : son nom, ses étapes, et ceux que tu as choisi d'y garder. Vide : le projet n'est pas lié à un pays. */
export function projectCountries(p: Placed): string[] {
  const own = countriesIn(p.name)
  return own.length ? [...new Set([...own, ...(p.stages ?? []).flatMap((s) => countriesIn(s.name)), ...(p.also ?? [])])] : []
}

/** Le pays étranger dont parle ce texte, si le projet est lié à un autre pays ; rien si le texte parle aussi du sien. */
export function abroad(text: string, home: string[]): string | undefined {
  if (!home.length) return undefined
  const said = countriesIn(text)
  return said.length && !said.some((c) => home.includes(c)) ? said[0] : undefined
}

/** Ce texte peut-il aller dans ce projet ? Non s'il ne parle que d'un autre pays. */
export const fitsProject = (text: string, p: Placed): boolean => !abroad(text, projectCountries(p))

/** Le projet de ce pays (et seulement de celui-là), s'il existe. */
export const projectOfCountry = <P extends Placed & Pick<Project, 'status' | 'deletedAt'>>(country: string, projects: P[]): P | undefined =>
  projects.find((p) => !p.deletedAt && p.status !== 'done' && countriesIn(p.name).join() === country)
