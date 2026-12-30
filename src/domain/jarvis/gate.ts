/**
 * Qui décide : une règle de l'iPhone ou l'IA ? (V0.56)
 *
 * Les règles reconnaissaient un bout de phrase et répondaient pour toute la phrase : « que faire si on rate le bus ? »
 * donnait la première tâche du jour, « … en lien avec la v12 ? » cherchait le mot « v12 » et concluait « je ne trouve rien ».
 * Désormais, quand l'IA est là, une règle n'a le dernier mot que si elle explique TOUTE la phrase. Sinon, c'est l'IA.
 * Sans réseau ou sans IA, les règles répondent comme avant.
 */
import { stem, stripAccents } from '../../lib/text'
import type { Command } from './parse'

const plain = (t: string) => stripAccents(t.toLowerCase()).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()

/** Une condition, une raison, une exception, une comparaison, un avis sur ce que Jarvis a fait : il faut comprendre. */
const NUANCE = /\b(?:si|mais|parce|car|sauf|sinon|puisque|pourquoi|comment|autour|entre|assez|plutot|sans|vraiment|bien|afin|depuis|pendant|et|ou bien|semaine (?:prochaine|derniere|passee|d'apres))\b|\b(?:tu as|t'as|as[- ]tu|tu avais)\b/

/** Les mots des questions courantes : la réponse locale les couvre. */
const ASKED = new Set((
  'quoi que qui quel quelle quels quelles quand combien est ce sont suis ai as avons avez ont etait sera serons fait faire fais faut doit dois devons reste encore '
  + 'mon mes moi nous notre nos tu toi vous elle ils elles cette ces cet les des une aux sur dans par pour avec plus tout tous toute toutes '
  + 'jarvis stp merci dis donne montre affiche trouve cherche propose '
  + 'agenda programme planning plan planifie organise journee prevu prevue prevues prevus chose choses rendez rdv '
  + 'retard oublie traine derape derive depasse priorite important importante commence commencer '
  + 'bilan revue recap resume hebdo tache taches projet projets suivi suivis serie series avancement etat point '
  + 'creneau creneaux plage libre libres besoin bloque heure heures min minute minutes demi quart temps focus pomodoro pomodoros '
  + 'dort dormir nuit hotel logement passe reserver reservation reservations restantes attente voyage depart partir part fin retour rentre arrive etape '
  + 'jour jours semaine semaines mois annee aujourd hui demain apres hier matin matinee midi soir avant prochain prochaine '
  + 'lundi mardi mercredi jeudi vendredi samedi dimanche janvier fevrier mars avril mai juin juillet aout septembre octobre novembre decembre'
).split(' ').map(stem))

const words = (t: string) => plain(t).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !/^\d+(?:h\d*|min)?$/.test(w)).map(stem)

/** Les mots de la phrase que ni la question type, ni la réponse n'expliquent. */
export function unexplained(text: string, answer = ''): string[] {
  const known = new Set(words(answer))
  return words(text).filter((w) => !ASKED.has(w) && !known.has(w) && ![...known].some((k) => w.length >= 5 && k.length >= 5 && (k.startsWith(w) || w.startsWith(k))))
}

/** La réponse trouvée sur l'iPhone répond-elle à toute la question ? */
export function coversQuestion(question: string, a: { text: string; intent: string; items: Array<{ label: string }>; actions: Array<{ label: string }> }): boolean {
  // Une recherche par mots n'est jamais une réponse quand l'IA peut lire
  if (a.intent === 'about') return false
  const t = plain(question).replace(/^et\s+/, '').replace(/\bet demie?\b/g, '')
  if (NUANCE.test(t)) return false
  return !unexplained(question, [a.text, ...a.items.map((i) => i.label), ...a.actions.map((x) => x.label)].join(' ')).length
}

/** Ce qui se recopie tel quel, ou ne dépend que d'un mot. */
const VERBATIM = new Set<Command['kind']>(['note', 'remember', 'cancelLast'])
const COMMAND_NUANCE = /\b(?:si|mais|parce|car|sauf|sinon|puisque|plutot|sans|avec|autour|afin|depuis|pas|avant d[e']|apres|ce qu'il)\b/

/** Un ordre simple (« déplace la banque à lundi ») : appliqué tout de suite, sans appel à l'IA. */
export function plainCommand(text: string, cmd: Pick<Command, 'kind'>): boolean {
  if (VERBATIM.has(cmd.kind)) return true
  const t = plain(text).replace(/\bapres[- ]demain\b|\bapres[- ]midi\b/g, ' ')
  return !COMMAND_NUANCE.test(t) && t.split(' ').length <= 16
}

/**
 * V0.91 : la phrase ne demande qu'une chose. « Demain on part à 9h aux cascades. Supprime la randonnée. » en demande deux :
 * une règle qui n'en lit qu'un bout retirait les cascades. « Tout ce qui concerne… » vise plusieurs moments : pareil.
 */
export function oneRequest(text: string): boolean {
  const t = plain(text)
  if (t.split(/[.!?;\n]+\s+/).filter((s) => s.split(' ').length >= 2).length > 1) return false
  if (/\btou(?:t|te|s|tes)\b/.test(t.replace(/\b(?:du tout|tout de suite|tout a fait)\b/g, ' '))) return false
  const removes = /\b(?:supprime|enleve|retire|annule|oublie|saute)[rz]?\b/.test(t)
  const others = /\b(?:ajoute|rajoute|mets|met|cree|decale|deplace|repousse|avance|remplace|note|rappelle|corrige)[rz]?\b/.test(t)
  const leaves = /\b(?:part|pars|partons|partira|va|vais|allons|commence|arrive|est|sera)\b.{0,30}?\ba \d{1,2} ?h/.test(t)
  if (removes && (others || leaves)) return false
  return !/\b(?:et|puis|ensuite)\s+(?:aussi\s+)?(?:ajoute|rajoute|mets|cree|decale|deplace|repousse|supprime|enleve|retire|annule|note|rappelle)[rz]?\b/.test(t)
}

/** « Tu as bien créé les événements ? » : on demande de vérifier, surtout pas de recommencer. */
export const asksToCheck = (text: string): boolean => /\b(?:tu as|t'as|as[- ]tu|tu avais|avais[- ]tu|pourquoi)\b/.test(plain(text))
