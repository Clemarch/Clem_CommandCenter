/**
 * V0.94 : une BD dans une liste se lit seule : « BD : Titre — Auteurs ». Quand le contenu partagé ne donne pas les auteurs,
 * une seule recherche web les trouve pour toutes les BD de la proposition, avec leur titre complet.
 * Seuls les titres partent : rien de toi. Sans réponse sûre, rien n'est ajouté et la fiche le dit.
 */
import type { AiPlan } from './ai'
import { aiChat, type AiEndpoint } from './aiNet'
import type { FicheFact } from './fiche'
import type { Command, RichItem } from './parse'

const MAX = 6
const BD = /\b(?:bd|bandes? dessin[ée]es?|romans? graphiques?)(?![\p{L}\p{N}])/iu
const PREFIX = /^\s*(?:bd|bande dessin[ée]e|roman graphique)\s*(?::|-|–|—)\s*/iu
const BY = /\s[—–]\s\S/u

const key = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, '')
/** Le compte qui a publié le Reel n'est pas l'auteur de la BD. */
const realAuthor = (a?: string) => (a && !a.trim().startsWith('@') ? a.trim() : undefined)

/** « Le Phare » + ses auteurs → « BD : Le Phare — Auteurs », sans rien écrire deux fois. */
export function comicTitle(text: string, author?: string): string {
  const title = text.replace(PREFIX, '').trim()
  const by = realAuthor(author)
  return `BD : ${title}${by && !BY.test(title) && !key(title).includes(key(by)) ? ` — ${by}` : ''}`
}

/** V0.98 : « Top 5 BD de… », « Sélection de Noël » : plusieurs albums sous un seul nom, pas une BD. */
export const isRoundup = (text: string): boolean => !PREFIX.test(text) && (/^\s*(?:top|s[ée]lection|palmar[èe]s|coups? de c(?:œ|oe)ur|(?:les |mes |nos )?\d+)(?![\p{L}\p{N}])/iu.test(text) || /\b(?:bd|bandes? dessin[ée]es|albums)(?![\p{L}\p{N}])/iu.test(text))
export const isComicRoundup = (text: string, r: Pick<RichItem, 'summary'> | undefined): boolean => isRoundup(text) && (BD.test(text) || BD.test(r?.summary ?? ''))

/** Une BD : dite dans le titre ou le résumé, ou un livre tiré d'un contenu qui parle de BD. */
export const isComic = (text: string, r: Pick<RichItem, 'kind' | 'summary'> | undefined, about = ''): boolean =>
  !isRoundup(text) && (PREFIX.test(text) || ((!r?.kind || r.kind === 'book') && BD.test(r?.summary ?? '')) || (r?.kind === 'book' && BD.test(about)))

const SYSTEM = `Tu retrouves les auteurs de bandes dessinées. Fais UNE recherche web, puis réponds seulement avec cet objet JSON :
{"comics":[{"name":"titre donné, recopié","found":true|false,"title":"titre complet de l'album ou de la série"?,"authors":"scénariste et dessinateur"?,"url":"page où tu l'as lu"?}]}
Une entrée par titre, dans l'ordre. "found" est vrai seulement si une page lue parle bien de cette bande dessinée. N'écris que ce que tu as lu : sinon, laisse le champ vide.`

interface Found { name: string; found: boolean; title?: string; authors?: string; url?: string }
const say = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, n) : undefined)

export function parseComics(text: string): Found[] {
  try {
    const o = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as { comics?: unknown }
    return (Array.isArray(o.comics) ? o.comics : []).flatMap((c): Found[] => {
      const x = (c ?? {}) as Record<string, unknown>
      const name = say(x.name, 100)
      const url = say(x.url, 600)
      return name ? [{ name, found: x.found === true, title: say(x.title, 90), authors: say(x.authors, 80), ...(url && /^https?:\/\//.test(url) ? { url } : {}) }] : []
    })
  } catch { return [] }
}

const ask = (ep: AiEndpoint, system: string, user: string, fetchImpl: typeof fetch) =>
  aiChat(ep, { search: true, maxSearch: 1, feature: 'liens', engine: 'auto', tier: 'fast', maxTokens: 1000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }, { fetchImpl, timeout: 45000 })

/** Les BD retrouvées, par titre. null : pas de réponse, à refaire plus tard. */
export async function findComics(ep: AiEndpoint, names: string[], fetchImpl: typeof fetch = fetch): Promise<Map<string, Found> | null> {
  const text = await ask(ep, SYSTEM, names.map((n) => `- ${n}`).join('\n'), fetchImpl).catch(() => null)
  return text === null ? null : new Map(parseComics(text).filter((f) => f.found && f.authors).map((f) => [key(f.name), f]))
}

export const bareTitle = (text: string) => text.replace(PREFIX, '').trim()
/** Il manque ses auteurs à cette BD. */
export const lacksAuthor = (text: string, author?: string) => !BY.test(bareTitle(text)) && !realAuthor(author)

/** Le nom et l'auteur définitifs d'une BD, avec ce qui a été trouvé. */
export function named(text: string, author: string | undefined, found: Map<string, Found>): { text: string; author?: string } {
  const f = found.get(key(bareTitle(text)))
  // Le titre complet, seulement s'il prolonge celui qui a été lu
  const title = f?.title && key(f.title).includes(key(bareTitle(text))) ? f.title : text
  const by = f?.authors ?? realAuthor(author)
  return { text: comicTitle(title, by), ...(by ? { author: by } : {}) }
}

const ROUNDUP = `On te donne le nom d'une sélection de bandes dessinées vue dans une publication qui n'en cite pas les titres. Fais UNE recherche web pour retrouver cette sélection précise, puis réponds seulement avec cet objet JSON :
{"found":true|false,"url":"page où tu l'as lue"?,"comics":[{"title":"titre complet","authors":"scénariste et dessinateur"?}]}
"found" est vrai seulement si une page lue donne les titres de CETTE sélection (même auteur ou même librairie, même occasion). Une autre sélection, même proche, ou un doute : "found" false et "comics" vide.`

export interface Roundup { url: string; titles: string[]; authors: Array<string | undefined> }
/** Les titres d'une sélection qui ne les cite pas. null : pas de réponse, à refaire ; undefined : introuvable. */
export async function findRoundup(ep: AiEndpoint, about: string, fetchImpl: typeof fetch = fetch): Promise<Roundup | undefined | null> {
  const text = await ask(ep, ROUNDUP, about.slice(0, 600), fetchImpl).catch(() => null)
  if (text === null) return null
  try {
    const o = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as { found?: unknown; url?: unknown; comics?: unknown }
    const url = say(o.url, 600)
    const comics = (Array.isArray(o.comics) ? o.comics : []).slice(0, 12).flatMap((c) => { const x = (c ?? {}) as Record<string, unknown>; const title = say(x.title, 90); return title ? [{ title, authors: say(x.authors, 80) }] : [] })
    if (o.found !== true || !url || !/^https?:\/\//.test(url) || !comics.length) return undefined
    return { url, titles: comics.map((c) => comicTitle(c.title, c.authors)), authors: comics.map((c) => c.authors) }
  } catch { return undefined }
}
/** Ce qui décrit une sélection, pour la chercher : son nom, son résumé, le compte qui la publie. */
export const roundupQuery = (text: string, r: Pick<RichItem, 'summary' | 'info'> | undefined) => [text, r?.summary, r?.info?.author].filter(Boolean).join('\n')

/** Met les BD de la proposition au format, et cherche ce qui manque : leurs auteurs, ou les titres d'une sélection. */
export async function nameComics(ep: AiEndpoint, plan0: AiPlan, about: string, fetchImpl: typeof fetch = fetch, known: string[] = []): Promise<AiPlan> {
  const plan = await openRoundup(ep, plan0, about, fetchImpl, known)
  const all = [plan.commands, ...(plan.choices ?? []).map((c) => c.commands as Command[])]
  const comics = all.flat().flatMap((c) => (c.kind === 'listAdd' ? c.items.flatMap((text, i) => (isComic(text, c.rich?.[i], about) ? [{ text, rich: c.rich?.[i] }] : [])) : []))
  if (!comics.length) return plan
  const asked = [...new Set(comics.filter((c) => lacksAuthor(c.text, c.rich?.info?.author)).map((c) => bareTitle(c.text)))]
  const found = (asked.length && asked.length <= MAX ? await findComics(ep, asked, fetchImpl) : null) ?? new Map<string, Found>()
  const fill = (c: Command): Command => {
    if (c.kind !== 'listAdd') return c
    const rich: RichItem[] = c.items.map((_, i) => c.rich?.[i] ?? {})
    const items = c.items.map((text, i) => {
      if (!isComic(text, rich[i], about)) return text
      const n = named(text, rich[i].info?.author, found)
      rich[i] = { ...rich[i], kind: 'book', ...(n.author ? { info: { ...rich[i].info, author: n.author } } : {}) }
      return n.text
    })
    return { ...c, items, rich }
  }
  const facts = asked.flatMap((n): FicheFact[] => { const f = found.get(key(n)); return f ? [{ label: 'Auteurs', value: `${n} : ${f.authors}`, from: 'web', ...(f.url ? { url: f.url } : {}) }] : [] })
  const missing = asked.filter((n) => !found.has(key(n)))
  return {
    ...plan, commands: plan.commands.map(fill),
    ...(plan.choices ? { choices: plan.choices.map((c) => ({ ...c, commands: (c.commands as Command[]).map(fill) })) } : {}),
    ...(facts.length && plan.fiche ? { fiche: { ...plan.fiche, facts: [...plan.fiche.facts, ...facts].slice(0, 8) } } : {}),
    ...(missing.length ? { doubts: [...(plan.doubts ?? []), `Auteurs non trouvés : ${missing.map((n) => `« ${n} »`).join(', ')}.`] } : {}),
  }
}

/** V0.98 : « Top 5 BD » sans un titre ne sert à rien : ses titres, un par élément, ou une question. */
async function openRoundup(ep: AiEndpoint, plan: AiPlan, about: string, fetchImpl: typeof fetch, known: string[]): Promise<AiPlan> {
  const adds = plan.commands.filter((c) => c.kind === 'listAdd')
  const all = adds.flatMap((c) => c.items.map((text, i) => ({ text, rich: c.rich?.[i] })))
  const hit = all.find((x) => isComicRoundup(x.text, x.rich))
  // Déjà cherchée avant ta réponse, ou ses titres sont déjà à côté
  if (!hit || known.includes(hit.text) || all.some((x) => isComic(x.text, x.rich, about))) return plan
  const r = await findRoundup(ep, roundupQuery(hit.text, hit.rich), fetchImpl)
  if (!r) return { ...plan, doubts: [...(plan.doubts ?? []), `Les titres de « ${hit.text} » ne sont pas dans ce contenu. Dis-les-moi ou envoie une capture, et je les ajoute un par un.`] }
  const open = (c: Command): Command => {
    const at = c.kind === 'listAdd' ? c.items.indexOf(hit.text) : -1
    if (c.kind !== 'listAdd' || at < 0) return c
    const from = c.rich?.[at]
    const made = r.titles.map((_, i): RichItem => ({ kind: 'book', summary: `Dans « ${hit.text} ».`, ...(from?.url ? { url: from.url } : {}), ...(r.authors[i] ? { info: { author: r.authors[i] } } : {}) }))
    const rich = c.items.map((_, i) => c.rich?.[i] ?? {})
    const swap = <T,>(all: T[], by: T[]) => [...all.slice(0, at), ...by, ...all.slice(at + 1)]
    return { ...c, items: swap(c.items, r.titles), rich: swap(rich, made) }
  }
  return {
    ...plan, commands: plan.commands.map(open),
    ...(plan.choices ? { choices: plan.choices.map((c) => ({ ...c, commands: (c.commands as Command[]).map(open) })) } : {}),
    ...(plan.fiche ? { fiche: { ...plan.fiche, facts: [...plan.fiche.facts, { label: 'Titres', value: `${r.titles.length} titres trouvés`, from: 'web' as const, url: r.url }].slice(0, 8) } } : {}),
    doubts: [...(plan.doubts ?? []), 'Les titres viennent du web, pas du contenu partagé : vérifie-les.'],
  }
}
