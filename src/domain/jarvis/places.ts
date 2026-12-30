/**
 * V0.76 : un lieu gardé doit exister. Quand son adresse ou ses horaires manquent, une seule recherche web les complète,
 * pour tous les lieux de la proposition. Ce qui en vient est marqué « trouvé sur le web », avec sa page.
 * Seuls les noms des lieux et leur ville partent : rien de toi.
 */
import type { AiPlan } from './ai'
import { aiChat, type AiEndpoint } from './aiNet'
import type { FicheFact } from './fiche'
import type { Command, RichItem } from './parse'

const MAX_PLACES = 6
type Add = Extract<Command, { kind: 'listAdd' }>
interface Found { name: string; found: boolean; address?: string; hours?: string; url?: string; closed?: boolean }

const lacks = (r: RichItem | undefined) => r?.kind === 'place' && (!r.info?.address || !r.info?.hours)
const placesOf = (commands: Command[]): Array<{ name: string; rich: RichItem }> =>
  commands.flatMap((c) => (c.kind === 'listAdd' ? c.items.flatMap((name, i) => (lacks(c.rich?.[i]) ? [{ name, rich: c.rich![i]! }] : [])) : []))

const SYSTEM = `Tu vérifies des lieux pour un carnet d'adresses. Fais UNE recherche web, puis réponds seulement avec cet objet JSON :
{"places":[{"name":"nom donné, recopié","found":true|false,"address":"rue, ville"?,"hours":"lun–sam 8h–15h"?,"url":"page où tu l'as lu"?,"closed":true?}]}
Une entrée par lieu, dans l'ordre. "found" est vrai seulement si une page lue parle bien de ce lieu, dans cette ville. N'écris que ce que tu as lu : sinon, laisse le champ vide. "closed" : seulement s'il est fermé définitivement.`

const say = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, n) : undefined)

export function parseFound(text: string): Found[] {
  try {
    const o = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as { places?: unknown }
    return (Array.isArray(o.places) ? o.places : []).flatMap((p): Found[] => {
      const x = (p ?? {}) as Record<string, unknown>
      const name = say(x.name, 100)
      const url = say(x.url, 600)
      return name ? [{ name, found: x.found === true, address: say(x.address, 160), hours: say(x.hours, 120), ...(url && /^https?:\/\//.test(url) ? { url } : {}), ...(x.closed === true ? { closed: true } : {}) }] : []
    })
  } catch { return [] }
}

const key = (s: string) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9\p{L}]+/gu, '')

/** Complète les lieux de la proposition. Sans réseau ou sans réponse, elle reste telle quelle. */
export async function checkPlaces(ep: AiEndpoint, plan: AiPlan, fetchImpl: typeof fetch = fetch): Promise<AiPlan> {
  const asked = placesOf(plan.commands)
  if (!asked.length || asked.length > MAX_PLACES) return plan
  const where = plan.fiche?.facts.find((f) => /ville|lieu|adresse|pays/i.test(f.label))?.value
  const user = [...asked.map((p) => `- ${p.name}${p.rich.info?.address ? `, ${p.rich.info.address}` : ''}${p.rich.summary ? ` (${p.rich.summary.slice(0, 120)})` : ''}`), where ? `Ville ou région : ${where}` : ''].filter(Boolean).join('\n')
  const text = await aiChat(ep, { search: true, maxSearch: 1, feature: 'lieux', engine: 'auto', tier: 'fast', maxTokens: 1200, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }] }, { fetchImpl, timeout: 45000 }).catch(() => '')
  const found = new Map(parseFound(text).map((f) => [key(f.name), f]))
  if (!found.size) return plan
  const facts: FicheFact[] = []
  const doubts: string[] = []
  for (const { name, rich } of asked) {
    const f = found.get(key(name))
    if (!f) continue
    const by = asked.length > 1 ? `${name} : ` : ''
    if (f.closed) doubts.push(`« ${name} » serait fermé définitivement, d’après le web.`)
    else if (!f.found) doubts.push(`« ${name} » n’a pas été trouvé sur le web : vérifie son nom.`)
    if (!f.found) continue
    if (f.address && !rich.info?.address) facts.push({ label: 'Adresse', value: by + f.address, from: 'web', ...(f.url ? { url: f.url } : {}) })
    if (f.hours && !rich.info?.hours) facts.push({ label: 'Horaires', value: by + f.hours, from: 'web', ...(f.url ? { url: f.url } : {}) })
  }
  const fill = (c: Command): Command => {
    if (c.kind !== 'listAdd' || !c.rich) return c
    const rich = c.items.map((name, i) => {
      const r = c.rich![i] ?? {}
      const f = lacks(r) ? found.get(key(name)) : undefined
      return f?.found ? { ...r, info: { ...(f.address ? { address: f.address } : {}), ...(f.hours ? { hours: f.hours } : {}), ...r.info } } : r
    })
    return { ...c, rich } satisfies Add
  }
  return {
    ...plan, commands: plan.commands.map(fill),
    ...(plan.choices ? { choices: plan.choices.map((c) => ({ ...c, commands: (c.commands as Command[]).map(fill) })) } : {}),
    ...(facts.length || plan.fiche ? { fiche: { kind: 'lieu' as const, ...plan.fiche, facts: [...(plan.fiche?.facts ?? []), ...facts].slice(0, 8) } } : {}),
    ...(doubts.length ? { doubts: [...(plan.doubts ?? []), ...doubts] } : {}),
  }
}
