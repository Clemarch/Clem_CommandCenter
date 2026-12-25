/**
 * Lire un long document (V0.51) : au lieu de ses premières pages, Jarvis reçoit les passages qui répondent
 * à la demande, où qu'ils soient. Vaut pour tout PDF : contrat, notice, facture, itinéraire.
 * Choisi sur l'iPhone, sans IA : mots de la demande (les rares comptent plus) et dates (« demain », « le 24 »).
 */
import { addDays, format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { stripAccents, tokenize } from '../../lib/text'

/** Un document lu en entier : une centaine de pages de notes, autour de 15 000 tokens au plus. */
export const WHOLE_DOC = 60_000
const CHUNK = 900

const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[’]/g, "'")

/** La demande porte sur tout le document (« résume », « tous les événements », « crée les tâches »). */
export function wantsWhole(text: string): boolean {
  const t = plain(text)
  return /\b(?:resume[rsz]?|synthese|synthetise|analyse|en entier|au complet|integralite|compare|exploite)\b/.test(t)
    || /\b(?:tous|toutes|l'ensemble)\b/.test(t)
    || /\blis (?:ce|le|mon|cette|la|ma)\b/.test(t)
    || /\b(?:genere|cree|extrais|liste|sors|ajoute|mets)\w*\b[^.]{0,30}\b(?:les |des |une )?(?:evenements|taches|tache par|rendez-vous|echeances|dates|actions)\b/.test(t)
}

const MONTHS = 'janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre'

/** Les dates de la demande, telles qu'un document les écrit (« 24 decembre », « 24/12 »). */
export function datesOf(query: string, now: Date): RegExp[] {
  const t = plain(query)
  const days: Date[] = []
  if (/\b(?:aujourd'?hui|ce matin|cet apres-midi|cet aprem|ce soir|maintenant|cette nuit)\b/.test(t)) days.push(now)
  if (/\bapres-demain\b/.test(t)) days.push(addDays(now, 2))
  else if (/\bdemain\b/.test(t)) days.push(addDays(now, 1))
  const forms = days.map((d) => ({ d: d.getDate(), m: plain(format(d, 'MMMM', { locale: fr })), n: d.getMonth() + 1 }))
  const names = MONTHS.split('|')
  for (const m of t.matchAll(new RegExp(`\\b(\\d{1,2})(?:er)?\\s+(${MONTHS})\\b`, 'g'))) forms.push({ d: +m[1], m: m[2], n: names.indexOf(m[2]) + 1 })
  for (const m of t.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)) if (+m[2] >= 1 && +m[2] <= 12) forms.push({ d: +m[1], m: names[+m[2] - 1], n: +m[2] })
  // « le 24 », « mardi 24 », sans le mois : n'importe quel mois du document
  for (const m of t.matchAll(new RegExp(`\\b(?:le|du|au|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\\s+(\\d{1,2})\\b(?!\\s*(?:${MONTHS}|h\\b|h\\d|/))`, 'g'))) forms.push({ d: +m[1], m: `(?:${MONTHS})`, n: 0 })
  return forms.map((f) => new RegExp(`\\b0?${f.d}(?:er)?\\s+${f.m}\\b${f.n ? `|\\b0?${f.d}/0?${f.n}\\b` : ''}`))
}

/** Coupe aux lignes, en morceaux d'environ CHUNK caractères (une ligne interminable est coupée aussi). */
export function chunksOf(text: string): string[] {
  const out: string[] = []
  let cur = ''
  for (const line of text.split('\n')) {
    for (let i = 0; i === 0 || i < line.length; i += CHUNK) {
      const part = line.slice(i, i + CHUNK)
      // Un titre en capitales ouvre un passage : il reste avec ce qui le suit
      const heading = part.length >= 6 && part === part.toUpperCase() && /\p{Lu}{4}/u.test(part)
      if (cur && (cur.length + part.length > CHUNK || (heading && cur.length > 200))) { out.push(cur); cur = '' }
      cur = cur ? `${cur}\n${part}` : part
    }
  }
  if (cur) out.push(cur)
  return out
}

const CUT = '\n[…]\n'

/** Le document s'il tient dans `max`, sinon son début et les passages les plus utiles, dans l'ordre. */
export function passages(text: string, query: string, max: number, now: Date = new Date()): string {
  if (text.length <= max) return text
  const head = `${text.slice(0, max)}\n[…coupé]`
  const chunks = chunksOf(text)
  const words = [...new Set(tokenize(query))]
  const dates = datesOf(query, now)
  if (!words.length && !dates.length) return head
  const toks = chunks.map((c) => new Set(tokenize(c)))
  const score = chunks.map(() => 0)
  for (const w of words) {
    const hits = toks.map((s) => s.has(w))
    const n = hits.filter(Boolean).length
    if (!n) continue
    // Un mot présent partout ne désigne rien
    const weight = Math.log(1 + chunks.length / n)
    hits.forEach((h, i) => { if (h) score[i] += weight })
  }
  chunks.forEach((c, i) => {
    const p = plain(c)
    if (!dates.some((re) => re.test(p))) return
    // Une date en tête d'un passage (« JEUDI 24 DÉCEMBRE — … ») annonce ce qui suit
    const title = c.split('\n').some((l) => dates.some((re) => re.test(plain(l))) && l.length < 120 && /^[\p{Lu}\d]/u.test(l) && /\p{Lu}{4}/u.test(l))
    score[i] += title ? 20 : 6
    if (title) for (let k = 1; k <= 8 && i + k < chunks.length; k++) score[i + k] += 18 - 2 * k
  })
  if (!score.some((s) => s > 0)) return head
  const keep = new Set<number>([0])
  let used = chunks[0].length
  const order = score.map((s, i) => ({ s, i })).filter((x) => x.s > 0 && x.i > 0).sort((a, b) => b.s - a.s || a.i - b.i)
  for (const { i } of order) {
    if (used + chunks[i].length + CUT.length > max) continue
    keep.add(i)
    used += chunks[i].length + CUT.length
  }
  let out = ''
  let prev = -1
  for (const i of [...keep].sort((a, b) => a - b)) {
    out += prev < 0 ? chunks[i] : i === prev + 1 ? `\n${chunks[i]}` : `${CUT}${chunks[i]}`
    prev = i
  }
  return prev < chunks.length - 1 ? `${out}${CUT.trimEnd()}` : out
}
