/**
 * V0.76 : la fiche d'un contenu reçu (lien, image, reco, note) : ce que c'est, pourquoi tu l'as sans doute gardé, et
 * chaque information avec son origine. L'app ne croit pas l'IA sur parole : une information dite « lue » qui n'est pas dans
 * le contenu redevient « déduite », et un chiffre venu de nulle part ne va pas dans tes listes.
 */
import type { InboxItem, ListItemInfo } from '../../db/types'
import { currentDb } from '../actions'
import { nowIso } from '../../lib/ids'
import { stripAccents } from '../../lib/text'
import type { Command, Ctx } from './parse'

/** lu : écrit dans le contenu ; deduit : conclu par Jarvis ; web : trouvé par une recherche ; toi : dit dans ta réponse. */
export type Origin = 'lu' | 'deduit' | 'web' | 'toi'
export interface FicheFact { label: string; value: string; from: Origin; url?: string }
export const FICHE_KINDS = {
  lieu: '📍 Lieu', evenement: '📅 Événement', reco: '⭐ Reco', produit: '🛍️ Produit', recette: '🍳 Recette', billet: '🎫 Billet',
  conversation: '💬 Conversation', conseils: '💡 Conseils', note: '📝 Note', autre: '📄 Contenu',
} as const
export type FicheKind = keyof typeof FICHE_KINDS
export interface Fiche { kind: FicheKind; title?: string; why?: string; facts: FicheFact[]; /** V0.77 : ce que tu as déjà gardé de semblable. */ links?: import('./kin').KinLink[] }
/** Une suite possible, quand plusieurs se valent. */
export interface PlanChoice { label: string; commands: unknown[]; lines: string[]; summary: string; changes?: import('./proposal').Change[] }

const plain = (s: string) => stripAccents(s.toLowerCase())
/** Les nombres d'un texte, sans zéro devant ; « 3 pm » vaut aussi 15. */
function numbersOf(s: string): Set<string> {
  const out = new Set<string>()
  for (const m of s.matchAll(/(\d+)(?:\s*(?:[:h]\s*\d{2})?\s*(pm|p\.m\.))?/gi)) {
    const n = Number(m[1])
    out.add(String(n))
    if (m[2] && n < 12) out.add(String(n + 12))
  }
  return out
}

/** L'information est-elle dans le contenu ? Tous ses nombres, et l'essentiel de ses mots. */
export function isIn(value: string, content: string): boolean {
  const has = numbersOf(content)
  if ([...numbersOf(value)].some((n) => n !== '0' && !has.has(n))) return false
  const text = plain(content)
  const words = plain(value).split(/[^\p{L}]+/u).filter((w) => w.length >= 3)
  return !words.length || words.filter((w) => text.includes(w)).length / words.length >= 0.6
}

const said = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, n) : undefined)

/** La fiche écrite par l'IA, vérifiée contre le contenu. `plainText` retire ses codes internes (E3, T12). */
export function readFiche(raw: unknown, content: string, plainText: (s: string) => string = (s) => s, replies = ''): Fiche | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  const facts: FicheFact[] = []
  for (const f of Array.isArray(o.facts) ? o.facts : []) {
    const x = (f ?? {}) as Record<string, unknown>
    const label = said(x.label, 30)
    const value = said(x.value, 160)
    if (!label || !value || facts.length >= 6 || facts.some((y) => plain(y.label) === plain(label) && plain(y.value) === plain(value))) continue
    const text = plainText(value)
    const claimed = x.from === 'lu' || x.from === 'web' || x.from === 'toi'
    // Le contenu lui-même peut venir d'une recherche : le lecteur de liens l'écrit devant
    const webPart = content.split('D\'après le web :')[1]
    facts.push({ label, value: text, from: replies && isIn(text, replies) ? 'toi' : !claimed ? 'deduit' : webPart && isIn(text, webPart) ? 'web' : isIn(text, content) ? 'lu' : 'deduit' })
  }
  const kind = (typeof o.kind === 'string' && o.kind in FICHE_KINDS ? o.kind : 'autre') as FicheKind
  const title = said(o.title, 90)
  const why = said(o.why, 240)
  if (!facts.length && !title && !why) return undefined
  return { kind, ...(title ? { title: plainText(title) } : {}), ...(why ? { why: plainText(why) } : {}), facts }
}

/** Adresses, horaires et prix dont les chiffres ne sont pas dans le contenu : retirés, l'app les cherchera. */
export function dropInvented(commands: Command[], content: string): Command[] {
  return commands.map((c) => {
    if (c.kind !== 'listAdd' || !c.rich) return c
    const rich = c.rich.map((r) => {
      if (!r?.info) return r
      const info: ListItemInfo = { ...r.info }
      for (const k of ['address', 'hours', 'price'] as const) if (info[k] && /\d/.test(info[k]!) && ![...numbersOf(info[k]!)].every((n) => n === '0' || numbersOf(content).has(n))) delete info[k]
      const { info: _i, ...rest } = r
      return Object.keys(info).length ? { ...rest, info } : rest
    })
    return { ...c, rich }
  })
}

/** Un événement proposé tombe sur quelque chose de déjà prévu : dit, même si l'IA ne l'a pas vu. */
export function clashes(commands: Command[], events: Ctx['events'], known: string[] = []): string[] {
  const out: string[] = []
  for (const c of commands) {
    if (c.kind !== 'event' || c.allDay) continue
    const from = Date.parse(c.start)
    const to = c.end ? Date.parse(c.end) : from + 36e5
    const hit = (events ?? []).find((e) => !e.allDay && Date.parse(e.start) < to && Date.parse(e.end) > from && plain(e.title) !== plain(c.title))
    if (hit && ![...known, ...out].some((d) => plain(d).includes(plain(hit.title)))) out.push(`« ${c.title} » tombe en même temps que « ${hit.title} », déjà dans ton agenda.`)
  }
  return out
}

/** Passe à une autre suite. Ce que tu as corrigé dans la première est gardé, si tu y reviens. */
export async function chooseNext(itemId: string, index: number): Promise<void> {
  const db = currentDb()
  const item = await db.inbox.get(itemId)
  const plan = item?.aiPlan
  if (!plan?.choices?.[index] || (plan.choice ?? 0) === index) return
  const now: PlanChoice = { label: plan.choices[plan.choice ?? 0].label, commands: plan.commands, lines: plan.lines ?? [plan.summary], summary: plan.summary, changes: plan.changes }
  const choices = plan.choices.map((c, i) => (i === (plan.choice ?? 0) ? now : c))
  const { commands, lines, summary, changes } = choices[index]
  const next: NonNullable<InboxItem['aiPlan']> = { ...plan, choices, choice: index, commands, lines, summary, changes }
  await db.inbox.update(itemId, { aiPlan: next, updatedAt: nowIso() })
}
