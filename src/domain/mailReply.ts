/**
 * Réponse à un e-mail (V0.36) : Jarvis rédige un brouillon court dans le ton de l'expéditeur,
 * tu le retouches, puis l'app Mail l'envoie (le Cockpit n'envoie jamais rien lui-même).
 * Après l'envoi, l'e-mail passe « En attente de réponse » : il revient seul s'il reste sans réponse.
 */
import type { AiEndpoint } from './jarvis/ai'
import { aiText } from './jarvis/notesAi'
import { senderName, type MailMsg } from './mail'

const REPLY_SYSTEM = `Tu rédiges en français la réponse à un e-mail reçu, pour que son destinataire n'ait plus qu'à la relire et l'envoyer.
Règles : le texte seul de la réponse, sans objet, sans markdown, sans signature de nom (finis par une formule courte).
Tutoie si l'expéditeur tutoie, sinon vouvoie. 3 à 8 lignes, direct et cordial. Réponds à chaque question posée.
Si une consigne est donnée, elle prime. N'invente ni date, ni montant, ni engagement : laisse "[à compléter]" à la place.
Ne recopie aucun code à usage unique, mot de passe ou numéro de carte présent dans l'e-mail.
Si des « Créneaux libres réels » sont fournis et que l'e-mail ou la consigne parle de se voir, d'un appel ou d'un rendez-vous, propose 2 ou 3 de ces créneaux tels quels (jamais d'autres).`

/** Adresse à qui répondre : celle entre chevrons, sinon le texte s'il ressemble à une adresse. */
export function replyAddress(from: string): string | null {
  const m = from.match(/<([^<>\s]+@[^<>\s]+)>/) ?? from.match(/([^\s<>"]+@[^\s<>"]+\.[a-z]{2,})/i)
  return m ? m[1] : null
}

/** Ces expéditeurs n'attendent pas de réponse (robots, newsletters). */
export function canReply(msg: Pick<MailMsg, 'from' | 'cat'>): boolean {
  const addr = replyAddress(msg.from)
  return !!addr && msg.cat !== 'newsletter' && !/^(no-?reply|ne-?pas-?repondre|notifications?|mailer-daemon|bounce)/i.test(addr)
}

export function replySubject(subject: string): string {
  return /^(re|rép|réf)\s*:/i.test(subject.trim()) ? subject.trim() : `Re: ${subject.trim()}`
}

/** Lien qui ouvre l'app Mail avec la réponse prête (destinataire, objet, texte). */
export function replyMailto(msg: Pick<MailMsg, 'from' | 'subject'>, body: string): string | null {
  const to = replyAddress(msg.from)
  if (!to) return null
  return `mailto:${encodeURIComponent(to).replace(/%40/g, '@')}?subject=${encodeURIComponent(replySubject(msg.subject))}&body=${encodeURIComponent(body)}`
}

/** Sans IA (hors ligne, budget atteint) : une trame à compléter plutôt qu'un échec. */
export function localReply(msg: Pick<MailMsg, 'from'>, hint = ''): string {
  const first = senderName(msg.from).split(/\s+/)[0]
  const hello = first && !/@/.test(first) ? `Bonjour ${first},` : 'Bonjour,'
  return `${hello}\n\n${hint.trim() ? `${hint.trim().replace(/^./, (c) => c.toUpperCase())}` : '[à compléter]'}\n\nBelle journée,`
}

/** V0.49 : l'e-mail ou la consigne parle de se voir, d'un appel ou d'un rendez-vous. */
export const wantsMeeting = (s: string) => /\b(rendez[- ]vous|rdv|cr[ée]neaux?|dispos?|disponibilit|se voir|rencontr|un appel|s'appeler|call|visio|r[ée]union|caler un|quand (?:es-tu|êtes-vous|seriez-vous|serais-tu) (?:dispo|libre))/i.test(s)

export async function draftReply(ep: AiEndpoint | null, msg: Pick<MailMsg, 'from' | 'subject'>, text: string, hint = '', fetchImpl?: typeof fetch, slots: string[] = []): Promise<{ text: string; ai: boolean }> {
  if (ep) {
    try {
      const free = slots.length && wantsMeeting(`${msg.subject} ${text} ${hint}`) ? `\nCréneaux libres réels : ${slots.join(' ; ')}` : ''
      const user = `E-mail de ${senderName(msg.from)}, objet « ${msg.subject} » :\n"""\n${text.slice(0, 6000)}\n"""${hint.trim() ? `\nConsigne pour la réponse : ${hint.trim().slice(0, 400)}` : ''}${free}`
      const out = await aiText(ep, REPLY_SYSTEM, user, { tier: 'fast', feature: 'reponse-mail', maxTokens: 700, fetchImpl })
      if (out) return { text: out.replace(/^```\w*\n?|\n?```$/g, '').trim(), ai: true }
    } catch { /* trame locale */ }
  }
  return { text: localReply(msg, hint), ai: false }
}
