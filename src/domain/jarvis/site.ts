/**
 * « Trouve-moi le site pour faire ça » (V0.16) : depuis une tâche (bouton Jarvis flottant ou bouton de la page),
 * Jarvis cherche sur le web le site qui permet de la réaliser (réservation, démarche, achat) et ajoute
 * les adresses aux détails de la tâche, avec Annuler.
 *
 * Recherche web de Claude (V0.23) par la boîte aux lettres ; si elle est refusée, l'IA propose
 * les sites qu'elle connaît (marqués « à vérifier »). Rien n'est inventé côté app : seules les adresses
 * http(s) présentes dans la réponse sont gardées.
 */
import { currentDb, updateTask } from '../actions'
import type { Task } from '../../db/types'
import { AiError } from './ai'
import { aiEndpoint, bumpAiCount, noteAiError, type JarvisResult } from './run'

/** La phrase demande-t-elle un site, un lien ou une adresse web ? */
export function asksForSite(text: string): boolean {
  const t = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  return /\b(?:site|sites|lien|liens|url|adresse web|page web|ou (?:reserver|acheter|commander|m'inscrire|faire ca|le faire))\b/.test(t)
    && /\b(?:trouve|cherche|donne|quel|quels|ou|mets?|ajoute|propose|il me faut)\b/.test(t)
}

export interface Site { url: string; why: string }

const URL_RE = /https?:\/\/[^\s<>"'()【】\][]+/g

/** Adresses d'une réponse du modèle : une par domaine, sans ponctuation finale ni liens de moteur de recherche. */
export function parseSites(content: string, k = 3): Site[] {
  const out: Site[] = []
  const seen = new Set<string>()
  for (const line of content.split('\n')) {
    for (const raw of line.match(URL_RE) ?? []) {
      const url = raw.replace(/[.,;:!?»]+$/, '')
      let host: string
      try { host = new URL(url).hostname.replace(/^www\./, '') } catch { continue }
      if (seen.has(host) || /(?:^|\.)(?:google|bing|duckduckgo|exa)\.[a-z]+$/.test(host)) continue
      seen.add(host)
      const why = line.replace(URL_RE, '').replace(/【[^】]*】/g, '').replace(/^[\s\-*•\d.)|:]+/, '').replace(/[\s|:—–-]+$/, '').replace(/\s+/g, ' ').trim().slice(0, 90)
      out.push({ url, why })
      if (out.length >= k) return out
    }
  }
  return out
}

const SYSTEM = `Tu aides à réaliser une tâche personnelle. Trouve le ou les sites web qui permettent de la faire directement (réserver, acheter, prendre rendez-vous, faire la démarche), en privilégiant le site officiel ou celui du prestataire, puis un comparateur fiable.
Réponds en français, 3 lignes au plus, une par site, au format exact :
https://adresse-complete | ce qu'on y fait, en 4 à 8 mots
Rien d'autre. N'invente jamais d'adresse.`

function brief(t: Task, project?: string): string {
  const lines = [`Tâche : ${t.title}`]
  if (project) lines.push(`Projet : ${project}`)
  if (t.details) lines.push(`Détails : ${t.details.slice(0, 600)}`)
  const when = t.dueAt ?? t.hardDeadline ?? t.windowEnd
  if (when) lines.push(`Date : ${new Date(when).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`)
  return lines.join('\n')
}

async function ask(t: Task, search: boolean, fetchImpl: typeof fetch): Promise<string> {
  const ep = await aiEndpoint()
  if (!ep) throw new AiError('IA indisponible (hors ligne, coupée ou en pause)', 0)
  const project = t.projectId ? (await currentDb().projects.get(t.projectId))?.name : undefined
  const res = await fetchImpl(`${ep.url}/ai/chat`, {
    method: 'POST', cache: 'no-store', headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ search, feature: 'site', engine: 'auto', tier: 'fast', messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: brief(t, project) }] }),
  })
  if (!res.ok) throw new AiError(`IA : erreur ${res.status}`, res.status)
  await bumpAiCount()
  return ((await res.json()) as { content?: string }).content ?? ''
}

/** Ajoute aux détails les sites trouvés (sans doublon). */
export function withSites(details: string | undefined, sites: Site[], checked: boolean): string {
  const cur = details ?? ''
  const fresh = sites.filter((s) => !cur.includes(s.url))
  if (!fresh.length) return cur
  const head = checked ? 'Pour le faire :' : 'Pour le faire (à vérifier) :'
  const block = [head, ...fresh.map((s) => `- ${s.why ? `${s.why} : ` : ''}${s.url}`)].join('\n')
  return cur.trim() ? `${cur.trim()}\n\n${block}` : block
}

/** Cherche le site pour réaliser une tâche et l'ajoute à ses détails. */
export async function findSiteForTask(taskId: string, fetchImpl: typeof fetch = fetch): Promise<JarvisResult> {
  const t = await currentDb().tasks.get(taskId)
  if (!t || t.deletedAt) return { ok: false, message: 'Tâche introuvable' }
  let content = ''
  let checked = true
  try {
    content = await ask(t, true, fetchImpl)
  } catch (e) {
    // Recherche web refusée (quota, modèle) : l'IA propose ce qu'elle connaît
    if (e instanceof AiError && e.status === 0) return { ok: false, message: 'Jarvis a besoin de l’IA (et d’Internet) pour chercher un site.' }
    try { content = await ask(t, false, fetchImpl); checked = false } catch (e2) { await noteAiError(e2); return { ok: false, message: `Recherche impossible : ${e2 instanceof Error ? e2.message : 'erreur'}` } }
  }
  const sites = parseSites(content)
  if (!sites.length) return { ok: false, message: 'Pas de site sûr trouvé pour cette tâche.', ai: true }
  const details = withSites(t.details, sites, checked)
  if (details === (t.details ?? '')) return { ok: true, message: 'Ces sites sont déjà dans la tâche.', ai: true }
  const undo = await updateTask(taskId, { details })
  const host = (u: string) => new URL(u).hostname.replace(/^www\./, '')
  return {
    ok: true, ai: true, undo, screen: { kind: 'task', id: taskId },
    message: `${sites.length > 1 ? `${sites.length} sites ajoutés` : 'Site ajouté'} à la tâche : ${sites.map((s) => host(s.url)).join(', ')}${checked ? '' : ' (à vérifier)'}`,
  }
}
