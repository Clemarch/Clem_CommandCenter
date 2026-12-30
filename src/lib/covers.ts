/**
 * Images de couverture gratuites, sans clé : recherche dans Wikimedia Commons (API publique, CORS `origin=*`).
 * Appelée seulement quand tu touches « Chercher » : rien ne part sur le réseau sinon.
 * L'image choisie est téléchargée, compressée et gardée en local (elle marche ensuite hors ligne).
 */
import { compressImage } from './image'

export interface CoverHit {
  thumb: string
  page: string
  title: string
  credit: string
}

const API = 'https://commons.wikimedia.org/w/api.php'

/** « Roadtrip Europe 26-27 » → « Roadtrip Europe » : les années et numéros n'aident pas la recherche d'images. */
export function coverQuery(name: string): string {
  return name.replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/).filter((w) => w && !/\d/.test(w)).join(' ').trim() || name.trim()
}

const strip = (html?: string) => (html ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()

export function parseCommons(json: unknown): CoverHit[] {
  type Page = { index?: number; title: string; imageinfo?: Array<{ thumburl?: string; descriptionurl?: string; extmetadata?: Record<string, { value?: string }> }> }
  const pages = Object.values((json as { query?: { pages?: Record<string, Page> } })?.query?.pages ?? {})
  return pages
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .flatMap((p) => {
      const ii = p.imageinfo?.[0]
      if (!ii?.thumburl || !ii.descriptionurl) return []
      const artist = strip(ii.extmetadata?.Artist?.value)
      const license = strip(ii.extmetadata?.LicenseShortName?.value)
      return [{ thumb: ii.thumburl, page: ii.descriptionurl, title: p.title.replace(/^File:/, '').replace(/\.[a-z]+$/i, ''), credit: [artist, license].filter(Boolean).join(' · ') || 'Wikimedia Commons' }]
    })
}

export async function searchCovers(query: string, signal?: AbortSignal): Promise<CoverHit[]> {
  const params = new URLSearchParams({
    action: 'query', format: 'json', origin: '*',
    generator: 'search', gsrsearch: `${query} filetype:bitmap`, gsrnamespace: '6', gsrlimit: '12',
    prop: 'imageinfo', iiprop: 'url|extmetadata', iiurlwidth: '1000', iiextmetadatafilter: 'Artist|LicenseShortName',
  })
  const res = await fetch(`${API}?${params}`, { signal })
  if (!res.ok) throw new Error(`Wikimedia a répondu ${res.status}`)
  return parseCommons(await res.json())
}

export async function downloadCover(hit: CoverHit): Promise<{ blob: Blob; width: number; height: number }> {
  const res = await fetch(hit.thumb)
  if (!res.ok) throw new Error(`Image indisponible (${res.status})`)
  return compressImage(await res.blob(), 1200, 0.8)
}
