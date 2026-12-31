/**
 * V1.02 : « Débuter la guitare » n'est pas une tâche : on ne le coche pas un mardi soir. C'est au minimum un projet,
 * et ses étapes sont les tâches. Fichier léger : la règle sert aux conseils, à la lecture locale et à l'IA.
 */
import { stripAccents, tokenize } from '../../lib/text'
import { stripWake, type Command } from './parse'

const flat = (s: string) => stripAccents(s.toLowerCase()).replace(/œ/g, 'oe').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()

/** Apprendre ou progresser : la suite de la phrase est le domaine. */
const LEARN = /^(?:(?:re)?(?:apprendre|debuter|maitriser|progresser|devenir)\s+\S|(?:me |se )(?:re)?mettre (?:a|aux?)\s+(?!(?:travail|lit|jour|table|calme|l'abri|l'aise|place)\b)\S|(?:me |se )(?:re)?lancer (?:dans|en|a|aux?)\s+\S|(?:me |se |m'|s')(?:initier|former|perfectionner|ameliorer)\s+(?:a|aux?|en|dans|sur)\s+\S)/
/** « Commencer » se dit aussi d'un rapport : seulement devant une pratique. */
const START = /^(?:re)?(?:commencer|demarrer|attaquer|reprendre)\s+(?:a |par )?(?:(?:l'|le |la |les |l')\s*)?(?:apprentissage|guitare|piano|violon|batterie|basse|ukulele|saxo\w*|solfege|chant|musique|dessin|dessiner|peinture|aquarelle|poterie|ceramique|couture|tricot|crochet|photo\w*|yoga|pilates|muscu\w*|sport|course a pied|running|natation|escalade|danse|boxe|judo|karate|tennis|padel|velo|echecs|jardinage|potager|menuiserie|bricolage|cuisine|patisserie|code|programmation|langue des signes|anglais|espagnol|italien|allemand|portugais|japonais|chinois|coreen|arabe|russe|finnois|meditation)\b/
/** Un but qui prend des mois. */
const AIM = /^(?:(?:preparer|courir|faire|finir)\s+(?:un |le |mon |une )?(?:premier )?(?:semi[- ]?marathon|marathon|triathlon|ironman|trail)\b|ecrire\s+(?:un|mon|une)\s+(?:premier )?(?:livre|roman|bd|scenario)\b|(?:lancer|monter|creer|ouvrir)\s+(?:mon|ma|une?)\s+(?:propre )?(?:entreprise|boite|activite|boutique|podcast|blog|chaine|association|marque|restaurant)\b)/
/** Ce qui s'apprend en une fois, pour une échéance : un texte, une leçon, un code… et « apprendre que », « apprendre à Paul ». */
const ONCE = /^(?:apprendre|maitriser)\s+(?:par coeur\b|que\b|qu'|si\b|(?:l'|le |la |les |mon |ma |mes |son |sa |ses |un |une |des |ce |cet |cette |ces )?(?:\w+ )?(?:lecons?|cours|chapitres?|textes?|poemes?|poesies?|repliques?|roles?|discours|presentation|vocabulaire|verbes?|tables?|codes?|numeros?|paroles|fiches?|definitions?|formules?|resultats?|nouvelles?|horaires?|adresses?|noms?|prenoms?|films?|series?|restos?|restaurants?|albums?|expos?\w*|quartiers?|villes?|livres?)\b)/

/** Le titre nomme un apprentissage ou un but de fond, qu'aucune séance ne termine. */
export function isUndertaking(title: string): boolean {
  const t = flat(title).replace(/^(?:il faut (?:que je )?|je (?:veux|voudrais|dois) |j'aimerais )/, '')
  if (t.length > 90 || ONCE.test(t)) return false
  // « Apprendre à Paul à nager » : c'est lui qui apprend. Un prénom se voit à sa majuscule.
  if (/^\s*apprendre\s+[àa]\s+\p{Lu}/iu.test(title) && /\s[àa]\s+\p{Lu}\p{Ll}/u.test(title)) return false
  return LEARN.test(t) || START.test(t) || AIM.test(t)
}

const EXPLICIT = /\b(?:taches?|to-?do|rappels?|rappelle|seances?)\b/
const FAR = 21 * 86_400_000

/**
 * Une tâche qui est en fait un projet devient un projet. Elle reste une tâche quand elle a un moment (« apprendre la
 * guitare samedi » : une séance), un rappel, un projet déjà, ou quand la phrase dit elle-même « tâche ».
 */
export function asProject(c: Command, said: string, now: Date): Command {
  if (c.kind !== 'task' || c.thread || c.projectId || c.newProject || c.dueAt || c.alarm || c.followUpMin || c.durationMin || c.waitingOn) return c
  if (EXPLICIT.test(flat(said)) || !isUndertaking(stripWake(c.title))) return c
  // Une date limite proche se tient comme une tâche ; lointaine, c'est la fin du projet
  if (c.hardDeadline && Date.parse(c.hardDeadline) - now.getTime() < FAR) return c
  return { kind: 'project', name: c.title, ...(c.hardDeadline ? { targetDate: c.hardDeadline } : {}), ...(c.details ? { description: c.details } : {}) }
}

/** « Guitare » contient déjà « Débuter la guitare ». Rien ne correspond : undefined. */
export function projectFor<T extends { name: string }>(projects: T[], title: string): T | undefined {
  const words = new Set(tokenize(title))
  return projects.find((p) => flat(p.name) === flat(title)) ?? projects.find((p) => { const w = tokenize(p.name); return w.length > 0 && w.every((x) => words.has(x)) })
}
