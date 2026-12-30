/**
 * Carnets de voyage (V0.12) : un PDF d'itinéraire partagé au Cockpit (« Europe — la suite », version 32…)
 * devient un projet vivant :
 * - une note par jour (programme, « On dort : … ») et par partie (Maroc, Népal, sources…) ;
 * - une note « L'essentiel » (le haut de page), mise à jour à chaque version ;
 * - des tâches datées pour ce qui est à réserver ou à faire (« Maintenant : … », « Mardi 8 au plus tard : … »,
 *   « Aujourd'hui, à faire : … », « réserver la barque… ») ;
 * - à la version suivante, les mêmes notes sont réécrites (pas de doublon), les tâches nouvelles s'ajoutent,
 *   et celles déjà faites ne reviennent pas.
 *
 * Le découpage est local (aucune IA, aucune limite de taille) : il suit le gabarit du carnet
 * (titre, « du … au … », « Version N du … », jours en capitales « LUNDI 7 DÉCEMBRE — … »).
 */
import { normalizeTrip } from './tripLayout'
import { stripAccents } from '../lib/text'

export interface TripDay {
  /** AAAA-MM-JJ */
  date: string
  label: string
  title: string
  holiday?: boolean
  sleep?: string
  /** Lieu de l'étape (tiré de « On dort », sinon celui de la veille) : Cap Hanko, Vanha Rauma… */
  place?: string
  /** Partie du carnet qui contient ce jour (« Finlande — du 6 au 28 décembre »). */
  section?: string
  body: string
  todos: TripTodo[]
}

export interface TripTodo {
  /** Clé stable d'une version à l'autre (date + texte normalisé). */
  key: string
  title: string
  details: string
  dueAt?: string
  /** Échéance ferme (réserver, « au plus tard ») : l'urgence monte toute seule en s'en approchant. */
  deadline?: string
  /** Fin de fenêtre (acheter, demander, décider) : l'urgence monte aussi, sans rendre la tâche importante. */
  windowEnd?: string
  /** 1 utile · 2 importante · 3 critique (jamais 0 pour un carnet). */
  importance: 1 | 2 | 3
}

export interface TripSection { key: string; title: string; body: string }

export interface Trip {
  key: string
  title: string
  subtitle?: string
  start?: string
  end?: string
  version?: number
  versionLabel?: string
  changes?: string
  essentials: string[]
  todos: TripTodo[]
  days: TripDay[]
  sections: TripSection[]
}

const MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre']
const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
const SHORT_DAYS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.']
const SHORT_MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.']
const plain = (s: string) => stripAccents(s.toLowerCase())
const monthOf = (s: string) => MONTHS.indexOf(plain(s))
const p2 = (n: number) => String(n).padStart(2, '0')
const ymd = (y: number, m: number, d: number) => `${y}-${p2(m + 1)}-${p2(d)}`
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
export const slug = (s: string) => plain(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

const DAY_RE = /^(LUNDI|MARDI|MERCREDI|JEUDI|VENDREDI|SAMEDI|DIMANCHE)\s+(\d{1,2})(?:ER)?\s+(JANVIER|F[ÉE]VRIER|MARS|AVRIL|MAI|JUIN|JUILLET|AO[ÛU]T|SEPTEMBRE|OCTOBRE|NOVEMBRE|D[ÉE]CEMBRE)(?:\s+(\d{4}))?\s*(?:\(([^)]*)\))?\s*(?:—|–|-)\s*(.*)$/
const SECTION_RE = /^(\d{1,2})\.\s+([A-ZÀ-ÝŒ0-9'’ ,—–-]{3,})$/
const RANGE_RE = /\bdu\s+(?:\p{L}+\s+)?(\d{1,2})(?:er)?(?:\s+(\p{L}+))?(?:\s+(\d{4}))?\s+au\s+(?:\p{L}+\s+)?(\d{1,2})(?:er)?\s+(\p{L}+)\s+(\d{4})/iu
/** V0.51 : « du 22 au 26 décembre 2026 », « du 28 décembre au 3 janvier 2027 » : le mois et l'année du début se déduisent de la fin. */
function readRange(text: string): { start: string; end: string } | null {
  const r = text.match(RANGE_RE)
  if (!r) return null
  const em = monthOf(r[5])
  const sm = r[2] ? monthOf(r[2]) : em
  if (sm < 0 || em < 0) return null
  const start = ymd(r[3] ? +r[3] : sm > em ? +r[6] - 1 : +r[6], sm, +r[1])
  const end = ymd(+r[6], em, +r[4])
  return start <= end ? { start, end } : null
}
/** Le haut de page d'un carnet : « L'essentiel », ou ce qui reste à réserver. */
const TOP_RE = /^(?:L['’]ESSENTIEL(?! PRATIQUE)|À RÉSERVER\b)/i
const VERSION_RE = /^Version\s+(\d+)\s+du\s+(\d{1,2})(?:er)?\s+(\p{L}+)\s+(\d{4})(?:,\s*(\d{1,2})\s*h(\d{2})?)?\s*(?:—|–|-)?\s*(.*)$/iu

/**
 * Texte mis à plat sur une seule ligne (ancien script Cockpit Sync, certains copier-coller) :
 * on remet un retour à la ligne avant les repères du gabarit.
 */
export function unflatten(text: string): string {
  const t = text.replace(/\u2029/g, '\n')
  if ((t.match(/\n/g)?.length ?? 0) > t.length / 400) return t
  // Pieds de page « Titre — Version 32 du 6 décembre 2026, 10 h 3 »
  const head = t.match(/^\s*\f?\s*([A-ZÀ-ÝŒ0-9'’ —–-]{4,}?)\s+(?=\p{Lu}\p{Ll})/u)?.[1]?.trim()
  const esc = head ? head.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : ''
  const flatT = esc ? t.replace(new RegExp(`\\s*${esc}\\s+—\\s*Version\\s+\\d+\\s+du\\s+\\d{1,2}\\s+\\p{L}+\\s+\\d{4}(?:,\\s*\\d{1,2}\\s*h(?:\\d{2})?)?(?:\\s+\\d{1,3})?(?=\\s|$)`, 'giu'), ' ') : t
  const day = '(?:LUNDI|MARDI|MERCREDI|JEUDI|VENDREDI|SAMEDI|DIMANCHE)\\s+\\d{1,2}\\s+(?:JANVIER|F[ÉE]VRIER|MARS|AVRIL|MAI|JUIN|JUILLET|AO[ÛU]T|SEPTEMBRE|OCTOBRE|NOVEMBRE|D[ÉE]CEMBRE)'
  return flatT
    // Titre en capitales collé au sous-titre : « EUROPE — LA SUITE Turquie · … »
    .replace(/^(\s*[A-ZÀ-ÝŒ0-9'’ —–-]{4,}?)\s+(?=\p{Lu}\p{Ll})/u, '$1\n')
    .replace(new RegExp(`\\s+(?=${day}\\b(?:\\s*\\([^)]*\\))?\\s*—)`, 'g'), '\n\n')
    .replace(/\s+(?=\d{1,2}\.\s+[A-ZÀ-ÝŒ'’ ]{4,}[A-ZÀ-Ý](?:\s|$))/g, '\n')
    .replace(/\s+(?=L['’]ESSENTIEL\b|SOMMAIRE\b|Version\s+\d+\s+du\b|du\s+\p{L}+\s+\d{1,2}(?:er)?\s+\p{L}+\s+\d{4}\s+au\b)/gu, '\n')
    .replace(/\s+(?=•|On dort\s*:|Maintenant\s*:|Réservé\s*:|\p{Lu}\p{Ll}+\s+\d{1,2}\s+au plus tard\s*:)/gu, '\n')
}

/** Ressemble à un carnet de voyage (titre, période « du … au … », jours en capitales) ? */
export function looksLikeTrip(raw?: string): boolean {
  if (!raw || raw.length < 400) return false
  const text = unflatten(raw)
  const head = text.slice(0, 1500)
  if (!readRange(head)) return false
  const days = text.split('\n').filter((l) => DAY_RE.test(l.trim())).length
  return days >= 2 || (/^\s*Version\s+\d+\s+du/im.test(head) && /\n\s*\d\.\s+[A-ZÀ-Ý]/.test(text))
}

/** « NÉPAL » → « Népal », « EUROPE — LA SUITE » → « Europe — la suite » : les noms de lieux gardent leurs capitales. */
function properCase(t: string): string {
  const [head, ...rest] = t.toLowerCase().split(/(?=\s[—–-]\s)/)
  return cap(head.replace(/\p{L}+/gu, (w) => (/^(?:et|de|du|des|la|le|les|en|au|aux|à|dans|sur|pour|avec|l|d|voyage|séjour|circuit|vacances|itinéraire|carnet|programme|tour|monde|test)$/.test(w) ? w : cap(w)))) + rest.join('').replace(/\b(?:asie|europe|afrique|amérique|océanie)\b/g, cap)
}

/** Un titre en capitales, sans être un jour : « SOURCES », « CE QUI A ÉTÉ DÉCIDÉ ». */
const isHeading = (l: string) => l.length >= 6 && l === l.toUpperCase() && /\p{Lu}{4}/u.test(l) && !DAY_RE.test(l) && !/^•/.test(l)

/** Retire les pieds de page (« Titre — Version 32 du … » et numéros de page). */
function cleanLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/\f/g, '\n').split('\n').map((l) => l.replace(/\s+$/, ''))
  const footer = lines.find((l) => / — Version \d+ du /.test(l) && !/^\s*Version/.test(l))?.replace(/\s+\d+\s*$/, '').trim()
  return lines.filter((l) => {
    const t = l.trim()
    if (/^\d{1,3}$/.test(t)) return false
    if (footer && t.replace(/\s+\d+$/, '') === footer) return false
    return true
  }).map((l) => l.trim())
}

/** Recolle les lignes coupées par la mise en page du PDF ; garde puces, rubriques et paragraphes. */
export function reflow(body: string): string {
  const out: string[] = []
  for (const l of body.split('\n')) {
    const prev = out[out.length - 1]
    const starts = /^(?:•|[-–]\s|On dort\s*:|\d{1,2}h\d{0,2}\s*·|(?:Où|Quand|Comment|Prix|Horaires?|Ce que c'est|Ce qu'on y voit|À savoir|Attention|Réserver|Tenue|Argent|Heure|Se déplacer)\b[^:]{0,30}:)/
    // V0.51 : une rubrique en capitales (« TRANSPORT ») reste sur sa ligne
    if (prev && l && isHeading(prev) !== isHeading(l)) out.push(l)
    else if (prev && l && !starts.test(l) && !/[.!?:»)]$/.test(prev) || (prev && l && /^\p{Ll}/u.test(l) && !starts.test(l))) out[out.length - 1] = `${prev} ${l}`
    else out.push(l)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}

function isoAt(date: string, h = 9, m = 0): string {
  const [y, mo, d] = date.split('-').map(Number)
  return new Date(y, mo - 1, d, h, m).toISOString()
}

/** « Mardi 8 », « mer. 9 », « dim. 13 » → date du voyage (le mois et l'année sont déduits du début). */
function dateFromWords(s: string, startIso?: string): string | undefined {
  const m = plain(s).match(/\b(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|lun|mar|mer|jeu|ven|sam|dim)\.?\s+(\d{1,2})(?:\s+([a-z]+))?/)
  if (!m || !startIso) return undefined
  const [sy, sm, sd] = startIso.split('-').map(Number)
  const day = +m[1]
  let month = m[2] ? MONTHS.indexOf(m[2]) : -1
  let year = sy
  if (month < 0) month = day >= sd ? sm - 1 : sm % 12
  if (month < sm - 1) year++
  if (!m[2] && day < sd && sm === 12) year = sy + 1
  return ymd(year, month, day)
}

function fullTitle(raw: string): string {
  const t = oneLine(raw).replace(/^(?:et|puis)\s+/i, '').replace(/[.;,\s]+$/, '')
  return cap(/^(?:les?|la|l'|l’|un|une|des|le\s)/i.test(t) ? `Réserver ${t}` : t)
}
const clip = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 3).replace(/\s+\S*$/, '')}…` : t)
/** Le titre d'avant la V0.56 : il ne sert plus qu'à la clé, pour retrouver les tâches déjà créées. */
const keyTitle = (raw: string) => clip(fullTitle(raw), 110)

/**
 * V0.56 : un titre trop long garde des morceaux entiers de la phrase du carnet, dans ses mots (le reste est dans les détails).
 * « Prévoir des dollars pour le visa lao, une photo chacun, des markkas pour la navette » → « Prévoir des dollars, une photo chacun, des markkas ».
 */
export function fitTitle(raw: string, max = 90): string {
  const t = raw.replace(/\s*\([^)]*\)/g, '').trim()
  if (raw.length <= max || t.length <= max) return raw.length <= max ? raw : t
  const parts = t.split(/,\s+(?:et\s+)?/)
  // Une énumération : chaque chose reste, sans son « pour … »
  if (parts.length > 1 && parts.slice(1).every((p) => /^(?:des|du|de la|un|une|les?|la)\s|^l['’]/i.test(p))) {
    const all = parts.map((p) => p.replace(/\s+pour\s+.*$/, '')).join(', ')
    if (all.length <= max) return all
  }
  for (let n = parts.length - 1; n > 0; n--) {
    const start = parts.slice(0, n).join(', ')
    if (start.length <= max && start.length >= 12) return start
  }
  const head = t.slice(0, max + 1)
  const cut = Math.max(...[' pour ', ' avec ', ' et ', ' afin ', ' parce ', ' qui '].map((w) => head.lastIndexOf(w)))
  return cut >= 12 ? t.slice(0, cut) : clip(t, max)
}

function todoTitle(raw: string, max = 110): string {
  const t = fullTitle(raw)
  return t.length > max ? fitTitle(t) : t
}

/** « jeu. 3 déc. » */
export function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  return `${SHORT_DAYS[new Date(y, m - 1, d).getDay()]} ${d} ${SHORT_MONTHS[m - 1]}`
}
const nextDate = (date: string) => {
  const [y, m, d] = date.split('-').map(Number)
  const n = new Date(y, m - 1, d + 1)
  return ymd(n.getFullYear(), n.getMonth(), n.getDate())
}

/** « Cap Hanko, près de Sunrise Beach (nuit 1 sur 3) » → « Cap Hanko » ; un train de nuit n'est pas un lieu. */
export function placeOf(sleep?: string): string | undefined {
  if (!sleep) return undefined
  const parts = sleep.replace(/\s*\(.*$/, '').split(',').map((x) => x.trim())
  // « Azul Hotel, Lisbonne » : la ville, pas l'hôtel
  let p = parts[1] && /\b(?:h[ôo]tel|hostel|guest ?house|resort|lodge|villa|inn|bungalows?|homestay)\b/i.test(parts[0]) ? parts[1] : parts[0]
  if (/^(?:train|bus|bateau|ferry|avion|vol|car)\b/i.test(p)) return undefined
  p = p.replace(/^(?:village|ville|île|ile) de\s+/i, '').replace(/^(?:bungalow|h[ôo]tel|chambre|tente|cabane|maison)\b[^,]*?\b(?:sur|dans|au bord de)\s+(?:le |la |l['’])?/i, '')
  return p ? cap(p) : undefined
}

/**
 * Titre qui se suffit à lui-même : on retire les renvois (« voir l'encadré »), la suite après « , et »,
 * on remplace « demain » par la date, puis on ajoute l'étape et le jour : « … — Cap Porkkala Sud, mer. 9 déc. ».
 */
function withContext(title: string, date: string, place?: string): string {
  let t = title.replace(/…$/, '').replace(/\s*\(voir[^)]*\)?/gi, '').split(/,\s+et\s+/)[0].replace(/[\s,;.]+$/, '')
  t = t.replace(/\b(pour|de|du) demain\b/gi, (_, w: string) => `${/^(de|du)$/i.test(w) ? 'du' : w} ${dayLabel(nextDate(date))}`).replace(/\bdemain\b/gi, dayLabel(nextDate(date)))
  // « le ferry de dimanche » → « le ferry du dim. 6 déc. » (le prochain dimanche après ce jour)
  t = t.replace(/\b(de|pour)\s+(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b(?!\s+\d)/gi, (_, w: string, wd: string) => {
    let d = date
    for (let i = 0; i < 7; i++) { d = nextDate(d); const [y, m, dd] = d.split('-').map(Number); if (DAYS[new Date(y, m - 1, dd).getDay()] === wd.toLowerCase()) break }
    return `${w.toLowerCase() === 'de' ? 'du' : w} ${dayLabel(d)}`
  })
  return `${fitTitle(t)} — ${place ? `${place}, ` : ''}${dayLabel(date)}`
}

const keyOf = (date: string | undefined, title: string) => `${date ?? 'x'}:${slug(title).slice(0, 60)}`

/** Tâches d'une journée : « Aujourd'hui, à faire : … » et les « réserver … » à l'impératif. */
function dayTodos(date: string, body: string): TripTodo[] {
  const out: TripTodo[] = []
  const seen = new Set<string>()
  const add = (raw: string, details: string, h = 9, m = 0) => {
    const title = todoTitle(raw)
    const k = keyOf(date, keyTitle(raw))
    if (seen.has(k) || title.length < 6) return
    seen.add(k)
    const at = isoAt(date, h, m)
    // Réserver : échéance ferme (importante) ; acheter, demander… : fenêtre (utile)
    out.push(/^réserver\b/i.test(title)
      ? { key: k, title, details: oneLine(details), dueAt: at, deadline: at, importance: 2 }
      : { key: k, title, details: oneLine(details), dueAt: at, windowEnd: at, importance: 1 })
  }
  const bullets = body.replace(/^On dort\s*:.*$/gim, '').split(/\n(?=•)/)
  for (const b of bullets) {
    const flat = oneLine(b.replace(/^•\s*/, ''))
    const time = flat.match(/^(?:vers\s+)?(\d{1,2})h(\d{2})?\s*·/i)
    const h = time ? +time[1] : 9
    const mi = time?.[2] ? +time[2] : 0
    const todo = flat.match(/^(?:aujourd'hui|aujourd’hui|ce (?:matin|soir)|maintenant)?,?\s*à faire\s*:\s*(.+)$/i)
    if (todo) {
      // « acheter le ferry …, le billet du téléphérique …, réserver le chauffeur, et demander … » : une tâche par verbe
      const parts = todo[1].replace(/\.\s.*$/, '').split(/,\s*(?=(?:et\s+)?(?:acheter|réserver|demander|prendre|retirer|payer|appeler|vérifier|confirmer|imprimer|télécharger|changer)\b)/i)
      for (const p of parts) add(p, flat, h, mi)
      continue
    }
    const re = /(?:^|[;:.]\s+|,\s+|\bet\s+|·\s*)(réserver\s+(?!:)(?:le|la|les|l'|l’|un|une|des|du|sa|son|ses|notre|nos)\b[^.;:]*)/gi
    let r: RegExpExecArray | null
    while ((r = re.exec(flat))) add(r[1], flat, h, mi)
  }
  return out
}

/** V0.71 : ces étiquettes décrivent le voyage (« En bref : deux jours de Draa… ») : jamais une tâche. */
const DESCRIBES = /^(?:en bref|en r[ée]sum[ée]|r[ée]sum[ée]|le voyage|l['’]id[ée]e|[àa] retenir|bon [àa] savoir|[àa] savoir|coup d['’]œil|vue d['’]ensemble|principe|rythme|budget|m[ée]t[ée]o|climat|itin[ée]raire|parcours|[ée]tapes?|route|d[ée]j[àa] (?:r[ée]serv[ée]|pay[ée]|fait)[es]*|r[ée]serv[ée][es]*|ce qui (?:change|a chang[ée]).*)$/i
/** Sans date dans l'étiquette, il faut au moins une chose à faire, ou à se procurer. */
const TO_DO = /\b(?:r[ée]server|v[ée]rifier|acheter|pr[ée]voir|confirmer|demander|imprimer|payer|t[ée]l[ée]charger|prendre|retirer|changer|appeler|choisir|d[ée]cider|faire|emporter|[ée]crire|envoyer|remplir|souscrire|commander|contacter|obtenir)\b|\b(?:visas?|billets?|dollars|euros|esp[èe]ces|photos?|passeports?|copies?|assurance|e-?sim|h[ôo]tels?|vols?|trains?|bus|minivans?|bateaux?|chauffeur|navette|chambres?|nuits? [àa])\b/i

/** « Lundi 28 », « Avant le 8 », « Aujourd'hui (dim. 6) » : l'étiquette dit quand, pas quoi. */
const WHEN = /\b(?:aujourd['’]?hui|maintenant|demain|avant|apr[èe]s|d[èe]s|vers|pour|jusqu['’]?au|d['’]ici|au plus (?:tard|t[ôo]t)|et|ou|le|la|du|au|ce|cet|cette|en|d[ée]but|fin|soir|matin|midi|semaine|jours?|(?:lun|mar|mer|jeu|ven|sam|dim)(?:di|credi|dredi|edi|anche)?|janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[ûu]t|septembre|octobre|novembre|d[ée]cembre|(?:janv|f[ée]vr|avr|juil|sept|oct|nov|d[ée]c)|\d{1,4}(?:er|h\d{0,2})?)(?![\p{L}\d])\.?/giu
const NOT_WHAT = /\bpour (?:nous |tous )?(?:deux|trois|quatre|cinq|six|\d+|nous|tous)(?: personnes)?\b|\b(?:que )?possible\b|\b(?:l['’])?(?:arriv[ée]e|ouverture)\b|\b(?:en ligne|sur place|en priorit[ée]|urgent|important|ensuite|puis|enfin|o[ùu]|comment)\b/giu
/** Ce que l'étiquette nomme (« Train pour Ait Baha, le 2 ») ; undefined quand elle ne dit qu'une date. */
export function labelSubject(label: string): string | undefined {
  const t = oneLine(label.replace(/\([^)]*\)/g, ' ')).replace(/[\s,;.–—-]+$/, '')
  // V0.86 : « Aujourd'hui, pour quatre », « Dès que possible » : quand et pour combien, toujours pas quoi
  if (!/\p{L}{3,}/u.test(t.replace(NOT_WHAT, ' ').replace(WHEN, ' '))) return undefined
  return /\p{L}{3,}/u.test(t.replace(WHEN, ' ')) ? t : undefined
}
const DOES = /^(?:r[ée]server|v[ée]rifier|acheter|pr[ée]voir|confirmer|demander|imprimer|payer|t[ée]l[ée]charger|prendre|retirer|changer|appeler|choisir|d[ée]cider|faire|[ée]crire|envoyer|remplir|souscrire|commander|contacter|obtenir)\b/i

/** Haut de page : « Maintenant : … », « Mardi 8 au plus tard : … », « Aujourd'hui (dim. 6) : … ». */
function essentialTodos(items: string[], startIso?: string, versionDate?: string, toBook = false): TripTodo[] {
  const out: TripTodo[] = []
  for (const it of items) {
    if (/:\s*à décider\.?$/i.test(it)) {
      const all = oneLine(it.replace(/\s*:\s*à décider\.?$/i, ''))
      const q = all.split(/(?<=\.)\s+/).pop() ?? it
      const title = `Décider : ${q}`.slice(0, 110)
      // « Ils restent… » ne dit pas qui : on garde la phrase d'avant (« Les parents sont avec nous à Bodrum. »)
      const shown = /^(?:ils|elles|il|elle|on|ça|cela)\b/i.test(q) ? todoTitle(`Décider : ${all}`, 150) : title
      out.push({ key: keyOf(undefined, title), title: shown, details: it, importance: 2, ...(versionDate ? { dueAt: isoAt(versionDate, 18), windowEnd: isoAt(versionDate, 20) } : {}) })
      continue
    }
    const m = it.match(/^([^:]{2,60}?)\s*:\s*(.+)$/)
    if (!m) continue
    const label = m[1].trim()
    const text = m[2].trim()
    if (/^maintenant$/i.test(label)) {
      const key = keyOf(undefined, keyTitle(text))
      out.push({ key, title: todoTitle(text, 150), details: it, importance: 3, ...(versionDate ? { dueAt: isoAt(versionDate, 18), windowEnd: isoAt(versionDate, 20) } : {}) })
    } else if (/au plus tard$/i.test(label)) {
      const d = dateFromWords(label, startIso)
      const key = keyOf(d, keyTitle(text))
      out.push({ key, title: todoTitle(text, 150), details: it, importance: 3, ...(d ? { deadline: isoAt(d, 20) } : {}) })
    } else if (toBook) {
      // V0.51 : « À réserver ou vérifier, et pour quand » : chaque ligne est à faire, à la date de son étiquette
      const n = label.match(/\b(\d{1,2})\b/)
      if (DESCRIBES.test(label)) continue
      const d = dateFromWords(label, startIso) ?? (/aujourd/i.test(label) ? versionDate : n && startIso ? dateFromWords(`lundi ${n[1]}`, startIso) : undefined)
      const subject = labelSubject(label)
      const parts = text.split(/\s*;\s*(?:et\s+)?/)
      for (const part of parts) {
        if (!d && !/\bpossible\b/i.test(label) && !TO_DO.test(`${label} ${part}`)) continue
        const plainPart = part.replace(/\s*\([^)]*\)?/g, '')
        let title = todoTitle(plainPart)
        let old = keyTitle(plainPart)
        // Des espèces ou une photo d'identité ne se réservent pas
        if (/^(?:des|un|une)\s/i.test(part.trim()) && /\b(?:dollars|euros|esp[èe]ces|photos?|passeports?|copies?)\b/i.test(title)) [title, old] = [title, old].map((x) => x.replace(/^Réserver/, 'Prévoir'))
        // V0.81 : « Train pour Ait Baha : application ONX Ticket, gare… » : l'étiquette dit quoi, la suite dit comment (elle est dans les détails)
        if (subject) {
          const verb = DOES.exec(part.trim())?.[0]
          title = parts.length > 1 && verb ? fitTitle(`${title} (${subject})`) : DOES.test(subject) ? cap(subject) : parts.length > 1 ? fitTitle(`${cap(subject)} : ${plainPart.trim()}`) : `${verb ? cap(verb.toLowerCase()) : 'Réserver'} : ${subject}`
        }
        if (title.length >= 8) out.push({ key: keyOf(d, old), title, details: it, importance: 3, ...(d ? { deadline: isoAt(d, 20) } : {}) })
      }
    }
  }
  return out
}

/** Lit un itinéraire : la mise en page du carnet d'abord, sinon une écriture libre (V0.52, voir tripLayout.ts). */
export function parseTrip(raw: string): Trip | null {
  if (looksLikeTrip(raw)) return readTrip(raw)
  const free = raw ? normalizeTrip(raw) : null
  return free ? readTrip(free) : null
}

function readTrip(raw: string): Trip | null {
  const text = unflatten(raw)
  const flat = text !== raw.replace(/\u2029/g, '\n')
  const lines = cleanLines(text)
  const head = lines.slice(0, 40).join('\n')
  const nonEmpty = lines.filter(Boolean)
  const rawTitle = nonEmpty[0] ?? 'Voyage'
  const title = rawTitle === rawTitle.toUpperCase() ? properCase(rawTitle) : rawTitle
  const range = readRange(head)
  const start = range?.start
  const end = range?.end
  const subtitle = nonEmpty[1] && !RANGE_RE.test(nonEmpty[1]) && !VERSION_RE.test(nonEmpty[1]) ? nonEmpty[1] : undefined

  // Version et ce qui a changé (jusqu'à la ligne vide ou « L'ESSENTIEL »)
  let version: number | undefined
  let versionLabel: string | undefined
  let versionDate: string | undefined
  let changes: string | undefined
  const vi = lines.findIndex((l) => VERSION_RE.test(l))
  let i = 0
  if (vi >= 0) {
    const v = lines[vi].match(VERSION_RE)!
    version = +v[1]
    const mo = monthOf(v[3])
    if (mo >= 0) versionDate = ymd(+v[4], mo, +v[2])
    versionLabel = `Version ${v[1]} du ${v[2]} ${v[3]} ${v[4]}${v[5] ? `, ${v[5]} h${v[6] ?? ''}` : ''}`
    const more: string[] = [v[7]]
    for (i = vi + 1; i < lines.length && lines[i] && !TOP_RE.test(lines[i]) && !/^SOMMAIRE/i.test(lines[i]); i++) more.push(lines[i])
    changes = oneLine(more.join(' ')).replace(/^[\s,;:—–-]+/, '') || undefined
  }

  // L'essentiel en haut de page
  const essentials: string[] = []
  const ei = lines.findIndex((l) => TOP_RE.test(l))
  const toBook = ei >= 0 && !/^L['’]ESSENTIEL/i.test(lines[ei])
  if (ei >= 0) {
    let cur = ''
    for (let j = ei + 1; j < lines.length; j++) {
      let l = lines[j]
      if (/^SOMMAIRE$/i.test(l) || SECTION_RE.test(l) || DAY_RE.test(l) || (toBook && isHeading(l))) break
      if (toBook && /^•/.test(l)) { if (cur) essentials.push(oneLine(cur)); cur = ''; l = l.replace(/^•\s*/, '') }
      if (!l) { if (cur) { essentials.push(oneLine(cur)); cur = '' } continue }
      if (/^[A-ZÀ-Ý0-9]/.test(l) && cur && /[.)]$/.test(cur.trim())) { essentials.push(oneLine(cur)); cur = l } else cur += ` ${l}`
    }
    if (cur.trim()) essentials.push(oneLine(cur))
  }

  // Titres des parties tels qu'écrits dans le sommaire (« • 2. Turquie — Bodrum, 3 au 6 décembre (jour par jour) »)
  const toc = new Map<string, string>()
  for (const l of lines) {
    const t = l.match(/^[•·-]\s*(\d{1,2})\.\s+(.+)$/)
    if (t && !toc.has(t[1])) toc.set(t[1], t[2].trim())
  }

  // Parties et jours
  const days = new Map<string, TripDay>()
  const sections: TripSection[] = []
  let section: { title: string; lines: string[] } | null = null
  let day: { d: TripDay; lines: string[] } | null = null
  const flushDay = () => {
    if (!day) return
    const body = reflow(day.lines.join('\n')).trim()
    const sleep = [...body.matchAll(/^On dort\s*:\s*(.+)$/gim)].pop()?.[1]?.replace(/\.\s.*$/, '').replace(/\.$/, '').trim()
    const prev = days.get(day.d.date)
    if (prev) {
      // Même date dans deux parties (jour de passage) : on met bout à bout
      prev.body = `${prev.body}\n\n— ${day.d.title} —\n${body}`
      prev.sleep = sleep ?? prev.sleep
      prev.todos = [...prev.todos, ...dayTodos(day.d.date, body).filter((t) => !prev.todos.some((x) => x.key === t.key))]
    } else days.set(day.d.date, { ...day.d, body, sleep, todos: dayTodos(day.d.date, body) })
    day = null
  }
  const flushSection = () => {
    if (!section) return
    const body = reflow(section.lines.join('\n')).trim()
    // Une partie faite seulement de jours est gardée (vide) : ses jours y seront rangés
    sections.push({ key: `section:${slug(section.title).slice(0, 50)}`, title: section.title, body })
    section = null
  }
  const startAt = ei >= 0 ? ei : Math.max(vi, 0)
  for (let j = startAt; j < lines.length; j++) {
    const l = lines[j]
    const sm = l.match(SECTION_RE)
    if (sm && l === l.toUpperCase() && j > (ei >= 0 ? ei : 0) + 2) {
      flushDay(); flushSection()
      section = { title: toc.get(sm[1]) ?? cap(sm[2].toLowerCase().replace(/\s+/g, ' ').trim()), lines: [] }
      continue
    }
    const dm = l.match(DAY_RE)
    if (dm && start) {
      flushDay()
      const mo = monthOf(dm[3])
      const sy = +start.slice(0, 4); const smo = +start.slice(5, 7) - 1
      const year = dm[4] ? +dm[4] : mo < smo ? sy + 1 : sy
      let t = dm[6].trim()
      if (flat && t.length > 70) {
        // Titre et texte collés : on garde le début, le reste va dans la note du jour
        const cut = t.slice(0, 70).replace(/\s+\S*$/, '')
        day = null
        lines.splice(j + 1, 0, t.slice(cut.length).trim())
        t = `${cut}…`
      }
      // Le titre du jour continue sur la ligne suivante tant qu'elle est courte
      while (j + 1 < lines.length && lines[j + 1] && (lines[j + 1].length < 60 || /^\p{Ll}/u.test(lines[j + 1])) && !/[.:]$/.test(lines[j + 1]) && !DAY_RE.test(lines[j + 1]) && !isHeading(lines[j + 1]) && !/^•/.test(lines[j + 1])) { t += ` ${lines[j + 1]}`; j++ }
      const date = ymd(year, mo, +dm[2])
      const dt = new Date(year, mo, +dm[2])
      day = { d: { date, label: `${SHORT_DAYS[dt.getDay()]} ${+dm[2]} ${SHORT_MONTHS[mo]}`, title: oneLine(t), holiday: /f[ée]ri[ée]/i.test(dm[5] ?? '') || undefined, ...(section ? { section: (section as { title: string }).title } : {}), body: '', todos: [] }, lines: [] }
      continue
    }
    // V0.51 : après la nuit du jour, un titre en capitales ouvre autre chose (« SOURCES », « LE VISA, POUR MÉMOIRE »)
    if (day && isHeading(l) && day.lines.some((x) => /^On dort\s*:/i.test(x))) { flushDay(); continue }
    if (day) day.lines.push(l)
    else if (section) {
      // Fin d'un titre de partie coupé (« … JOUR » / « PAR JOUR »)
      if (!section.lines.some(Boolean) && l && l === l.toUpperCase() && l.length < 30 && /\p{Lu}/u.test(l)) continue
      section.lines.push(l)
    }
  }
  flushDay(); flushSection()

  // Chaque jour connaît son étape ; ses tâches disent où et quand
  const dayList = [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
  let lastPlace: string | undefined
  for (const d of dayList) {
    const p = placeOf(d.sleep)
    d.place = p ?? lastPlace
    if (p) lastPlace = p
    d.todos = d.todos.map((x) => ({ ...x, title: withContext(x.title, d.date, d.place) }))
  }

  return {
    key: slug(title), title, subtitle, start, end, version, versionLabel, changes, essentials,
    todos: essentialTodos(essentials, start, versionDate, toBook), days: dayList, sections,
  }
}

export { DAYS }
