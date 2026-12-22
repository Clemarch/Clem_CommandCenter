/**
 * Notes et mémoire (V0.22) : Jarvis lit une note pour en tirer
 * - une synthèse (« résume », « synthèse ») : 3 à 6 puces, décisions, questions ouvertes ;
 * - un plan d'action (« plan d'action ») : étapes à cocher, dans l'ordre ;
 * - les tâches qu'elle contient (« crée les tâches », « extrais les actions ») ;
 * - et répond à une recherche « par le sens » (sans le mot exact) ;
 * - et repère contradictions et infos périmées entre notes (contrôle hebdomadaire).
 * Sans IA : synthèse simple (premières phrases et actions repérées), recherche par mots et liens.
 */
import type { AiEndpoint } from './ai'
import { AiError, aiTimeout, engineOf, type AiFeature } from './ai'
import { extractActions } from '../rules/notes'

export type SynthMode = 'summary' | 'plan'

const SYNTH_SYSTEM: Record<SynthMode, string> = {
  summary: `Tu résumes une note personnelle en français pour la relire en 20 secondes sur iPhone.
Réponds en markdown seul (sans \`\`\`) : 3 à 6 puces "- " avec l'essentiel (faits, dates, montants, noms en **gras**),
puis si utile une ligne "**Décidé :** …" et une ligne "**À trancher :** …". N'invente rien, ne recopie pas tout.`,
  plan: `Tu transformes une note personnelle en plan d'action en français.
Réponds en markdown seul (sans \`\`\`) : 3 à 8 étapes "- [ ] Verbe à l'infinitif + objet" dans l'ordre où les faire,
avec une durée estimée entre parenthèses quand c'est utile (ex. « (30 min) »). N'invente pas d'objectif absent de la note.`,
}

/** Appel brut au modèle (texte ou JSON). */
export async function aiText(ep: AiEndpoint, system: string, user: string, opts: { json?: boolean; maxTokens?: number; fetchImpl?: typeof fetch; tier?: 'fast' | 'heavy'; feature?: AiFeature } = {}): Promise<string> {
  const f = opts.fetchImpl ?? fetch
  const ctrl = new AbortController()
  // V0.44 : Haiku par défaut (synthèse, cohérence) ; Sonnet seulement si l'appelant le demande
  const tier = opts.tier ?? 'fast'
  const timer = setTimeout(() => ctrl.abort(), aiTimeout(ep, tier))
  try {
    const res = await f(`${ep.url}/ai/chat`, {
      method: 'POST', cache: 'no-store', signal: ctrl.signal,
      headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }], ...(opts.json ? { json: true } : {}), maxTokens: opts.maxTokens ?? 1500, ...engineOf(ep, tier, opts.feature ?? 'synthese') }),
    })
    if (!res.ok) throw new AiError(res.status === 429 ? 'Quota IA du jour atteint' : `IA : erreur ${res.status}`, res.status)
    return (((await res.json()) as { content?: string }).content ?? '').trim()
  } catch (e) {
    if (e instanceof AiError) throw e
    throw new AiError('IA injoignable (hors ligne ?)', 0)
  } finally { clearTimeout(timer) }
}

const strip = (md: string) => md.replace(/^```(?:markdown|md)?\s*\n/, '').replace(/\n```\s*$/, '').trim()

/** Synthèse sans IA : premières phrases utiles et actions repérées. */
export function localSynth(body: string, mode: SynthMode, now: Date = new Date()): string {
  const actions = extractActions(body, now)
  if (mode === 'plan') return actions.length ? actions.slice(0, 8).map((a) => `- [ ] ${a.title}`).join('\n') : ''
  const lines = body.split('\n').map((l) => l.replace(/^[#>\-*\s[\]x]+/i, '').trim()).filter((l) => l.length > 12)
  const top = lines.slice(0, 4).map((l) => `- ${l.length > 140 ? `${l.slice(0, 139)}…` : l}`)
  if (actions.length) top.push(`- **À faire :** ${actions.slice(0, 3).map((a) => a.title).join(', ')}`)
  return top.join('\n')
}

export async function synthesize(ep: AiEndpoint | null, title: string, body: string, mode: SynthMode, fetchImpl?: typeof fetch): Promise<{ md: string; ai: boolean }> {
  if (ep) {
    try {
      const md = strip(await aiText(ep, SYNTH_SYSTEM[mode], `Note « ${title || 'sans titre'} » :\n"""\n${body.slice(0, 60_000)}\n"""`, { fetchImpl }))
      if (md) return { md, ai: true }
    } catch { /* hors ligne ou quota : version locale */ }
  }
  return { md: localSynth(body, mode), ai: false }
}

/** Insère (ou remplace) la section de Jarvis en tête de note ; le reste n'est jamais touché. */
export function withSection(body: string, heading: string, md: string): string {
  const re = new RegExp(`^## ${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\n]*\\n[\\s\\S]*?(?=\\n## |\\n---\\n|$)`, 'm')
  const block = `## ${heading}\n${md.trim()}\n`
  if (re.test(body)) return body.replace(re, block.trimEnd())
  return `${block}\n---\n\n${body.trimStart()}`
}

// ─── Recherche par le sens ──────────────────────────────────────────────────

export interface Candidate { key: string; type: string; id: string; label: string; snippet: string }

const EXPAND_SYSTEM = `On cherche dans les notes et tâches personnelles d'un utilisateur français.
Donne les mots qui permettraient de retrouver ce qu'il cherche même s'il n'emploie pas les mêmes termes :
synonymes, mots du même domaine, noms propres probables. Réponds en JSON : {"words":["…"]} (8 à 15 mots, minuscules, sans phrase).`

const RANK_SYSTEM = `Tu aides à retrouver une information dans les notes et tâches d'un utilisateur, par le sens et pas seulement par les mots.
On te donne sa recherche et des candidats numérotés (type, titre, extrait). Garde seulement ceux qui répondent vraiment, du plus utile au moins utile.
Réponds en JSON : {"hits":[{"n":3,"why":"raison courte (8 mots max)"}]} (8 au plus ; liste vide si rien ne répond).`

export async function expandQuery(ep: AiEndpoint, q: string, fetchImpl?: typeof fetch): Promise<string[]> {
  try {
    const raw = await aiText(ep, EXPAND_SYSTEM, `Recherche : « ${q.slice(0, 200)} »`, { json: true, maxTokens: 300, fetchImpl, tier: 'fast', feature: 'recherche-notes' })
    const data = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { words?: unknown }
    return Array.isArray(data.words) ? data.words.filter((w): w is string => typeof w === 'string').map((w) => w.toLowerCase().trim()).filter(Boolean).slice(0, 15) : []
  } catch { return [] }
}

export async function rankCandidates(ep: AiEndpoint, q: string, cands: Candidate[], fetchImpl?: typeof fetch): Promise<Array<Candidate & { why: string }> | null> {
  if (!cands.length) return []
  try {
    const list = cands.map((c, i) => `[${i + 1}] ${c.type} « ${c.label} » : ${c.snippet.replace(/\s+/g, ' ').slice(0, 220)}`).join('\n')
    const raw = await aiText(ep, RANK_SYSTEM, `Recherche : « ${q.slice(0, 200)} »\n\nCandidats :\n${list}`, { json: true, maxTokens: 700, fetchImpl, tier: 'fast', feature: 'recherche-notes' })
    const data = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { hits?: Array<{ n?: unknown; why?: unknown }> }
    const out: Array<Candidate & { why: string }> = []
    for (const h of data.hits ?? []) {
      const c = typeof h.n === 'number' ? cands[h.n - 1] : undefined
      if (c && !out.some((x) => x.key === c.key)) out.push({ ...c, why: typeof h.why === 'string' ? h.why.slice(0, 80) : '' })
    }
    return out.slice(0, 8)
  } catch { return null }
}

// ─── Incohérences et infos périmées ─────────────────────────────────────────

export interface Statement { noteId: string; title: string; text: string; at: string }

const DECISION = /\b(d[ée]cid[ée]s?|d[ée]cision|valid[ée]e?s?|on part sur|on garde|on retient|choisi|convenu|prix|budget|date|rendez-vous|rdv|adresse|num[ée]ro|code)(?![\wÀ-ſ])/i

/** Les phrases qui portent une décision ou un fait précis (prix, date, adresse…), au plus 60, les plus récentes d'abord. */
export function statementsOf(notes: Array<{ id: string; title: string; body: string; updatedAt: string; deletedAt?: string }>): Statement[] {
  const out: Statement[] = []
  for (const n of [...notes].filter((x) => !x.deletedAt).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    for (const line of n.body.split(/\n|(?<=[.!?])\s+/)) {
      const l = line.replace(/^[#>\-*\s[\]x]+/i, '').trim()
      if (l.length >= 10 && l.length <= 200 && DECISION.test(l)) out.push({ noteId: n.id, title: n.title, text: l, at: n.updatedAt })
      if (out.length >= 60) return out
    }
  }
  return out
}

const COHERENCE_SYSTEM = `Tu relis des phrases tirées des notes d'un utilisateur (décisions, prix, dates, adresses), avec la date de dernière modification de chaque note.
Signale seulement :
- les CONTRADICTIONS : deux phrases qui disent des choses incompatibles sur le même sujet (ex. deux prix, deux dates, deux choix différents) ;
- les infos PÉRIMÉES : une phrase plus ancienne remplacée par une plus récente, ou une date déjà passée présentée comme à venir.
Réponds en JSON : {"issues":[{"a":1,"b":4,"kind":"contradiction"|"perime","why":"explication courte"}]} ("b" facultatif pour une info périmée seule). Liste vide si tout est cohérent. N'invente rien.`

export interface Issue { kind: 'contradiction' | 'perime'; a: Statement; b?: Statement; why: string }

export async function findIssues(ep: AiEndpoint, st: Statement[], now: Date, fetchImpl?: typeof fetch): Promise<Issue[] | null> {
  if (st.length < 2) return []
  try {
    const list = st.map((s, i) => `[${i + 1}] (note « ${s.title.slice(0, 50)} », modifiée ${s.at.slice(0, 10)}) ${s.text}`).join('\n')
    const raw = await aiText(ep, COHERENCE_SYSTEM, `Aujourd'hui : ${now.toISOString().slice(0, 10)}\n\n${list}`, { json: true, maxTokens: 900, fetchImpl, feature: 'coherence' })
    const data = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as { issues?: Array<{ a?: unknown; b?: unknown; kind?: unknown; why?: unknown }> }
    return (data.issues ?? []).map((x) => {
      const a = typeof x.a === 'number' ? st[x.a - 1] : undefined
      const b = typeof x.b === 'number' ? st[x.b - 1] : undefined
      if (!a) return null
      return { kind: x.kind === 'perime' ? 'perime' : 'contradiction', a, ...(b ? { b } : {}), why: typeof x.why === 'string' ? x.why.slice(0, 160) : '' } as Issue
    }).filter((x): x is Issue => Boolean(x)).slice(0, 10)
  } catch { return null }
}

/** Dates écrites dans une note (« le 12/03 », « 12 mars 2026 ») déjà passées depuis plus de 30 jours, dans une note encore « à venir ». */
export function pastDatesIn(body: string, now: Date): string[] {
  const out: string[] = []
  const months = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre']
  const t = body.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  for (const m of t.matchAll(/\b(\d{1,2}) (janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre) (20\d{2})\b/g)) {
    const d = new Date(+m[3], months.indexOf(m[2]), +m[1])
    if (now.getTime() - d.getTime() > 30 * 864e5) out.push(m[0])
  }
  for (const m of t.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/g)) {
    const d = new Date(+m[3], +m[2] - 1, +m[1])
    if (now.getTime() - d.getTime() > 30 * 864e5) out.push(m[0])
  }
  return out.slice(0, 3)
}


/** « résume », « plan d'action », « crée les tâches » sur une note citée ou ouverte. */
export function noteIntent(text: string): 'summary' | 'plan' | 'extract' | null {
  const t = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, "'")
  if (/\b(extrai[st]?|sors|tire)[- ](?:moi )?(?:les )?(?:actions|taches)\b|\bcree[rz]? (?:moi )?(?:les|des) taches\b|\bactions? (?:de|dans) (?:cette|la) note\b/.test(t)) return 'extract'
  if (/\bplan d'action\b|\bplan pour (?:faire|avancer)\b/.test(t)) return 'plan'
  if (/\b(resume|resumer|synthese|synthetise|l'essentiel|tl;?dr)\b/.test(t)) return 'summary'
  return null
}
