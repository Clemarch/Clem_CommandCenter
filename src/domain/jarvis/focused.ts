/**
 * Jarvis V0.18 : comprendre ce qu'on demande SUR un objet précis.
 *
 * Quand une tâche ou une note est citée (@), ouverte à l'écran, ou nommée quelque part dans la phrase,
 * l'intention peut être n'importe où : « On ne sait pas encore ce qu'on fera là-bas, tu peux supprimer »,
 * « pas nécessaire pour l'instant », « décale à lundi et mets-la en urgent », « c'est bon je l'ai fait ».
 * Ici, on lit l'intention dans toute la phrase (pas seulement le premier mot), et on l'applique à la cible.
 *
 * Règle d'or : une phrase qui parle d'un objet existant ne crée JAMAIS une nouvelle tâche avec la phrase en titre.
 */
import type { Command, Ctx, TaskPatch } from './parse'
import { bestMatch, daysOf, findTaskByWords, durationIn, findList, findProject, levels, parseEvery } from './parse'
import { findDate } from './dates'
import { stripAccents, tokenize } from '../../lib/text'

export interface Target { type: 'task' | 'note' | 'project' | 'listItem'; id: string; label: string; auto?: boolean }

export type Intent =
  | { kind: 'delete' }
  | { kind: 'later' }
  | { kind: 'complete' }
  | { kind: 'snooze'; to: string }
  | { kind: 'edit'; patch: TaskPatch }
  | { kind: 'toNote' }
  | { kind: 'toList'; listId: string }
  | { kind: 'focus'; minutes?: number }
  | { kind: 'format' }

const simple = (s: string) => stripAccents(s.toLowerCase()).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)
const clean = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,:;.-]+|[\s,:;.!?-]+$/g, '').trim()

/** Verbes et tournures qui veulent dire « supprime » (n'importe où dans la phrase). */
const DELETE = /\b(?:supprim\w*|efface\w*|vire[rz]?|virer|degage\w*|jette\w*|elimine\w*|bazarde\w*|laisse(?:r|z)? tomber|a la poubelle|poubelle|annule(?:r|z)? (?:la|cette|ce|le) (?:tache|truc|rappel)|ne sert (?:plus )?a rien|sert a rien|on s'en fiche|on oublie|oublie(?:r|z)?(?:[- ](?:la|le|ca|les))?\b(?! (?:pas|de)))/
/** « pas nécessaire », « plus besoin » : sans verbe de suppression, ça dépend de « pour l'instant ». */
const NOT_NEEDED = /\b(?:pas (?:la peine|necessaire|besoin|utile|indispensable|prioritaire)|plus (?:necessaire|besoin|utile|d'actualite|a jour)|n'est plus (?:necessaire|utile|d'actualite|valable)|inutile|caduque?|obsolete)\b/
const FOR_NOW = /\b(?:pour (?:l'instant|le moment|l'heure|maintenant)|pas (?:maintenant|tout de suite|encore|pour (?:aujourd'hui|tout de suite))|plus tard|un autre jour|on verra|en attente|en pause|mets? (?:de cote|en pause))\b/
const COMPLETE = /(?:^|\b)(?:c'?est (?:fait|bon|regle|fini|termine|ok|reserve|paye|envoye|achete)|deja (?:fait|regle|reserve|paye)|fait(?: !)?$|j'ai (?:fini|fait|termine|reserve|achete|appele|paye|envoye|pris|reussi|regle|commande|recu)|je l'ai (?:fait|fini|reserve|achete|appele|paye|envoye|regle|commande)|termine[e]?\b|coche\w*|valide\w*|marque[- ](?:la|le)? ?(?:comme )?(?:faite?|terminee?)|done)\b/
const SNOOZE_VERB = /\b(?:report\w*|decal\w*|repouss\w*|deplace\w*|recul\w*|remet\w*|remets|glisse\w*|bascule\w*|avance\w*)\b/
const RENAME = /(?:renomme\w*|rebaptise\w*|change(?:r|z)? (?:le )?(?:titre|nom)|appelle[- ](?:la|le)|intitule\w*)(?:\s+(?:en|par|pour|comme))?\s*:?\s+(.+)$/i
/** Consigne de style sur un titre (« plus court », « succinct », « clair », « il doit être… ») : à réécrire, pas à recopier. */
export const STYLE_ASK = /^(?:le |la |l'|les )?(?:fil|tache|note|titre|projet|nom)\b|\b(?:il|elle|ca|le titre|le nom) doit\b|\b(?:doit etre|qu'il soit|qu'elle soit|de facon|de maniere|pour qu'?il|pour qu'?elle|plus (?:court|clair|simple|precis|concis|lisible|actionnable)|succinct\w*|concis\w*|clair\w*|efficace\w*|actionnable\w*|percutant\w*|propre\w*|mieux|reformul\w*|resum\w*)\b/
const FOCUS = /\b(?:focus|pomodoro|concentr\w*|session de travail)\b/
const TO_NOTE = /\b(?:en note|une note|transforme\w* en note|passe\w* en note|garde[- ]la en note)\b/
const THREAD_ON = /\ben (?:fil|sujet de fond)(?: continu)?\b/
const FORMAT = /\b(?:mets?[- ](?:la|le)? ?en forme|mise en forme|structure\w*|rends?[- ](?:la|le)? ?(?:plus )?lisible)\b/
const DETAILS = /(?:ajoute\S*|note\S*|pr[ée]cise\S*|mets?|rajoute\S*|compl[eè]te\S*)\s+(?:dans |aux |en |[aà] )?(?:les |la )?(?:d[ée]tails?|description|infos?|commentaires?|pr[ée]cisions?)\s*:?\s*(.+)$/i
const DETAILS_AFTER = /^(?:d[ée]tails?|infos?|pr[ée]cision)\s*:\s*(.+)$/i

const DURATION = /\b(?:ca (?:prend|dure|va prendre|demande)|(?:il|ca) (?:me )?faut|duree(?: de| :)?|prevoi[rst]|compte[rz]?|ca me prend|temps(?: estime)?(?: de| :)?)\s*:?\s*(?:environ |a peu pres |genre |une? )?(\d+(?:[.,]\d+)?|une|un|demi)?\s*(h(?![a-z])|heures?|min\b|mn\b|minutes?|demi-heure|quart d'heure)\s*(\d{1,2})?/

/** « ça prend 1h30 » → 90 ; rien de reconnu → undefined. */
export function durationOf(s: string): number | undefined {
  const m = DURATION.exec(s)
  if (!m) return undefined
  const unit = m[2]
  if (unit === 'demi-heure') return 30
  if (unit === "quart d'heure") return 15
  const n = !m[1] || m[1] === 'un' || m[1] === 'une' ? 1 : m[1] === 'demi' ? 0.5 : Number(m[1].replace(',', '.'))
  const min = /^h|heure/.test(unit) ? n * 60 + (m[3] ? Number(m[3]) : 0) : n
  return min >= 5 && min <= 600 ? Math.round(min / 5) * 5 : undefined
}

/** Toutes les intentions lisibles dans la phrase (plusieurs possibles : « décale à lundi et mets-la en urgent »). */
export function detectIntents(raw: string, ctx: Ctx, now: Date = new Date(), targetType: Target['type'] = 'task'): Intent[] {
  const text = raw.replace(/[’‘]/g, "'").trim()
  const s = simple(text)
  if (!s) return []
  const out: Intent[] = []

  // Détails : « ajoute aux détails : code 1234 » (le reste de la phrase est le contenu, rien d'autre à lire)
  const dm = text.match(DETAILS) ?? text.match(DETAILS_AFTER)
  if (dm && targetType === 'task') return [{ kind: 'edit', patch: { addDetails: clean(dm[1]) } }]
  // Renommer : le nouveau titre est la fin de la phrase
  const rm = text.match(RENAME)
  // V0.24 : « renomme-le, il doit être court et clair » est une consigne de style, pas un titre : Claude réécrit
  if (rm && targetType !== 'listItem' && STYLE_ASK.test(simple(rm[1]))) return []
  if (rm && targetType !== 'listItem') return [{ kind: 'edit', patch: { title: cap(clean(rm[1].replace(/^["«\s]+|["»\s]+$/g, ''))) } }]

  // Durée : « ça prend 2h », « durée 45 min », « prévois 1h30 » (V0.19)
  const dur = durationOf(s)
  if (dur && targetType === 'task') return [{ kind: 'edit', patch: { durationMin: dur } }]
  // Relance, sonnerie : « enlève la relance » ne veut pas dire « supprime la tâche »
  const reminderOff = /\b(?:enleve\w*|retire\w*|supprim\w*|annule\w*|coupe\w*|sans)\s+(?:la |le |les |l')?(relances?|rappels?|sonneries?|alarmes?|reveils?)\b/.exec(s)
  if (reminderOff && targetType === 'task') {
    return [{ kind: 'edit', patch: /^(relance|rappel)/.test(reminderOff[1]) ? { followUpMin: null } : { alarm: false } }]
  }
  const relance = /\b(?:relance|rappel)\w*\s*(?:de |dans |toutes les |apres )?(\d{1,3})\s*(?:min|mn)/.exec(s)
  const patch: TaskPatch = {}
  if (relance && targetType === 'task') patch.followUpMin = Math.max(1, Math.min(240, Number(relance[1])))
  if (/\b(?:sonnerie|alarme|reveil|qui sonne)\b/.test(s) && !reminderOff && targetType === 'task') patch.alarm = true

  // Suppression explicite, ou « pas nécessaire » sans « pour l'instant »
  const del = DELETE.test(s) && !/\b(?:ne|n') ?(?:la |le )?(?:supprime|efface)\w* pas\b|\bpas (?:la |le )?supprim/.test(s)
  const notNeeded = NOT_NEEDED.test(s)
  const forNow = FOR_NOW.test(s)
  if (del) return [{ kind: 'delete' }]
  if (notNeeded && !forNow) return [{ kind: 'delete' }]

  if (COMPLETE.test(s) && !/\b(?:pas (?:encore )?(?:fait|fini|termine)|rien fait)\b/.test(s)) return [{ kind: 'complete' }]

  if (TO_NOTE.test(s) && targetType === 'task') return [{ kind: 'toNote' }]
  if (FORMAT.test(s) && targetType === 'note') return [{ kind: 'format' }]

  // Niveaux : « urgent », « critique », « pas pressé », « secondaire »
  if (targetType === 'task') {
    if (/\b(?:pas (?:si |tres )?(?:presse|urgent)e?|rien ne presse|aucune urgence)\b/.test(s)) patch.urgency = 0
    if (/\b(?:pas (?:si |tres )?important|secondaire|accessoire|mineur)e?\b/.test(s)) patch.importance = 0
    const lv = levels(text.replace(/\bpas (?:si |très |tres )?(?:pressée?|urgente?|importante?)\b/gi, ' '))
    if (lv.importance !== undefined && patch.importance === undefined) patch.importance = lv.importance
    if (lv.urgency !== undefined && patch.urgency === undefined) patch.urgency = lv.urgency
    if (/\b(?:priorite (?:absolue|max(?:imale)?|numero 1|n ?1)|top priorite|au max|max(?:imum)? (?:d'importance|d'urgence)|ultra prioritaire)\b/.test(s)) { patch.importance = 3; patch.urgency = 3 }
    else if (/\bprioritaire\b/.test(s) && patch.importance === undefined && !/pas prioritaire/.test(s)) patch.importance = 2
    if (THREAD_ON.test(s)) patch.thread = true
    const ev = parseEvery(text)
    if (ev.every) {
      if (patch.thread) patch.nudgeEveryDays = daysOf(ev.every)
      else patch.recurrence = { every: ev.every.n, unit: ev.every.unit }
    }
  }

  // Projet : « dans le projet Vietnam », « sors-la du projet »
  if (/\b(?:sors?|retire\w*|enleve\w*)\b.*\bdu projet\b|\bhors (?:du )?projet\b/.test(s)) patch.projectId = null
  else {
    const pm = text.match(/\b(?:dans|au|vers|avec|sous|pour) (?:le )?(?:projet|dossier)\s+(.+?)(?:[,.;!?]|\s+et\s|$)/i)
    if (pm) { const p = findProject(pm[1], ctx); if (p) patch.projectId = p.id }
  }

  // Liste : « range-la dans les courses »
  if (targetType === 'task') {
    const lm = text.match(/\b(?:range\w*|mets?|deplace\w*|bouge\w*|passe\w*|transfere\w*)[- ]?(?:la|le|les)?\s+(?:dans|sur|vers|aux?)\s+(?:la liste\s+(?:de |des |du )?|ma liste\s+(?:de |des |du )?|les |le )?(.+?)(?:[,.;!?]|$)/i)
    if (lm && patch.projectId === undefined) { const l = findList(lm[1], ctx); if (l) out.push({ kind: 'toList', listId: l.id }) }
  }

  // Date : « décale à lundi », « pour demain 18h », « avant vendredi » (deadline), « plus tard », « d'une heure »
  if (targetType === 'task' && !out.length) {
    const d = findDate(text, now)
    if (/\bd'une heure\b|\bdans une heure\b/.test(s) && SNOOZE_VERB.test(s)) out.push({ kind: 'snooze', to: '+1h' })
    else if (d?.deadline) patch.hardDeadline = d.date.toISOString()
    // « pour demain 18h », « plutôt jeudi », « décale à lundi » ; mais « appeler le garage demain » n'est pas un report
    else if (d && (SNOOZE_VERB.test(s) || tokenize(d.rest.replace(/\b(?:plut[ôo]t|pr[ée]vois|pr[ée]voir|cale[- ]?(?:la|le)?|mets?[- ](?:la|le)|fais[- ](?:la|le)|[àa] faire|pour|tu peux|stp)\b/gi, ' ')).length === 0)) out.push({ kind: 'snooze', to: d.date.toISOString() })
    else if (forNow || (SNOOZE_VERB.test(s) && !d)) out.push({ kind: patch.importance !== undefined || patch.urgency !== undefined ? 'later' : 'later' })
  }
  if (notNeeded && forNow && !out.some((x) => x.kind === 'later' || x.kind === 'snooze')) out.push({ kind: 'later' })

  if (FOCUS.test(s) && targetType === 'task') out.push({ kind: 'focus', minutes: durationIn(text).minutes })

  if (Object.keys(patch).length) out.unshift({ kind: 'edit', patch })
  return out
}

/** Traduit les intentions en commandes pour chaque cible. null : rien de sûr à faire. */
export function intentCommands(intents: Intent[], targets: Target[]): Command | null {
  const cmds: Command[] = []
  for (const t of targets) {
    for (const i of intents) {
      if (t.type === 'task') {
        switch (i.kind) {
          case 'delete': cmds.push({ kind: 'delete', target: { type: 'task', id: t.id } }); break
          case 'complete': cmds.push({ kind: 'complete', taskId: t.id }); break
          case 'later': cmds.push({ kind: 'snooze', taskId: t.id, to: 'later' }); break
          case 'snooze': cmds.push({ kind: 'snooze', taskId: t.id, to: i.to }); break
          case 'edit': cmds.push({ kind: 'edit', taskId: t.id, patch: i.patch }); break
          case 'toNote': cmds.push({ kind: 'toNote', taskId: t.id }); break
          case 'toList': cmds.push({ kind: 'toList', taskId: t.id, listId: i.listId }); break
          case 'focus': cmds.push({ kind: 'focusStart', taskId: t.id, ...(i.minutes ? { minutes: i.minutes } : {}) }); break
        }
      } else if (t.type === 'note') {
        if (i.kind === 'delete') cmds.push({ kind: 'delete', target: { type: 'note', id: t.id } })
        else if (i.kind === 'format') cmds.push({ kind: 'formatNotes', noteIds: [t.id] })
        else if (i.kind === 'edit' && i.patch.projectId !== undefined) cmds.push({ kind: 'moveNote', noteId: t.id, projectId: i.patch.projectId })
      } else if (t.type === 'listItem') {
        if (i.kind === 'delete') cmds.push({ kind: 'delete', target: { type: 'listItem', id: t.id } })
        else if (i.kind === 'complete') cmds.push({ kind: 'listCheck', itemId: t.id })
      }
    }
  }
  // Une tâche supprimée ou faite n'a pas besoin d'autres réglages
  const final = cmds.filter((c, _, all) => !(c.kind !== 'delete' && c.kind !== 'complete' && 'taskId' in c && all.some((o) => (o.kind === 'delete' && o.target.id === c.taskId) || (o.kind === 'complete' && o.taskId === c.taskId))))
  if (!final.length) return null
  return final.length === 1 ? final[0] : { kind: 'batch', commands: final }
}

/** Phrase + objets cités → commande, ou null (on laisse alors l'IA, puis on demande, sans jamais créer de tâche). */
export function parseFocused(text: string, targets: Target[], ctx: Ctx, now: Date = new Date()): Command | null {
  const usable = targets.filter((t) => t.type !== 'project')
  if (!usable.length) return null
  const type = usable.every((t) => t.type === usable[0].type) ? usable[0].type : 'task'
  return intentCommands(detectIntents(text, ctx, now, type), usable)
}

/**
 * La phrase s'adresse à Jarvis pour agir sur quelque chose (et ne doit pas devenir une tâche telle quelle).
 * « Supprimer mon compte Facebook » (infinitif en tête) reste une tâche ; « supprime-la », « tu peux supprimer »,
 * « pas nécessaire », « laisse tomber » sont des consignes.
 */
export function soundsLikeCommand(text: string): boolean {
  const s = simple(text)
  const asked = /\b(?:tu peux|tu pourrais|peux-tu|pourrais-tu|tu veux bien|merci de|stp|s'il te plait|jarvis|on peut|il faut la|il faut le)\b/.test(s)
  const imperative = /\b(?:supprime|efface|vire|degage|jette|elimine|annule|reporte|decale|repousse|coche|renomme)(?:[- ](?:la|le|les|moi|ca))?\b(?!r)/.test(s)
  const verb = DELETE.test(s) || SNOOZE_VERB.test(s) || RENAME.test(s) || /\b(?:coche\w*|modifie\w*|termine\w*)\b/.test(s)
  // Un verbe seul (« supprimer », « reporter ») : c'est une consigne, pas une tâche à faire
  const bare = /^(?:supprimer|effacer|reporter|decaler|cocher|terminer|annuler|virer)[\s.!]*$/.test(s)
  return imperative || bare || (asked && verb) || NOT_NEEDED.test(s) || /\b(?:laisse tomber|a la poubelle|on oublie|oublie[- ](?:la|le|ca))\b/.test(s)
}

/** Pronom qui renvoie à ce qu'on vient de voir (« supprime-la », « décale-le », « elle peut attendre »). */
export function refersBack(text: string): boolean {
  const s = simple(text)
  return /\b\w+[- ](?:la|le|les)\b(?! (?:liste|projet|note|tache))|\b(?:ca|cela|cette tache|ce rappel|celle-ci|celle-la|celui-ci|elle|il)\b|^(?:supprime|efface|reporte|decale|fais|coche|termine)\w*$/.test(s)
}

/**
 * Sans @ : la tâche dont on parle, retrouvée par les mots de la phrase.
 * On ne garde que les mots qui ne sont pas des consignes, et il faut une correspondance nette.
 */
export function guessTarget(text: string, ctx: Ctx): Target | undefined {
  const stripped = simple(text)
    .replace(DELETE, ' ').replace(NOT_NEEDED, ' ').replace(FOR_NOW, ' ').replace(COMPLETE, ' ').replace(SNOOZE_VERB, ' ')
    .replace(/\b(?:tu peux|peux-tu|on peut|la tache|cette tache|stp|s'il te plait|merci|jarvis|urgent|important|critique|demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/g, ' ')
  if (tokenize(stripped).length === 0) return undefined
  const t = bestMatch(stripped, ctx.tasks, (x) => [x.title], 0.67) ?? findTaskByWords(stripped, ctx)
  if (t) return { type: 'task', id: t.id, label: t.title }
  return undefined
}

const EMPTY: Ctx = { lists: [], listItems: [], resolutions: [], projects: [], tasks: [] }
/** La phrase demande une action sur l'objet cité (et pas une question à laquelle répondre). */
export function hasIntent(text: string, type: Target['type'] = 'task'): boolean {
  return detectIntents(text, EMPTY, new Date(), type).length > 0
}
