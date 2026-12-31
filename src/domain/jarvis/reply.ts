/**
 * V0.77 : répondre sur la fiche (« plutôt samedi soir », « compare avec les deux autres », « c'est pour l'anniversaire de
 * Camille »). La proposition est corrigée sur place : la fiche garde le lien ou l'image, et rien n'est rangé avant ton accord.
 * Un oui, un choix déjà proposé ou un « laisse tomber » se comprennent sans IA.
 */
import type { InboxItem } from '../../db/types'
import { imageForAi } from '../../lib/aiImage'
import { working } from '../../lib/busy'
import { nowIso } from '../../lib/ids'
import { stripAccents } from '../../lib/text'
import { currentDb, dismissInbox } from '../actions'
import { AiError, askAi, type AiPlan } from './ai'
import { splitCapture } from './capture'
import { chooseNext, FICHE_KINDS, type Fiche } from './fiche'
import { applyInboxPlan, contextFor, polish } from './inbox'
import { stripMailRef } from '../mailFiles'
import type { Command } from './parse'
import { reuseLists } from './sameList'
import { mailHead } from '../mail'
import { aiEndpoint, bumpAiCount, getAutonomy, held, inboxPlan, noteAiError, sureFor, type JarvisResult } from './run'
import { fitsTags, onlyAdds, tagNames, tagOrder, type Tag } from './tags'

type Plan = NonNullable<InboxItem['aiPlan']>
const plain = (s: string) => stripAccents(s.toLowerCase()).replace(/[^a-z0-9]+/g, ' ').trim()
const YES = /^(?:(?:oui|ok|okay|d accord|parfait|super|go|c est bon|vas y|applique|valide|range (?:le|la|les|ca)|fais (?:le|ca))(?: |$))+(?:merci|comme ca)?$/
/** V0.94 : « oui applique les 2 », « valide tout » : combien d'actions sont acceptées (true : toutes). */
const ALL = /^(?:(?:oui|ok|okay|d accord|parfait|super|go|c est bon|vas y) )*(?:applique|valide)(?: les)? (tout|tous|toutes|deux|trois|quatre|\d+)(?: merci)?$/
const COUNT: Record<string, number> = { deux: 2, trois: 3, quatre: 4 }
const allOf = (p: string): number | true | undefined => { const n = ALL.exec(p)?.[1]; return !n ? undefined : /^tou/.test(n) || (COUNT[n] ?? Number(n)) }
const NO = /^(?:non )?(?:laisse tomber|rien a (?:en )?faire|ignore(?: (?:le|la|ca))?|oublie(?: ca)?|jette(?: (?:le|la|ca))?|supprime(?: (?:le|la|ca))?|pas interesse|ca ne m interesse pas)$/

/** V0.94 : « oui applique les 2, mais mets plutôt… » : un accord et une correction. Corrigé, puis rangé. */
const APPLY_BUT = /^(?:(?:oui|ok|okay|d accord|parfait|super|go|c est bon|vas y) )*(?:applique|valide)(?: (?:les?|la|tout|tous|toutes|ca|deux|trois|quatre|\d+))* (?:mais|en|et|avec|sauf que)\b/
export const appliesToo = (said: string): boolean => APPLY_BUT.test(plain(said)) && !said.includes('?')

/** Les mêmes gestes, seulement corrigés : rien d'ajouté ni de perdu. */
const sameMoves = (a: Command[], b: Command[]) => { const k = (x: Command[]) => x.map((c) => (c.kind === 'listAdd' ? `${c.kind}${c.items.length}` : c.kind)).sort().join() ; return k(a) === k(b) }

/** Pourquoi l'IA ne répond pas, dans les mots de l'app. */
async function whyNoAi(): Promise<string> {
  const get = async (k: string) => (await currentDb().meta.get(k))?.value as string | undefined
  const until = await get('aiPausedUntil')
  if (!until || until <= nowIso()) return 'L’IA est coupée ou pas encore réglée (Réglages › Jarvis)'
  const at = new Date(until).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  return `Jarvis est en pause jusqu’à ${at} : ${(await get('aiLastError')) ?? 'trop de demandes'}`
}

/** Le contenu d'origine, tel que Jarvis l'a lu. */
export const contentOf = (item: InboxItem): string => stripMailRef(item.aiPlan?.source ?? splitCapture(item.text)?.contenu ?? item.text ?? '')

/** Ce que Jarvis avait proposé, en mots, pour que l'IA parte de là. */
export function proposalText(plan: Plan): string[] {
  const f = plan.fiche
  return [
    ...(f ? [`Fiche : ${FICHE_KINDS[f.kind]} · ${f.title ?? ''}${f.why ? ` · ${f.why}` : ''}`, ...f.facts.map((x) => `${x.label} : ${x.value}`)] : []),
    ...(plan.choices ? plan.choices.map((c, i) => `Suite « ${c.label} »${i === (plan.choice ?? 0) ? ' (montrée)' : ''} : ${i === (plan.choice ?? 0) ? plan.lines?.join(' ; ') ?? plan.summary : c.lines.join(' ; ')}`) : plan.lines ?? (plan.summary ? [plan.summary] : [])),
    ...(plan.doubts ?? []).map((d) => `Doute : ${d}`),
  ]
}

/** Ce qu'une recherche avait trouvé reste sur la fiche, avec sa page, sauf si ta réponse le remplace. */
export function mergeFiche(before: Fiche | undefined, after: Fiche | undefined): Fiche | undefined {
  if (!before || !after) return after ?? before
  const facts = after.facts.map((f) => before.facts.find((b) => b.from === 'web' && plain(b.value) === plain(f.value)) ?? f)
  const kept = before.facts.filter((b) => b.from === 'web' && !facts.some((f) => plain(f.label) === plain(b.label)))
  const links = [...(after.links ?? []), ...(before.links ?? [])].filter((l, i, all) => all.findIndex((x) => x.id === l.id) === i).slice(0, 4)
  return { ...after, facts: [...facts, ...kept].slice(0, 8), ...(links.length ? { links } : {}) }
}

export function replyToInbox(itemId: string, text: string, fetchImpl: typeof fetch = fetch, /** V0.95 : où ranger, choisi d'un tap. */ tags: Tag[] = []): Promise<JarvisResult> {
  return working('Jarvis lit ta réponse…', () => reply(itemId, text.trim(), fetchImpl, tags))
}

/** V0.95 : Jarvis n'avait rien proposé : ta phrase part de zéro. */
const NOTHING: Plan = { commands: [], summary: '', confidence: 0 }

async function reply(itemId: string, said: string, fetchImpl: typeof fetch, tags: Tag[]): Promise<JarvisResult> {
  const db = currentDb()
  const item = await db.inbox.get(itemId)
  if (!item || item.status !== 'new') return { ok: false, message: 'Cette proposition n’attend plus de réponse' }
  const plan = item.aiPlan ?? NOTHING
  if (!said && !tags.length) return { ok: false, message: 'Écris ta réponse' }
  const p = plain(said)
  if (!tags.length && (YES.test(p) || allOf(p) === plan.commands.length || allOf(p) === true) && plan.commands.length) return applyInboxPlan(itemId)
  if (!tags.length && NO.test(p)) return { ok: true, message: 'Jeté', undo: await dismissInbox(itemId) }
  const put = async (next: Plan) => {
    await db.inbox.update(itemId, { aiPlan: next, autoTried: true, updatedAt: nowIso() })
    return async () => { await db.inbox.update(itemId, { aiPlan: item.aiPlan, updatedAt: nowIso() }) }
  }
  const pick = tags.length ? -1 : plan.choices?.findIndex((c) => plain(c.label) === p) ?? -1
  if (pick >= 0) {
    await chooseNext(itemId, pick)
    return { ok: true, message: plan.choices![pick].label }
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { ok: false, message: 'Pas de réseau : Jarvis ne peut pas lire ta réponse' }
  const ep = await aiEndpoint()
  if (!ep) return { ok: false, message: await whyNoAi() }

  const contenu = contentOf(item)
  const thread = plan.thread ?? []
  const mail = Boolean(mailHead(item.text ?? ''))
  const order = tags.length ? [said, tagOrder(tags)].filter(Boolean).join('\n') : said
  const shown = [tagNames(tags), said].filter(Boolean).join(' : ')
  const ctx = await contextFor({ consigne: said, contenu })
  if (item.aiPlan) ctx.proposal = { open: true, lines: proposalText(plan) }
  // Ses propres créations sont dans la proposition ; seules celles des autres sont à reprendre
  ctx.pendingNew = ctx.pendingNew?.filter((x) => x.from !== itemId)
  ctx.replies = [...thread.map((t) => t.said), ...(said ? [said] : [])]
  if (thread.length) ctx.history = thread.map((t) => `Lui : ${t.said}\nToi : ${t.answer}`).join('\n')
  const photo = item.attachmentId ? await db.attachments.get(item.attachmentId) : undefined
  const image = photo?.blob && /^image\//.test(photo.mime) ? await imageForAi(photo.blob) : null
  let next: AiPlan
  try {
    const ask = async (tier?: 'heavy') => { const r = await askAi(ep, order, ctx, new Date(), fetchImpl, contenu, tier, 'partage', false, image ? [image] : undefined); await bumpAiCount(); return r }
    next = await ask()
    // V0.94 : réponse illisible, ou une action perdue en route : Sonnet relit, tu n'as pas à répéter
    if (next.dropped) { const again = await ask('heavy').catch(() => null); if (again && (again.dropped < next.dropped || !next.commands.length)) next = again }
  } catch (e) {
    await noteAiError(e)
    return { ok: false, message: `Jarvis n’a pas pu lire ta réponse : ${e instanceof AiError ? e.message.replace(/^./, (x) => x.toLowerCase()) : 'erreur inattendue'}. Réessaie dans un moment.` }
  }
  // Des actions illisibles : son « c'est fait » serait faux
  if (!next.commands.length && (next.dropped > 0 || (!next.say && !next.fiche))) return { ok: false, message: 'Pas compris. Dis-le autrement ?' }
  // La liste à créer oubliée dans la correction : sans elle, les éléments n'iraient nulle part
  if (next.commands.some((c) => c.kind === 'listAdd' && c.newList) && !next.commands.some((c) => c.kind === 'list')) {
    const list = (plan.commands as Command[]).find((c) => c.kind === 'list')
    if (list) next = { ...next, commands: [list, ...next.commands] }
  }
  // Une adresse trouvée sur le web, ou un prix que tu viens de dire, n'est pas une invention
  const known = [contenu, ...ctx.replies, JSON.stringify([plan.commands, plan.choices?.map((c) => c.commands) ?? []])].join('\n')
  if (next.commands.length) next = await polish(ep, next, { contenu: known, original: contenu }, ctx, { ...(item.attachmentId && item.kind !== 'audio' ? { attachmentId: item.attachmentId } : {}), ...(item.url ? { url: item.url } : {}), known: plan.commands as Command[], mail, said: ctx.replies.join(' ') }, fetchImpl)
  const fiche = mergeFiche(plan.fiche, next.fiche)
  const kept = !next.commands.length && plan.commands.length > 0
  const answer = next.say ?? (kept ? 'Je n’ai rien changé.' : 'C’est corrigé.')
  // Une question, une comparaison : la proposition reste, seule la réponse s'ajoute
  const { say: _say, ...base } = kept ? plan : inboxPlan({ ...next, say: undefined }, ctx)
  const after: Plan = {
    ...base, ...(fiche ? { fiche } : {}), ...(plan.source ? { source: plan.source } : {}), ...(plan.first !== undefined ? { first: plan.first } : {}),
    ...(kept && plan.say && !thread.length ? { say: plan.say } : {}),
    thread: [...thread, { said: shown, answer }].slice(-6),
  }
  // Rangée ou jetée pendant que Jarvis lisait : on ne la ressuscite pas
  if ((await db.inbox.get(itemId))?.status !== 'new') return { ok: false, message: 'Cette proposition n’attend plus de réponse' }
  const undo = await put(after)
  // V0.94 : tu as dit d'appliquer : c'est fait une fois corrigé, sauf s'il reste un doute ou si les actions ont changé
  if (appliesToo(said) && next.commands.length && !next.dropped && !held(next) && !next.choices && sameMoves(reuseLists(plan.commands as Command[], ctx.lists), next.commands)) {
    const done = await applyInboxPlan(itemId)
    if (done.ok) return { ...done, ai: true }
  }
  // V0.95 : rien n'était proposé, ou tu as choisi où : ta phrase est un ordre. Fait tout de suite, avec Annuler, sauf un doute
  const told = (tags.length > 0 || !plan.commands.length) && !said.includes('?')
  if (told && next.commands.length && !next.dropped && !held(next) && !next.choices && onlyAdds(next.commands) && fitsTags(next.commands, tags) && next.confidence >= sureFor(await getAutonomy())) {
    const done = await applyInboxPlan(itemId)
    if (done.ok) return { ...done, ai: true }
  }
  return { ok: true, ai: true, message: answer, undo }
}
