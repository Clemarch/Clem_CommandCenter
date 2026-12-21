/**
 * V0.49 (vague 3) : délégation suivie et « j'attends une réponse ».
 *
 * « délègue la compta à Paul pour vendredi », « j'attends le devis de Marc », « Paul doit me renvoyer le contrat » :
 * une tâche « en attente » de quelqu'un, qui revient à la date dite (sinon dans 3 jours, à 9 h) pour relancer.
 * Sur la fiche : « Reçu » (c'est fait), « Relancer » (message prêt à envoyer, la relance revient 3 jours plus tard).
 * Tout se fait sans IA ; l'IA, elle, pose `waitingOn` sur les tâches qu'elle tire d'un compte rendu ou d'une conversation.
 */
import { addDays, differenceInCalendarDays, setHours, setMinutes, startOfDay } from 'date-fns'
import type { Task, WaitingOn } from '../db/types'
import { findDate } from './jarvis/dates'
import { stripAccents } from '../lib/text'

/** Délai par défaut avant de relancer (jours). */
export const NUDGE_DAYS = 3

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)
const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,:;.-]+|[\s,:;.!?-]+$/g, '').trim()
const ARTICLE = /^(?:la |le |les |l'|l’|un |une |des |du |de la |mon |ma |mes |son |sa |ses |notre |nos |leur |leurs )/i
/** Titre sans article de tête : « la compta » → « Compta ». */
const bare = (s: string) => cap(s.replace(ARTICLE, ''))

/** Un prénom ou un nom court (« Paul », « Marie-Anne », « le plombier », « maman ») : pas une phrase entière. */
function person(raw: string): string | null {
  const w = tidy(raw).replace(/^(?:à |a |de |d'|d’|chez )/i, '')
  if (!w || w.length > 40 || w.split(/\s+/).length > 4) return null
  if (/^(?:moi|toi|lui|elle|eux|ça|ca|cela|rien|personne|quelqu'un)$/i.test(w)) return null
  return cap(w)
}

export interface WaitingParse {
  /** Titre de la tâche : « Contrat signé (Paul) », « Compta : faite par Paul ». */
  title: string
  who: string
  what: string
  kind: WaitingOn['kind']
  /** Date de relance (date dite, sinon dans 3 jours à 9 h). */
  dueAt: string
  /** Date dite dans la phrase (sinon la relance par défaut). */
  said: boolean
}

/** Relance par défaut : dans N jours, à 9 h (jamais un dimanche). */
export function defaultNudge(now: Date, days = NUDGE_DAYS): Date {
  let d = setMinutes(setHours(startOfDay(addDays(now, days)), 9), 0)
  if (d.getDay() === 0) d = addDays(d, 1)
  return d
}

/**
 * Reconnaît une délégation ou une réponse attendue. Formes :
 * - « délègue / confie / fais faire X à Paul (pour vendredi) »
 * - « j'attends (la réponse | le retour | le devis…) de Paul (sur | pour | concernant X) »
 * - « Paul doit me (renvoyer | rappeler | envoyer) X (avant jeudi) »
 * - « relance Paul pour X (lundi) » : une réponse attendue, relance à la date dite
 */
export function parseWaiting(raw: string, now: Date = new Date()): WaitingParse | null {
  let text = raw.replace(/[’]/g, "'").replace(/^jarvis[\s,:]+/i, '').trim().replace(/[.!]+$/, '')
  // Date dite : retirée du texte
  const found = findDate(text, now)
  if (found) text = found.rest
  text = tidy(text)
  const s = stripAccents(text.toLowerCase())
  const due = (fallback: Date) => (found ? found.date : fallback)
  let m: RegExpMatchArray | null

  // « délègue la compta à Paul », « confie le dossier X à Marie », « fais faire les plans à l'archi »
  if ((m = s.match(/^(?:je )?(?:delegue[rz]?|confie[rz]?|fais faire|refile[rz]?|passe[rz]? le relais (?:pour|sur))\s+(.+?)\s+(?:a|au|aux)\s+(.+)$/))) {
    const [w, p] = splitBack(text, m[1], m[2])
    const who = person(p)
    if (!who || !w) return null
    const what2 = w.replace(ARTICLE, (a) => a.toLowerCase())
    return { title: `${bare(what2)} (délégué à ${who})`, who, what: what2, kind: 'delegated', dueAt: due(defaultNudge(now)).toISOString(), said: Boolean(found) }
  }
  // « j'attends la réponse de Paul sur le devis », « j'attends le devis de Marc », « en attente du retour de Léa pour X »
  if ((m = s.match(/^(?:j'attends|j attends|je suis en attente|en attente|attendre)\s+(?:d[ue]s? |de la |de l'|d')?(?:(?:la |le |l')?(reponse|retour|feu vert|validation|accord|confirmation|rappel|nouvelles)\s+(?:de |d'|du |des )(.+?)(?:\s+(?:sur|pour|concernant|a propos d[ue]|au sujet d[ue])\s+(.+))?|(.+?)\s+(?:de |d'|du |de la part de )(.+))$/))) {
    if (m[1]) {
      const [p, topic] = m[3] ? splitBack(text, m[2], m[3]) : [lastPart(text, m[2]), '']
      const who = person(p)
      if (!who) return null
      const what = topic ? topic.replace(ARTICLE, (a) => a.toLowerCase()) : `${m[1].replace('reponse', 'réponse')}`
      const label = topic ? `${bare(what)} : ${m[1] === 'reponse' ? 'réponse' : m[1]} de ${who}` : `${cap(m[1] === 'reponse' ? 'réponse' : m[1])} de ${who}`
      return { title: label, who, what, kind: 'reply', dueAt: due(defaultNudge(now)).toISOString(), said: Boolean(found) }
    }
    const [w, p] = splitBack(text, m[4], m[5])
    const who = person(p)
    const what = w.replace(/^(?:j'attends|j attends|je suis en attente|en attente|attendre)\s+/i, '').replace(/^(?:d[ue]s? |de la |de l'|d')/i, '')
    if (!who || !what) return null
    return { title: `${bare(what)} (attendu de ${who})`, who, what, kind: 'reply', dueAt: due(defaultNudge(now)).toISOString(), said: Boolean(found) }
  }
  // « Paul doit me renvoyer le contrat », « Marie doit me rappeler »
  if ((m = s.match(/^([a-z][a-z' -]{1,30}?)\s+(?:doit|devait|va|est cense|est censee)\s+me\s+(renvoyer|envoyer|rappeler|repondre|faire|donner|rendre|transmettre|confirmer)\b\s*(.*)$/))) {
    const who = person(text.slice(0, m[1].length))
    if (!who) return null
    const rest = tidy(text.slice(text.length - m[3].length))
    const verb = { renvoyer: 'renvoyé', envoyer: 'envoyé', rappeler: 'rappel', repondre: 'réponse', faire: 'fait', donner: 'donné', rendre: 'rendu', transmettre: 'transmis', confirmer: 'confirmation' }[m[2]] ?? m[2]
    const what = rest || (m[2] === 'rappeler' ? 'rappel' : 'réponse')
    const title = rest ? `${bare(rest)} : ${verb} par ${who}` : `${cap(verb)} de ${who}`
    return { title, who, what, kind: 'reply', dueAt: due(defaultNudge(now, 2)).toISOString(), said: Boolean(found) }
  }
  return null
}

/** Coupe le texte d'origine (avec ses accents et majuscules) aux deux morceaux trouvés dans sa version simplifiée. */
function splitBack(text: string, a: string, b: string): [string, string] {
  const s = stripAccents(text.toLowerCase())
  const ib = s.lastIndexOf(b)
  const ia = s.lastIndexOf(a, ib >= 0 ? ib : undefined)
  return [tidy(ia >= 0 ? text.slice(ia, ia + a.length) : a), tidy(ib >= 0 ? text.slice(ib, ib + b.length) : b)]
}
function lastPart(text: string, b: string): string {
  const s = stripAccents(text.toLowerCase())
  const ib = s.lastIndexOf(b)
  return ib >= 0 ? text.slice(ib, ib + b.length) : b
}

/** Depuis combien de jours on attend (0 = aujourd'hui). */
export function waitingDays(w: Pick<WaitingOn, 'since'>, now: Date = new Date()): number {
  return Math.max(0, differenceInCalendarDays(now, new Date(w.since)))
}

/** « En attente de Paul · depuis 3 j · relancé 1 fois ». */
export function waitingLabel(w: WaitingOn, now: Date = new Date()): string {
  const d = waitingDays(w, now)
  const since = d === 0 ? 'depuis aujourd’hui' : d === 1 ? 'depuis hier' : `depuis ${d} j`
  const n = w.nudges ? ` · relancé ${w.nudges === 1 ? 'une fois' : `${w.nudges} fois`}` : ''
  return `${w.kind === 'delegated' ? 'Délégué à' : 'En attente de'} ${w.who} · ${since}${n}`
}

/** Message de relance prêt à envoyer (SMS, WhatsApp, e-mail), poli et court ; plus direct à partir de la 2e relance. */
export function nudgeMessage(t: Pick<Task, 'title'> & { waitingOn: WaitingOn }, now: Date = new Date()): string {
  const w = t.waitingOn
  const first = w.who.split(/\s+/)[0]
  const hello = /^(?:le |la |l'|les |mon |ma )/i.test(w.who) ? 'Bonjour,' : `Bonjour ${first},`
  const topic = t.title.replace(/\s*\((?:délégué à|attendu de) [^)]*\)\s*$/i, '').replace(/\s*:\s*(?:réponse|retour|feu vert|validation|accord|confirmation|rappel|nouvelles|renvoyé|envoyé|fait|donné|rendu|transmis) (?:de|par) .+$/i, '').trim()
  const lower = topic ? topic[0].toLowerCase() + topic.slice(1) : 'ce dont on a parlé'
  const d = waitingDays(w, now)
  const ago = d <= 1 ? 'récemment' : d < 7 ? `il y a ${d} jours` : d < 14 ? 'la semaine dernière' : 'il y a quelque temps'
  if ((w.nudges ?? 0) >= 1) return `${hello} je me permets de revenir vers toi pour ${lower} : as-tu pu avancer ? Dis-moi si quelque chose bloque. Merci !`
  return w.kind === 'delegated'
    ? `${hello} petit point sur ${lower}, dont on a parlé ${ago} : où en es-tu ? Merci !`
    : `${hello} je reviens vers toi pour ${lower} (on en a parlé ${ago}). As-tu du nouveau ? Merci !`
}

/** Après une relance : compteur +1 et retour de la tâche dans N jours (à 9 h). */
export function afterNudge(t: Pick<Task, 'waitingOn'>, now: Date = new Date()): Partial<Task> {
  const w = t.waitingOn!
  return { waitingOn: { ...w, nudges: (w.nudges ?? 0) + 1, lastNudgeAt: now.toISOString() }, dueAt: defaultNudge(now).toISOString(), timed: false }
}
