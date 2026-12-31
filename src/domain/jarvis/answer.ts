/**
 * Jarvis répond (V0.6) : aux questions, pas seulement aux commandes.
 *
 * 1. Questions courantes, sans réseau : « j'ai quoi demain ? », « qu'est-ce qui est en retard ? »,
 *    « plan de ma journée », « trouve-moi 1 h demain pour le dossier », « où j'en suis au sport ? »,
 *    « où en est le projet roadtrip ? », « qu'est-ce que j'ai sur le Pérou ? », « bilan de la semaine ».
 * 2. Le reste part à l'IA, avec le contexte choisi par le réseau pondéré (les objets les plus liés à la
 *    question : tâches, suivis, projets et, si tu l'as permis, extraits de notes). L'IA répond en texte,
 *    cite les objets et peut proposer des actions : elles ne s'appliquent que si tu touches « Appliquer ».
 */
import { addDays, differenceInCalendarDays, endOfDay, format, isSameDay, startOfDay, startOfWeek } from 'date-fns'
import { fr } from 'date-fns/locale'
import type { Task } from '../../db/types'
import { currentDb, createTask, updateProject, updateTask } from '../actions'
import { entriesHere } from '../entries'
import { planOpts } from './deepwork'
import { UndoLog } from '../actions/undo'
import { agendaOfDay, focusOfDay, radar } from '../rules/dashboard'
import { threadDays, threadGauges } from '../rules/matrix'
import { agendaEvents } from '../calendar'
import { aiBlocked, eventsForAi } from '../docLock'
import { findSlot, planDay, weekReview, type DayPlan } from '../rules/plan'
import { computeStreak, describeStreak } from '../rules/streak'
import { bestDays, goalProgress } from '../rules/goals'
import { keyOf, neighbors, retrieve, TYPE_LABEL, type GraphNode, type NodeType } from '../rules/graph'
import { loadGraph } from '../network'
import { findDate, LATE_NIGHT_HOUR } from './dates'
import { bestMatch, findResolution, stripWake, type Command, type Ctx } from './parse'
import { MORE_ACTIONS } from './moreActions'
import { withFound } from './more'
import { plainRefs } from './proposal'
import { buildContext, localIso, summarize, toCommand, engineOf, ATTACHED_MAX, HEAVY_WORDS, type AiEndpoint } from './ai'
import { gatherContext } from './context'
import { getJournal, type JournalEntry } from './journal'
import { findLink, pageAsContent, readLink } from './link'
import { coversQuestion, unexplained } from './gate'
import { converse, LOOK_RULES, LookSession, passageLine, type ChatMessage } from './lookup'
import { aiChat, AiError, partialAnswer } from './aiNet'
import { aiEndpoint, bumpAiCount, buildCtx, executePlan, noteAiError, type JarvisResult, journaled, validated } from './run'
import { airList, normalizePhrase, stripAccents, tokenize } from '../../lib/text'
import { describeSituation, situationOf } from '../situation'
import { getDrafts } from '../calendar'
import { asksAdvice, refinesAdvice } from './adviceAsk'
import type { Advice } from './advice'

export interface AnswerItem { type: NodeType; id: string; label: string; detail?: string; /** V0.72 : la page d'un document d'où vient la réponse. */ doc?: { id: string; page?: number } }
export interface AnswerAction { label: string; run: () => Promise<JarvisResult> }
export interface Answer {
  text: string
  /** V0.25 : incohérence relevée (affichée en évidence). */
  warning?: string
  items: AnswerItem[]
  actions: AnswerAction[]
  ai?: boolean
  intent: Intent['kind'] | 'ai' | 'none'
  /** V0.75 : l'IA a été appelée et n'a pas répondu : pourquoi. */
  failed?: string
  /** V1.02 : un conseil, étape par étape ; `text` n'en est que l'introduction. */
  advice?: Advice
  /** V1.02 : le conseil complet en texte (historique, Siri, tour suivant). */
  reply?: string
}

export type Intent =
  | { kind: 'agenda'; day: Date }
  | { kind: 'week' }
  | { kind: 'late' }
  | { kind: 'plan'; day: Date }
  | { kind: 'slot'; minutes: number; day?: Date; title?: string }
  | { kind: 'review' }
  | { kind: 'resolution'; q: string }
  | { kind: 'project'; q: string }
  | { kind: 'about'; q: string }
  | { kind: 'count' }
  | { kind: 'focus' }

const s = (t: string) => stripAccents(t.toLowerCase()).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()

/** Une question (ou une demande de réponse), pas une commande. */
export function isQuestion(text: string): boolean {
  const t = s(stripWake(text))
  if (!t) return false
  // V1.02 : stripWake retire la ponctuation finale : le « ? » se cherche dans la phrase d'origine, sinon une vraie question
  // partait comme un ordre. « Tu peux ranger mes notes ? » reste une demande d'agir, polie.
  if (/\?[\s"»)]*$/.test(text) && !/^(?:tu (?:peux|pourrais|veux bien)|(?:peux|pourrais)[- ]tu)\b/.test(s(text).replace(/^(?:ok |hey |dis )?jarvis\b[\s,:!.-]*/, ''))) return true
  // V0.56 : dictées sans « ? » : « où on dort à Vanha Porvoo », « tu as bien pris en compte la v12 », « on part à quelle heure »
  if (/^(?:où|ou est|ou on)(?=\s)/i.test(stripWake(text).trim()) || /^(?:c'est quoi|tu as|t'as|as[- ]tu|a quelle heure|il y a quoi|y a[- ]t[- ]il|on \w+ (?:quand|ou|quoi|comment|a quelle heure))\b/.test(t)) return true
  return /^(qu'?est[- ]ce|qu'est ce|quoi|quel(le)?s?|quand|combien|comment|pourquoi|ou en|ou j'en|est[- ]ce que|qui|dis[- ]moi|montre[- ]moi|resume|explique|lis|relis|que dit|qu'y a|aide[- ]moi|j'ai quoi|qu'ai[- ]je|que dois[- ]je|que faire|par quoi|trouve[- ]moi|plan (du|de la|de ma)|planifie|organise (ma|mon)|bilan|revue|tout sur|liens? (de|avec|entre))\b/.test(t)
    || /\b(j'ai quoi|au programme|en retard|on en est|j'en suis)\b/.test(t)
}

function dayIn(t: string, now: Date): Date | undefined {
  if (/\baujourd'?hui|ce matin|cet apres[- ]midi|ce soir\b/.test(t)) return now
  const f = findDate(t, now)
  return f ? f.date : undefined
}

/** Reconnaît les questions courantes (texte sans accents). */
export function detectIntent(raw: string, now: Date = new Date()): Intent | null {
  const t = s(stripWake(raw)).replace(/[?!.]+$/, '').trim()
  // « trouve-moi 1h demain pour X », « 1h30 », « une heure », « un créneau de 30 min »
  const slotM = t.match(/^(?:trouve[- ]moi|cherche[- ]moi|il me faut|j'ai besoin d'?|bloque[- ]moi)\s*(?:un creneau|une plage)?\s*(?:d[e']\s*)?(?:(\d+)\s*h(?:eures?)?\s*(\d{1,2})?|(\d+)\s*min(?:utes?)?|(une?|deux|trois) heures?|(une demi[- ]heure))?(?=\s|$)(.*)$/)
  if (slotM && (slotM[1] || slotM[3] || slotM[4] || slotM[5] || /creneau|plage/.test(t))) {
    const words: Record<string, number> = { un: 1, une: 1, deux: 2, trois: 3 }
    const minutes = slotM[1] ? +slotM[1] * 60 + (slotM[2] ? +slotM[2] : 0) : slotM[3] ? +slotM[3] : slotM[4] ? words[slotM[4]] * 60 : slotM[5] ? 30 : 60
    let rest = slotM[6].trim()
    const forM = rest.match(/\b(?:pour|afin de)\s+(.+)$/)
    if (forM) rest = rest.slice(0, forM.index).trim()
    const orig = stripWake(raw).match(/\b(?:pour|afin de)\s+(.+?)[\s?!.]*$/i)
    const day = rest ? dayIn(rest, now) : undefined
    return { kind: 'slot', minutes: Math.min(480, Math.max(15, minutes)), day, title: forM ? (orig ? orig[1] : forM[1]).trim() : undefined }
  }
  if (/\b(plan|planifie|planning|organise|programme)\b.*\b(journee|demain|aujourd'?hui|matinee|apres[- ]midi)\b|^(fais|propose)[- ]moi un plan\b|^plan du jour$/.test(t)) {
    return { kind: 'plan', day: dayIn(t, now) ?? now }
  }
  if (/\b(bilan|revue|recap|resume)\b.*\bsemaine\b|^(bilan|revue)( hebdo)?$/.test(t)) return { kind: 'review' }
  if (/\b(en retard|j'ai oublie|qui traine|qui derape|a la derive|depasse)\b/.test(t)) return { kind: 'late' }
  if (/\b(par quoi (je )?commence|que (dois[- ]je|faire)|quoi faire|qu'est[- ]ce que je (dois|fais)|le plus important|priorite)\b/.test(t)) return { kind: 'focus' }
  if (/\bcombien de taches\b|\bcombien (j'ai|il me reste)\b.*\btaches?\b/.test(t)) return { kind: 'count' }
  if (/\b(cette semaine|la semaine (prochaine)?)\b/.test(t) && /\b(quoi|programme|agenda|prevu|j'ai|qu'ai)\b/.test(t)) return { kind: 'week' }
  if (!/\b(sur|a propos)\b/.test(t) && /\b(j'ai quoi|qu'est[- ]ce que j'ai|qu'ai[- ]je|au programme|mon (agenda|programme|planning)|c'est quoi (mon|ma)|ma journee|prevu)\b/.test(t)) {
    return { kind: 'agenda', day: dayIn(t, now) ?? now }
  }
  let m = t.match(/\b(?:ou en est|ou en sont|avancement d[ue]|etat d[ue]|point sur)\s+(?:le |la |l'|les |mon |ma |mes )?projets?\s+(.+)$/)
  if (m) return { kind: 'project', q: m[1] }
  m = t.match(/\b(?:ou j'en suis|on en est ou|ou en suis[- ]je|combien|ma serie|mes series|mon suivi)\b(?:\s+(?:avec|au|a la|en|de|du|pour|sur|dans))?\s*(?:le |la |l'|les |mon |ma |mes )?(.*)$/)
  if (m && m[1]) return { kind: 'resolution', q: m[1] }
  m = t.match(/\b(?:ou en est|ou en sont)\s+(?:le |la |l'|les |mon |ma |mes )?(.+)$/)
  if (m) return { kind: 'project', q: m[1] }
  m = t.match(/\b(?:qu'est[- ]ce que j'ai sur|qu'ai[- ]je sur|tout sur|liens? (?:de|avec)|qu'est[- ]ce qui (?:est )?(?:lie|touche|concerne)|ce qui (?:est lie|concerne)|retrouve[- ]moi|cherche)\s+(?:a |au |aux |le |la |l'|les |mon |ma |mes )?(.+)$/)
  if (m) return { kind: 'about', q: m[1] }
  return null
}

// ───────────────────────── Données ─────────────────────────

async function load() {
  const db = currentDb()
  const [tasks, projects, resolutions, entries, sessions, notes, lists] = await Promise.all([
    db.tasks.filter((t) => !t.deletedAt).toArray(), db.projects.filter((p) => !p.deletedAt).toArray(),
    db.resolutions.filter((r) => !r.deletedAt).toArray(), entriesHere(), db.threadSessions.toArray(),
    db.notes.filter((n) => !n.deletedAt).toArray(), db.lists.filter((l) => !l.deletedAt).toArray(),
  ])
  // V0.51 : le programme du voyage compte dans l'agenda et les créneaux libres
  const events = await agendaEvents()
  return { tasks, projects, resolutions, entries, sessions, notes, events, lists }
}

const hm = (d: Date) => format(d, "H'h'mm").replace(/h00$/, 'h')
const dayName = (d: Date, now: Date) => {
  const diff = differenceInCalendarDays(d, now)
  const late = now.getHours() < LATE_NIGHT_HOUR
  if (diff === 0) return late ? 'aujourd’hui (la journée qui commence)' : 'aujourd’hui'
  if (diff === 1) return 'demain'
  if (diff === -1) return 'hier'
  return format(d, 'EEEE d MMMM', { locale: fr })
}
const taskItem = (t: Task, detail?: string): AnswerItem => ({ type: 'task', id: t.id, label: t.title, detail })
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`

/** Applique un plan : chaque tâche prend l'heure de son bloc (les rappels suivent). Un seul Annuler. */
export async function applyDayPlan(plan: Pick<DayPlan, 'blocks'>): Promise<JarvisResult> {
  const db = currentDb()
  const log = new UndoLog()
  for (const b of plan.blocks) {
    await log.track(db.tasks, b.taskId)
    // V0.21+ : calée = heure choisie et durée, pour l'agenda et le Calendrier
    await updateTask(b.taskId, { dueAt: b.start.toISOString(), timed: true, durationMin: b.minutes })
  }
  return { ok: true, message: `Plan appliqué : ${plural(plan.blocks.length, 'bloc')} dans ta journée, les rappels suivent`, undo: () => log.undo() }
}

function planText(plan: DayPlan, now: Date): string {
  if (!plan.blocks.length) return plan.freeMinutes < 30 ? `Ta journée ${dayName(plan.day, now)} est déjà pleine : rien à caser de plus.` : `Rien de pressant à placer ${dayName(plan.day, now)}. Profite du temps libre ou avance un fil.`
  const lines = plan.blocks.map((b) => `• ${hm(b.start)}–${hm(b.end)} ${b.title} (${b.why})`)
  const left = plan.left.length ? `\nPas de place pour : ${plan.left.slice(0, 3).map((l) => l.title).join(', ')}${plan.left.length > 3 ? '…' : ''}.` : ''
  return `Je te propose pour ${dayName(plan.day, now)} :\n${lines.join('\n')}${left}`
}

/** Réponse locale (hors ligne), ou null si la question n'est pas reconnue. */
export async function answerLocally(text: string, now: Date = new Date()): Promise<Answer | null> {
  // Voyage (« où on dort jeudi ? ») et focus (« combien de focus cette semaine ? ») d'abord : ils lisent le carnet et les séances
  const { answerTrip, answerFocus } = await import('./tripAnswer')
  const special = (await answerTrip(text, now)) ?? (await answerFocus(text, now))
  if (special) return special
  // V0.49–V0.50 : créneaux à proposer, passé, journal de vie, où va mon temps
  const { answerMore } = await import('./answerMore')
  const more = await answerMore(text, now)
  if (more) return more
  const intent = detectIntent(text, now)
  if (!intent) return null
  const d = await load()
  const open = d.tasks.filter((t) => t.status === 'active')
  switch (intent.kind) {
    case 'agenda': {
      const day = intent.day
      const ref = isSameDay(day, now) ? now : startOfDay(day)
      const a = agendaOfDay(d.tasks, ref, { events: d.events })
      const allDay = open.filter((t) => t.dueAt && isSameDay(new Date(t.dueAt), day) && !a.items.some((i) => i.id === t.id))
      const items = [...a.items.filter((i) => i.kind !== 'event').map((i) => taskItem(d.tasks.find((t) => t.id === i.id)!, i.kind === 'deadline' ? `limite ${hm(i.end)}` : hm(i.start))), ...allDay.map((t) => taskItem(t, 'dans la journée'))]
      const evs = a.items.filter((i) => i.kind === 'event')
      const evText = evs.length || a.allDay.length ? `\nAgenda : ${[...a.allDay.map((e) => `${e.title} (journée)`), ...evs.map((e) => `${hm(e.start)}–${hm(e.end)} ${e.title}${e.where ? ` (${e.where})` : ''}`)].join(' ; ')}.` : ''
      const free = a.free.reduce((x, f) => x + f.minutes, 0)
      const fixed = a.items.filter((i) => i.kind !== 'event').length
      const text = (items.length
        ? `${dayName(day, now)[0].toUpperCase()}${dayName(day, now).slice(1)} : ${plural(items.length, 'chose')} de prévue${items.length > 1 ? 's' : ''}${fixed ? `, dont ${fixed} à heure fixe` : ''}. ${free >= 60 ? `Il te reste environ ${Math.round(free / 60)} h de libre entre 8 h et 20 h.` : 'Peu de temps libre.'}`
        : `Rien de prévu ${dayName(day, now)}. ${free >= 60 ? `${Math.round(free / 60)} h de libre.` : ''}`) + evText
      const plan = planDay(d.tasks, now, await planOpts(d.events, day))
      const proposal = plan.blocks.length ? `\n\n${planText(plan, now)}` : ''
      return { intent: 'agenda', text: text + proposal, items, actions: plan.blocks.length ? [{ label: 'Appliquer ce plan', run: async () => applyDayPlan(plan) }] : [] }
    }
    case 'week': {
      const from = startOfDay(now)
      const to = endOfDay(addDays(startOfWeek(now, { weekStartsOn: 1 }), 6))
      const list = open.filter((t) => { const x = t.hardDeadline ?? t.dueAt; return x && new Date(x) >= from && new Date(x) <= to }).sort((a, b) => (a.hardDeadline ?? a.dueAt!).localeCompare(b.hardDeadline ?? b.dueAt!))
      return { intent: 'week', text: list.length ? `D’ici dimanche : ${plural(list.length, 'chose')} de datée${list.length > 1 ? 's' : ''}.` : 'Rien de daté d’ici dimanche.', items: list.slice(0, 12).map((t) => taskItem(t, format(new Date(t.hardDeadline ?? t.dueAt!), t.hardDeadline ? "'avant' EEEE HH:mm" : 'EEEE HH:mm', { locale: fr }))), actions: [] }
    }
    case 'late': {
      const late = open.filter((t) => (t.hardDeadline && new Date(t.hardDeadline) < now) || (t.dueAt && new Date(t.dueAt) < startOfDay(now)) || t.snoozeCount >= 5)
        .sort((a, b) => b.importance - a.importance || (a.dueAt ?? '').localeCompare(b.dueAt ?? ''))
      const drift = d.tasks.filter((t) => t.status === 'drift')
      const r = radar({ tasks: d.tasks, projects: d.projects, resolutions: d.resolutions, entries: d.entries, sessions: d.sessions, now })
      // Un fil en attente est en retard, lui aussi
      const fils = threadGauges(d.tasks, now).filter((g) => g.late)
      const text = late.length || drift.length || fils.length
        ? `${late.length ? `${plural(late.length, 'tâche')} en retard ou qui glisse${late.length > 1 ? 'nt' : ''}` : 'Pas de retard'}${fils.length ? `, ${plural(fils.length, 'fil')} en retard` : ''}${drift.length ? `, ${drift.length} à la dérive` : ''}.${r[0] ? ` Le plus sensible : ${r[0].label} (${r[0].detail}).` : ''}`
        : 'Rien en retard. Bien joué.'
      const ids = late.map((t) => t.id)
      return {
        intent: 'late', text, items: [...late, ...fils.map((g) => g.task), ...drift].slice(0, 10).map((t) => taskItem(t, t.kind === 'thread' ? `${threadDays(t, now)} j sans séance` : t.status === 'drift' ? 'à la dérive' : t.snoozeCount >= 5 ? `reportée ${t.snoozeCount} fois` : 'en retard')),
        actions: ids.length ? [{ label: `Tout reporter à demain (${ids.length})`, run: async () => { const { snoozeMany } = await import('../actions'); const x = await snoozeMany(ids, 'tomorrow'); return { ok: true, message: `${plural(x.count, 'tâche')} reportée${x.count > 1 ? 's' : ''} à demain`, undo: x.undo } } }] : [],
      }
    }
    case 'focus': {
      const f = focusOfDay(d.tasks, now)
      const plan = planDay(d.tasks, now, await planOpts(d.events))
      return {
        intent: 'focus',
        text: f.length ? `Commence par « ${f[0].title} ».${f.length > 1 ? ` Ensuite : ${f.slice(1).map((t) => t.title).join(', ')}.` : ''}` : 'Rien d’urgent : avance un fil continu ou prends de l’avance sur la semaine.',
        items: f.map((t) => taskItem(t)), actions: plan.blocks.length ? [{ label: 'Caler ça dans ma journée', run: () => applyDayPlan(plan) }] : [],
      }
    }
    case 'plan': {
      const plan = planDay(d.tasks, now, await planOpts(d.events, intent.day))
      return { intent: 'plan', text: planText(plan, now), items: plan.blocks.map((b) => taskItem(d.tasks.find((t) => t.id === b.taskId)!, `${hm(b.start)}–${hm(b.end)}`)), actions: plan.blocks.length ? [{ label: 'Appliquer ce plan', run: () => applyDayPlan(plan) }] : [] }
    }
    case 'slot': {
      const slot = findSlot(d.tasks, now, intent.minutes, intent.day, { events: d.events })
      const dur = intent.minutes >= 60 ? `${+(intent.minutes / 60).toFixed(1)} h`.replace('.', ',') : `${intent.minutes} min`
      if (!slot) return { intent: 'slot', text: `Pas de créneau de ${dur} libre entre 8 h et 20 h dans les 7 prochains jours.`, items: [], actions: [] }
      const title = intent.title ? intent.title[0].toUpperCase() + intent.title.slice(1) : undefined
      const existing = title ? bestMatch(title, d.tasks.filter((t) => t.status === 'active'), (t) => [t.title], 0.6) : undefined
      const label = `${dayName(slot.start, now)} ${hm(slot.start)}–${hm(slot.end)}`
      return {
        intent: 'slot', text: `Libre ${label} (${dur}).${existing ? ` Je peux y caler « ${existing.title} ».` : ''}`, items: existing ? [taskItem(existing)] : [],
        actions: [{
          label: existing ? `Caler « ${existing.title} »` : title ? `Bloquer pour « ${title} »` : 'Bloquer ce créneau',
          run: async () => {
            if (existing) { const u = await updateTask(existing.id, { dueAt: slot.start.toISOString() }); return { ok: true, message: `${existing.title} · ${label}`, undo: u, screen: { kind: 'task', id: existing.id } } }
            const log = new UndoLog()
            const id = await createTask({ title: title ?? `Créneau réservé (${dur})`, dueAt: slot.start.toISOString(), tags: [`${intent.minutes}min`] }, log)
            return { ok: true, message: `Bloqué ${label} : ${title ?? 'créneau réservé'}`, undo: () => log.undo(), screen: { kind: 'task', id } }
          },
        }],
      }
    }
    case 'review': {
      const w = weekReview(d, now)
      return { intent: 'review', text: `Ta semaine : ${w.headline}${w.next.length ? ` À venir : ${w.next.slice(0, 2).map((t) => t.title).join(', ')}.` : ''}`, items: [...w.slipped.slice(0, 4).map((t) => taskItem(t, 'glisse')), ...w.next.slice(0, 4).map((t) => taskItem(t, 'à venir'))], actions: [] }
    }
    case 'count': {
      const today = open.filter((t) => t.dueAt && new Date(t.dueAt) <= endOfDay(now)).length
      const threads = open.filter((t) => t.kind === 'thread').length
      return { intent: 'count', text: `${plural(open.length, 'tâche')} en cours, dont ${today} pour aujourd’hui et ${plural(threads, 'fil continu', 'fils continus')}. ${d.tasks.filter((t) => t.status === 'drift').length} à la dérive.`, items: [], actions: [] }
    }
    case 'resolution': {
      const ctx = { lists: [], listItems: [], projects: [], tasks: [], resolutions: d.resolutions.map((r) => ({ id: r.id, name: r.name, slug: r.slug, description: r.description, autoTrack: r.autoTrack })) }
      const r = findResolution(intent.q, ctx) ?? bestMatch(intent.q, d.resolutions, (x) => [x.name], 0.4)
      if (!r) return null
      const res = d.resolutions.find((x) => x.id === r.id)!
      const es = d.entries.filter((e) => e.resolutionId === r.id)
      const sum = (from: Date) => es.filter((e) => new Date(e.at) >= from).reduce((a, e) => a + e.delta, 0)
      const week = sum(startOfWeek(now, { weekStartsOn: 1 }))
      const month = sum(new Date(now.getFullYear(), now.getMonth(), 1))
      const year = sum(new Date(now.getFullYear(), 0, 1))
      const st = res.streak ? computeStreak(es, res.streak, now) : undefined
      const last = es.filter((e) => e.delta > 0).sort((a, b) => b.at.localeCompare(a.at))[0]
      const streakTxt = st ? ` Série : ${st.current} (record ${st.best}, objectif ${describeStreak(res.streak!)})${st.doneThisPeriod ? ', déjà validée pour cette période' : st.dueBy ? `, à tenir avant ${format(st.dueBy, 'EEEE', { locale: fr })}` : ''}.` : ''
      const goalTxt = res.goal ? ` Objectif : ${goalProgress(es, res.goal, now).label}.` : ''
      const days = bestDays(es, now)
      return { intent: 'resolution', text: `${res.name} : ${week} cette semaine, ${month} ce mois-ci, ${year} cette année.${last ? ` Dernière fois : ${format(new Date(last.at), 'EEEE d MMMM', { locale: fr })}${last.comment ? ` (${last.comment})` : ''}.` : ''}${streakTxt}${goalTxt}${days ? ` ${days}` : ''}`, items: [{ type: 'resolution', id: res.id, label: res.name }], actions: [] }
    }
    case 'project': {
      const p = bestMatch(intent.q, d.projects, (x) => [x.name], 0.4)
      if (!p) return intent.q ? answerAbout(intent.q, now) : null
      // V0.33 : situation suivie : avancement, retard, suite (tâches et événements), attente, documents
      const drafts = await getDrafts()
      // V0.34 : les listes du projet aussi (recommandations, bagages…), lues seulement ici
      const projectLists = d.lists.filter((l) => l.projectId === p.id)
      const listItems = projectLists.length ? await currentDb().listItems.where('listId').anyOf(projectLists.map((l) => l.id)).toArray() : []
      const sit = situationOf(p, { tasks: d.tasks, notes: d.notes, events: [...d.events, ...drafts.filter((x) => x.status !== 'remove')], lists: projectLists, listItems }, now)
      const taskOf = (id: string) => d.tasks.find((t) => t.id === id)
      const nextItems = sit.next.flatMap((x) => (x.kind === 'task' && taskOf(x.id) ? [taskItem(taskOf(x.id)!, x.at ? format(new Date(x.at), 'EEE d MMM', { locale: fr }) : undefined)] : []))
      return {
        intent: 'project',
        text: describeSituation(p, sit, now),
        ...(sit.alerts.length ? { warning: sit.alerts.join(' · ') } : {}),
        items: [{ type: 'project' as const, id: p.id, label: p.name }, ...sit.late.slice(0, 3).map((t) => taskItem(t, 'en retard')), ...nextItems, ...sit.rest.slice(0, 3).map((t) => taskItem(t, 'à faire')), ...sit.waiting.slice(0, 2).map((t) => taskItem(t, 'en attente')), ...sit.lists.slice(0, 2).map((l) => ({ type: 'list' as const, id: l.id, label: l.name, detail: `${l.total} élément${l.total > 1 ? 's' : ''}` }))].slice(0, 9),
        // V0.34.1 : la date de fin est dépassée par les rendez-vous qui suivent : la repousser en un geste
        actions: sit.suggestEnd ? [{
          label: `Repousser la fin au ${format(new Date(sit.suggestEnd), 'd MMM', { locale: fr })}`,
          run: async () => {
            const before = p.targetDate
            const end = new Date(sit.suggestEnd!); end.setHours(0, 0, 0, 0)
            await updateProject(p.id, { targetDate: end.toISOString() })
            return { ok: true, message: `${p.name} : fin le ${format(end, 'EEEE d MMMM', { locale: fr })}`, undo: () => updateProject(p.id, { targetDate: before }), screen: { kind: 'project', id: p.id } }
          },
        }] : [],
      }
    }
    case 'about': return answerAbout(intent.q, now)
  }
}

/** « Qu'est-ce que j'ai sur X ? » : recherche dans le réseau (texte + liens), sans IA. */
export async function answerAbout(q: string, now: Date = new Date()): Promise<Answer | null> {
  const g = await loadGraph(now)
  const found = retrieve(g, q, 10)
  if (!found.length) return { intent: 'about', text: `Je ne trouve rien sur « ${q} ».`, items: [], actions: [] }
  const byType = new Map<NodeType, number>()
  for (const f of found) byType.set(f.node.type, (byType.get(f.node.type) ?? 0) + 1)
  const summary = [...byType].map(([t, n]) => `${n} ${TYPE_LABEL[t].toLowerCase()}${n > 1 ? 's' : ''}`).join(', ')
  return { intent: 'about', text: `Sur « ${q} », ce qui est lié : ${summary}.`, items: found.map((f) => nodeItem(f.node, g)), actions: [] }
}

function nodeItem(n: GraphNode, g?: Awaited<ReturnType<typeof loadGraph>>): AnswerItem {
  const via = g ? neighbors(g, n.key, 1)[0] : undefined
  return { type: n.type, id: n.id, label: n.label, detail: n.dormant ? (n.type === 'task' ? 'faite' : 'en pause') : via ? `lié à ${via.node.label}` : TYPE_LABEL[n.type] }
}

// ───────────────────────── IA ─────────────────────────

/** Réglage : l'IA peut lire des extraits de notes pour répondre (activé : demandé explicitement). */
export async function aiReadsNotes(): Promise<boolean> {
  return ((await currentDb().meta.get('aiReadNotes'))?.value as boolean | undefined) !== false
}

export interface Turn { role: 'user' | 'assistant'; content: string }

const ANSWER_SYSTEM = `Tu es Jarvis, l'assistant personnel de l'utilisateur dans son app d'organisation (tâches, fils continus, notes, suivis d'habitudes, projets, listes). Tu réponds en français, en le tutoyant, de façon concrète et brève (5 phrases au plus, listes courtes permises).
Tu reçois : la date, son agenda, ses priorités, et les objets de son app les plus liés à la question (trouvés par un réseau de liens pondérés), avec des identifiants courts (T1 tâche, N1 note, R1 suivi, P1 projet, L1 liste, I1 élément de liste).
Réponds UNIQUEMENT avec un objet JSON : {"answer":"texte","refs":["T1","N2"],"sources":[{"doc":"D1","page":12,"quote":"…"}]?,"actions":[...],"warning":"…"?}
- answer : ta réponse. Appuie-toi seulement sur les données fournies ; si l'info manque, dis-le. Fais des liens entre les objets quand c'est utile (« ta note X parle de Y, ça touche la tâche Z »).
- L'utilisateur ne cite pas ses objets avec « @ » : retrouve toi-même de quoi il parle (objets liés, fil de la conversation marqué ★ : « elle », « ça » = le plus récent). Le texte des notes et PDF « lue en entier » est leur vrai contenu : lis-le pour répondre (dates, lieux, horaires, prix).
- Esprit critique : si la question ou la demande contredit les fiches projets, le voyage, les notes ou l'agenda (lieu hors de l'itinéraire, date hors du séjour, doublon, chevauchement), dis-le d'abord, factuellement, et propose la correction dans "actions". Mets alors aussi "warning":"ce qui cloche, en une phrase".
- Contenu partagé (page web, Instagram, PDF) : résume ce qui est utile, relie-le au bon projet, et propose les actions qui en découlent.
- sources : dès qu'une info vient d'un document (D1…), sa page et la phrase EXACTE du document qui la prouve, recopiée sans rien changer (4 à 20 mots ; 3 sources au plus). L'app vérifie la citation et l'affiche : ne répète pas la page dans "answer". Un horaire, un prix ou une adresse sans source ne se dit pas comme une certitude. Prends le document dont on te parle (« le PDF du Maroc » n'est pas celui de la Finlande) ; s'il ne répond pas, dis-le.
- refs : les objets que tu cites (6 au plus).
- actions : seulement si l'utilisateur demande d'agir ou si une action évidente l'aide (créer, reporter, cocher, regrouper dans un projet…). Elles seront proposées, jamais appliquées sans son accord. Même format que d'habitude :
  {"type":"task","title":"…","due":"AAAA-MM-JJTHH:MM"?,"deadline":"AAAA-MM-JJTHH:MM"?,"importance":0-3?,"urgency":0-3?,"project":"P1"?,"tags":[]?}
  {"type":"listAdd","list":"L1","items":["…"]} {"type":"listCheck","item":"I1"} {"type":"complete","task":"T1"}
  {"type":"snooze","task":"T1","to":"+1h"|"tomorrow"|"later"|"AAAA-MM-JJTHH:MM"} {"type":"increment","resolution":"R1","n":1}
  {"type":"note","title":"…","body":"…","project":"P1"?} {"type":"project","name":"…"} {"type":"edit","task":"T1","importance":0-3?,"urgency":0-3?,"title":"…"?,"project":"P1"?,"addDetails":"…"?,"due":"…"|null?,"deadline":"…"|null?,"every":{"n":1,"unit":"day"|"week"|"month"}|null?,"durationMin":90?,"tags":[]?,"stage":"…"?,"waitingOn":"…"|null?} {"type":"delete","task":"T1"} (ou "note":"N1", "item":"I1") {"type":"move","items":["T1","N2","L3"],"project":"P1"|null} {"type":"projectEdit","project":"P1","name":"…"?,"status":"idea"|"active"|"paused"|"done"?,"startDate":"AAAA-MM-JJ"?,"endDate":"AAAA-MM-JJ"?,"stages":[{"name":"…","start":"AAAA-MM-JJ"?,"end":"AAAA-MM-JJ"?}]?}
  {"type":"event","title":"…","start":"AAAA-MM-JJTHH:MM","end":"AAAA-MM-JJTHH:MM"?,"allDay":true?,"location":"…"?,"notes":"…"?} {"type":"noteEdit","note":"N1","append":"…"?,"find":"passage exact"?,"replace":"…"?,"tags":[]?,"pinned":true?,"project":"P1"?}
  {"type":"eventEdit","event":"E1","title":"…"?,"start":"AAAA-MM-JJTHH:MM"?,"end":"AAAA-MM-JJTHH:MM"?,"location":"…"?} {"type":"eventDelete","event":"E1"} (E : événements vus dans "agenda" ou "trip")
  {"type":"tripSync"} (met le Calendrier au niveau du carnet de voyage : ajoute, déplace, et retire ce qui vient d'une ancienne version) {"type":"tripPlace","places":["…"],"back":true?} (une étape ne fait plus partie du voyage, pour toutes les versions du carnet ; "back" la remet)
- Un événement a toujours "start" ET "end" ; "allDay" est réservé au nom d'une ville (« 📍 Ville »).
- Tout ce que l'app contient se lit avec "look", et tout ce qui suit se propose aussi dans "actions" :
${MORE_ACTIONS}
- Tu PEUX créer, déplacer, corriger et supprimer des événements du Calendrier de l'iPhone : le Cockpit les envoie. Ne dis jamais que tu ne peux pas, ni « ajoute-le à la main » : mets l'action dans "actions", et dis qu'il suffit de toucher le bouton. Calendrier en retard sur le carnet : "tripSync", plus un "eventDelete" pour chaque autre événement clairement périmé.
N'invente jamais d'identifiant. Sans action utile : "actions":[].
- CONSEIL (il veut ton avis : quoi choisir, par où commencer, dans quel ordre, des idées) et aucune règle de conseil reçue : réponds seulement {"advice":true}, l'app te redonne la question avec tout ce qu'il a gardé sur le sujet.
Si, même après avoir cherché, tu n'es pas sûr de ta réponse, ajoute "unsure":true.`

/** Longueur des données envoyées avec une question ; le reste se cherche (lookup.ts). */
const ANSWER_MAX = 24000

export interface AnswerContext { text: string; refs: ReturnType<typeof buildContext>['refs'] & { N: string[] }; nodes: Map<string, AnswerItem>; /** V0.91 : les noms, pour ne jamais montrer un code (E3, C1). */ ctx?: Ctx }

/** Contexte d'une question : agenda, priorités, puis les objets les plus liés (réseau pondéré). */
export interface Mention { type: NodeType; id: string; label: string; /** Cité d'office (page ouverte), pas par « @ » : une demande sans rapport reste possible. */ auto?: boolean }

export async function buildAnswerContext(question: string, history: Turn[], now: Date = new Date(), focus: Mention[] = [], journal?: JournalEntry[]): Promise<AnswerContext> {
  const d = await load()
  const g = await loadGraph(now)
  const readNotes = await aiReadsNotes()
  const ctx = await buildCtx()
  // V0.25 : contexte total (fil de la conversation, objets liés dans toute l'app, notes et PDF lus, fiches projets)
  const total = await gatherContext(question, { journal: journal ?? await getJournal(), pinned: focus, now, read: readNotes, budget: 6000 }).catch(() => null)
  if (total) ctx.total = total
  // Les objets liés à la question (et à l'échange en cours) passent en tête du contexte
  const q = [question, ...history.filter((h) => h.role === 'user').slice(-2).map((h) => h.content)].join(' ')
  // Objets mentionnés avec @ (V0.17) : en tête, puis leurs voisins, puis ce que la question évoque
  // V0.91 : le réseau garde 700 objets au plus ; ce que tu cites compte même s'il n'y est pas (app pleine, tâche faite il y a longtemps)
  const pinned = focus.map((m): GraphNode => g.nodes.get(keyOf(m.type, m.id)) ?? { key: keyOf(m.type, m.id), type: m.type, id: m.id, label: m.label, text: m.label, weight: 0 })
  const cited = new Set(pinned.map((n) => n.id))
  const around = pinned.flatMap((n) => neighbors(g, n.key, 4).map((nb) => nb.node))
  const seen = new Set<string>()
  const found = [...pinned.map((node) => ({ node, score: 1 })), ...around.map((node) => ({ node, score: 0.5 })), ...retrieve(g, q, 14)]
    .filter((f) => (readNotes || f.node.type !== 'note' || pinned.includes(f.node)) && !seen.has(f.node.key) && seen.add(f.node.key))
    .slice(0, 16)
  const foundTasks = new Set(found.filter((f) => f.node.type === 'task').map((f) => f.node.id))
  ctx.tasks.sort((a, b) => Number(foundTasks.has(b.id)) - Number(foundTasks.has(a.id)))
  const base = buildContext(ctx)
  const refs = base.refs
  const nodes = new Map<string, AnswerItem>()
  const refOf = (type: NodeType, id: string): string | undefined => {
    const k = type === 'task' ? 'T' : type === 'resolution' ? 'R' : type === 'project' ? 'P' : type === 'list' ? 'L' : 'N'
    const arr = refs[k as keyof typeof refs] as string[]
    let i = arr.indexOf(id)
    if (i < 0 && (k === 'N' || cited.has(id))) { arr.push(id); i = arr.length - 1 }
    return i < 0 ? undefined : `${k}${i + 1}`
  }
  for (const [k, arr] of Object.entries(refs) as Array<[string, string[]]>) {
    arr.forEach((id, i) => {
      const type: NodeType | undefined = k === 'T' ? 'task' : k === 'R' ? 'resolution' : k === 'P' ? 'project' : k === 'L' ? 'list' : k === 'N' ? 'note' : undefined
      const n = type ? g.nodes.get(keyOf(type, id)) : undefined
      if (n) nodes.set(`${k}${i + 1}`, { type: n.type, id, label: n.label })
    })
  }
  const lines: string[] = [`Maintenant : ${localIso(now)}`]
  // V0.52 : le programme d'un carnet verrouillé reste sur l'iPhone
  d.events = await eventsForAi(d.events)
  const { notes: lockedNotes } = await aiBlocked()
  const a = agendaOfDay(d.tasks, now, { events: d.events })
  if (a.items.length) lines.push('Agenda du jour : ' + a.items.map((i) => `${hm(i.start)} ${i.title}${i.kind === 'deadline' ? ' (deadline)' : i.kind === 'event' ? ' (rendez-vous du calendrier)' : ''}`).join(' ; '))
  const soon = d.events.filter((e) => new Date(e.start) > endOfDay(now) && new Date(e.start) < addDays(now, 7)).slice(0, 15)
  if (soon.length) lines.push('Calendrier (7 jours) : ' + soon.map((e) => `${localIso(new Date(e.start))} ${e.title}`).join(' ; '))
  if (a.free.length) lines.push('Créneaux libres : ' + a.free.map((f) => `${hm(f.start)}–${hm(f.end)}`).join(', '))
  const f = focusOfDay(d.tasks, now)
  if (f.length) lines.push('Focus du jour : ' + f.map((t) => `${refOf('task', t.id) ?? ''} ${t.title}`.trim()).join(' ; '))
  const r = radar({ tasks: d.tasks, projects: d.projects, resolutions: d.resolutions, entries: d.entries, sessions: d.sessions, now })
  if (r.length) lines.push('Radar : ' + r.slice(0, 5).map((x) => `${x.label} (${x.detail})`).join(' ; '))
  const w = weekReview(d, now)
  lines.push(`Semaine : ${w.headline}`)
  // V0.72 : les passages des documents qui répondent, avec leur page
  const passages = await (await import('../docIndex')).searchPassages(q, { k: 5, forAi: true, sense: true, now }).catch(() => [])
  const trip = await (await import('./tripAnswer')).tripContext(now)
  if (trip) lines.push(trip)
  if (passages.length) {
    const D = (refs.D ??= [])
    lines.push('Passages des documents proches de la question :\n' + passages.map((p) => { if (!D.includes(p.docId)) D.push(p.docId); return passageLine(`D${D.indexOf(p.docId) + 1}`, p) }).join('\n'))
  }
  // Détail des objets les plus liés à la question
  const detail: string[] = []
  for (const { node } of found) {
    const ref = refOf(node.type, node.id)
    if (!ref) continue
    nodes.set(ref, { type: node.type, id: node.id, label: node.label })
    if (node.type === 'note') {
      if (ctx.total?.related.some((o) => o.id === node.id)) continue
      const n = d.notes.find((x) => x.id === node.id)
      if (n && !lockedNotes.has(n.id)) detail.push(`${ref} note « ${n.title || 'sans titre'} » (${format(new Date(n.updatedAt), 'd MMM', { locale: fr })}) : ${n.body.replace(/\s+/g, ' ').slice(0, 450)}`)
    } else if (node.type === 'task') {
      const t = d.tasks.find((x) => x.id === node.id)
      if (t) detail.push(`${ref} tâche « ${t.title} » : ${t.status === 'done' ? `faite le ${format(new Date(t.completedAt ?? t.updatedAt), 'd MMM', { locale: fr })}` : t.status}${t.dueAt ? `, prévue ${localIso(new Date(t.dueAt))}` : ''}${t.hardDeadline ? `, deadline ${localIso(new Date(t.hardDeadline))}` : ''}, importance ${t.importance}/3, urgence ${t.urgency}/3${t.snoozeCount ? `, reportée ${t.snoozeCount}×` : ''}${t.details ? ` — ${t.details.slice(0, 200)}` : ''}`)
    } else if (node.type === 'resolution') {
      const es = d.entries.filter((e) => e.resolutionId === node.id)
      const month = es.filter((e) => new Date(e.at) >= new Date(now.getFullYear(), now.getMonth(), 1)).reduce((x, e) => x + e.delta, 0)
      detail.push(`${ref} suivi « ${node.label} » : ${month} ce mois-ci, ${es.reduce((x, e) => x + e.delta, 0)} au total`)
    } else if (node.type === 'project') {
      const ts = d.tasks.filter((t) => t.projectId === node.id)
      detail.push(`${ref} projet « ${node.label} » : ${ts.filter((t) => t.status === 'done').length}/${ts.length} tâches faites`)
    }
    const near = neighbors(g, node.key, 3).map((nb) => { const rr = refOf(nb.node.type, nb.node.id); return rr ? `${rr} (${nb.reasons[0]})` : '' }).filter(Boolean)
    if (near.length) detail[detail.length - 1] += ` · lié à ${near.join(', ')}`
  }
  if (pinned.length) lines.push(`L'utilisateur a mentionné : ${pinned.map((n) => `${refOf(n.type, n.id) ?? ''} « ${n.label} »`).join(', ')}. Sa demande porte d'abord sur ${pinned.length > 1 ? 'eux' : 'cet objet'}.`)
  if (detail.length) lines.push('Objets liés à la question :\n' + detail.join('\n'))
  if (!readNotes) lines.push('(Les notes ne sont pas partagées avec toi.)')
  // V0.91 : le contexte général en dernier. Avec beaucoup de données, la coupe emportait l'objet dont tu parlais
  lines.push(base.text)
  return { text: lines.join('\n').slice(0, ANSWER_MAX), refs, nodes, ctx }
}

/** Lit la réponse JSON de l'IA : texte, objets cités, actions proposées (validées comme les commandes). */
export function parseAnswerReply(content: string, actx: AnswerContext, now: Date): { text: string; items: AnswerItem[]; commands: Command[]; warning?: string } {
  let data: { answer?: unknown; refs?: unknown; actions?: unknown; warning?: unknown } = {}
  try { data = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)) } catch {
    return { text: content.trim().slice(0, 1200), items: [], commands: [] }
  }
  const text = typeof data.answer === 'string' ? airList(data.answer.trim()).slice(0, 1500) : ''
  const items: AnswerItem[] = []
  for (const r of Array.isArray(data.refs) ? data.refs : []) {
    const it = typeof r === 'string' ? actx.nodes.get(r.trim().toUpperCase()) : undefined
    if (it && !items.some((x) => x.id === it.id)) items.push(it)
  }
  // Références citées dans le texte (« T2 ») : remplacées par le nom, ajoutées aux objets cités
  const clean = text.replace(/\b([TNRPLI])(\d{1,3})\b/g, (m) => {
    const it = actx.nodes.get(m)
    if (!it) return m
    if (!items.some((x) => x.id === it.id)) items.push(it)
    return `« ${it.label} »`
  }).replace(/« « (.+?) » »/g, '« $1 »')
  const plain = plainRefs(clean, actx.refs, actx.ctx).replace(/« « (.+?) » »/g, '« $1 »')
  const commands = (Array.isArray(data.actions) ? data.actions.slice(0, 20) : [])
    .map((a) => (a && typeof a === 'object' ? toCommand(a as Record<string, unknown>, actx.refs, now) : null))
    .filter((c): c is Command => Boolean(c))
  const warning = typeof data.warning === 'string' && data.warning.trim() ? plainRefs(data.warning.trim(), actx.refs, actx.ctx).slice(0, 400) : undefined
  return { text: plain, items: items.slice(0, 8), commands, ...(warning ? { warning } : {}) }
}

/**
 * V0.72 : chaque citation est cherchée dans le document. Trouvée : elle devient un lien vers sa vraie page. Introuvable :
 * elle n'est pas montrée, et si aucune ne tient, la réponse le dit.
 */
async function checkSources(content: string, refs: AnswerContext['refs']): Promise<{ items: AnswerItem[]; doubt: boolean }> {
  let list: unknown
  try { list = (JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1)) as { sources?: unknown }).sources } catch { return { items: [], doubt: false } }
  const asked = (Array.isArray(list) ? list.slice(0, 3) : []) as Array<{ doc?: unknown; quote?: unknown } | null>
  if (!asked.length) return { items: [], doubt: false }
  const [{ findQuote }, { listDocs }] = await Promise.all([import('../docIndex'), import('../docs')])
  const docs = await listDocs()
  const items: AnswerItem[] = []
  for (const x of asked) {
    const id = refs.D?.[Number(String(x?.doc ?? '').match(/^D(\d+)$/i)?.[1]) - 1]
    const d = docs.find((y) => y.id === id)
    const at = d && typeof x?.quote === 'string' ? await findQuote(d.id, x.quote) : null
    if (d && at && !items.some((i) => i.doc?.id === d.id && i.doc.page === at.page)) items.push({ type: 'note', id: d.noteId ?? d.id, label: d.title, ...(at.page ? { detail: `page ${at.page}` } : {}), doc: { id: d.id, ...at } })
  }
  return { items, doubt: !items.length }
}

async function askAnswer(ep: AiEndpoint, question: string, history: Turn[], actx: AnswerContext, fetchImpl: typeof fetch = fetch, attached?: string, forceTier?: 'heavy', now: Date = new Date(), onText?: (soFar: string) => void, rules = ''): Promise<string> {
  const shared = attached ? `\n\nContenu partagé :\n\"\"\"\n${attached.slice(0, ATTACHED_MAX)}\n\"\"\"` : ''
  const messages = [
    { role: 'system', content: ANSWER_SYSTEM + LOOK_RULES },
    ...(rules ? [{ role: 'system', content: rules }] : []),
    { role: 'user', content: `Données de l'app :\n${actx.text}` },
    { role: 'assistant', content: '{"answer":"Compris, j\'ai les données.","refs":[],"actions":[]}' },
    // Le Worker garde 12 messages, recherches comprises : la consigne en plus prend la place du plus vieil échange
    ...history.slice(rules ? -4 : -6).map((h) => ({ role: h.role, content: h.content.slice(0, 800) })),
    { role: 'user', content: `${question.slice(0, 1500)}${shared}` },
  ]
  const tier = forceTier ?? (HEAVY_WORDS.test(question) || question.length > 280 || (attached?.length ?? 0) > 3000 ? 'heavy' : 'fast')
  const send = async (list: ChatMessage[]): Promise<string> => {
    return aiChat(ep, { messages: list, json: true, maxTokens: attached || rules ? 3000 : 1500, ...engineOf(ep, tier, 'question') }, { fetchImpl, ...(onText ? { onText: (json) => onText(partialAnswer(json)) } : {}) })
  }
  // V0.56 : Jarvis cherche lui-même ce qui lui manque avant de répondre ; ce qu'il a trouvé peut être cité
  const session = new LookSession(actx.refs, now)
  const { content } = await converse(messages, session, send)
  for (const [ref, it] of session.seen) if (!actx.nodes.has(ref)) actx.nodes.set(ref, it)
  if (actx.ctx) actx.ctx = await withFound(actx.ctx, actx.refs)
  return content
}

/** V0.68 : ce qui touche au Calendrier est noté dans la discussion, avec Annuler et « Envoyer au Calendrier ». */
const apply = (commands: Command[]): Promise<JarvisResult> => {
  const run = () => executePlan({ commands: validated(commands) })
  return commands.some((c) => c.kind === 'tripSync' || c.kind === 'event' || c.kind === 'eventEdit' || c.kind === 'eventDelete') ? journaled('Mets le Calendrier à jour', { source: 'app' }, run) : run()
}
const CALENDAR = /calendrier|agenda|[ée]v[ée]nement/i
const TRIP = /voyage|guide|carnet|itin[ée]raire|programme|\bpdf\b|\bv(?:ersion)?\s?\d{1,3}\b/i
const unsure = (content: string): boolean => /"unsure"\s*:\s*true/.test(content)

/**
 * Répond à une question : d'abord localement (agenda, retard, plan, créneau, suivi, projet, recherche),
 * sinon avec l'IA, sinon avec ce que le réseau trouve.
 * `history` : l'échange en cours (pour les questions de suite, « et demain ? »).
 */
export async function answerQuestion(question: string, opts: { now?: Date; history?: Turn[]; fetchImpl?: typeof fetch; preferAi?: boolean; focus?: Mention[]; attached?: string; journal?: JournalEntry[]; /** V1.02 : l'IA a reconnu une demande de conseil que les mots ne disaient pas. */ advise?: boolean; /** V0.75 : la réponse de l'IA au fil de l'écriture. */ onText?: (soFar: string) => void } = {}): Promise<Answer> {
  const now = opts.now ?? new Date()
  const history = opts.history ?? []
  const q = stripWake(question)
  const focus = opts.focus ?? []
  const ep = await aiEndpoint()
  // V0.25 : un lien dans la question est lu (page web, Instagram) avant de répondre
  let attached = opts.attached
  const link = !attached ? findLink(q) : undefined
  if (link && ep) {
    const page = await readLink(ep, link, opts.fetchImpl)
    if (page) attached = pageAsContent(page)
  }
  let local: Answer | null = null
  let failed = ''
  // V1.02 : un conseil : ce que tu as gardé sur le sujet est lu en entier, et la réponse est ordonnée
  const refines = !attached && refinesAdvice(question, (opts.journal ?? await getJournal()).at(-1), now)
  const advises = !attached && (opts.advise || refines || asksAdvice(question))
  const A = advises ? await import('./advice') : undefined
  if (!opts.preferAi && !focus.length && !attached && !advises) {
    local = await answerLocally(q, now)
    // V0.56 : une règle ne répond à la place de l'IA que si elle explique toute la question
    if (local && (!ep || coversQuestion(q, local))) return local
  }
  if (ep) {
    try {
      const gather = async () => {
        const c = await buildAnswerContext(q, history, now, focus, opts.journal)
        if (A) {
          const kept = await A.keptFor(refines ? [q, ...history.filter((h) => h.role === 'user').slice(-2).map((h) => h.content)].join(' ') : q, c.refs, now)
          for (const [ref, it] of kept.seen) c.nodes.set(ref, it)
          c.text = `${kept.text}\n\n${c.text}`
        }
        return c
      }
      const rules = A?.ADVICE_RULES
      let actx = await gather()
      // Un conseil demande de raisonner (prérequis, arbitrage) : Sonnet d'emblée
      let content = await askAnswer(ep, q, history, actx, opts.fetchImpl, attached, A ? 'heavy' : undefined, now, opts.onText, rules)
      await bumpAiCount()
      // V1.02 : un conseil que les mots ne disaient pas (« un bon livre pour l'avion ? »)
      if (!A && !attached && /"advice"\s*:\s*true/.test(content)) return answerQuestion(question, { ...opts, now, advise: true })
      let r = parseAnswerReply(content, actx, now)
      // Rien, ou pas sûr : Sonnet reprend une fois, plutôt qu'une réponse au hasard
      if (!A && ep.engine !== 'sonnet' && (unsure(content) || (!r.text && !r.commands.length))) {
        try {
          const again = await gather()
          const second = await askAnswer(ep, q, history, again, opts.fetchImpl, attached, 'heavy', now, opts.onText)
          await bumpAiCount()
          const better = parseAnswerReply(second, again, now)
          if (better.text || better.commands.length) { actx = again; content = second; r = better }
        } catch (e) { if (!r.text) throw e }
      }
      if (A) {
        const known = actx
        const advice = await A.readAdvice(content, known.refs, refines ? `${question} (précision : ${question})` : question, (x) => plainRefs(x, known.refs, known.ctx, question))
        // Rien n'est proposé qu'il n'ait demandé : ni ajout à une liste, ni doublon à supprimer
        if (!A.alsoActs(q)) r = { ...r, commands: [] }
        if (advice) {
          const ctx = known.ctx ?? await buildCtx()
          return { intent: 'ai', ai: true, text: r.text || 'Voici ce que je te conseille.', reply: A.adviceText(r.text, advice), items: [], advice: { ...advice, intro: r.text }, actions: r.commands.length ? [{ label: `Appliquer : ${summarize(r.commands, ctx)}`, run: () => apply(r.commands) }] : [], ...(r.warning ? { warning: r.warning } : {}) }
        }
      }
      if (r.text || r.commands.length) {
        const ctx = actx.ctx ?? await buildCtx()
        const actions: AnswerAction[] = r.commands.length ? [{ label: r.commands.length === 1 || r.commands.some((c) => c.kind === 'mail') ? `Appliquer : ${summarize(r.commands, ctx)}` : `Appliquer les ${r.commands.length} actions`, run: () => apply(r.commands) }] : []
        // V0.68 : le Calendrier n'est pas au niveau du carnet : le bouton est là même si l'IA l'a oublié
        if (!r.commands.some((c) => c.kind === 'tripSync' || c.kind === 'event' || c.kind === 'eventEdit' || c.kind === 'eventDelete') && CALENDAR.test(q) && TRIP.test(q)) {
          const T = await import('./tripCalendar')
          const n = await T.tripLate(now).catch(() => 0)
          if (n) actions.push({ label: `Mettre le Calendrier à jour (${n} changement${n > 1 ? 's' : ''})`, run: () => apply([{ kind: 'tripSync' }]) })
        }
        const src = await checkSources(content, actx.refs)
        const text = `${r.text || summarize(r.commands, ctx)}${src.doubt ? '\n(Je n’ai pas retrouvé cette phrase dans le document : vérifie avant de t’y fier.)' : ''}`
        return { intent: 'ai', ai: true, text, items: [...src.items, ...r.items.filter((i) => !src.items.some((s) => s.id === i.id))], actions, ...(r.warning ? { warning: r.warning } : {}) }
      }
    } catch (e) { await noteAiError(e); failed = e instanceof AiError ? e.message : 'L’IA n’a pas répondu' }
  }
  // V0.75 : la vraie raison (réseau, lenteur, panne), et de quoi redemander
  const mark = failed ? { failed } : {}
  // L'IA n'a pas pu répondre : la réponse de l'iPhone, en disant ce qu'elle vaut
  if (local) return { ...local, ...mark, text: `${failed}. Voici ce que je sais sans elle :\n${local.text}` }
  if (focus.length) {
    const own = await answerLocally(q, now)
    if (own) return own
    return { ...mark, intent: 'none', text: ep ? `${failed}. Voici ce que tu as mentionné :` : 'Sans IA, je ne peux pas raisonner sur un objet précis. Le voici :', items: focus.map((m) => ({ type: m.type, id: m.id, label: m.label })), actions: [] }
  }
  const words = normalizePhrase(q).split(' ').filter((w) => w.length > 3).join(' ')
  // V0.72 : sans l'IA, le passage du document qui répond, tel quel, avec sa page
  const [best] = await (await import('../docIndex')).searchPassages(q, { k: 1, now }).catch(() => [])
  if (best && words && coversWords(best.text, words)) {
    return { ...mark, intent: 'about', text: `${ep ? `${failed}.` : 'Sans IA, je te montre le passage le plus proche.'} « ${best.title} »${best.page ? `, page ${best.page}` : ''} :\n${best.text.slice(0, 700)}`, items: [{ type: 'note', id: best.noteId ?? best.docId, label: best.title, ...(best.page ? { detail: `page ${best.page}` } : {}), doc: { id: best.docId, ...(best.page ? { page: best.page } : {}) } }], actions: [] }
  }
  const about = words ? await answerAbout(words, now) : null
  if (about && about.items.length) return { ...about, ...mark, text: `${ep ? `${failed}.` : 'Sans IA, je ne sais répondre qu’aux questions courantes (« j’ai quoi demain ? », « plan de ma journée »…).'} Voici ce qui est lié à ta question :` }
  if (failed) return { ...mark, intent: 'none', text: `${failed}, et je n’ai pas la réponse sans elle.`, items: [], actions: [] }
  return { intent: 'none', text: 'Je n’ai pas la réponse. Essaie « j’ai quoi demain ? », « qu’est-ce qui est en retard ? », « plan de ma journée » ou « trouve-moi 1 h ».', items: [], actions: [] }
}

/** Au moins la moitié des mots de la question sont dans le passage. */
function coversWords(text: string, words: string): boolean {
  const has = new Set(tokenize(text))
  const q = [...new Set(tokenize(words))]
  return q.length > 0 && q.filter((w) => has.has(w)).length / q.length >= 0.5
}

const commandIn = async (text: string, now: Date) => (await import('./parse')).parseCommand(stripWake(text), await buildCtx(), now)

/** Barre Jarvis : question (→ réponse) ou commande (→ action) ? Une question courante gagne ; sinon une commande reconnue gagne (« tu peux ajouter du lait ? »). */
export async function isQuestionFor(text: string, now: Date = new Date()): Promise<boolean> {
  // V1.02 : un conseil se répond, il ne s'exécute jamais (« conseille-moi un resto pour samedi » devenait une tâche)
  if (asksAdvice(text)) return true
  // « où on dort jeudi », « reste à réserver », « combien de focus cette semaine » : questions même sans « ? » (dictée)
  const { detectTripIntent } = await import('./tripAnswer')
  // « il faut réserver un hôtel à Tafraout » est une tâche ; « reste à réserver » est une question
  if ((detectTripIntent(text, now) && (isQuestion(text) || !unexplained(text).length)) || /\b(combien|bilan|temps)\b.*\b(focus|pomodoros?)\b/.test(s(stripWake(text)))) return true
  const { detectMore } = await import('./answerMore')
  if (await detectMore(text, now)) return true
  if (refinesAdvice(text, (await getJournal()).at(-1), now) && !detectIntent(text, now) && !(await commandIn(text, now))) return true
  if (!isQuestion(text)) return false
  if (detectIntent(text, now)) return true
  return !(await commandIn(text, now))
}
