/**
 * Demande de conseil (V1.02) : « par où commencer ? », « dans quel ordre ? », « quel film ce soir ? », « des idées pour… ».
 * Elle attend un avis, jamais une action : elle ne passe donc pas par le chemin des commandes.
 * Fichier léger (chargé au démarrage) ; la réponse elle-même est dans advice.ts.
 */
import { stripAccents, tokenize } from '../../lib/text'
import { unexplained } from './gate'

const plain = (t: string) => stripAccents(t.toLowerCase()).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()

/** Le début d'un ordre : « ajoute ce resto à mes recos », « note : conseils pour… ». */
const ORDER = /^(?:r?ajoute|mets?|note|cree|rappelle|range|garde|classe|enregistre|sauvegarde|supprime|efface|enleve|retire|coche|reporte|decale|deplace|renomme|retiens|partage|envoie|fusionne|regroupe|reunis|resume|relis|lis|ouvre|nouve(?:au|lle)|liste)r?\b/
/** Sa journée, ses tâches, son agenda : l'app y répond déjà. */
const DAY = /\b(?:taches?|journee|planning|agenda|calendrier|creneaux?|retards?|priorites?|e-?mails?|rendez|rdv|focus)\b/
const LEARN = '(?:commencer|debuter|apprendre|progresser|m\'ameliorer|(?:re)?mettre (?:a|au|aux)\\b|me lancer|m\'y (?:re)?mettre)'
/** Ce qu'on fait d'une chose gardée. */
const ENJOY = '(?:regarder|voir|lire|ecouter|cuisiner|manger|boire|offrir|visiter|dessiner|essayer|tester|choisir|jouer)'

const ASKS: RegExp[] = [
  /\b(?:conseille|recommande|suggere)[rz]?[- ](?:moi|nous)\b/,
  /\b(?:me|nous) (?:conseiller|recommander|suggerer)\b/,
  /\b(?:tu|vous) (?:me |nous |m'en |m'y )?(?:conseille|recommande|suggere|propose|commencerai|choisirai|prendrai|ferai)\w*/,
  /\b(?:conseille|recommande|suggere|commencerai|choisirai)\w*[- ]tu\b/,
  /\bpar (?:quoi|ou|lequel|laquelle|quel\w* \w+)\b.{0,24}\bcommenc/,
  /\bcommenc\w* par (?:quoi|ou|lequel|laquelle|quel)/,
  /\b(?:dans |en )?quels? (?:est le )?(?:meilleur |bon )?ordres?\b/,
  new RegExp(`\\bcomment\\b.{0,40}\\b${LEARN}`),
  new RegExp(`\\baide[- ](?:moi|nous) a (?:mieux )?(?:choisir|decider|${LEARN})\\b`),
  new RegExp(`\\b(?:quel(?:le)?s?(?: [\\w'-]+){1,4}?|lequel|laquelle|quoi|que) ${ENJOY}\\b`),
  new RegExp(`\\bqu'est[- ]ce qu(?:e |')(?:je|on|nous) (?:peux|peut|pourrais|pourrait|pourrions) ${ENJOY}\\b`),
  /\b(?:je|on|nous) (?:mange|regarde|lis|lit|cuisine|ecoute|visite|offre|dessine)\w* quoi\b/,
  /\bcomment (?:je (?:peux |dois )?)?m'y (?:prendre|retrouver)|\ba m'y retrouver\b|\b(?:facon|maniere|moyen) (?:de |d')(?:apprendre|commencer|debuter|progresser)/,
  /\b(?:propose|proposer|suggere|suggerer|donne|donner|fais|faire|trouve|trouver)(?:[- ](?:moi|nous))? (?:une? |des |le |la )(?:petite? |bonn?e? )?(?:menus?|recettes?|parcours|programme|seances? de|ordre|films?|series?|livres?|podcasts?|restos?|exercices?|playlist|sorties?|activites?)\b/,
  /\b(?:t'aurais|tu aurais|tu n'aurais|t'as) pas une? /,
  /\bquel(?:le)?s? (?:sont |est )?(?:les? |la )?(?:meilleur|mieux)/,
  /\bquel(?:le)?s? (?!taches?)[\w'-]+ faire (?:pour|avec|a|en|au)\b/,
  /\bqu'est[- ]ce qu(?:e |')(?:je|on) (?:peut|peux|pourrait|pourrais) (?:faire|voir) (?:a|en|au|aux|avec|autour)\b/,
  /\bdu plus (?:facile|simple) au plus\b/,
  /\b(?:donne|trouve|propose|file)[- ](?:moi|nous) (?:\w+ ){0,2}idees?\b/,
  /^(?:(?:des|une|d'autres|quelques) )idees?\b|\b(?:tu as|t'as|as[- ]tu|tu aurais|aurais[- ]tu|il me faut|besoin d|je cherche|je voudrais) ?(?:une |des |d'|d')?idees?\b|,? une idee (?:de|d'|pour)\b/,
  /\b(?:tu as|t'as|as[- ]tu|tu aurais|aurais[- ]tu|donne[- ]moi|il me faut|besoin|je cherche|je voudrais|j'aimerais)\b.{0,16}\b(?:conseils?|recos?|recommandations?|suggestions?)\b/,
  /\bque (?:faire|voir|visiter|manger) (?:a|en|au|aux|dans|sur|autour)\b (?!premier|cas|attendant|priorite)/,
]
/** « Crée-moi un programme pour apprendre… » : un ordre par la forme, un conseil sur le fond. */
const PROGRAM = new RegExp(`\\b(?:plan|parcours|programme|methode) (?:pour|afin de|de quoi) (?:mieux |bien )?(?:me |m')?${LEARN}|\\bprogramme (?:de sport|d'entrainement|d'apprentissage)\\b`)
const TALK = new Set(tokenize('commencer commence conseiller conseille conseillerais recommander recommandes suggérer suggères proposer choisir aide aider idée idées conseils recos recommandations dans quel ordre meilleur bon débuter ferais prendrais jarvis souhaite voudrais aimerais'))

const REFINE = /^(?:plutot|et |mais |non[ ,]|sans |avec |plus |moins |pas |autre|d'autres?|une? autre|c'est trop|en fait|seulement|juste|j'ai (?:que|deja|pas|seulement|juste|\d)|je (?:n'ai|connais|prefere|prefererais|suis (?:debutant|deja|plutot|nul|tout|seul|vegeta|vegan))|la \d|le \d|l'etape \d)|\b\d+ ?(?:min|minutes|€|euros)\b/
const OTHER = /^(?:faut|il faut|je dois|j'ai fait|je vais|[a-z]+(?:er|ir|re) )/
/**
 * La suite d'un conseil : « plutôt plus court », « j'ai déjà fait la 2 », ou la réponse à la question de Jarvis.
 * Une vraie nouvelle demande (« ajoute du lait », « appeler le plombier ») n'en est pas une.
 */
export function refinesAdvice(said: string, last: { at: string; advice?: unknown; clarify?: { answered?: string } } | undefined, now: Date): boolean {
  if (!last?.advice || now.getTime() - Date.parse(last.at) > 30 * 60_000 || said.length > 200 || /https?:/i.test(said)) return false
  const t = plain(said).replace(/^jarvis\b[\s,:!.-]*/, '')
  const body = t.replace(/^(?:et|mais|non|en fait|plutot)[ ,]+/, '')
  if (!body || DAY.test(body) || ORDER.test(body) || OTHER.test(body)) return false
  return REFINE.test(t) || Boolean(last.clarify && !last.clarify.answered && !/\?\s*$/.test(said))
}

/** La phrase demande un avis sur un sujet (et pas une action, ni l'emploi du temps). */
export function asksAdvice(said: string): boolean {
  if (/https?:\/\//i.test(said)) return false
  const t = plain(said).replace(/^(?:ok |hey |dis )?jarvis\b[\s,:!.-]*/, '').replace(/^(?:est-ce que )?(?:tu peux|tu pourrais|peux-tu|pourrais-tu) /, '')
  if (!t || DAY.test(t) || /^pourquoi\b|\btu (?:m'as|m'avais) /.test(t)) return false
  const program = PROGRAM.test(t) && /^(?:fais|fait|cree|prepare|propose|donne|trouve|il me faut|j|un |une )/.test(t)
  if (!program && ORDER.test(t) && !/\bdu plus (?:facile|simple) au plus\b/.test(t)) return false
  // « idée cadeau pour Paul : un tablier » donne une idée, elle n'en demande pas
  if (/^[^?]{3,60} : \S/.test(t.replace(/ ?\(precision : .*$/, '')) && !/\?/.test(t)) return false
  if (!program && !ASKS.some((re) => re.test(t))) return false
  // Sans sujet (« par quoi je commence ? ») : c'est la journée, pas un conseil
  return unexplained(t).some((w) => !TALK.has(w))
}
