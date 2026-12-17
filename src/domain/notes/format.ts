/**
 * « Mets en forme mes notes » : réécrit une note en markdown structuré (titres, gras, listes, tableaux…)
 * sans rien ajouter ni retirer.
 *
 * - Avec l'IA (boîte aux lettres) : le texte de la note est envoyé, morceau par morceau, puis vérifié :
 *   si des mots ont disparu, le morceau garde la mise en forme locale. Seule exception à « jamais les notes » :
 *   c'est toi qui le demandes, note par note ou projet par projet.
 * - Sans réseau ou sans IA : mise en forme locale (titres « Xxx : », puces, « Clé : valeur » en gras).
 */
import { normalizePhrase } from '../../lib/text'

/** Taille d'un morceau envoyé à l'IA (le Worker refuse au-delà de ~24 000 caractères par appel). */
export const CHUNK = 3500
/** Part minimale des mots d'origine à retrouver dans la version mise en forme. */
export const KEEP = 0.92

const MD_START = /^\s*(#{1,3}\s|[-*•]\s|\d+[.)]\s|>|\||```|[▸▾▶▼]|-{3,}\s*$)/

/** Déjà mise en forme (au moins 2 marques de structure) : rien à faire. */
export function isFormatted(body: string): boolean {
  const lines = body.split('\n')
  const marks = lines.filter((l) => /^\s*(#{1,3}\s|>|\||[▸▾]|- \[[ x]\])/.test(l)).length + (body.match(/\*\*[^*\n]+\*\*/g)?.length ?? 0)
  return marks >= 2
}

/** Mise en forme locale, prudente : ne touche qu'aux lignes qu'elle reconnaît. */
export function localFormat(body: string): string {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let inCode = false
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const t = raw.trim()
    if (t.startsWith('```')) inCode = !inCode
    if (inCode || !t || MD_START.test(raw)) {
      // puces « • », « · », « – » → « - » (en gardant l'indentation)
      out.push(raw.replace(/^(\s*)[•·–—▪◦]\s*/, '$1- '))
      continue
    }
    const bullet = raw.match(/^(\s*)[·–—▪◦]\s*(.+)$/)
    if (bullet) { out.push(`${bullet[1]}- ${bullet[2]}`); continue }
    const next = lines.slice(i + 1).find((l) => l.trim())
    const prevBlank = i === 0 || !lines[i - 1].trim()
    // Ligne courte qui annonce la suite : « Hébergement : » ou « HÉBERGEMENT » → titre
    const isCaps = t.length >= 4 && t.length <= 50 && t === t.toUpperCase() && /[A-ZÀ-Ý]{3}/.test(t)
    const colonHead = /^[^:]{2,50}:$/.test(t)
    if ((colonHead || isCaps) && next !== undefined && prevBlank) {
      const h = t.replace(/\s*:$/, '')
      out.push(`## ${isCaps ? h[0] + h.slice(1).toLowerCase() : h}`)
      continue
    }
    // « Clé : valeur » → « **Clé** : valeur »
    const kv = raw.match(/^(\s*)([^:*\n]{2,28}?)\s?:\s+(\S.*)$/)
    if (kv && !/https?$/i.test(kv[2]) && kv[2].split(/\s+/).length <= 4 && !/\*\*/.test(kv[2])) { out.push(`${kv[1]}**${kv[2].trim()}** : ${kv[3]}`); continue }
    out.push(raw)
  }
  return out.join('\n')
}

const words = (s: string) => normalizePhrase(s).split(' ').filter((w) => w.length >= 3)

/** La version mise en forme garde-t-elle (presque) tous les mots d'origine ? */
export function keepsContent(before: string, after: string): boolean {
  const src = words(before)
  if (!src.length) return true
  const have = new Set(words(after))
  const kept = src.filter((w) => have.has(w)).length
  // et n'invente pas des paragraphes entiers
  return kept / src.length >= KEEP && words(after).length <= src.length * 1.25 + 12
}

/** Découpe aux lignes vides, en morceaux de CHUNK caractères au plus. */
export function chunks(body: string, size = CHUNK): string[] {
  const paras = body.split(/\n{2,}/)
  const out: string[] = []
  let cur = ''
  for (const p of paras) {
    if (cur && cur.length + p.length + 2 > size) { out.push(cur); cur = '' }
    if (p.length > size) {
      // paragraphe géant : on coupe aux lignes
      for (const l of p.split('\n')) {
        if (cur && cur.length + l.length + 1 > size) { out.push(cur); cur = '' }
        cur = cur ? `${cur}\n${l}` : l
      }
      continue
    }
    cur = cur ? `${cur}\n\n${p}` : p
  }
  if (cur) out.push(cur)
  return out
}

export const FORMAT_SYSTEM = `Tu mets en forme une note personnelle en markdown pour qu'elle se lise d'un coup d'œil sur iPhone.
Règles absolues : ne retire, n'ajoute et ne reformule AUCUNE information. Garde les mots, la langue, les chiffres, les liens et l'ordre. Tu changes seulement la structure.
Outils :
- "## Titre" et "### Sous-titre" pour découper par thème, date, ville ou étape (pas de "#" : la note a déjà son titre).
- **gras** pour l'essentiel : dates, heures, montants, lieux, noms, numéros de réservation, mots d'alerte. Avec mesure.
- listes "- " ; "- [ ] " pour une chose à faire ; "1. " pour des étapes dans l'ordre.
- tableau markdown quand des infos se répètent en colonnes (date | lieu | horaire…).
- "> 💡 " pour une info clé ou un avertissement.
- "▸ Titre" suivi de lignes indentées de 2 espaces pour un détail long qu'on peut replier.
Réponds avec le markdown seul, sans \`\`\` autour, sans commentaire.`

export interface FormatEndpoint { url: string; token: string }

/** Met en forme un morceau avec l'IA ; null si la réponse est vide ou perd du contenu. */
export async function aiFormatChunk(ep: FormatEndpoint, title: string, text: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const messages = [
    { role: 'system', content: FORMAT_SYSTEM },
    { role: 'user', content: `Titre de la note : ${title || '(sans titre)'}\n\nTexte :\n"""\n${text}\n"""` },
  ]
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 120000)
  try {
    const res = await fetchImpl(`${ep.url}/ai/chat`, { method: 'POST', cache: 'no-store', signal: ctrl.signal, headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages, maxTokens: 6000, engine: (ep as { engine?: string }).engine ?? 'auto', tier: text.length > 6000 ? 'heavy' : 'fast', feature: 'notes' }) })
    if (!res.ok) throw Object.assign(new Error(res.status === 429 ? 'Quota IA du jour atteint' : `IA : erreur ${res.status}`), { status: res.status })
    const { content } = (await res.json()) as { content?: string }
    const md = (content ?? '').trim().replace(/^```(?:markdown|md)?\s*\n/, '').replace(/\n```\s*$/, '').trim()
    return md && keepsContent(text, md) ? md : null
  } finally { clearTimeout(timer) }
}

/** Met en forme une note entière : IA si possible (morceau par morceau), sinon local. */
export async function formatBody(title: string, body: string, ep: FormatEndpoint | null, fetchImpl: typeof fetch = fetch): Promise<{ body: string; ai: boolean }> {
  if (!ep) return { body: localFormat(body), ai: false }
  const parts: string[] = []
  let ai = false
  let live: FormatEndpoint | null = ep
  for (const c of chunks(body)) {
    let md: string | null = null
    if (live) {
      try { md = await aiFormatChunk(live, title, c, fetchImpl) } catch (e) {
        // hors ligne, refus ou quota : le reste passe en local
        const st = (e as { status?: number }).status
        if (!st || st === 429 || st === 401 || st === 503) live = null
      }
    }
    if (md) ai = true
    parts.push(md ?? localFormat(c))
  }
  return { body: parts.join('\n\n'), ai }
}
