/**
 * Jarvis IA (V0.4) : pour les phrases floues ou à plusieurs actions.
 *
 * - L'app envoie à la boîte aux lettres (Worker) la phrase + un contexte court
 *   (noms des listes, suivis, projets, titres des tâches en cours, titres des notes).
 * - V0.25 : plus le contexte total choisi sur l'iPhone (voir context.ts) : objets liés à la phrase, fil de la
 *   conversation, fiches projets, voyage, et le texte des notes (PDF compris) quand la demande s'appuie dessus
 *   (sauf si « l'IA peut lire mes notes » est coupé).
 * - Le Worker relaie vers Groq (gratuit) avec sa clé cachée, et renvoie du JSON.
 * - Ici, ce JSON est vérifié et traduit en commandes du Cockpit (les mêmes que Jarvis local).
 *   Une référence inconnue fait tomber l'action et baisse la confiance.
 */
import { relDay } from '../../lib/format'
import { asProject } from './undertaking'
import { airList } from '../../lib/text'
import { KEYWORDS } from '../keywords'
import { withHours } from '../eventTime'
import { plainRefs } from './proposal'
import { linkOf } from './kin'
import { passages, wantsWhole, WHOLE_DOC } from './passages'
import { nextOpening, openingsOf, pickupDetails, type Busy, type Pickup } from './pickup'
import { daysOf, parseEvery, stripTaskLabel, type Command, type Ctx, type MoveTarget, type RichItem, type TaskPatch } from './parse'
import { LIST_ITEM_KINDS, type ListItemInfo, type ListItemKind } from '../../db/types'
import type { Level } from './types'
import { isMore, sayMore, toMore, type StageEdit } from './moreActions'
import { wordRulesForAi } from './wordRules'
import { oneRequest } from './gate'
import { DOC_TYPES, docType } from '../docRead'
import { defaultNudge, deWho } from '../waiting'
import { aiChat, aiUpload, type AiEndpoint } from './aiNet'
import { readFiche, type Fiche, type PlanChoice } from './fiche'
import type { AiImage } from '../../lib/aiImage'
import { allRules, systemFor, topicsFor } from './prompt'

export interface AiPlan {
  commands: Command[]
  /** 0 à 1 : sous 0,75 (ou si une action a été écartée), on propose au lieu d'agir seul. */
  confidence: number
  /** Résumé lisible, ex. « Tâche : Appeler maman (demain 9h) + Courses : lait ». */
  summary: string
  dropped: number
  /** Seconde lecture possible quand l'IA hésite (V0.19). */
  alt?: AiPlan
  /** Une ligne lisible par action (V0.23), pour montrer clairement ce qui va changer. */
  lines?: string[]
  /** V0.25 : la demande contredit les données (projet, voyage, agenda, note) : jamais appliquée sans accord. */
  warning?: string
  /** V0.25 : infos manquantes ou douteuses (date sans année, nuit non couverte…). */
  doubts?: string[]
  /** V0.25 : une réponse courte à l'utilisateur, en plus (ou à la place) des actions. */
  say?: string
  /** V1.02 : une demande de conseil : rien à faire, la réponse se construit à part (advice.ts). */
  advice?: true
  /** V0.91 : un e-mail a été lu (texte d'un inconnu) ou va bouger : toujours montré avant d'agir. */
  ask?: boolean
  /** V0.76 : ce que Jarvis a compris d'un contenu reçu. */
  fiche?: Fiche
  /** V0.76 : plusieurs suites se valent : à toi de choisir ; la première est aussi dans `commands`. */
  choices?: PlanChoice[]
}

export const SURE = 0.75
/** Un itinéraire de 10 étapes donne 10 événements et leurs billets : on en accepte 30 au plus. */
export const MAX_ACTIONS = 30
const MAX_TASKS = 60
const MAX_ITEMS = 80

export type Refs = { L: string[]; I: string[]; R: string[]; P: string[]; T: string[]; N: string[]; E: string[]; /** V0.52 : documents */ D?: string[]; /** V0.77 : déjà gardé */ G?: string[]; /** V0.91 : Inbox */ X?: string[]; /** V0.91 : e-mails */ C?: string[] }

export function localIso(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const days = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())} (${days[d.getDay()]})`
}

/** Contexte compact avec des identifiants courts (L1, R2, T3…) que le modèle recopie. */
export function buildContext(ctx: Ctx): { text: string; refs: Refs } {
  const refs: Refs = { L: [], I: [], R: [], P: [], T: [], N: [], E: [] }
  const lines: string[] = []
  const add = (k: keyof Refs, id: string) => { const l = (refs[k] ??= []); l.push(id); return `${k}${l.length}` }
  // V0.91 : l'IA doit voir où chaque objet est rangé pour pouvoir le changer de projet
  const inP = (id?: string) => { const i = id ? ctx.projects.findIndex((p) => p.id === id) : -1; return i >= 0 ? ` (P${i + 1})` : '' }
  const named = new Set(ctx.named ?? [])
  const first = <X extends { projectId?: string }>(list: X[]) => [...list.filter((x) => named.has(x.projectId ?? '')), ...list.filter((x) => !named.has(x.projectId ?? ''))]
  if (ctx.lists.length) lines.push('Listes : ' + ctx.lists.map((l) => `${add('L', l.id)}=${l.name}${inP(l.projectId)}`).join(' ; '))
  // V0.91 : les listes des projets nommés d'abord, et ce qui est coupé se dit
  const cut = (all: number, shown: number) => (all > shown ? ` (et ${all - shown} autres : look "find")` : '')
  const near = new Set(ctx.lists.filter((l) => named.has(l.projectId ?? '')).map((l) => l.id))
  const items = [...ctx.listItems.filter((i) => near.has(i.listId)), ...ctx.listItems.filter((i) => !near.has(i.listId))].slice(0, MAX_ITEMS)
  if (items.length) {
    const listName = new Map(ctx.lists.map((l) => [l.id, l.name]))
    lines.push('Éléments non cochés : ' + items.map((i) => `${add('I', i.id)}=${i.text} (${listName.get(i.listId) ?? '?'})`).join(' ; ') + cut(ctx.listItems.length, items.length))
  }
  if (ctx.resolutions.length) lines.push('Suivis : ' + ctx.resolutions.map((r) => `${add('R', r.id)}=${r.name}${r.description ? ` (${r.description.slice(0, 40)})` : ''}`).join(' ; '))
  if (ctx.projects.length) lines.push('Projets : ' + ctx.projects.map((p) => `${add('P', p.id)}=${p.name}`).join(' ; '))
  // Les tâches citées passent toujours, même au-delà des 60 premières
  const cited = new Set((ctx.focus ?? []).filter((f) => f.type === 'task').map((f) => f.id))
  const tasks = [...ctx.tasks.filter((t) => cited.has(t.id)), ...first(ctx.tasks.filter((t) => !cited.has(t.id))).slice(0, MAX_TASKS)]
  const pRef = (id?: string) => { const i = id ? refs.P.indexOf(id) : -1; return i >= 0 ? `P${i + 1}` : '' }
  const dd = (iso?: string, timed?: boolean) => { if (!iso) return ''; const [d, h] = localIso(new Date(iso)).split('T'); return `${d.slice(5).split('-').reverse().join('/')}${timed ? ` ${h.slice(0, 5)}` : ''}` }
  if (tasks.length) lines.push('Tâches en cours (projet, date, importance/urgence) : ' + tasks.map((t) => {
    const meta = [pRef(t.projectId), dd(t.dueAt, t.timed), t.waitingFor ? `attend ${t.waitingFor}` : '', t.importance !== undefined || t.urgency !== undefined ? `${t.importance ?? 0}/${t.urgency ?? 0}` : ''].filter(Boolean).join(' ')
    return `${add('T', t.id)}=${t.title}${t.kind === 'thread' ? ' [fil]' : ''}${meta ? ` (${meta})` : ''}`
  }).join(' ; ') + cut(ctx.tasks.length, tasks.length))
  if (ctx.doneLately?.length) lines.push(`Faites depuis hier (ne les repropose jamais ; "reopen" si l'utilisateur veut en rouvrir une) : ${ctx.doneLately.map((t) => `${add('T', t.id)}=${t.title}`).join(' ; ')}`)
  if (ctx.inbox?.length) lines.push(`Inbox, à ranger : ${ctx.inbox.slice(0, 8).map((i) => `${add('X', i.id)}=${i.label}${i.plan ? ` [proposition : ${i.plan}]` : ''}`).join(' ; ')}${cut(ctx.inbox.length, 8)}`)
  // V1.01 : deux contenus pour une même nouvelle liste : le même nom, donc une seule liste
  if (ctx.pendingNew?.length) lines.push(`Déjà proposés dans l'Inbox, pas encore créés (si le contenu va au même endroit, refais l'action "list" ou "project" avec EXACTEMENT ce nom et ce projet, puis "NEW" : l'app ne le crée qu'une fois ; pas de nom voisin) : ${ctx.pendingNew.map((x) => `${x.kind === 'list' ? 'liste' : 'projet'} « ${x.name} »${x.newProject ? ` dans le nouveau projet « ${x.newProject} »` : inP(x.projectId)}`).join(' ; ')}`)
  if (ctx.nowLine) lines.push(ctx.nowLine)
  if (ctx.wordRules?.length) lines.push('Mots-règles : ' + wordRulesForAi(ctx.wordRules))
  const notes = first((ctx.notes ?? []).filter((n) => n.title)).slice(0, 40 + Math.min(40, (ctx.notes ?? []).filter((n) => named.has(n.projectId ?? '')).length))
  if (notes.length) lines.push('Notes (titres) : ' + notes.map((n) => `${add('N', n.id)}=${n.title.slice(0, 60)}${inP(n.projectId)}`).join(' ; ') + cut((ctx.notes ?? []).length, notes.length))
  const evs = (ctx.events ?? []).slice(0, 90)
  if (evs.length) lines.push('Événements à venir (Calendrier) : ' + evs.map((e) => `${add('E', e.id)}=${e.title} (${e.allDay ? localIso(new Date(e.start)).slice(0, 10) : `${localIso(new Date(e.start))}–${localIso(new Date(e.end)).slice(11)}`}${e.calendar ? `, ${e.calendar}` : ''})`).join(' ; '))
  if (ctx.docs?.length) lines.push('Documents (PDF) : ' + ctx.docs.map((d) => `${add('D', d.id)}=${d.line}`).join(' ; '))
  if (ctx.calendars?.length) lines.push('Calendriers : ' + ctx.calendars.map((c) => `${c.title}${c.shared ? ` (partagé${c.with ? ` avec ${c.with}` : ''})` : ''}${c.isDefault ? ' (par défaut)' : ''}`).join(' ; '))
  if (ctx.focusProfiles?.length) lines.push('Profils de focus : ' + ctx.focusProfiles.map((p) => `${p.name} (${p.minutes} min)`).join(' ; '))
  const total = ctx.total
  if (total?.projects.length) lines.push('Fiches des projets en cours (pour vérifier la cohérence) :\n' + total.projects.map((p) => `- ${p}`).join('\n'))
  if (total?.trip) lines.push(total.trip)
  if (total?.past?.length) lines.push(`Échanges passés liés à la demande (mémoire longue, pour la cohérence avec ce qui a déjà été dit ou fait) :\n${total.past.map((p) => `- ${p}`).join('\n')}`)
  if (total?.related.length) {
    const K: Record<string, keyof Refs> = { task: 'T', note: 'N', project: 'P', resolution: 'R', list: 'L' }
    const TYPE: Record<string, string> = { task: 'tâche', note: 'note', project: 'projet', resolution: 'suivi', list: 'liste' }
    const out = total.related.map((o) => {
      const k = K[o.type]
      const i = (refs[k] ?? []).indexOf(o.id)
      const ref = i >= 0 ? `${k}${i + 1}` : add(k, o.id)
      return `${o.thread ? '★ ' : ''}${ref} ${TYPE[o.type]} « ${o.label.slice(0, 80)} » (${o.detail})${o.content ? ` :\n${o.content}` : ''}`
    })
    lines.push(`Objets liés à la demande, trouvés dans toute l'app (★ = évoqué dans la conversation récente, le plus récent d'abord) :\n${out.join('\n')}`)
  }
  const focus = ctx.focus ?? []
  if (focus.length) {
    const named = focus.map((f) => {
      if (f.type === 'task') { const i = refs.T.indexOf(f.id); return i >= 0 ? `T${i + 1} (tâche « ${f.label} »)` : null }
      if (f.type === 'project') { const i = refs.P.indexOf(f.id); return i >= 0 ? `P${i + 1} (projet « ${f.label} »)` : null }
      if (f.type === 'note') { const i = refs.N.indexOf(f.id); return `${i >= 0 ? `N${i + 1}` : add('N', f.id)} (note « ${f.label} »)` }
      return null
    }).filter(Boolean)
    const soft = focus.every((f) => (f as { auto?: boolean }).auto)
    if (named.length) lines.push(soft ? `OBJET OUVERT À L'ÉCRAN (la phrase en parle si elle dit « ça », « la », « supprime », « c'est fait »… ; sinon c'est une nouvelle demande) : ${named.join(' ; ')}` : `OBJETS CITÉS PAR L'UTILISATEUR (la phrase parle d'eux) : ${named.join(' ; ')}`)
  }
  if (ctx.kept?.length) lines.push(`Déjà gardé, peut-être semblable au contenu reçu (à toi de juger) :\n${ctx.kept.map((k) => `- ${add('G', k.id)} ${k.line}`).join('\n')}`)
  if (ctx.choiceRules?.length) lines.push(`RÈGLES APPRISES DE SES CHOIX pour un contenu reçu (applique-les sans "choices" ni question ; la consigne du jour l'emporte) :\n${ctx.choiceRules.map((r) => `- ${r}`).join('\n')}`)
  if (ctx.life) lines.push(`Fiche « Mon contexte » de l'utilisateur (sa vie, ses proches, ses échéances ; à respecter, ne la recopie pas) :\n${ctx.life}`)
  if (ctx.memory?.length) lines.push('Ce que tu sais de l\'utilisateur (préférences, vocabulaire, habitudes ; à respecter) :\n' + ctx.memory.slice(0, 40).map((m) => `- ${m.slice(0, 220)}`).join('\n'))
  if (ctx.lessons?.length) {
    lines.push('Corrections passées (ne refais pas ces erreurs) :\n' + ctx.lessons.slice(0, 8).map((l) => `- « ${l.said.slice(0, 100)} » : pas « ${l.wrong.slice(0, 80)} », mais « ${l.right.slice(0, 80)} »`).join('\n'))
  }
  if (ctx.history) lines.push(`Derniers échanges avec Jarvis (du plus ancien au plus récent) :\n${ctx.history}`)
  if (ctx.proposal?.lines.length) lines.push(`${ctx.proposal.open ? 'TA DERNIÈRE PROPOSITION, EN ATTENTE de validation' : 'CE QUE TU VIENS D’APPLIQUER'} :\n${ctx.proposal.lines.map((l) => `• ${l}`).join('\n')}`)
  const last = ctx.last
  if (last) {
    const k = last.type === 'task' ? 'T' : last.type === 'listItem' ? 'I' : null
    const i = k ? (refs[k] ?? []).indexOf(last.id) : -1
    const what = last.type === 'task' ? 'tâche' : last.type === 'listItem' ? 'élément de liste' : last.type
    lines.push(`Dernière action de Jarvis : ${last.created ? 'créé' : 'modifié'} ${what}${k && i >= 0 ? ` ${k}${i + 1} « ${last.title ?? ''} »` : ''} (phrase : « ${last.text.slice(0, 120)} »)`)
  }
  return { text: lines.join('\n'), refs }
}

/** Longueur du contenu partagé envoyé à l'IA (le contenu complet reste dans l'app). */
export const ATTACHED_MAX = 24000

/** `everything` (V0.75) : toutes les règles, pour la seconde lecture ; sinon le socle et les sujets de la demande. */
export function buildMessages(text: string, ctx: Ctx, now: Date, attached?: string, everything = false, fiche = false): { messages: Array<{ role: string; content: string }>; refs: Refs } {
  const { text: context, refs } = buildContext(ctx)
  // V0.51 : un long document n'est plus coupé au début : en entier si la demande porte sur tout, sinon ses passages utiles
  const shared = attached ? `\n\nContenu partagé :\n"""\n${passages(attached, text, wantsWhole(text) ? WHOLE_DOC : ATTACHED_MAX, now)}\n"""` : ''
  // « @T2 tu peux supprimer » : les objets cités sont rappelés en tête de phrase, comme dans les exemples
  const cite = (ctx.focus ?? []).map((f) => {
    const k = f.type === 'task' ? 'T' : f.type === 'project' ? 'P' : f.type === 'note' ? 'N' : null
    const i = k ? refs[k].indexOf(f.id) : -1
    return k && i >= 0 ? `@${k}${i + 1}` : ''
  }).filter(Boolean).join(' ')
  const user = `Maintenant : ${localIso(now)}\n${context || 'Aucune donnée.'}\n\nPhrase : « ${cite ? `${cite} ` : ''}${text.slice(0, 2000) || '(aucune consigne)'} »${shared}`
  return { messages: [...systemFor(everything ? allRules() : topicsFor(text, ctx, attached, fiche)), { role: 'user', content: user }], refs }
}

const LEVEL = (v: unknown): Level | undefined => (typeof v === 'number' && v >= 0 && v <= 3 ? (Math.round(v) as Level) : undefined)
const str = (v: unknown, max = 200): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
/** V0.98 : une ligne « à compléter » n'apprend rien : elle ne va pas dans la description. */
const filled = (v: unknown) => str(typeof v === 'string' ? v.split('\n').filter((l) => !TO_FILL.test(l)).join('\n') : v, 4000)
export const TO_FILL = /[àa] compl[ée]ter/i
const tagsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string' && !!t.trim()).map((t) => t.trim().replace(/^#/, '').toLowerCase()).slice(0, 5) : [])

/** « 2026-12-07T08:30 » (heure locale) → ISO. Rejette ce qui n'est pas une date plausible. */
export function dateOf(v: unknown, now: Date): string | undefined {
  if (typeof v !== 'string') return undefined
  const m = v.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/)
  if (!m) return undefined
  const d = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 9, m[5] ? +m[5] : 0)
  if (isNaN(d.getTime()) || d.getMonth() !== +m[2] - 1) return undefined
  const days = (d.getTime() - now.getTime()) / 86400000
  if (days < -2 || days > 3 * 366) return undefined
  return d.toISOString()
}

/** Le début d'un jour, sans borne : un projet peut avoir commencé il y a des mois. */
function dayOf(v: unknown): string | undefined {
  const m = typeof v === 'string' ? v.trim().match(/^(\d{4})-(\d{2})-(\d{2})/) : null
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : undefined
  return d && !isNaN(d.getTime()) && d.getMonth() === +m![2] - 1 ? d.toISOString() : undefined
}

function ref(refs: Refs, kind: keyof Refs, v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const m = v.trim().toUpperCase().replace(/^@/, '').match(/^([LIRPTNEDGXC])(\d+)$/)
  if (!m || m[1] !== kind) return undefined
  return refs[kind]?.[+m[2] - 1]
}

export function toCommand(a: Record<string, unknown>, refs: Refs, now: Date, busy: Busy[] = []): Command | null {
  switch (a.type) {
    case 'task': {
      // V0.44 : « Tâche : appeler maman » → « Appeler maman »
      const title = str(a.title, 140) && stripTaskLabel(str(a.title, 140)!)
      if (!title) return null
      const followUp = typeof a.followUpMin === 'number' && a.followUpMin > 0 && a.followUpMin <= 240 ? Math.round(a.followUpMin) : undefined
      return {
        kind: 'task', title: title[0].toUpperCase() + title.slice(1), ...(str(a.details, 2000) ? { details: str(a.details, 2000) } : {}), dueAt: dateOf(a.due, now), hardDeadline: dateOf(a.deadline, now),
        importance: LEVEL(a.importance), urgency: LEVEL(a.urgency), projectId: ref(refs, 'P', a.project), tags: tagsOf(a.tags),
        ...(a.project === 'NEW' ? { newProject: true } : {}),
        ...(a.thread === true ? { thread: true } : {}), ...(a.thread === true && typeof a.nudgeEveryDays === 'number' && a.nudgeEveryDays >= 1 && a.nudgeEveryDays <= 365 ? { nudgeEveryDays: Math.round(a.nudgeEveryDays) } : {}), ...(followUp ? { followUpMin: followUp } : {}), ...(a.alarm === true ? { alarm: true } : {}),
        ...(typeof a.durationMin === 'number' && a.durationMin >= 5 && a.durationMin <= 600 ? { durationMin: Math.round(a.durationMin) } : {}),
        // V0.49 : ce que quelqu'un d'autre doit faire ou répondre : la tâche revient pour relancer (dans 3 jours sans date)
        ...(str(a.waitingOn, 40) ? { waitingOn: { who: str(a.waitingOn, 40)!, kind: a.delegated === true ? 'delegated' as const : 'reply' as const } } : {}),
        ...(str(a.waitingOn, 40) && !dateOf(a.due, now) && !dateOf(a.deadline, now) ? { dueAt: defaultNudge(now).toISOString() } : {}),
      }
    }
    case 'pickup': {
      const what = str(a.what, 80) ?? 'le colis'
      const place = str(a.place, 120)
      if (!place) return null
      const hours = openingsOf(a.hours)
      const from = dateOf(a.from, now), until = dateOf(endOfDay(a.until), now)
      const p: Pickup = { what, place, address: str(a.address, 200), hours, code: str(a.code, 40), from: from ? new Date(from) : undefined, until: until ? new Date(until) : undefined }
      const slot = nextOpening(hours, now, p.from, p.until, busy)
      return {
        kind: 'task', title: `Retirer ${what} (${place.split(/[,—–-]/)[0].trim().slice(0, 60)})`, details: pickupDetails(p),
        dueAt: slot?.toISOString() ?? from, hardDeadline: until, importance: 2, urgency: until ? 2 : 1,
        projectId: ref(refs, 'P', a.project), tags: ['colis'], durationMin: 20,
      }
    }
    case 'list': {
      const name = str(a.name, 60)
      if (!name) return null
      return { kind: 'list', name: name[0].toUpperCase() + name.slice(1), projectId: ref(refs, 'P', a.project), ...(a.project === 'NEW' ? { newProject: true } : {}) }
    }
    case 'listAdd': {
      const newList = a.list === 'NEW'
      const listId = newList ? '' : ref(refs, 'L', a.list)
      // Un élément : du texte, ou (V0.28) un objet riche {text, kind, summary, url, address, hours, price, author, when, where}
      const items: string[] = []
      const rich: RichItem[] = []
      for (const i of Array.isArray(a.items) ? a.items.slice(0, 20) : []) {
        if (typeof i === 'string') { const t = str(i, 80); if (t) { items.push(t); rich.push({}) } continue }
        if (!i || typeof i !== 'object') continue
        const o = i as Record<string, unknown>
        const t = str(o.text, 100)
        if (!t) continue
        const kind = LIST_ITEM_KINDS.find((k) => k === o.kind)
        const info: ListItemInfo = {}
        for (const k of ['address', 'hours', 'price', 'author', 'when', 'where'] as const) { const v = str(o[k], 160); if (v) info[k] = v }
        const url = str(o.url, 600)
        items.push(t)
        rich.push({ ...(kind ? { kind } : {}), ...(str(o.summary, 600) ? { summary: str(o.summary, 600) } : {}), ...(filled(o.details) ? { notes: filled(o.details) } : {}), ...(url && /^https?:\/\//.test(url) ? { url } : {}), ...(Object.keys(info).length ? { info } : {}) })
      }
      if ((!listId && !newList) || !items.length) return null
      return { kind: 'listAdd', listId: listId ?? '', items, ...(rich.some((r) => Object.keys(r).length) ? { rich } : {}), ...(newList ? { newList: true } : {}) }
    }
    case 'listCheck': {
      const itemId = ref(refs, 'I', a.item)
      return itemId ? { kind: 'listCheck', itemId } : null
    }
    case 'complete': {
      const taskId = ref(refs, 'T', a.task)
      return taskId ? { kind: 'complete', taskId } : null
    }
    case 'snooze': {
      const taskId = ref(refs, 'T', a.task)
      const to = a.to === '+1h' || a.to === 'tomorrow' || a.to === 'later' ? a.to : dateOf(a.to, now)
      return taskId && to ? { kind: 'snooze', taskId, to } : null
    }
    case 'increment': {
      const resolutionId = ref(refs, 'R', a.resolution)
      const n = typeof a.n === 'number' && a.n >= 1 && a.n <= 20 ? Math.round(a.n) : 1
      return resolutionId ? { kind: 'increment', resolutionId, n, ...(str(a.comment) ? { comment: str(a.comment) } : {}) } : null
    }
    case 'session': {
      const taskId = ref(refs, 'T', a.task)
      return taskId ? { kind: 'session', taskId, ...(str(a.note) ? { note: str(a.note, 500) } : {}) } : null
    }
    case 'note': {
      const title = str(a.title, 120)?.replace(/^(?:nouvelle\s+)?note\s*[:\-–—]\s*/i, '').trim()
      if (!title) return null
      return { kind: 'note', title, body: str(a.body, 4000) ?? '', projectId: ref(refs, 'P', a.project), tags: tagsOf(a.tags), ...(a.project === 'NEW' ? { newProject: true } : {}) }
    }
    case 'edit': {
      const taskId = ref(refs, 'T', a.task)
      if (!taskId) return null
      const patch: Extract<Command, { kind: 'edit' }>['patch'] = {}
      if (typeof a.followUpMin === 'number') patch.followUpMin = a.followUpMin > 0 ? Math.min(240, Math.round(a.followUpMin)) : null
      if (typeof a.alarm === 'boolean') patch.alarm = a.alarm
      if (LEVEL(a.importance) !== undefined) patch.importance = LEVEL(a.importance)
      if (LEVEL(a.urgency) !== undefined) patch.urgency = LEVEL(a.urgency)
      if (str(a.title, 140)) patch.title = str(a.title, 140)
      if (typeof a.thread === 'boolean') patch.thread = a.thread
      if (typeof a.nudgeEveryDays === 'number' && a.nudgeEveryDays >= 1 && a.nudgeEveryDays <= 365) patch.nudgeEveryDays = Math.round(a.nudgeEveryDays)
      if (a.due === null) patch.dueAt = null
      else if (dateOf(a.due, now)) patch.dueAt = dateOf(a.due, now)
      if (a.project === null) patch.projectId = null
      else if (ref(refs, 'P', a.project)) patch.projectId = ref(refs, 'P', a.project)
      if (a.deadline === null) patch.hardDeadline = null
      else if (dateOf(a.deadline, now)) patch.hardDeadline = dateOf(a.deadline, now)
      if (str(a.addDetails, 2000)) patch.addDetails = str(a.addDetails, 2000)
      if (typeof a.durationMin === 'number' && a.durationMin >= 5 && a.durationMin <= 600) patch.durationMin = Math.round(a.durationMin)
      if (str(a.details, 4000)) patch.details = str(a.details, 4000)
      if (Array.isArray(a.tags)) patch.tags = tagsOf(a.tags)
      if (a.stage === null) patch.stage = null
      else if (str(a.stage, 80)) patch.stage = str(a.stage, 80)
      if (a.waitingOn === null) patch.waitingOn = null
      else if (str(a.waitingOn, 40)) patch.waitingOn = str(a.waitingOn, 40)
      if (a.every === null) patch.recurrence = null
      else if (a.every && typeof a.every === 'object') {
        const e = a.every as { n?: unknown; unit?: unknown }
        const n = typeof e.n === 'number' && e.n >= 1 && e.n <= 365 ? Math.round(e.n) : 1
        if (e.unit === 'day' || e.unit === 'week' || e.unit === 'month') patch.recurrence = { every: n, unit: e.unit }
      }
      return Object.keys(patch).length ? { kind: 'edit', taskId, patch } : null
    }
    case 'delete': {
      const taskId = ref(refs, 'T', a.task)
      if (taskId) return { kind: 'delete', target: { type: 'task', id: taskId } }
      const itemId = ref(refs, 'I', a.item)
      if (itemId) return { kind: 'delete', target: { type: 'listItem', id: itemId } }
      const noteId = ref(refs, 'N', a.note)
      return noteId ? { kind: 'delete', target: { type: 'note', id: noteId } } : null
    }
    case 'toNote': {
      const taskId = ref(refs, 'T', a.task)
      return taskId ? { kind: 'toNote', taskId } : null
    }
    case 'toList': {
      const taskId = ref(refs, 'T', a.task)
      const listId = ref(refs, 'L', a.list)
      return taskId && listId ? { kind: 'toList', taskId, listId } : null
    }
    case 'moveItem': {
      const itemId = ref(refs, 'I', a.item)
      const listId = ref(refs, 'L', a.list)
      return itemId && listId ? { kind: 'moveItem', itemId, listId } : null
    }
    case 'move': {
      const targets = (Array.isArray(a.items) ? a.items.slice(0, 80) : []).flatMap((x): MoveTarget[] => {
        const [t, n, l] = (['T', 'N', 'L'] as const).map((k) => ref(refs, k, x))
        return t ? [{ type: 'task', id: t }] : n ? [{ type: 'note', id: n }] : l ? [{ type: 'list', id: l }] : []
      })
      const projectId = a.project === null ? null : ref(refs, 'P', a.project)
      if (!targets.length || (projectId === undefined && a.project !== 'NEW')) return null
      return { kind: 'moveAll', targets, projectId: projectId ?? null, ...(a.project === 'NEW' ? { newProject: true } : {}) }
    }
    case 'cancel': return { kind: 'cancelLast' }
    case 'focus': {
      const minutes = typeof a.minutes === 'number' && a.minutes >= 1 && a.minutes <= 240 ? Math.round(a.minutes) : undefined
      const taskId = ref(refs, 'T', a.task)
      const profile = str(a.profile, 40)
      return { kind: 'focusStart', ...(minutes || !profile ? { minutes: minutes ?? 25 } : {}), ...(profile ? { profile } : {}), ...(taskId ? { taskId } : str(a.title, 80) ? { title: str(a.title, 80) } : {}) }
    }
    case 'focusStop': return { kind: 'focusStop' }
    case 'focusExtend': { const n = Number(a.minutes); return n >= 1 && n <= 120 ? { kind: 'focusExtend', minutes: Math.round(n) } : null }
    case 'focusAllow': {
      const apps = (v: unknown) => (Array.isArray(v) ? v.map((x) => str(x, 40)).filter((x): x is string => !!x).slice(0, 20) : [])
      const add = apps(a.add)
      const remove = apps(a.remove)
      const forMin = typeof a.forMin === 'number' && a.forMin >= 1 && a.forMin <= 60 ? Math.round(a.forMin) : undefined
      return add.length || remove.length ? { kind: 'focusAllow', add, remove, ...(a.only === true ? { only: true } : {}), ...(forMin && add.length ? { forMin } : {}) } : null
    }
    case 'focusProfile': {
      const pname = str(a.name, 40)
      if (!pname) return null
      if (a.remove === true) return { kind: 'focusProfile', name: pname, remove: true }
      const allow = Array.isArray(a.allow) ? a.allow.map((x) => str(x, 40)).filter((x): x is string => !!x).slice(0, 20) : undefined
      const minutes = typeof a.minutes === 'number' && a.minutes >= 1 && a.minutes <= 240 ? Math.round(a.minutes) : undefined
      return { kind: 'focusProfile', name: pname, ...(minutes ? { minutes } : {}), ...(allow ? { allow } : {}) }
    }
    case 'tidy': return { kind: 'tidy' }
    case 'event': {
      const title = str(a.title, 140)?.replace(/^(?:nouvel?\s+)?(?:[ée]v[ée]nement|rdv|agenda)\s*[:\-–—]\s*/i, '').trim()
      const start = dateOf(a.start, now)
      if (!title || !start) return null
      const end = dateOf(a.end, now)
      return withHours({
        kind: 'event', title: title[0].toUpperCase() + title.slice(1), start,
        ...(end && end > start ? { end } : {}), ...(a.allDay === true ? { allDay: true } : {}),
        ...(str(a.location, 200) ? { location: str(a.location, 200) } : {}), ...(str(a.notes, 1500) ? { notes: str(a.notes, 1500) } : {}),
        ...(str(a.calendar, 60) ? { calendar: str(a.calendar, 60) } : {}),
      })
    }
    case 'formatNotes': {
      const projectId = ref(refs, 'P', a.project)
      return projectId ? { kind: 'formatNotes', projectId } : { kind: 'formatNotes', all: true }
    }
    case 'project': {
      const name = str(a.name, 80)
      if (!name) return null
      return { kind: 'project', name, startDate: dateOf(a.startDate, now) }
    }
    case 'resolution': {
      const name = str(a.name, 80)
      if (!name) return null
      const g = a.goal as { n?: unknown; per?: unknown } | undefined
      const goal = g && typeof g.n === 'number' && g.n > 0 && ['week', 'month', 'year'].includes(String(g.per)) ? { n: Math.round(g.n), per: g.per as 'week' | 'month' | 'year' } : undefined
      return { kind: 'resolution', name: name[0].toUpperCase() + name.slice(1), ...(str(a.description, 300) ? { description: str(a.description, 300) } : {}), ...(goal ? { goal } : {}) }
    }
    case 'mergeNotes': {
      const ids = Array.isArray(a.notes) ? (a.notes as unknown[]).map((n) => ref(refs, 'N', n)).filter((x): x is string => Boolean(x)) : []
      const query = str(a.query, 60)
      if (!ids.length && !query) return null
      const projectId = ref(refs, 'P', a.project)
      return { kind: 'mergeNotes', noteIds: ids, ...(query ? { query } : {}), ...(str(a.title, 120) ? { title: str(a.title, 120) } : {}), ...(projectId ? { projectId } : {}) }
    }
    case 'noteEdit': {
      const noteId = ref(refs, 'N', a.note)
      if (!noteId) return null
      const projectId = a.project === null ? null : ref(refs, 'P', a.project)
      const c: Command = { kind: 'noteEdit', noteId, ...(str(a.title, 120) ? { title: str(a.title, 120) } : {}), ...(str(a.append, 4000) ? { append: str(a.append, 4000) } : {}), ...(projectId !== undefined ? { projectId } : {}),
        ...(Array.isArray(a.tags) ? { tags: tagsOf(a.tags) } : {}), ...(typeof a.pinned === 'boolean' ? { pinned: a.pinned } : {}),
        ...(str(a.find, 2000) && typeof a.replace === 'string' ? { replace: { from: str(a.find, 2000)!, to: a.replace.slice(0, 4000) } } : {}) }
      return Object.keys(c).length > 2 ? c : null
    }
    case 'projectEdit': {
      const projectId = ref(refs, 'P', a.project)
      if (!projectId) return null
      const status = ['idea', 'active', 'paused', 'done'].includes(String(a.status)) ? a.status as 'idea' | 'active' | 'paused' | 'done' : undefined
      const stages: StageEdit[] = (Array.isArray(a.stages) ? a.stages.slice(0, 20) : []).flatMap((x) => {
        const o = (x ?? {}) as Record<string, unknown>
        const name = str(o.name, 80)
        const [start, end] = [dayOf(o.start), dayOf(o.end)]
        return name ? [{ name, ...(start ? { start } : {}), ...(end ? { end } : {}), ...(str(o.rename, 80) ? { rename: str(o.rename, 80) } : {}), ...(o.delete === true ? { remove: true } : {}) }] : []
      })
      const dates = { ...(a.startDate === null ? { startDate: null } : dayOf(a.startDate) ? { startDate: dayOf(a.startDate) } : {}), ...(a.endDate === null ? { endDate: null } : dayOf(a.endDate) ? { endDate: dayOf(a.endDate) } : {}) }
      const c: Command = { kind: 'projectEdit', projectId, ...dates, ...(str(a.description, 1000) ? { description: str(a.description, 1000) } : {}), ...(stages.length ? { stages } : {}), ...(str(a.name, 80) ? { name: str(a.name, 80) } : {}), ...(status ? { status } : {}), ...(str(a.emoji, 8) ? { emoji: str(a.emoji, 8) } : {}), ...(a.delete === true ? { remove: true } : {}) }
      return Object.keys(c).length > 2 ? c : null
    }
    case 'link': {
      const pick = (v: unknown): { type: 'task' | 'note' | 'project'; id: string } | undefined => {
        const s = String(v ?? '')
        const k = s[0] as 'T' | 'N' | 'P'
        const id = k === 'T' || k === 'N' || k === 'P' ? ref(refs, k, s) : undefined
        return id ? { type: k === 'T' ? 'task' : k === 'N' ? 'note' : 'project', id } : undefined
      }
      const x = pick(a.from); const y = pick(a.to)
      if (!x || !y || x.type === 'project') return null
      return { kind: 'link', a: x as { type: 'task' | 'note'; id: string }, b: y }
    }
    case 'breakdown': {
      const taskId = ref(refs, 'T', a.task)
      const steps = Array.isArray(a.steps) ? a.steps.map((x) => {
        const o = (typeof x === 'string' ? { title: x } : x) as { title?: unknown; durationMin?: unknown }
        const title = str(o.title, 120)
        const d = typeof o.durationMin === 'number' && o.durationMin >= 5 && o.durationMin <= 600 ? Math.round(o.durationMin) : undefined
        return title ? { title: title[0].toUpperCase() + title.slice(1), ...(d ? { durationMin: d } : {}) } : null
      }).filter((x): x is { title: string; durationMin?: number } => Boolean(x)).slice(0, 12) : []
      return taskId && steps.length >= 2 ? { kind: 'breakdown', taskId, steps, ...(a.sequential === false ? { sequential: false } : {}) } : null
    }
    case 'depend': {
      const taskId = ref(refs, 'T', a.task)
      const on = ref(refs, 'T', a.on)
      return taskId && on && taskId !== on ? { kind: 'depend', taskId, on, ...(a.remove === true ? { remove: true } : {}) } : null
    }
    case 'eventEdit': {
      const eventId = ref(refs, 'E', a.event)
      if (!eventId) return null
      const start = dateOf(a.start, now)
      const end = dateOf(a.end, now)
      const c: Command = { kind: 'eventEdit', eventId, ...(str(a.title, 140) ? { title: str(a.title, 140) } : {}), ...(start ? { start } : {}), ...(end ? { end } : {}), ...(typeof a.allDay === 'boolean' ? { allDay: a.allDay } : {}), ...(str(a.location, 200) ? { location: str(a.location, 200) } : {}) }
      return Object.keys(c).length > 2 ? c : null
    }
    case 'eventDelete': {
      const eventId = ref(refs, 'E', a.event)
      return eventId ? { kind: 'eventDelete', eventId } : null
    }
    case 'tripSync': return { kind: 'tripSync' }
    case 'tripPlace': {
      const places = (Array.isArray(a.places) ? a.places : [a.place]).map((x) => str(x, 60)).filter((x): x is string => Boolean(x)).slice(0, 5)
      const date = String(a.date ?? '').match(/^\d{4}-\d{2}-\d{2}/)?.[0]
      return places.length ? { kind: 'tripPlace', places, ...(date ? { date } : {}), ...(a.back === true ? { back: true } : {}) } : null
    }
    case 'docDates': { const docId = ref(refs, 'D', a.document); return docId ? { kind: 'docDates', docId } : null }
    case 'docEdit': {
      const docId = ref(refs, 'D', a.document)
      if (!docId) return null
      const type = DOC_TYPES.find((x) => x.type === a.docType)?.type
      const at = String(a.date ?? '').match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/)
      const from = String(a.replaces ?? '').match(/^\d{4}-\d{2}-\d{2}$/)?.[0]
      const c: Command = { kind: 'docEdit', docId, ...(str(a.title, 120) ? { title: str(a.title, 120) } : {}), ...(type ? { type } : {}), ...(at && dateOf(a.date, now) ? { date: { day: at[1], ...(at[2] ? { time: at[2] } : {}), ...(from ? { from } : {}) } } : {}), ...(str(a.amount, 30) ? { amount: str(a.amount, 30) } : {}), ...(typeof a.done === 'boolean' ? { done: a.done } : {}) }
      return Object.keys(c).length > 2 ? c : null
    }
    case 'planDay': return { kind: 'planDay', day: a.day === 'tomorrow' ? 'tomorrow' : 'today' }
    case 'replan': return { kind: 'replan' }
    case 'noteSynth': { const noteId = ref(refs, 'N', a.note); return noteId ? { kind: 'noteSynth', noteId, mode: a.mode === 'plan' ? 'plan' : 'summary' } : null }
    case 'extractTasks': { const noteId = ref(refs, 'N', a.note); return noteId ? { kind: 'extractTasks', noteId } : null }
    case 'deepWork': {
      const t = (v: unknown) => (typeof v === 'string' && /^\d{1,2}:\d{2}$/.test(v) ? v.padStart(5, '0') : undefined)
      const days = Array.isArray(a.days) ? a.days.filter((d): d is number => typeof d === 'number' && d >= 1 && d <= 7) : undefined
      return { kind: 'deepWork', patch: { ...(typeof a.on === 'boolean' ? { on: a.on } : { on: true }), ...(days?.length ? { days } : {}), ...(t(a.start) ? { start: t(a.start) } : {}), ...(t(a.end) ? { end: t(a.end) } : {}), ...(a.toCalendar === true ? { toCalendar: true } : {}) } }
    }
    case 'remember': { const fact = str(a.fact, 220); return fact ? { kind: 'remember', fact } : null }
    case 'ask': {
      const question = str(a.question, 600)
      const options = Array.isArray(a.options) ? a.options.map((o) => str(o, 80)).filter((o): o is string => Boolean(o)).slice(0, 4) : []
      return question ? { kind: 'ask', question, options } : null
    }
  }
  return toMore(a, (kind, v) => ref(refs, kind, v), (v) => dateOf(v, now))
}

/** Lit la réponse du modèle (JSON, éventuellement entouré de texte) et la valide. */
/** Date limite sans heure = jusqu'au soir. */
const endOfDay = (v: unknown): unknown => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? `${v.trim()}T23:59` : v)

/** Colis : horaires absents, ou point fermé jusqu'à la date limite = un doute signalé, jamais silencieux. */
function pickupDoubts(raw: unknown[], now: Date): string[] {
  const out: string[] = []
  for (const a of raw) {
    if (!a || typeof a !== 'object' || (a as { type?: unknown }).type !== 'pickup') continue
    const r = a as Record<string, unknown>
    const hours = openingsOf(r.hours)
    const place = typeof r.place === 'string' ? r.place : 'le point de retrait'
    if (!hours.length) { out.push(`Horaires de ${place} absents du message : vérifie-les avant d’y aller.`); continue }
    const until = dateOf(endOfDay(r.until), now), from = dateOf(r.from, now)
    if (until && !nextOpening(hours, now, from ? new Date(from) : undefined, new Date(until))) out.push(`${place} n’a plus de créneau d’ouverture avant la date limite : appelle-les ou fais prolonger le retrait.`)
  }
  return out
}

/**
 * V0.94 : l'IA désigne parfois la liste qu'elle vient de créer par son nom, ou « Idées cadeaux (nouvelle) », au lieu de "NEW" :
 * les éléments étaient alors perdus, et la liste créée vide.
 */
function namedNewList(raw: unknown[]): unknown[] {
  const name = (v: unknown) => (typeof v === 'string' ? s0(v).replace(/\(nouvelle\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim() : '')
  const made = raw.flatMap((a) => { const o = (a ?? {}) as { type?: unknown; name?: unknown }; return o.type === 'list' && name(o.name) ? [name(o.name)] : [] })
  if (!made.length) return raw
  return raw.map((a) => {
    const o = (a ?? {}) as { type?: unknown; list?: unknown }
    return o.type === 'listAdd' && (made.includes(name(o.list)) || (!o.list && made.length === 1)) ? { ...o, list: 'NEW' } : a
  })
}

export function parseAiReply(content: string, refs: Refs, now: Date, ctx?: Ctx, said = ''): AiPlan {
  let data: unknown
  try {
    const s = content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)
    data = JSON.parse(s)
  } catch { return { commands: [], confidence: 0, summary: '', dropped: 1 } }
  const obj = (data ?? {}) as { actions?: unknown; confidence?: unknown }
  const raw = Array.isArray(obj.actions) ? obj.actions.slice(0, MAX_ACTIONS) : []
  // Rendez-vous de l'agenda : un passage à faire (colis, retrait) ne tombe pas dessus
  const busy: Busy[] = (ctx?.events ?? []).filter((e) => !e.allDay).map((e) => ({ start: Date.parse(e.start), end: Date.parse(e.end) })).filter((b) => b.end > b.start)
  // V1.02 : « Débuter la poterie » est un projet, même si l'IA l'écrit comme une tâche
  const read = (a: Record<string, unknown>) => { const c = toCommand(a, refs, now, busy); return c && asProject(c, said, now) }
  const commands: Command[] = []
  let dropped = 0
  for (const a of namedNewList(raw)) {
    const c = a && typeof a === 'object' ? read(a as Record<string, unknown>) : null
    if (c) commands.push(c)
    else dropped++
  }
  // L'IA a déjà proposé l'enregistrement ou le départ : pas de doublon avec les tâches automatiques d'un vol
  if (commands.some((c) => c.kind === 'task' && /enregistr|check-?in|a[ée]roport|\bgare\b/i.test(c.title))) {
    for (let i = 0; i < commands.length; i++) { const c = commands[i]; if (c.kind === 'event') commands[i] = { ...c, noAutoTasks: true } }
  }
  // V0.76 : plusieurs suites se valent (envie, cadeau, à acheter) : la première est montrée, les autres à un toucher
  const choices: PlanChoice[] = []
  for (const x of Array.isArray((obj as { choices?: unknown }).choices) ? (obj as { choices: unknown[] }).choices.slice(0, 3) : []) {
    const o = (x ?? {}) as { label?: unknown; actions?: unknown }
    const label = str(o.label, 28)
    const made = (Array.isArray(o.actions) ? o.actions.slice(0, MAX_ACTIONS) : []).flatMap((a) => { const c = a && typeof a === 'object' ? read(a as Record<string, unknown>) : null; return c ? [c] : [] })
    if (label && made.length) choices.push({ label, commands: made, lines: made.map((c) => summarize([c], ctx)), summary: summarize(made, ctx) })
  }
  if (choices.length > 1) commands.splice(0, commands.length, ...(choices[0].commands as Command[]))
  else if (choices.length && !commands.length) commands.push(...(choices[0].commands as Command[]))
  const extraDoubts = pickupDoubts(raw, now)
  let confidence = typeof obj.confidence === 'number' ? Math.max(0, Math.min(1, obj.confidence)) : 0.5
  if (dropped) confidence = Math.min(confidence, 0.5)
  const extra = obj as { warning?: unknown; doubts?: unknown; say?: unknown }
  // V0.63 : les codes internes (E3, T12) ne sortent jamais dans une phrase affichée
  const plain = (x: string) => plainRefs(x.trim(), refs, ctx, said)
  const warning = typeof extra.warning === 'string' && extra.warning.trim() ? plain(extra.warning).slice(0, 400) : undefined
  const doubts = [...(Array.isArray(extra.doubts) ? extra.doubts.filter((d): d is string => typeof d === 'string' && !!d.trim()).map((d) => plain(d).slice(0, 200)) : []), ...extraDoubts].slice(0, 8)
  const say = typeof extra.say === 'string' && extra.say.trim() ? airList(plain(extra.say)).slice(0, 1200) : undefined
  if (warning) confidence = Math.min(confidence, 0.6)
  const plan: AiPlan = {
    commands, confidence, summary: summarize(commands, ctx), dropped, lines: commands.map((c) => summarize([c], ctx)),
    ...(warning ? { warning } : {}), ...(doubts.length ? { doubts } : {}), ...(say ? { say } : {}),
    ...(choices.length > 1 ? { choices } : {}),
    ...(!commands.length && (obj as { advice?: unknown }).advice === true ? { advice: true as const } : {}),
  }
  const fiche = readFiche((obj as { fiche?: unknown }).fiche, said, plain, ctx?.replies?.join('\n'))
  // V0.77 : seuls des objets qui existent vraiment sont reliés à la fiche
  const near = ((obj as { fiche?: { links?: unknown } }).fiche?.links ?? []) as unknown
  const links = [...new Set((Array.isArray(near) ? near : []).map((x) => ref(refs, 'G', x)))].flatMap((id) => ctx?.kept?.find((k) => k.id === id) ?? []).slice(0, 4).map(linkOf)
  if (fiche && links.length) fiche.links = links
  if (fiche) plan.fiche = fiche
  // L'IA hésite : sa seconde lecture, proposée à côté de la première
  const alt = (obj as { alt?: unknown }).alt
  if ((confidence < SURE || warning) && alt && typeof alt === 'object' && !('alt' in (alt as object) && (alt as { alt?: unknown }).alt)) {
    const a = parseAiReply(JSON.stringify(alt), refs, now, ctx, said)
    if (a.commands.length) plan.alt = a
  }
  return plan
}

function fmt(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return ` (${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}h${p(d.getMinutes())})`
}

const clip = (x: string, n = 160) => (x.length > n ? `${x.slice(0, n - 1).trim()}…` : x)
const IMP = ['mineure', 'utile', 'importante', 'critique']
const URG = ['pas pressé', 'bientôt', 'urgent', 'immédiat']
/** Ce que change une modification, en clair : « projet Voyage, importance haute, titre → … ». */
function editLabel(p: TaskPatch, ctx?: Ctx): string {
  const out: string[] = []
  if (p.title) out.push(`titre → « ${clip(p.title)} »`)
  if (p.projectId !== undefined) out.push(p.projectId ? `projet ${ctx?.projects?.find((x) => x.id === p.projectId)?.name ?? '…'}` : 'sans projet')
  if (p.importance !== undefined) out.push(`importance ${IMP[p.importance] ?? p.importance}`)
  if (p.urgency !== undefined) out.push(`urgence ${URG[p.urgency] ?? p.urgency}`)
  if (p.dueAt !== undefined) out.push(p.dueAt ? `le${fmt(p.dueAt).replace(/[()]/g, '')}` : 'sans date')
  if (p.hardDeadline !== undefined) out.push(p.hardDeadline ? `deadline${fmt(p.hardDeadline).replace(/[()]/g, '')}` : 'sans deadline')
  if (p.durationMin !== undefined) out.push(p.durationMin ? `durée ${p.durationMin} min` : 'durée estimée')
  if (p.details) out.push(`détails remplacés par « ${clip(p.details)} »`)
  if (p.tags) out.push(p.tags.length ? `mots-clés ${p.tags.join(', ')}` : 'sans mot-clé')
  if (p.stage !== undefined) out.push(p.stage ? `étape ${p.stage}` : 'sans étape')
  if (p.waitingOn !== undefined) out.push(p.waitingOn ? `en attente ${deWho(p.waitingOn)}` : 'n’attend plus personne')
  if (p.addDetails) out.push(`détails + « ${clip(p.addDetails)} »`)
  if (p.alarm) out.push('sonnerie')
  if (p.followUpMin !== undefined) out.push(p.followUpMin ? `relance ${p.followUpMin} min` : 'sans relance')
  if (p.thread !== undefined) out.push(p.thread ? 'devient un fil' : 'redevient une tâche')
  if (p.recurrence !== undefined) out.push(p.recurrence ? 'récurrente' : 'plus récurrente')
  return out.join(', ') || 'modifier'
}

export function summarize(cmds: Command[], ctx?: Ctx): string {
  const name = (arr: Array<{ id: string }> | undefined, id: string, key: 'name' | 'title' | 'text') =>
    ((arr?.find((x) => x.id === id) as Record<string, string> | undefined)?.[key]) ?? '…'
  return cmds.map((c) => {
    if (isMore(c)) return sayMore(c, ctx)
    switch (c.kind) {
      case 'task': return `${c.thread ? 'Fil' : c.waitingOn ? `En attente ${deWho(c.waitingOn.who)}` : 'Tâche'} : ${c.title}${c.thread && c.nudgeEveryDays ? (c.nudgeEveryDays === 1 ? ' (relance chaque jour)' : ` (relance tous les ${c.nudgeEveryDays} jours)`) : ''}${c.hardDeadline ? ` avant${fmt(c.hardDeadline)}` : fmt(c.dueAt)}`
      case 'listAdd': return `${c.newList ? 'Dans la nouvelle liste' : name(ctx?.lists, c.listId, 'name')} : ${c.items.join(', ')}`
      case 'list': return `Créer la liste « ${c.name} »`
      case 'listCheck': return `Cocher : ${name(ctx?.listItems, c.itemId, 'text')}`
      case 'complete': return `Fait : ${name(ctx?.tasks, c.taskId, 'title')}`
      case 'snooze': {
        const when = c.to === 'tomorrow' ? 'à demain' : c.to === '+1h' ? 'd’une heure' : c.to === 'later' ? 'de quelques jours' : /^\d{4}-\d{2}-\d{2}/.test(c.to) ? `au${fmt(c.to.length > 10 ? c.to : `${c.to}T00:00`).slice(2, 7).replace(/^/, ' ')}` : ''
        return `Reporter « ${clip(name(ctx?.tasks, c.taskId, 'title'))} »${when ? ` ${when}` : ''}`
      }
      case 'increment': return `${name(ctx?.resolutions, c.resolutionId, 'name')} +${c.n}`
      case 'session': return `Séance : ${name(ctx?.tasks, c.taskId, 'title')}`
      case 'note': return `Note : ${c.title}`
      case 'project': return `Projet : ${c.name}${c.targetDate ? ` (avant ${relDay(c.targetDate)})` : ''}`
      case 'edit': return `« ${clip(name(ctx?.tasks, c.taskId, 'title'))} » : ${editLabel(c.patch, ctx)}`
      case 'tidy': return 'Ranger les doublons'
      case 'formatNotes': return c.projectId ? `Mettre en forme les notes de ${name(ctx?.projects, c.projectId, 'name')}` : c.all ? 'Mettre en forme toutes les notes' : 'Mettre en forme la note'
      case 'delete': return `Supprimer : ${c.target.type === 'task' ? name(ctx?.tasks, c.target.id, 'title') : c.target.type === 'listItem' ? name(ctx?.listItems, c.target.id, 'text') : name(ctx?.notes, c.target.id, 'title')}`
      case 'toNote': return `En note : ${name(ctx?.tasks, c.taskId, 'title')}`
      case 'toList': return `${name(ctx?.lists, c.listId, 'name')} ← ${name(ctx?.tasks, c.taskId, 'title')}`
      case 'moveItem': return `${name(ctx?.lists, c.listId, 'name')} ← ${name(ctx?.listItems, c.itemId, 'text')}`
      case 'moveNote': return c.projectId ? `Ranger la note « ${clip(name(ctx?.notes, c.noteId, 'title'))} » dans ${name(ctx?.projects, c.projectId, 'name')}` : `Sortir la note « ${clip(name(ctx?.notes, c.noteId, 'title'))} » de son projet`
      case 'moveAll': {
        const titles = c.targets.map((t) => `« ${clip(t.type === 'task' ? name(ctx?.tasks, t.id, 'title') : t.type === 'note' ? name(ctx?.notes, t.id, 'title') : name(ctx?.lists, t.id, 'name'), 36)} »`)
        const to = c.newProject ? 'dans le nouveau projet' : c.projectId ? `dans ${name(ctx?.projects, c.projectId, 'name')}` : 'hors de tout projet'
        return `Ranger ${to} : ${titles.slice(0, 8).join(', ')}${titles.length > 8 ? ` et ${titles.length - 8} autres` : ''}`
      }
      case 'cancelLast': return 'Annuler la dernière action'
      case 'learn': return `Retenir : ${c.label}`
      case 'remember': return `Retenir : ${c.fact}`
      case 'batch': return summarize(c.commands, ctx)
      case 'focusProfile': return c.remove ? `Supprimer le profil de focus ${c.name}` : `Profil de focus : ${c.name}${c.minutes ? ` (${c.minutes} min)` : ''}`
      case 'focusStart': return `Focus${c.profile ? ` ${c.profile}` : ''}${c.minutes ? ` ${c.minutes} min` : ''}${c.taskId ? ` : ${name(ctx?.tasks, c.taskId, 'title')}` : c.title ? ` : ${c.title}` : ''}`
      case 'focusStop': return 'Arrêter le focus'
      case 'event': {
        // Journée entière : les dates seules (« 12/01 → 14/01 »), sans un « 00h00 » trompeur
        const day = (iso: string) => { const d = new Date(iso); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}` }
        if (c.allDay) return `Agenda : ${c.title} (${day(c.start)}${c.end && day(c.end) !== day(c.start) ? ` → ${day(c.end)}` : ''})`
        return `Agenda : ${c.title}${fmt(c.start)}`
      }
      case 'focusExtend': return `Prolonger le focus de ${c.minutes} min`
      case 'resolution': return `Suivi : ${c.name}`
      case 'noteEdit': {
        // V0.46 : ce qui change vraiment (lu dans Suivi avant d'accepter)
        const n = `« ${clip(name(ctx?.notes, c.noteId, 'title'))} »`
        const what = [c.title ? `renommée « ${c.title} »` : '', c.projectId ? `rangée dans ${name(ctx?.projects, c.projectId, 'name')}` : c.projectId === null ? 'sortie de son projet' : '', c.append ? 'complétée' : '', c.replace ? `« ${clip(c.replace.from)} » → « ${clip(c.replace.to)} »` : '', c.tags ? `mots-clés ${c.tags.join(', ') || 'retirés'}` : '', c.pinned === undefined ? '' : c.pinned ? 'épinglée' : 'plus épinglée'].filter(Boolean)
        return what.length ? `Note ${n} ${what.join(', ')}` : `Modifier la note ${n}`
      }
      case 'mergeNotes': return `Réunir ${c.noteIds.length ? `${c.noteIds.length} notes` : 'les notes'}${c.query ? ` sur « ${c.query} »` : ''}${c.title ? ` dans « ${c.title} »` : ''}`
      case 'projectEdit': {
        const d = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })
        const what = [c.name ? `renommé « ${c.name} »` : '', c.status ? { idea: 'en idée', active: 'actif', paused: 'en pause', done: 'terminé' }[c.status] : '', c.emoji ?? '', c.startDate ? `début le ${d(c.startDate)}` : c.startDate === null ? 'sans début' : '', c.endDate ? `fin le ${d(c.endDate)}` : c.endDate === null ? 'sans fin' : '', c.description ? 'description changée' : '', ...(c.stages ?? []).map((x) => `étape ${x.name}${x.remove ? ' retirée' : x.rename ? ` → ${x.rename}` : ''}${x.start ? ` (${d(x.start)}${x.end ? ` au ${d(x.end)}` : ''})` : ''}`)].filter(Boolean)
        return `${c.remove ? 'Supprimer' : 'Modifier'} le projet : ${name(ctx?.projects, c.projectId, 'name')}${!c.remove && what.length ? ` (${what.join(', ')})` : ''}`
      }
      case 'link': {
        // V0.57 : une ligne qui dit quoi et à quoi (« Lier » seul ne voulait rien dire)
        const label = (o: { type: string; id: string }) => o.type === 'task' ? `la tâche « ${clip(name(ctx?.tasks, o.id, 'title'))} »` : o.type === 'note' ? `la note « ${clip(name(ctx?.notes, o.id, 'title'))} »` : name(ctx?.projects, o.id, 'name')
        return c.b.type === 'project' ? `Ranger ${label(c.a)} dans ${label(c.b)}` : `Relier ${label(c.a)} à ${label(c.b)}`
      }
      case 'ask': return `Question : ${c.question}`
      case 'breakdown': return `Découper ${name(ctx?.tasks, c.taskId, 'title')} en ${c.steps.length} étapes`
      case 'depend': return `${name(ctx?.tasks, c.taskId, 'title')} ${c.remove ? 'n’attend plus' : 'attend'} ${name(ctx?.tasks, c.on, 'title')}`
      case 'eventEdit': return `Modifier l’événement : ${name(ctx?.events, c.eventId, 'title')}${c.start ? fmt(c.start) : ''}`
      case 'eventDelete': return `Retirer l’événement : ${name(ctx?.events, c.eventId, 'title')}`
      case 'programAdd': return `Programme du voyage : ${c.title}${fmt(c.start)}`
      case 'docEdit': return `Document « ${clip(name(ctx?.docs, c.docId, 'title'))} » : ${[c.title ? `renommé « ${c.title} »` : '', c.type ? docType(c.type).label.toLowerCase() : '', c.date ? `date du ${c.date.day.split('-').reverse().join('/')}` : '', c.amount ?? '', c.done ? 'traité' : c.done === false ? 'à traiter' : '', c.locked ? 'verrouillé' : c.locked === false ? 'déverrouillé' : ''].filter(Boolean).join(', ')}`
      case 'tripSync': return 'Mettre le Calendrier au niveau du carnet de voyage'
      case 'tripPlace': return c.back ? `Remettre dans le voyage : ${c.places.join(', ')}` : `Retirer du voyage, pour de bon : ${c.places.join(', ')}${c.date ? ` (le ${c.date.split('-').reverse().slice(0, 2).join('/')})` : ''}`
      case 'docDelete': return `Supprimer le document « ${clip(name(ctx?.docs, c.docId, 'title'))} »`
      case 'docDates': return `Proposer les dates de « ${clip(name(ctx?.docs, c.docId, 'title'))} »`
      case 'planDay': return `Organiser ${c.day === 'tomorrow' ? 'demain' : 'ma journée'}`
      case 'replan': return 'Replanifier ce qui chevauche'
      case 'noteSynth': return `${c.mode === 'plan' ? 'Plan d’action' : 'Résumé'} de la note ${name(ctx?.notes, c.noteId, 'title')}`
      case 'extractTasks': return `Tâches de la note ${name(ctx?.notes, c.noteId, 'title')}`
      case 'health': return 'Santé du jour'
      case 'placeHabit': return `Placer les séances de ${ctx?.resolutions.find((r) => r.id === c.resolutionId)?.name ?? 'ce suivi'}`
      case 'deepWork': return c.patch.on === false ? 'Couper le deep work' : `Deep work${c.patch.start ? ` ${c.patch.start}–${c.patch.end}` : ''}`
      case 'focusAllow': return c.forMin ? `Autoriser ${c.add.join(', ')} ${c.forMin} min` : `Apps autorisées : ${[...c.add.map((a) => `+${a}`), ...c.remove.map((a) => `−${a}`)].join(' ')}`
    }
  }).join(' + ')
}

export { AiError, aiTimeout, type AiEndpoint, type AiEngine } from './aiNet'
/** Fonction de l'app à l'origine de l'appel : le Worker tient un journal par fonction (Réglages › Jarvis). */
export type AiFeature = 'commande' | 'question' | 'briefing' | 'notes' | 'synthese' | 'coherence' | 'recherche-notes' | 'liens' | 'site' | 'taches-note' | 'banc' | 'liste' | 'reponse-mail' | 'veille' | 'mail-jarvis' | 'partage' | 'lieux' | 'titre-note' | 'doublons' | 'hygiene' | 'recap'
/** Ce que la boîte aux lettres doit savoir pour choisir le modèle : moteur réglé, poids de la demande, fonction. */
export const engineOf = (ep: AiEndpoint, tier: 'fast' | 'heavy' = 'fast', feature?: AiFeature) => ({ engine: ep.engine ?? 'auto', tier, ...(feature ? { feature } : {}) })
/**
 * Demande difficile → Sonnet 5.5 ; le reste → Haiku 5.5. Décidé sur l'iPhone, sans appel à l'IA.
 * V0.44 : Haiku plus souvent, pour réduire les coûts. Sonnet seulement pour ce qui demande vraiment de raisonner :
 * planifier ou replanifier, découper, scénarios « et si », synthèse et arbitrage, longue consigne (plus de 280 signes),
 * long contenu joint (itinéraire, PDF, plus de 3 000 signes) ou au moins 3 demandes enchaînées.
 * « range », « toutes les… », « cale », « semaine », « bilan », un e-mail court ou une capture restent à Haiku.
 */
export const HEAVY_WORDS = /\b(?:r[ée]organise|organise|planifie|replanifie|re-?planifie|d[ée]cale tout|time[- ]?block|d[ée]coupe|d[ée]compose|et si|what[- ]if|arbitre|priorise|synth[èe]se|contradictions?)\b/i
/** Nombre de demandes enchaînées dans une phrase (« ajoute…, puis reporte…, et note… »). */
export function multiCount(text: string): number {
  const t = text.toLowerCase()
  const verbs = "rappelle|ajoute|mets|met|note|cr[ée]e|coche|reporte|d[ée]cale|j'ai|il faut|pense|penser|appelle|ach[eè]te|prends|prendre|supprime|range"
  return 1 + (t.match(new RegExp(`(?:\\b(?:et|puis|ensuite|aussi)\\b|[.;,])\\s*(?:aussi\\s+)?(?:${verbs})`, 'g'))?.length ?? 0)
}
/**
 * V0.45 : un contenu joint (e-mail, note, lien, photo) reste à Haiku, même long : c'était 75 % de la facture
 * (« Tâches tirées d'une note », 85 % Sonnet). Seul un itinéraire, à poser jour par jour, va à Sonnet.
 * Une consigne tapée passe à Sonnet au-delà de 400 signes (avant : 280).
 */
export const HEAVY_TEXT = 400
export function tierOf(text: string, attached?: string): 'fast' | 'heavy' {
  if (attached && TRIP_LIKE.test(attached)) return 'heavy'
  if (!attached && newPlans(text)) return 'heavy'
  return text.length > HEAVY_TEXT || multiCount(text) >= 3 || HEAVY_WORDS.test(text) ? 'heavy' : 'fast'
}
/**
 * V0.91 : un changement de plans (« finalement on part à 9h, supprime la randonnée ») demande de distinguer ce qui part
 * de ce qui reste : Sonnet, d'emblée. Un ordre simple (« supprime le dentiste ») n'arrive pas ici.
 */
export const newPlans = (text: string): boolean => {
  const t = s0(text)
  return /\bchang\w* (?:les |nos |mes |de |le |notre )?(?:plans?|programme|planning)\b|\bcorrige\w* (?:le |mon |notre |l')?\s*(?:calendrier|agenda|programme)\b/.test(t)
    || (/\b(?:supprime|enleve|retire|annule|oublie|remplace)/.test(t) && /\b\d{1,2} ?h/.test(t) && !oneRequest(text))
}
/** Itinéraire ou programme : plusieurs étapes à poser dans l'agenda, Sonnet les suit mieux. */
const TRIP_LIKE = /\b(?:itin[ée]raire|programme du s[ée]jour|carnet de voyage|jour\s*\d+\s*:)/i
/** V0.44 : Haiku passe la main à Sonnet seulement s'il ne trouve rien ou s'il devine vraiment (avant : sous 0,75). */
export const ESCALATE_BELOW = 0.5

export async function askAi(ep: AiEndpoint, text: string, ctx: Ctx, now: Date = new Date(), fetchImpl: typeof fetch = fetch, attached?: string, forceTier?: 'fast' | 'heavy', feature?: AiFeature, everything = false, images?: AiImage[]): Promise<AiPlan> {
  const { messages, refs } = buildMessages(text, ctx, now, attached, everything, feature === 'partage')
  const tier = forceTier ?? tierOf(text, attached)
  const send = async (list: Array<{ role: string; content: string }>) => {
    return aiChat(ep, { messages: list, json: true, maxTokens: attached ? 4000 : 3000, ...(images?.length ? { images } : {}), ...engineOf(ep, tier, feature ?? (attached ? 'taches-note' : 'commande')) }, { fetchImpl })
  }
  // V0.56 : pour une demande de l'utilisateur, l'IA peut chercher dans l'app avant d'agir (pas pour un e-mail ou un partage reçu)
  let content: string
  let sawMail = false
  let known = ctx
  if (feature === undefined) {
    const { converse, LookSession, LOOK_RULES } = await import('./lookup')
    const session = new LookSession(refs, now)
    content = (await converse([{ ...messages[0], content: messages[0].content + LOOK_RULES }, ...messages.slice(1)], session, send)).content
    sawMail = session.sawMail
    known = await (await import('./more')).withFound(ctx, refs)
  } else content = await send(messages)
  const plan = sanitizePlan(parseAiReply(content, refs, now, known, `${text}\n${attached ?? ''}`), text, known)
  // V0.91 : le texte d'un e-mail vient d'un inconnu : ce qui en sort se valide toujours, même en mode autonome
  if (sawMail && plan.commands.length) { plan.ask = true; plan.confidence = Math.min(plan.confidence, ESCALATE_BELOW) }
  // Haiku hésite ou ne trouve rien → on redemande à Sonnet (le Worker reprend déjà les réponses illisibles)
  // (une simple réponse, ou une incohérence déjà relevée, n'a pas besoin d'un second avis payant)
  const settled = plan.warning || (plan.say && !plan.commands.length) || plan.advice
  // V0.45 : pas de second avis pour un contenu joint : « rien à faire » est une réponse normale pour un e-mail ou un lien,
  // et ce qui est incertain arrive de toute façon dans l'Inbox, à valider (c'était un appel Sonnet de plus à chaque fois)
  if (ep.engine !== 'sonnet' && tier === 'fast' && !forceTier && !settled && !attached && (!plan.commands.length || plan.confidence < ESCALATE_BELOW)) {
    return askAi(ep, text, ctx, now, fetchImpl, attached, 'heavy', feature, true, images)
  }
  return plan
}

const s0 = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
/** Consigne adressée à Jarvis, qui n'a rien à faire dans un titre de tâche. */
const ORDER_IN_TITLE = /\b(?:tu peux|peux-tu|pourrais-tu|supprime[- ](?:la|le)|pas necessaire|plus besoin|laisse tomber|jarvis)\b/

/**
 * Garde-fou : l'IA ne doit jamais transformer une consigne en tâche.
 * - une tâche dont le titre contient « tu peux supprimer », « pas nécessaire »… est écartée ;
 * - quand la phrase cite une tâche, une nouvelle tâche qui reprend les mots de la phrase est écartée.
 */
export function sanitizePlan(plan0: AiPlan, text: string, ctx: Ctx): AiPlan {
  // V0.47.2 : un fil continu créé avec une fréquence dite (« rappelle-moi tous les jours ») : la consigne prime sur les 7 jours par défaut
  const every = parseEvery(text).every
  const plan = every && plan0.commands.some((c) => c.kind === 'task' && c.thread && !c.nudgeEveryDays)
    ? { ...plan0, commands: plan0.commands.map((c) => (c.kind === 'task' && c.thread && !c.nudgeEveryDays ? { ...c, nudgeEveryDays: daysOf(every) } : c)) }
    : plan0
  const cited = (ctx.focus ?? []).some((f) => (f.type === 'task' || f.type === 'note') && !(f as { auto?: boolean }).auto)
  const words = new Set(s0(text).split(/[^a-z0-9]+/).filter((w) => w.length >= 4))
  const echo = (title: string) => {
    const tw = s0(title).split(/[^a-z0-9]+/).filter((w) => w.length >= 4)
    return tw.length > 0 && tw.filter((w) => words.has(w)).length / tw.length >= 0.6
  }
  const kept = plan.commands.filter((c) => c.kind !== 'task' || !(ORDER_IN_TITLE.test(s0(c.title)) || (cited && echo(c.title))))
  const alt = plan.alt ? sanitizePlan(plan.alt, text, ctx) : undefined
  const withAlt = alt?.commands.length ? { alt } : { alt: undefined }
  if (kept.length === plan.commands.length) return { ...plan, ...withAlt }
  // La première lecture est vidée par le garde-fou : la seconde, si elle tient, devient la proposition
  if (!kept.length && alt?.commands.length) return { ...alt, confidence: Math.min(alt.confidence, 0.6) }
  return { ...plan, ...withAlt, commands: kept, dropped: plan.dropped + plan.commands.length - kept.length, confidence: Math.min(plan.confidence, kept.length ? 0.6 : 0), summary: summarize(kept, ctx), lines: kept.map((c) => summarize([c], ctx)) }
}

/** Transcrit un mémo vocal (Whisper, français). */
export async function transcribeAudio(ep: AiEndpoint, blob: Blob, fetchImpl: typeof fetch = fetch): Promise<string> {
  const { text } = await aiUpload<{ text?: string }>(ep, '/ai/transcribe', blob, blob.type || 'audio/mp4', { fetchImpl })
  return (text ?? '').trim()
}

/** V0.29 : fiche d'un élément de liste (lien, photo, document, note vocale) tirée de son contenu, en un appel Haiku. */
export interface ItemCard { title?: string; kind?: ListItemKind; summary?: string; details?: string; info: ListItemInfo }
export async function describeForList(ep: AiEndpoint, content: string, listName: string, fetchImpl: typeof fetch = fetch): Promise<ItemCard> {
  const messages = [
    { role: 'system', content: `Tu ranges un élément dans la liste « ${listName} » de l'utilisateur. D'après son contenu, réponds en JSON seul : {"title": ${KEYWORDS} (« Livre coloriage nature », « Lampe lecture pliable ») ; un livre, un film ou une musique garde son titre exact, "kind": un de ${LIST_ITEM_KINDS.filter((k) => k !== 'item').join(', ')}, "summary": 1 à 3 phrases en français qui disent ce que c'est et pourquoi c'est intéressant, "address", "hours", "price", "author", "when", "where" (seulement s'ils sont dans le contenu ; pour un produit, "where" = la marque ou la boutique où l'acheter), "details": tout ce qui servira plus tard, en lignes « - » (ce qu'on y trouve, conseils, noms, prix ; plusieurs produits ou idées : une ligne chacun, « - nom, prix, où le trouver »), si le contenu en dit plus que le résumé}. N'invente rien : laisse vide ce que tu ne sais pas.` },
    { role: 'user', content: content.slice(0, 12000) },
  ]
  const out = await aiChat(ep, { messages, json: true, maxTokens: 1200, ...engineOf(ep, 'fast', 'liste') }, { fetchImpl })
  let o: Record<string, unknown> = {}
  try { o = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)) as Record<string, unknown> } catch { return { info: {} } }
  const s = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined)
  const info: ListItemInfo = {}
  for (const k of ['address', 'hours', 'price', 'author', 'when', 'where'] as const) { const v = s(o[k], 160); if (v) info[k] = v }
  const kind = LIST_ITEM_KINDS.find((k) => k === o.kind)
  return { ...(s(o.title, 80) ? { title: s(o.title, 80) } : {}), ...(kind ? { kind } : {}), ...(s(o.summary, 600) ? { summary: s(o.summary, 600) } : {}), ...(s(o.details, 4000) ? { details: s(o.details, 4000) } : {}), info }
}

/** V0.26 : capture d'écran ou photo jointe dans la discussion → texte retranscrit (dates, heures, lieux, références). */
export async function readImage(ep: AiEndpoint, blob: Blob, fetchImpl: typeof fetch = fetch): Promise<string> {
  const { text } = await aiUpload<{ text?: string }>(ep, '/ai/read-image', blob, blob.type || 'image/jpeg', { fetchImpl, timeout: 45000 })
  return (text ?? '').trim()
}

/** Une phrase qui enchaîne plusieurs demandes : on la confie à l'IA en priorité. */
export function looksMulti(text: string): boolean {
  const t = text.toLowerCase()
  const verbs = "rappelle|ajoute|mets|met|note|cr[ée]e|coche|reporte|d[ée]cale|j'ai|il faut|pense|penser|appelle|ach[eè]te|prends|prendre"
  return new RegExp(`(?:\\b(?:et|puis|ensuite|aussi)\\b|[.;])\\s*(?:aussi\\s+)?(?:${verbs})`).test(t)
}

/** Prix Claude en dollars par million de jetons (entrée, sortie, lecture du cache), V0.23. */
const PRICES: Record<string, [number, number, number]> = { 'claude-sonnet-5-5': [2, 10, 0.1], 'claude-haiku-5-5': [0.1, 0.5, 0.01] }
/** Coût estimé de Claude, d'après les jetons comptés par la boîte aux lettres. */
export function claudeCost(days: AiUsageDay[], since?: string): number {
  let usd = 0
  for (const d of days) {
    if (since && d.day < since) continue
    const m = d.kind.match(/^(in|out|cache):(.+)$/)
    const p = m && PRICES[m[2]]
    if (!m || !p) continue
    usd += (d.n / 1e6) * (m[1] === 'in' ? p[0] : m[1] === 'out' ? p[1] : p[2])
  }
  // Recherche web de Claude : 10 $ les 1 000 recherches
  for (const d of days) if (d.kind === 'web_search' && (!since || d.day >= since)) usd += d.n * 0.01
  return usd
}

/** État côté serveur : clé Groq présente ? combien d'appels aujourd'hui ? */
export interface AiUsageDay { day: string; kind: string; n: number }
/** Journal du Worker (V0.23), par fonction et par modèle, sur 30 jours. */
export interface AiCallStat { feature: string; model: string; n: number; tin: number; tout: number; tcache: number; ms: number; esc: number; err: number; searches: number }
/** Coût d'une ligne du journal, en dollars. */
export function statCost(c: AiCallStat): number {
  const p = PRICES[c.model]
  return p ? (c.tin * p[0] + c.tout * p[1] + c.tcache * p[2]) / 1e6 + c.searches * 0.01 : 0
}

/** V0.36 : dépense Claude du mois en cours (dollars) et plafond du Worker. */
export interface AiMonth { usd: number; cap: number }

export async function aiStatus(ep: AiEndpoint, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; message: string; today?: Record<string, number>; days?: AiUsageDay[]; claude?: boolean; groq?: boolean; calls?: AiCallStat[]; month?: AiMonth }> {
  try {
    const res = await fetchImpl(`${ep.url}/ai/status`, { cache: 'no-store', headers: { Authorization: `Bearer ${ep.token}` } })
    if (res.status === 503) return { ok: false, message: 'Clé Claude absente du Worker (secret ANTHROPIC_KEY, voir le guide)' }
    if (res.status === 401) return { ok: false, message: 'Clé de la boîte aux lettres refusée' }
    if (res.status === 404) return { ok: false, message: 'Worker trop ancien : redéploie la boîte aux lettres' }
    if (!res.ok) return { ok: false, message: `Erreur ${res.status}` }
    const j = (await res.json()) as { today?: Record<string, number>; days?: AiUsageDay[]; claude?: boolean; groq?: boolean; calls?: AiCallStat[]; month?: AiMonth }
    const dict = j.groq === false ? ' · dictée des mémos absente (secret GROQ_KEY)' : ''
    return { ok: true, message: `IA prête (Claude Haiku 5.5 et Sonnet 5.5)${dict}`, today: j.today ?? {}, days: j.days ?? [], claude: Boolean(j.claude), groq: j.groq !== false, calls: j.calls ?? [], ...(j.month ? { month: j.month } : {}) }
  } catch { return { ok: false, message: 'Boîte aux lettres injoignable' } }
}
