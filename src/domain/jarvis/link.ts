/**
 * Lecteur de liens (V0.25) : une page web ou une publication Instagram collée dans la conversation est lue
 * par la boîte aux lettres (le Worker, qui n'a pas les limites du navigateur), puis son texte utile
 * (titre, description, légende, dates, lieu) est confié à Jarvis comme un contenu partagé.
 * La lecture elle-même ne passe pas par l'IA : elle ne coûte rien.
 */
import type { AiEndpoint } from './ai'

/** V0.76 : chaque source a son lecteur dans la boîte aux lettres (worker/readers.js). */
export type PageSource = 'web' | 'instagram' | 'maps' | 'youtube' | 'tiktok'
const SOURCES: readonly PageSource[] = ['web', 'instagram', 'maps', 'youtube', 'tiktok']

export interface PageRead {
  url: string
  kind: PageSource
  title: string
  site?: string
  description?: string
  text: string
  /** V0.26 : Reel (vidéo) ou publication ; audio transcrit. */
  media?: 'reel' | 'post' | 'video'
  transcribed?: boolean
  /** V0.55 : récap des infos importantes (« # Titre » puis des puces), fait par la boîte aux lettres. */
  recap?: string
}

/** Le premier lien http(s) d'une phrase, sans la ponctuation qui le suit. */
export function findLink(text: string): string | undefined {
  const m = text.match(/https?:\/\/[^\s<>"'«»[\]]+/i)
  return m ? m[0].replace(/[),.;:!?»]+$/, '') : undefined
}

export const isInstagram = (url: string) => /(?:^|\.)instagram\.com$|(?:^|\.)instagr\.am$/i.test((() => { try { return new URL(url).hostname } catch { return '' } })())

/** Demande au Worker de lire la page. null : pas de boîte aux lettres, hors ligne, ou page illisible. */
export async function readLink(ep: AiEndpoint, url: string, fetchImpl: typeof fetch = fetch): Promise<PageRead | null> {
  const ctrl = new AbortController()
  // Un Reel est téléchargé puis transcrit par le Worker : jusqu'à 45 s
  const timer = setTimeout(() => ctrl.abort(), 45000)
  try {
    const res = await fetchImpl(`${ep.url}/read`, {
      method: 'POST', cache: 'no-store', signal: ctrl.signal,
      headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    })
    if (!res.ok) return null
    const p = (await res.json()) as Partial<PageRead>
    if (!p || typeof p.text !== 'string' || (!p.text.trim() && !p.title)) return null
    return { url: p.url ?? url, kind: SOURCES.find((k) => k === p.kind) ?? 'web', title: String(p.title ?? '').slice(0, 200), ...(p.site ? { site: String(p.site).slice(0, 80) } : {}), ...(p.description ? { description: String(p.description).slice(0, 600) } : {}), text: p.text.slice(0, 9000), ...(p.media === 'reel' || p.media === 'post' || p.media === 'video' ? { media: p.media } : {}), ...(p.transcribed ? { transcribed: true } : {}), ...(typeof p.recap === 'string' && p.recap.trim() ? { recap: p.recap.slice(0, 1500) } : {}) }
  } catch {
    return null
  } finally { clearTimeout(timer) }
}

/** Ce qu'est la page, en tête du contenu. Mêmes noms que pageKind dans worker/mailbox.js. */
const pageKind = (p: Pick<PageRead, 'kind' | 'media'>): string => (p.kind === 'instagram' ? (p.media === 'reel' ? 'Reel Instagram' : 'Publication Instagram')
  : p.kind === 'maps' ? 'Lieu sur la carte' : p.kind === 'youtube' ? 'Vidéo YouTube' : p.kind === 'tiktok' ? (p.media === 'post' ? 'Diaporama TikTok' : 'Vidéo TikTok') : 'Page web')
/** La première ligne d'un lien lu ; le groupe 1 est son adresse. */
export const PAGE_HEAD = /^\[(?:Reel Instagram|Publication Instagram|Lieu sur la carte|Vidéo YouTube|Vidéo TikTok|Diaporama TikTok|Page web) : (https?:\/\/\S+)\]/

/** Assez de contenu pour comprendre ? Un lieu tient en une ligne ; une page de quelques mots n'a rien donné. */
export const wellRead = (p: PageRead): boolean => p.kind === 'maps' || p.text.trim().length >= 60

/** Le nom d'une source qui a refusé d'être lue, pour demander une capture d'écran. */
export function sourceName(url: string): string {
  const h = (() => { try { return new URL(url).hostname.replace(/^(?:www|m|vm|vt)\./, '') } catch { return '' } })()
  return /instagr/.test(h) ? 'Instagram' : /tiktok/.test(h) ? 'TikTok' : /youtu/.test(h) ? 'YouTube' : /maps|goo\.gl/.test(h) ? 'Google Maps' : h || 'Ce site'
}

/** La page, mise en forme de contenu partagé pour Jarvis. */
export function pageAsContent(p: PageRead): string {
  return [
    `[${pageKind(p)} : ${p.url}]`,
    p.title ? `Titre : ${p.title}` : '',
    p.site ? `Site : ${p.site}` : '',
    p.recap ? `Récap :\n${p.recap}\nFin du récap.` : '',
    p.description && !p.text.includes(p.description.slice(0, 60)) ? `Description : ${p.description}` : '',
    p.text,
  ].filter(Boolean).join('\n')
}

/** Libellé court d'une page lue, pour la conversation. */
export const pageLabel = (p: PageRead) => `${p.kind === 'instagram' ? (p.media === 'reel' ? `Reel Instagram${p.transcribed ? ' (écouté)' : ''}` : 'Instagram') : p.site || (() => { try { return new URL(p.url).hostname.replace(/^www\./, '') } catch { return 'Page web' } })()}${p.title ? ` · ${p.title.slice(0, 60)}` : ''}`
