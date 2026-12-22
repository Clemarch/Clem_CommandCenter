/**
 * V0.49–V0.50 : réponses locales des vagues 3 et 4, sans IA.
 * - « propose 3 créneaux d'1 h à Paul la semaine prochaine » → créneaux libres réels + message prêt à envoyer
 * - « quand suis-je allé chez le dentiste ? » → rendez-vous archivés, tâches faites, suivis, notes
 * - « qu'est-ce que j'ai fait hier ? », « mon journal de la semaine » → journal de vie
 * - « où va mon temps ? » → minutes par projet et suivis face à leurs objectifs
 * - « qu'est-ce que j'attends ? », « mes délégations », « j'attends quoi de Paul ? » → tâches en attente, les plus anciennes d'abord
 */
import { startOfDay, subDays } from 'date-fns'
import type { Answer } from './answer'
import { stripWake } from './parse'
import { findDate } from './dates'
import { stripAccents } from '../../lib/text'

const s = (t: string) => stripAccents(t.toLowerCase()).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()

export type MoreIntent =
  | { kind: 'slots' }
  | { kind: 'past'; q: string }
  | { kind: 'journal'; day?: Date; days?: number }
  | { kind: 'time'; days: number }
  | { kind: 'waiting'; who?: string; delegated?: boolean }

export async function detectMore(raw: string, now: Date = new Date()): Promise<MoreIntent | null> {
  const text = stripWake(raw)
  const t = s(text).replace(/[?!.]+$/, '')
  const { parseSlotAsk } = await import('../slots')
  if (parseSlotAsk(text, now)) return { kind: 'slots' }
  if (/^(?:ou (?:va|passe|part) (?:mon|tout mon) temps|(?:mon )?temps par projet|a quoi (?:je passe|j'ai passe) (?:mon|du) temps|combien de temps (?:j'ai passe|je passe) (?:sur|par)|equilibre (?:de|du) (?:ma )?(?:semaine|mois))\b/.test(t)) {
    return { kind: 'time', days: /\bmois\b/.test(t) ? 30 : 7 }
  }
  if (/^(?:mon |le )?journal(?: de vie)?(?: de la semaine| des? \d+ derniers jours)?$/.test(t) || /^(?:qu'est[- ]ce que j'ai fait|qu'ai[- ]je fait|j'ai fait quoi|c'etait quoi ma journee|resume de ma journee)\b/.test(t)) {
    if (/\bsemaine\b/.test(t) || /^(?:mon |le )?journal/.test(t)) return { kind: 'journal', days: 7 }
    const f = /\bhier\b/.test(t) ? { date: subDays(now, 1) } : findDate(text, now)
    return { kind: 'journal', day: f && f.date <= now ? f.date : now }
  }
  // « qu'est-ce que j'attends ? », « j'attends quoi de Paul ? », « mes délégations », « qu'ai-je délégué à Marie ? »
  let w: RegExpMatchArray | null
  const orig = (g?: string) => (g ? text.replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim().replace(/[?!.]+$/, '').trim().slice(-g.length) : undefined)
  if (/^(?:(?:mes |les )?(?:taches |choses )?en attente|(?:mes |les )attentes|qu'est[- ]ce qu'on me doit)$/.test(t)) return { kind: 'waiting' }
  if ((w = t.match(/^(?:qu'est[- ]ce que j'attends|j'attends quoi|ce que j'attends)(?: (?:de |d'|du |des )(.+))?$/))) {
    return { kind: 'waiting', who: orig(w[1]) }
  }
  if ((w = t.match(/^(?:(?:mes|les) delegations?|qu'est[- ]ce que j'ai delegue|qu'ai[- ]je delegue|j'ai delegue quoi)(?: (?:a |au |aux )(.+))?$/))) {
    return { kind: 'waiting', who: orig(w[1]), delegated: true }
  }
  const { parsePastQuestion } = await import('../life/past')
  const q = parsePastQuestion(text)
  if (q) return { kind: 'past', q }
  return null
}

export async function answerMore(raw: string, now: Date = new Date()): Promise<Answer | null> {
  const intent = await detectMore(raw, now)
  if (!intent) return null
  switch (intent.kind) {
    case 'slots': {
      const S = await import('../slots')
      const ask = S.parseSlotAsk(stripWake(raw), now)!
      const { currentDb } = await import('../actions')
      const { agendaEvents } = await import('../calendar')
      const tasks = await currentDb().tasks.filter((t) => !t.deletedAt && t.status === 'active').toArray()
      const slots = S.proposeSlots(tasks, await agendaEvents(), now, ask)
      const dur = ask.minutes >= 60 ? `${+(ask.minutes / 60).toFixed(1)} h`.replace('.', ',') : `${ask.minutes} min`
      if (!slots.length) return { intent: 'none', text: `Pas de créneau de ${dur} libre sur cette période (9 h–19 h en semaine, 15 min de marge autour des rendez-vous).`, items: [], actions: [] }
      const msg = S.slotsMessage(slots, ask.who)
      return {
        intent: 'none', text: `${slots.length} créneau${slots.length > 1 ? 'x' : ''} de ${dur}${ask.who ? ` pour ${ask.who}` : ''}, prêt${slots.length > 1 ? 's' : ''} à envoyer :\n\n${msg}`, items: [],
        actions: [
          { label: 'Copier le message', run: async () => { await navigator.clipboard.writeText(msg); return { ok: true, message: 'Message copié : colle-le dans Messages, WhatsApp ou Mail' } } },
          ...(typeof navigator !== 'undefined' && typeof navigator.share === 'function' ? [{ label: 'Envoyer…', run: async () => { try { await navigator.share({ text: msg }) } catch { /* annulé */ } return { ok: true, message: 'Créneaux partagés' } } }] : []),
        ],
      }
    }
    case 'past': {
      const { loadLife } = await import('../life/lifeData')
      const P = await import('../life/past')
      const hits = P.searchPast(await loadLife(now), intent.q, now)
      if (!hits.length) return { intent: 'none', text: `Je ne trouve pas « ${intent.q} » dans ton passé (rendez-vous gardés depuis la V0.50, tâches faites, suivis, notes).`, items: [], actions: [] }
      const [last, ...more] = hits
      const kind = { event: 'rendez-vous', task: 'tâche faite', entry: 'suivi', note: 'note' }[last.kind]
      const text = `La dernière fois : ${P.agoLabel(last.at, now)} (${kind} « ${last.label} »).${more.length ? `\nAvant : ${more.slice(0, 3).map((h) => P.agoLabel(h.at, now).replace(/ \(il y a .+\)$/, '')).join(', ')}${more.length > 3 ? '…' : ''}.` : ''}`
      return { intent: 'none', text, items: hits.filter((h) => h.id && (h.kind === 'task' || h.kind === 'note')).slice(0, 4).map((h) => ({ type: h.kind as 'task' | 'note', id: h.id!, label: h.label, detail: P.agoLabel(h.at, now) })), actions: [] }
    }
    case 'journal': {
      const { loadLife } = await import('../life/lifeData')
      const P = await import('../life/past')
      const data = await loadLife(now, 40)
      const { format } = await import('date-fns')
      const { fr } = await import('date-fns/locale')
      const fmt = (d: Date) => format(d, 'EEEE d', { locale: fr })
      if (intent.day) {
        const l = P.dayLog(data, startOfDay(intent.day))
        return { intent: 'none', text: `${fmt(l.day)[0].toUpperCase()}${fmt(l.day).slice(1)} : ${l.line}.${l.done.length > 2 ? `\nFait : ${l.done.slice(0, 6).join(', ')}.` : ''}`, items: [], actions: [] }
      }
      const logs = P.lifeJournal(data, now, intent.days ?? 7)
      return { intent: 'none', text: logs.map((l) => `• ${fmt(l.day)} : ${l.line}`).join('\n'), items: [], actions: [] }
    }
    case 'waiting': {
      const { currentDb } = await import('../actions')
      const W = await import('../waiting')
      const who = intent.who ? s(intent.who).replace(/^(?:le |la |les |l')/, '') : ''
      const all = (await currentDb().tasks.filter((t) => !t.deletedAt && t.status === 'active' && Boolean(t.waitingOn)).toArray())
        .filter((t) => (!intent.delegated || t.waitingOn!.kind === 'delegated') && (!who || s(t.waitingOn!.who).includes(who)))
        .sort((a, b) => a.waitingOn!.since.localeCompare(b.waitingOn!.since))
      const scope = intent.who ? ` ${intent.delegated ? W.aWho(intent.who) : W.deWho(intent.who)}` : ''
      if (!all.length) return { intent: 'none', text: intent.delegated ? `Rien de délégué${scope} en cours.` : `Tu n’attends rien${scope} en ce moment.`, items: [], actions: [] }
      const late = all.filter((t) => t.dueAt && new Date(t.dueAt) <= now).length
      const head = `${all.length} ${intent.delegated ? `délégation${all.length > 1 ? 's' : ''}` : `attente${all.length > 1 ? 's' : ''}`}${scope}${late ? `, dont ${late} à relancer` : ''} :`
      return {
        intent: 'none', text: head, actions: [],
        items: all.slice(0, 8).map((t) => ({ type: 'task' as const, id: t.id, label: t.title, detail: W.waitingLabel(t.waitingOn!, now) })),
      }
    }
    case 'time': {
      const { loadLife } = await import('../life/lifeData')
      const P = await import('../life/past')
      return { intent: 'none', text: P.timeShareText(P.timeShare(await loadLife(now, 40), now, intent.days), intent.days), items: [], actions: [] }
    }
  }
}
