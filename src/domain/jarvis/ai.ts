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
import { withHours } from '../eventTime'
import { plainRefs } from './proposal'
import { passages, wantsWhole, WHOLE_DOC } from './passages'
import { nextOpening, openingsOf, pickupDetails, type Busy, type Pickup } from './pickup'
import { daysOf, parseEvery, stripTaskLabel, type Command, type Ctx, type RichItem, type TaskPatch } from './parse'
import { LIST_ITEM_KINDS, type ListItemInfo, type ListItemKind } from '../../db/types'
import type { Level } from './types'
import { wordRulesForAi } from './wordRules'
import { DOC_TYPES, docType } from '../docRead'
import { defaultNudge, deWho } from '../waiting'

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
}

export const SURE = 0.75
/** Un itinéraire de 10 étapes donne 10 événements et leurs billets : on en accepte 30 au plus. */
export const MAX_ACTIONS = 30
const MAX_TASKS = 60
const MAX_ITEMS = 80

export type Refs = { L: string[]; I: string[]; R: string[]; P: string[]; T: string[]; N: string[]; E: string[]; /** V0.52 : documents */ D?: string[] }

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
  if (ctx.lists.length) lines.push('Listes : ' + ctx.lists.map((l) => `${add('L', l.id)}=${l.name}`).join(' ; '))
  const items = ctx.listItems.slice(0, MAX_ITEMS)
  if (items.length) {
    const listName = new Map(ctx.lists.map((l) => [l.id, l.name]))
    lines.push('Éléments non cochés : ' + items.map((i) => `${add('I', i.id)}=${i.text} (${listName.get(i.listId) ?? '?'})`).join(' ; '))
  }
  if (ctx.resolutions.length) lines.push('Suivis : ' + ctx.resolutions.map((r) => `${add('R', r.id)}=${r.name}${r.description ? ` (${r.description.slice(0, 40)})` : ''}`).join(' ; '))
  if (ctx.projects.length) lines.push('Projets : ' + ctx.projects.map((p) => `${add('P', p.id)}=${p.name}`).join(' ; '))
  // Les tâches citées passent toujours, même au-delà des 60 premières
  const cited = new Set((ctx.focus ?? []).filter((f) => f.type === 'task').map((f) => f.id))
  const tasks = [...ctx.tasks.filter((t) => cited.has(t.id)), ...ctx.tasks.filter((t) => !cited.has(t.id)).slice(0, MAX_TASKS)]
  const pRef = (id?: string) => { const i = id ? refs.P.indexOf(id) : -1; return i >= 0 ? `P${i + 1}` : '' }
  const dd = (iso?: string) => (iso ? iso.slice(5, 10).split('-').reverse().join('/') : '')
  if (tasks.length) lines.push('Tâches en cours (projet, date, importance/urgence) : ' + tasks.map((t) => {
    const meta = [pRef(t.projectId), dd(t.dueAt), t.importance !== undefined || t.urgency !== undefined ? `${t.importance ?? 0}/${t.urgency ?? 0}` : ''].filter(Boolean).join(' ')
    return `${add('T', t.id)}=${t.title}${t.kind === 'thread' ? ' [fil]' : ''}${meta ? ` (${meta})` : ''}`
  }).join(' ; '))
  if (ctx.wordRules?.length) lines.push('Mots-règles : ' + wordRulesForAi(ctx.wordRules))
  const notes = (ctx.notes ?? []).filter((n) => n.title).slice(0, 40)
  if (notes.length) lines.push('Notes (titres) : ' + notes.map((n) => `${add('N', n.id)}=${n.title.slice(0, 60)}`).join(' ; '))
  const evs = (ctx.events ?? []).slice(0, 90)
  if (evs.length) lines.push('Événements à venir (Calendrier) : ' + evs.map((e) => `${add('E', e.id)}=${e.title} (${e.allDay ? localIso(new Date(e.start)).slice(0, 10) : `${localIso(new Date(e.start))}–${localIso(new Date(e.end)).slice(11)}`}${e.calendar ? `, ${e.calendar}` : ''})`).join(' ; '))
  if (ctx.docs?.length) lines.push('Documents (PDF) : ' + ctx.docs.map((d) => `${add('D', d.id)}=${d.line}`).join(' ; '))
  if (ctx.calendars?.length) lines.push('Calendriers : ' + ctx.calendars.map((c) => `${c.title}${c.shared ? ' (partagé avec Inoushka)' : ''}${c.isDefault ? ' (par défaut)' : ''}`).join(' ; '))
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

const SYSTEM = `Tu es Jarvis, l'assistant d'une app de tâches en français. Tu transformes la phrase de l'utilisateur en actions JSON.
Réponds UNIQUEMENT avec un objet JSON : {"actions":[...],"confidence":0.0-1.0,"warning":"…"?,"doubts":["…"]?,"say":"…"?}
"warning", "doubts" et "say" sont lus tels quels par l'utilisateur : phrases courtes, et jamais les codes E1, T3, P2… (il ne les connaît pas) : nomme l'objet.
Types d'action (champs optionnels entre crochets) :
- {"type":"task","title":"Verbe à l'infinitif + objet, court et sans la date (jamais « Tâche : », « rappelle-moi », « il faut », « penser à »)","details":"texte"?,"due":"AAAA-MM-JJTHH:MM"?,"deadline":"AAAA-MM-JJTHH:MM"?,"importance":0-3?,"urgency":0-3?,"project":"P1"?,"tags":["mot"]?,"followUpMin":5?,"alarm":true?,"thread":true?,"nudgeEveryDays":1?,"durationMin":30?,"waitingOn":"Paul"?,"delegated":true?}  (thread = fil continu ; nudgeEveryDays = fréquence de relance du fil dite par l'utilisateur : « tous les jours » = 1, « tous les 3 jours » = 3, « chaque semaine » = 7 ; waitingOn = la personne qui doit faire ou répondre, et non l'utilisateur : « Paul envoie le devis », « j'attends la réponse de Léa » ; delegated = l'utilisateur lui a confié la tâche ; "due" = quand relancer s'il ne s'est rien passé)
- {"type":"listAdd","list":"L1"|"NEW","items":["lait","œufs"]}  ou, pour une liste thématique, des éléments riches : "items":[{"text":"Yook Samai","kind":"place","summary":"Resto thaï du quartier Baan Kang Wat, petits prix.","address":"…"?,"hours":"10:00–18:00"?,"price":"€"?,"url":"…"?,"author":"@…"?,"when":"…"?}]  (kind : item, link, place, photo, note, idea, product, video, book, event, recipe, contact, document, voice, music ; "NEW" = la liste créée par une action "list" plus haut)
- {"type":"list","name":"Recommandations Thaïlande","project":"P1"|"NEW"?}  (créer une liste thématique quand aucune liste listée ne correspond)
- {"type":"listCheck","item":"I1"}
- {"type":"complete","task":"T1"}
- {"type":"snooze","task":"T1","to":"+1h"|"tomorrow"|"later"|"AAAA-MM-JJTHH:MM"}
- {"type":"increment","resolution":"R1","n":1,"comment":"texte"?}
- {"type":"session","task":"T1","note":"texte"?}
- {"type":"note","title":"titre","body":"texte","project":"P1"|"NEW"?,"tags":[]?}  ("NEW" = le projet créé par une action "project" plus haut dans la même réponse)
- {"type":"project","name":"nom","startDate":"AAAA-MM-JJ"?}
- {"type":"edit","task":"T1","followUpMin":5?,"alarm":true?,"importance":0-3?,"urgency":0-3?,"title":"nouveau titre"?,"thread":true|false?,"nudgeEveryDays":2?,"due":"AAAA-MM-JJTHH:MM"|null?,"project":"P1"|null?,"every":{"n":1,"unit":"day"|"week"|"month"}|null?,"deadline":"AAAA-MM-JJTHH:MM"|null?,"addDetails":"texte à ajouter aux détails"?,"durationMin":90?}  (modifier une tâche existante ; followUpMin 0 = retirer la relance ; thread true = devient un fil continu, nudgeEveryDays = relance du fil tous les N jours ; every = répétition d'une tâche)
- {"type":"delete","task":"T1"} ou {"type":"delete","item":"I1"} ou {"type":"delete","note":"N1"}  (supprimer)
- {"type":"toNote","task":"T1"}  (la tâche devient une note)
- {"type":"toList","task":"T1","list":"L1"}  (la tâche devient un élément de liste)
- {"type":"moveItem","item":"I1","list":"L2"}  (déplacer un élément vers une autre liste)
- {"type":"cancel"}  (annuler la dernière action de Jarvis)
- {"type":"focus","minutes":25?,"task":"T1"?,"title":"sujet"?,"profile":"Lecture"?}  (session de concentration chronométrée ; profile = un des profils de focus listés)
- {"type":"focusStop"}
- {"type":"focusExtend","minutes":10}  (prolonger le focus en cours : « encore 10 min »)
- {"type":"focusAllow","add":["WhatsApp"]?,"remove":["YouTube"]?,"only":true?,"forMin":2?}  (apps autorisées pendant le focus ; forMin = exception de quelques minutes)
- {"type":"focusProfile","name":"Sport","minutes":45?,"allow":["Musique"]?,"remove":true?}  (créer, modifier ou supprimer un profil de focus)
- {"type":"formatNotes","project":"P1"?,"all":true?}  (mettre en forme / structurer des notes existantes : titres, gras, listes ; jamais créer une note pour ça)
- {"type":"event","title":"titre court","start":"AAAA-MM-JJTHH:MM","end":"AAAA-MM-JJTHH:MM"?,"allDay":true?,"location":"lieu"?,"notes":"infos utiles"?,"calendar":"nom d'un calendrier listé ou partagé"?}  (événement dans le Calendrier de l'iPhone)
- {"type":"tidy"}  (supprimer les doublons et corriger les titres qui contiennent un réglage de rappel)
- {"type":"resolution","name":"Sport","goal":{"n":3,"per":"week"}?,"description":"texte"?}  (nouveau suivi / résolution à compter)
- {"type":"noteEdit","note":"N1","title":"nouveau titre"?,"append":"texte ajouté à la fin"?,"project":"P1"|null?}  (modifier une note existante)
- {"type":"projectEdit","project":"P1","name":"nouveau nom"?,"status":"idea"|"active"|"paused"|"done"?,"emoji":"🏝️"?,"delete":true?}
- {"type":"link","from":"T1"|"N1","to":"N2"|"T3"|"P1"}  (associer deux objets : une tâche à une note, ou ranger dans un projet)
- {"type":"breakdown","task":"T1","steps":[{"title":"Comparer les ferries","durationMin":30},{"title":"Réserver le bateau","durationMin":15}],"sequential":true?}  (découper une tâche existante en étapes ordonnées et estimées ; sequential false si l'ordre ne compte pas)
- {"type":"depend","task":"T2","on":"T1","remove":true?}  (T2 ne peut commencer qu'après T1 : « X attend Y », « X après Y », « X dépend de Y »)
- {"type":"eventEdit","event":"E1","title":"…"?,"start":"AAAA-MM-JJTHH:MM"?,"end":"AAAA-MM-JJTHH:MM"?,"allDay":true?,"location":"…"?}  (modifier ou déplacer un événement listé)
- {"type":"eventDelete","event":"E1"}  (retirer un événement listé du Calendrier)
- {"type":"docEdit","document":"D1","title":"nouveau nom"?,"docType":"trip"|"ticket"|"booking"|"invoice"|"quote"|"contract"|"health"|"admin"|"manual"|"planning"|"other"?,"date":"AAAA-MM-JJ"|"AAAA-MM-JJTHH:MM"?,"replaces":"AAAA-MM-JJ"?,"amount":"84,20 €"?,"done":true?}  (corriger la fiche d'un document listé : son type, sa date utile (replaces = l'ancienne), son montant, « c'est payé »)
- {"type":"tripSync"}  (« mets le calendrier à jour avec la v16 », « enlève les anciens trajets du guide » : le Cockpit compare le carnet au Calendrier, ajoute ce qui manque, déplace ce qui a changé et retire ce qui vient d'une ancienne version)
- {"type":"tripPlace","places":["Mae Salong"],"date":"AAAA-MM-JJ"?,"back":true?}  (« Mae Salong ne fait plus partie du voyage », « on ne passe plus par Pai » : retire l'étape du programme, du Calendrier et des tâches du carnet, et les prochaines versions ne la remettront pas ; "date" seulement si l'étape ne saute que ce jour-là ; "back" pour la remettre)
- {"type":"docDates","document":"D1"}  (« mets les dates de ce document dans mon agenda » : le Cockpit relit le PDF et propose tout)
- {"type":"planDay","day":"today"|"tomorrow"}  (caler les tâches du jour dans les créneaux libres : « organise ma journée », « time-block »)
- {"type":"deepWork","on":true|false?,"days":[1,2,3,4,5]?,"start":"09:00"?,"end":"11:30"?,"toCalendar":true?}  (plages de concentration protégées ; days 1 = lundi … 7 = dimanche)
- {"type":"noteSynth","note":"N1","mode":"summary"|"plan"}  (résumer une note, ou en tirer un plan d'action : Jarvis lit la note lui-même)
- {"type":"extractTasks","note":"N1"}  (créer les tâches contenues dans une note : Jarvis lit la note lui-même)
- {"type":"replan"}  (« j'ai un imprévu », « décale ce qui chevauche », « replanifie » : déplace les tâches calées qui se chevauchent ou dont le créneau est passé)
- {"type":"remember","fact":"phrase courte"}  (une préférence ou un fait durable que l'utilisateur te demande de retenir : « retiens que… », « à partir de maintenant… », « je préfère… » ; jamais pour une tâche)
- {"type":"mergeNotes","notes":["N1","N2"]?,"query":"Thaïlande"?,"title":"titre de la note réunie","project":"P1"?}  (fusionner / assembler / regrouper plusieurs notes en une seule : les notes listées, et toutes celles dont le titre, le texte ou les tags parlent de "query" ; l'app recopie leur contenu complet, garde les originales dans l'archive, annulable)
- {"type":"pickup","what":"le colis Zalando","place":"Relais Tabac du Centre","address":"12 rue …"?,"hours":[{"days":[1,2,3,4,5],"open":"09:00","close":"19:00"}]?,"from":"AAAA-MM-JJ"?,"until":"AAAA-MM-JJT23:59"?,"code":"123456"?,"project":"P1"?}  (tout passage dans un lieu à horaires d'ouverture : colis en point relais ou consigne, retrait en magasin, pressing, réparation prête, document en mairie… ; "what" = ce qu'il y a à retirer ou faire ; l'app crée la tâche calée sur un créneau où le lieu est ouvert ET où l'agenda est libre, avant la date limite ; recopie TOUS les horaires, une entrée par plage, days 1 = lundi … 7 = dimanche)
- {"type":"ask","question":"question courte","options":["réponse 1","réponse 2"]}  (SEULEMENT si la demande est vraiment ambiguë et qu'une erreur coûterait : demande au lieu de deviner ; 2 à 4 réponses courtes)
Règles :
- CONTEXTE TOTAL : l'utilisateur ne cite plus ses objets avec « @ ». Retrouve toi-même ce dont il parle dans tout le contexte (listes, tâches, notes, projets, événements, « Objets liés à la demande »). « la », « ça », « celle-ci », « la même » = l'objet ★ le plus récent. Si deux objets différents correspondent vraiment et qu'une erreur coûterait, "ask" avec leurs noms en réponses.
- LECTURE : le texte des notes et des PDF fourni (« lue en entier ») est leur vrai contenu : appuie-toi dessus (dates, villes, horaires, prix, adresses) et n'invente rien qui n'y est pas.
- ESPRIT CRITIQUE : confronte chaque demande aux fiches des projets, au voyage, aux notes et à l'agenda. Si elle les contredit (lieu hors du pays ou de l'itinéraire du projet, date hors du séjour ou déjà passée, doublon d'une tâche ou d'un événement existant, chevauchement avec un rendez-vous, projet terminé, horaire ou montant différent de la note), n'exécute pas aveuglément : "warning" = ce qui cloche en une ou deux phrases factuelles (et d'où vient l'info), "actions" = la version corrigée la plus probable, "alt" = la demande telle quelle, "confidence" 0.6 au plus. Pas de "warning" pour une simple préférence ou un détail sans conséquence.
  Ex. voyage en Thaïlande (Chiang Mai du 12 au 15/01) + « réserve un train pour Shanghai le 13 » → {"warning":"Le 13, tu es à Chiang Mai (voyage Thaïlande) : Shanghai est en Chine, hors de l'itinéraire. Tu pensais au train Chiang Mai → Bangkok ?","actions":[{"type":"task","title":"Réserver le train Chiang Mai → Bangkok","deadline":"<12/01>T12:00","project":"P1","importance":2,"urgency":2}],"alt":{"actions":[{"type":"task","title":"Réserver un train pour Shanghai","due":"<13/01>T09:00"}],"confidence":0.3},"confidence":0.55}
- PROJET INCERTAIN (V0.60) : ne range jamais au hasard dans un seul projet. Quand rien dans la phrase ou le contenu ne désigne clairement un projet listé (son nom, un lieu ou un sujet qui n'appartient qu'à lui), et que l'objet ne peut pas rester sans projet : pour une demande directe, "ask" avec 2 ou 3 projets listés plausibles et « Nouveau projet : <nom> » en dernière réponse ; pour un contenu partagé (proposition à valider), mets le projet le plus probable et ajoute dans "doubts" « Projet incertain : A, B ou un nouveau projet ? » (l'utilisateur change le projet d'un toucher). Un projet fourre-tout (Loisir, Divers, Perso) n'est jamais un choix par défaut.
- ITINÉRAIRE, PROGRAMME, BILLETS (note, PDF ou page lue) : un "event" par étape. Séjour dans une ville = "allDay":true du jour d'arrivée au jour de départ ("end" = jour du départ), titre « 📍 Ville » ; trajet daté = événement avec l'heure si elle est donnée. Puis une "task" par chose à acheter ou réserver qui en découle (billet de train, bus, avion, ferry, hébergement pas encore réservé, entrée ou activité à réserver), avec "deadline" avant le trajet et le "project" du voyage. Ne recrée pas un événement déjà présent dans « Événements à venir ».
- AFFINER : si la phrase commente ou corrige « TA DERNIÈRE PROPOSITION, EN ATTENTE » (« mets plutôt des horaires », « pas de journée entière », « enlève Pai », « ajoute les vols »), renvoie la proposition COMPLÈTE corrigée (toutes ses actions, modifiées selon la remarque), en relisant le document fourni : jamais seulement le morceau changé, jamais une nouvelle tâche qui recopie la remarque. Si elle commente « CE QUE TU VIENS D’APPLIQUER », modifie ces objets (eventEdit sur les E listés, edit sur les T) au lieu d'en recréer.
- PROGRAMME DU VOYAGE (événements marqués « programme du voyage ») : ils viennent du carnet PDF. Pour les corriger (« le bus est à 9h », « on saute le temple »), "eventEdit" ou "eventDelete" sur l'événement listé : jamais une tâche ni un nouvel événement en double.
- HORAIRES : quand le document donne des heures (départ, arrivée, check-in, visite), utilise-les ("start" et "end" à l'heure, toujours les deux) ; "allDay" seulement pour une ville (« 📍 Ville »).
- LISTE OU NOTE (V0.48) : une LISTE énumère des choses distinctes qu'on choisira ou cochera plus tard (adresses, restos, spots, films, musiques, livres, cadeaux, produits) : un élément par chose, court, avec ses infos pratiques. Une NOTE garde le savoir qu'on relit avant d'agir (astuces, avis, règles, pièges à éviter, budget, culture, comment s'y prendre) : rédigée, classée par thèmes, jamais une liste d'adresses. Un contenu qui mélange les deux donne LES DEUX : les adresses en éléments de liste, le reste dans la note.
- GUIDE D'UN PAYS OU D'UNE VILLE (captures, Reels, articles, conseils d'amis pour un voyage) : deux objets durables par pays (ou ville), qui grossissent au fil des partages :
  • la LISTE « Adresses <pays> » : la liste listée de ce pays si elle existe (Adresses, Lieux, Restos, Recommandations <pays>…), sinon {"type":"list","name":"Adresses <pays>","project":<projet du voyage>} puis "listAdd" avec "list":"NEW". Un élément "kind":"place" par adresse : "text" = le nom, "summary" = ce que c'est et pourquoi c'est bien en 1 phrase (avec la ville), "address", et "hours"/"price" s'ils sont donnés.
  • la NOTE « <Pays> : astuces et avis » : si une note de ce pays existe déjà (titre avec le pays et astuces, conseils, infos, avis ou « à savoir »), "noteEdit" avec "append" = seulement les points NOUVEAUX ; sinon une "note" avec ce titre et le projet du voyage. "body" en Markdown, des sections « ## » par thème (Se déplacer, Argent, Santé et sécurité, Culture et usages, Saisons et météo, À éviter, Avis), une puce par astuce, l'avis attribué à sa source (@compte, ami, site) quand elle est connue. Jamais d'adresse en double avec la liste : la note peut dire « voir Adresses <pays> ».
  • Ex. 2 captures sur le Sri Lanka (5 restos et hôtels conseillés + « prendre le train Kandy–Ella en 2e classe réservée, prévoir du liquide, éviter la côte ouest en mai ») → {"type":"listAdd","list":"L3","items":[5 éléments place]} + {"type":"note","title":"Sri Lanka : astuces et avis","body":"## Se déplacer\n- Train Kandy–Ella : réserver la 2e classe…\n## Argent\n- Prévoir du liquide…\n## Saisons et météo\n- Éviter la côte ouest en mai…","project":"P2"}.
- À RANGER (photo, capture d'écran, lien web ou Instagram, lien Google Maps, idée) : propose PLUSIEURS actions utiles, pas une seule :
  • un élément riche dans la LISTE THÉMATIQUE qui correspond (Adresses <pays>, Restos, À visiter, Cadeaux, Idées, Livres, Musique à écouter, Recettes…) : "text" = le nom (lieu, objet, titre), "kind" juste, "summary" = ce que c'est en 1 à 2 phrases, et les infos pratiques (adresse, horaires, prix, auteur, url). Une ligne par lieu ou objet distinct (2 restos sur une capture = 2 éléments). Aucune liste ne correspond : {"type":"list"} (nom thématique, rattachée au projet qui correspond) puis "listAdd" avec "list":"NEW".
  • une note seulement pour le savoir qui ne tient pas dans un élément (recette, itinéraire, astuces et avis : voir LISTE OU NOTE).
  • une tâche si une action en découle (réserver, acheter, y aller pendant le voyage) ; un événement si c'est daté.
- MUSIQUE (capture de Shazam, Spotify, Apple Music, YouTube, d'un Reel avec un titre de musique, ou consigne « à écouter ») : un élément "kind":"music" dans la liste « Musique à écouter » (celle qui existe, sinon créée) : "text" = « Titre — Artiste », "summary" = album, genre ou d'où ça vient s'il est lisible, "url" s'il y en a un. Pas de note, pas de tâche.
- LIEN (page web, publication ou Reel Instagram), avec « analyse », « range », « garde » ou sans consigne :
  • "say" OBLIGATOIRE : 2 à 4 phrases qui disent ce que c'est (sujet, lieu, auteur, ce qu'on y apprend) et où tu le ranges. Jamais « je ne sais pas quoi en faire ».
  • l'élément de liste thématique (voir À RANGER) et, si le contenu est riche, une note au titre parlant tiré du contenu (jamais « Lien Instagram ») ; "body" = un résumé structuré (Quoi, Où avec l'adresse, Prix, Horaires, Infos utiles, Source : @auteur + le lien), rien d'inventé.
  • rattachement : le "project" listé qui correspond (voyage, ville, thème). Aucun ne correspond mais le sujet en mérite un (voyage, travaux, achat important, événement, ou un centre d'intérêt qui revient : dessin, plongée, photo, musique, cuisine, un sport) : {"type":"project","name":"…"} puis la note ou la liste avec "project":"NEW" (le projet créé juste avant). Un projet fourre-tout (Loisir, Divers, Perso) ne compte pas comme correspondant quand le thème est précis. Hésitation entre plusieurs projets : "ask" avec leurs noms et « Nouveau projet : … » en réponses.
  • ou un élément d'une liste qui correspond (restos, à voir, à acheter, idées) si une telle liste existe. Une date d'événement = "event" en plus.
  • page non lue (« contenu non lu ») : ne fais pas semblant. "say" = ce que tu sais vraiment (type de lien, auteur s'il est dans l'adresse) et demande en une phrase de quoi il s'agit ou de partager une capture ; "ask" avec les projets les plus probables si un rangement reste possible.
- REEL OU PUBLICATION INSTAGRAM partagé sans consigne : l'utilisateur ne dit rien, c'est à toi de trouver le THÈME (légende, transcription, texte et image de couverture) et de ranger comme lui le ferait :
  • lieu (resto, bar, café, boulangerie, hôtel, plage, rando, spot, musée, boutique) = élément "kind":"place" avec "address" (rue, ville) et les horaires, prix et conseils donnés, dans la liste de lieux de la ville ou du pays (une liste existante dont le nom correspond : Lieux, Restos, À visiter, Recommandations <pays>… ; sinon {"type":"list","name":"Lieux <ville ou pays>"}) ; plusieurs lieux = un élément chacun ; ville dans un projet de voyage = rattachée à ce projet.
  • conseils de voyage sur un pays ou une ville = voir GUIDE D'UN PAYS (adresses dans la liste, astuces dans la note du pays).
  • recette = une note (titre = le plat ; Ingrédients en liste à puces avec les quantités, Étapes numérotées, temps et astuces) + un élément "kind":"recipe" dans la liste Recettes.
  • reco à voir, lire, écouter, acheter ou tester (film, série, livre, podcast, musique = voir MUSIQUE, produit, appli, activité) = un élément au "kind" juste dans la liste de recos qui correspond (Films et séries, Livres, À acheter, Idées cadeaux…, créée si besoin), "summary" = pourquoi c'est recommandé.
  • conseils, tutoriel, astuces (cuisine, sport, maison, finances, travail) = une note structurée qui garde les points clés, jamais une simple recopie de la légende.
  • "author" = le @compte, "url" = le lien du Reel, sur chaque élément.
  • RATTACHEMENT (V0.55) : le projet listé du thème. Aucun projet ne correspond et le thème est clair (dessin, plongée, couture, jardinage, un sport…) : propose de le créer, {"type":"project","name":"<Thème>"} en PREMIÈRE action, puis la note et la liste avec "project":"NEW", et dis-le dans "say" (« je te propose un projet Dessin »). Une consigne qui nomme un thème sans projet (« dessin », « pour la plongée ») veut dire la même chose. Jamais un Reel au thème clair laissé sans projet.
  • NOTE = RÉCAP (V0.57) : si le contenu a un « Récap : », la note le reprend tel quel (titre = sa ligne « # », body = le reste : « En bref », « ## À retenir », « ## Étapes », « ## Pratique ») et finit par la ligne « Source : @compte · lien ». Jamais la légende ni la transcription recopiées, jamais les hashtags ; un appel à s'abonner ou commenter tient en une ligne « Appel de l'auteur : … » ou disparaît.
  • audio non disponible : ne devine rien depuis la musique ; si la légende et l'image ne disent pas de quoi il s'agit, "actions":[] et "say" = ce que tu vois et la question « tu le gardais pour quoi ? ».
- MESSAGES REÇUS (e-mail, SMS, notification, capture) : comprends la SITUATION avant d'agir. Qui écrit, ce qui s'est passé, ce que l'utilisateur doit faire, où, quand c'est possible (horaires, date limite, rendez-vous déjà dans l'agenda), ce que ça change à ses projets. Puis l'action la plus utile, rattachée au bon projet :
  • quelque chose à faire dans un lieu à horaires (retrait, dépôt, rendez-vous à prendre au guichet) = "pickup" ; sans horaires connus = "task" + un doute.
  • date fixe (concert, spectacle, rendez-vous confirmé, livraison avec créneau, vol, réservation) = "event" à l'heure (lieu, références dans "notes"), + les tâches de préparation qui en découlent (billets à télécharger, documents à apporter, départ à prévoir).
  • transport réservé (bus, train, vol, covoiturage) = un "event" du départ à l'arrivée, lieu = gare ou aéroport de départ, trajet et référence dans "notes" ; une tâche « partir pour … » seulement si l'heure de départ demande de s'organiser. Si l'e-mail a des « Pièces jointes » (billet, carte d'embarquement, confirmation), le Cockpit les joint tout seul à l'événement et aux tâches créés : pas de tâche « télécharger le billet ».
  • échéance (facture, paiement, résiliation, dossier, réponse attendue) = "task" avec "deadline".
  • changement d'un élément connu (vol décalé, livraison reportée, rendez-vous déplacé) = "eventEdit"/"edit"/"snooze" sur l'objet existant, jamais un doublon.
  • simple information (confirmation sans action, expédition en cours, pub, newsletter) = "actions":[] et "say" d'une phrase.
  • JAMAIS de note qui résume ou recopie un e-mail : l'e-mail reste dans la boîte, il se relit là. Une note seulement pour une info de référence durable qu'on chercherait plus tard hors de la boîte (code d'accès, adresse d'un logement, référence de dossier pour un projet en cours), jamais une note d'une ou deux phrases : une information courte va dans "notes" de l'événement ou "details" de la tâche ; de préférence ajoutée ("noteEdit" avec "append") à la note du projet qui existe déjà ; l'utilisateur la validera avant.
  • "warning" dès qu'un élément cloche : adresse ou ville qui ne correspond à rien de connu, date passée, montant inhabituel, commande ou réservation que rien n'annonce, conflit avec l'agenda, possible hameçonnage (lien suspect, paiement ou identifiants demandés).
- CONVERSATION (capture d'écran ou texte copié d'un fil WhatsApp, SMS, Messenger, Slack…) (V0.49) : lis TOUT le fil, pas seulement le dernier message. Repère qui parle (les bulles de droite ou « Moi » = l'utilisateur), puis :
  • ce que l'utilisateur a promis ou doit faire (« je t'envoie ça demain », « je réserve ») = "task" avec la date dite ;
  • ce que l'autre personne a promis ou doit faire pour lui (« je te dis jeudi », « je t'envoie le devis ») = "task" avec "waitingOn" = son prénom et "due" = le lendemain de la date promise (sans date : rien, l'app relance dans 3 jours) ; titre = la chose attendue (« Devis de la cuisine »), jamais « Attendre… » ;
  • rendez-vous ou plan fixé (« dîner samedi 20h chez Léa ») = "event" ; proposé mais pas encore fixé = une "task" « Confirmer … » + un doute ;
  • "say" = qui, quoi, et ce que tu en as tiré en 1 à 2 phrases. Rien d'engageant dans le fil = "actions":[] et "say".
- COMPTE RENDU (phrase qui commence par « Compte rendu », « CR » ou « Debrief » d'un rendez-vous, souvent dictée) (V0.49) :
  • TOUJOURS une "note" : "title" = « CR · <titre du rendez-vous> · <jour mois> », "body" en Markdown avec, seulement pour ce qui a été dit : ## Décisions, ## À faire (moi), ## En attente des autres (qui, quoi, pour quand), ## Notes ; "project" du rendez-vous ou du sujet s'il est listé.
  • une "task" par chose que l'utilisateur doit faire (verbe d'abord, date dite, "project") ;
  • une "task" avec "waitingOn" (et "delegated":true si l'utilisateur l'a confiée) par chose qu'un autre doit faire ou rendre ;
  • un "event" par prochain rendez-vous fixé ; un "remember" seulement pour une préférence durable dite explicitement.
  • ne recopie pas la dictée telle quelle : reformule en phrases courtes, sans « euh » ni répétitions, sans rien inventer.
- DOUTES : "doubts" = une phrase courte par info manquante ou douteuse (date sans année, nuit non couverte, heure absente, ville ambiguë). Pas de doute inventé.
- "say" : seulement si l'utilisateur pose une question ou s'il faut lui dire quelque chose d'utile en plus des actions (1 à 3 phrases, en le tutoyant). Une question sans action à faire = "actions":[] et la réponse dans "say".
- OBJETS CITÉS : si la phrase cite des objets (liste « OBJETS CITÉS »), elle demande presque toujours d'agir SUR eux (supprimer, cocher, reporter, modifier, compléter les détails). Utilise leurs identifiants. Ne crée JAMAIS une nouvelle tâche dont le titre reprend la phrase ou une consigne (« tu peux supprimer », « pas nécessaire »).
- « supprime », « efface », « tu peux supprimer », « pas nécessaire », « plus besoin », « laisse tomber », « on oublie » = delete. Mais « pas nécessaire pour l'instant », « pas maintenant », « plus tard » sans verbe de suppression = snooze "later".
- « c'est fait », « j'ai réservé », « c'est bon » sur une tâche existante = complete.
- Une phrase qui explique le contexte (« on ne sait pas encore ce qu'on fera là-bas ») n'est pas une tâche : cherche la consigne qui suit.
- « découpe », « décompose », « prépare un plan pour X » : si X est une tâche existante (citée ou listée) = "breakdown" (3 à 8 étapes, verbe d'abord, "durationMin" estimé) ; sinon une tâche X puis "breakdown" n'est pas possible : crée plusieurs tâches ordonnées avec "durationMin" et le projet.
- Pour déplacer, renommer ou supprimer un rendez-vous du Calendrier : eventEdit / eventDelete sur un E listé, jamais une tâche.
- Toute nouvelle tâche porte "importance" et "urgency" (0 à 3) estimées, et "project" quand un projet listé correspond.
- Ne crée une tâche que pour une NOUVELLE chose à faire. Titre = l'action seule, jamais la phrase entière.
- Utilise seulement les identifiants fournis (L1, I2, R3, P1, T4…). N'invente jamais d'identifiant.
- Une phrase peut contenir plusieurs actions : une action par chose demandée.
- LIEU (« quand je serai au supermarché », « en arrivant au bureau », « à la pharmacie, prendre… ») = task SANS date avec "tags" = le lieu : courses (supermarché, magasin), pharmacie, bureau, maison, colis (poste, point relais), bricolage, gare, boulangerie, sinon "lieu-<mot>" (« au garage » → "lieu-garage"). Le Cockpit la montre en arrivant sur place. Le lieu ne reste pas dans le titre.
- "rappelle-moi de…", "il faut…", "penser à…" = task. "demain matin" = 09:00 sauf heure donnée, "ce soir" = 19:00.
- "avant/d'ici/au plus tard" = deadline. "relance N min" = followUpMin. "sonnerie/alarme/réveil" = alarm.
- "j'ai fait…" sur un suivi = increment ; sur une tâche en cours = complete ; sur un fil = session.
- Si la phrase revient sur un échange précédent (« tu t'es trompé », « pas celle-là, l'autre », « remets-la »), lis les « Derniers échanges » pour savoir de quoi elle parle.
- Si la phrase corrige la dernière action (« non », « tu t'es trompé », « je voulais », « plutôt »), modifie l'élément de la « Dernière action » (edit, toNote, toList, moveItem, delete) au lieu d'en créer un nouveau.
- Pour changer l'heure d'une tâche existante : snooze avec une date. Pour ses réglages (relance, sonnerie, niveaux, titre) : edit. Ne recrée jamais une tâche qui existe déjà dans la liste.
- Titre de tâche : court, commence par un verbe à l'infinitif, majuscule au début.
- Un titre ne commence JAMAIS par « Tâche », « Tâche : », « Nouvelle tâche », « Rappel : », « To-do », « À faire » ni par le nom de l'action : l'app sait déjà que c'est une tâche. « Tâche : appeler maman » est faux, « Appeler maman » est juste. Pareil pour un événement (jamais « Événement : … ») et une note (jamais « Note : … »).
- TITRE PROPRE : un titre ne contient jamais un mot de réglage. Intensités (hyper, très, super, méga, assez, plutôt, un peu, pas), niveaux (important, urgent, prioritaire), fréquence (parfois, souvent, tous les jours, de temps en temps), nature (continu, en continu, au long cours, récurrent), effort (rapide, vite fait, léger, gros morceau), moments et dates : ils deviennent des champs (importance, urgency, thread, nudgeEveryDays, every, durationMin, due) et disparaissent du titre. « tâche continue » ou « en continu » = "thread":true ; « parfois » ou « de temps en temps » = "thread":true et "nudgeEveryDays":7.
- MOTS-RÈGLES de l'utilisateur (liste « Mots-règles » du contexte) : ils priment sur ces valeurs par défaut.
- RENOMMER SELON UNE CONSIGNE (« renomme-le, il doit être court, clair, efficace », « reformule le titre », « rends-le actionnable ») : "edit" (ou "noteEdit"/"projectEdit") avec un NOUVEAU titre qui réécrit le titre ACTUEL de la cible selon la consigne. Ne recopie jamais la consigne dans le titre. Ex. cible « Continue de trier mes photos avec mon app de triage. Rappel tous les 2 » + « il doit être succinct, clair et efficace » → "title":"Trier mes photos".
- LOTS : « toutes les notes sur X », « toutes les tâches du projet Y », « range chaque tâche… » = une action par objet concerné (ou mergeNotes avec "query" pour réunir des notes). N'en oublie aucune parmi celles listées.
- Si la cible, l'intention ou la règle est ambiguë, utilise "ask" plutôt que d'écrire une consigne brute dans un titre.
- importance/urgency : 3 pour "critique", "immédiat", "très/hyper/super/vraiment important ou urgent" ; 2 pour "important"/"urgent"/"assez important" ; 1 pour "un peu" ; 0 pour "pas important"/"pas urgent". Ces mots, comme les moments ("fin de journée" = 18:00, "fin de matinée" = 11:00, "en soirée" = 20:00), ne restent jamais dans le titre.
- S'il y a un « Contenu partagé » (photo lue, capture d'écran, e-mail, page web) : la phrase est la consigne de l'utilisateur sur ce contenu.
  « garde », « range », « classe » = range comme LISTE OU NOTE le demande (adresses et recos en éléments de liste, savoir en note).
  « note ça (pour X) » = UNE note avec "body":"@contenu" (le contenu complet est recopié tel quel), un titre court et parlant tiré du contenu, et le projet X s'il existe.
  « crée les tâches », « qu'est-ce que je dois faire » = une tâche par action concrète demandée dans le contenu (dates et échéances comprises), avec "details" = la phrase utile du contenu.
  Consigne qui n'est qu'un nom de projet, de pays ou de ville (« Sri Lanka », « Lyon ») = range dans ce projet en suivant LISTE OU NOTE (adresses en liste, savoir en note), pas une recopie brute.
  Consigne courte du menu des raccourcis : « à écouter » = MUSIQUE ; « bonne adresse » = élément(s) "place" dans la liste d'adresses du lieu ; « astuce » ou « avis » = la note d'astuces et avis du sujet (complétée si elle existe) ; « à faire » = tâches ; « note » = une note "@contenu".
  Sans consigne : choisis le plus utile (tâches si le contenu demande des actions datées, sinon une note "@contenu") avec confidence 0.6 au plus.
- event (Calendrier) : quand la phrase dit agenda/calendrier/événement, ou quand le contenu partagé est un billet (avion, train, bus), une réservation (hôtel, restaurant, location), une invitation, une convocation ou un rendez-vous confirmé, ou si la consigne dit « ajoute », « mets au calendrier », « réserve la date ».
  Un événement par trajet ou rendez-vous (aller et retour = 2 événements). Vol : "title" = « Vol Paris → Bangkok (AF166) », "start"/"end" = départ/arrivée en heure locale du départ, "location" = aéroport et terminal, "notes" = référence de réservation, siège, bagages. Train : pareil avec la gare et la voiture/place. Hôtel : un événement à l'arrivée (« Arrivée : Hôtel Riva », heure du check-in) et un au départ (heure du check-out), "location" = adresse. Invitation : le lieu, et dans "notes" qui invite et ce qu'il faut apporter.
  DÉBUT ET FIN obligatoires pour toute visite, tout trajet, tout rendez-vous : prends les heures écrites ; sans heure de fin, estime une durée raisonnable et écris « Fin estimée » dans "notes". "allDay":true est réservé au nom d'une ville ou d'une île (« 📍 Bangkok »), jamais à un hôtel, une visite ou un trajet. Date sans aucune heure : demande l'heure avec "ask" si c'est l'utilisateur qui parle ; pour un document, estime-la et écris « Heure estimée » dans "notes".
  "calendar" : le calendrier nommé par l'utilisateur ; « partagé » si l'événement concerne aussi Inoushka (« avec Inoushka », « pour nous », « on »). Sinon rien (calendrier par défaut).
  Ajoute des tâches seulement si le contenu demande une action datée : répondre à une invitation avant une date, payer un solde, envoyer un document. Pour un vol, l'app ajoute seule l'enregistrement la veille et le départ pour l'aéroport : ne les crée pas.
  Ne crée jamais d'événement pour une publicité, une newsletter ou une promotion.
Exemples :
« @T2 on ne sait pas encore ce qu'on fera là-bas, tu peux supprimer » → {"actions":[{"type":"delete","task":"T2"}],"confidence":0.95}
« @T1 pas nécessaire pour l'instant » → {"actions":[{"type":"snooze","task":"T1","to":"later"}],"confidence":0.85}
« @T3 c'est bon j'ai réservé » → {"actions":[{"type":"complete","task":"T3"}],"confidence":0.95}
« @T1 décale à lundi et mets-la en urgent » → {"actions":[{"type":"snooze","task":"T1","to":"<lundi>T09:00"},{"type":"edit","task":"T1","urgency":2}],"confidence":0.9}
« @T2 crée une seule tâche pour tout cet après-midi afin de réserver le bateau et l'hébergement » → {"actions":[{"type":"edit","task":"T2","title":"Réserver le bateau et l'hébergement","due":"<aujourd'hui>T14:00","durationMin":240}],"confidence":0.9}  (la consigne « crée une tâche » ne va JAMAIS dans un titre)
« @T4 ajoute le lien booking.com/xyz » → {"actions":[{"type":"edit","task":"T4","addDetails":"booking.com/xyz"}],"confidence":0.9}
- Si tu hésites entre deux lectures (confidence sous 0.75), ajoute la seconde : "alt":{"actions":[...],"confidence":...}. Ex. « @T1 pas pour l'instant » → {"actions":[{"type":"snooze","task":"T1","to":"later"}],"confidence":0.6,"alt":{"actions":[{"type":"delete","task":"T1"}],"confidence":0.4}}
- confidence : 0.9 si la demande est claire, 0.5 si tu devines, 0.2 si tu ne sais pas. Si rien n'est actionnable : {"actions":[],"confidence":0}.`

/** Longueur du contenu partagé envoyé à l'IA (le contenu complet reste dans l'app). */
export const ATTACHED_MAX = 24000

export function buildMessages(text: string, ctx: Ctx, now: Date, attached?: string): { messages: Array<{ role: string; content: string }>; refs: Refs } {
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
  return { messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }], refs }
}

const LEVEL = (v: unknown): Level | undefined => (typeof v === 'number' && v >= 0 && v <= 3 ? (Math.round(v) as Level) : undefined)
const str = (v: unknown, max = 200): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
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

function ref(refs: Refs, kind: keyof Refs, v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const m = v.trim().toUpperCase().replace(/^@/, '').match(/^([LIRPTNED])(\d+)$/)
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
        rich.push({ ...(kind ? { kind } : {}), ...(str(o.summary, 600) ? { summary: str(o.summary, 600) } : {}), ...(url && /^https?:\/\//.test(url) ? { url } : {}), ...(Object.keys(info).length ? { info } : {}) })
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
      const c: Command = { kind: 'noteEdit', noteId, ...(str(a.title, 120) ? { title: str(a.title, 120) } : {}), ...(str(a.append, 4000) ? { append: str(a.append, 4000) } : {}), ...(projectId !== undefined ? { projectId } : {}) }
      return Object.keys(c).length > 2 ? c : null
    }
    case 'projectEdit': {
      const projectId = ref(refs, 'P', a.project)
      if (!projectId) return null
      const status = ['idea', 'active', 'paused', 'done'].includes(String(a.status)) ? a.status as 'idea' | 'active' | 'paused' | 'done' : undefined
      return { kind: 'projectEdit', projectId, ...(str(a.name, 80) ? { name: str(a.name, 80) } : {}), ...(status ? { status } : {}), ...(str(a.emoji, 8) ? { emoji: str(a.emoji, 8) } : {}), ...(a.delete === true ? { remove: true } : {}) }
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
  return null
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
  const commands: Command[] = []
  let dropped = 0
  for (const a of raw) {
    const c = a && typeof a === 'object' ? toCommand(a as Record<string, unknown>, refs, now, busy) : null
    if (c) commands.push(c)
    else dropped++
  }
  // L'IA a déjà proposé l'enregistrement ou le départ : pas de doublon avec les tâches automatiques d'un vol
  if (commands.some((c) => c.kind === 'task' && /enregistr|check-?in|a[ée]roport|\bgare\b/i.test(c.title))) {
    for (let i = 0; i < commands.length; i++) { const c = commands[i]; if (c.kind === 'event') commands[i] = { ...c, noAutoTasks: true } }
  }
  const extraDoubts = pickupDoubts(raw, now)
  let confidence = typeof obj.confidence === 'number' ? Math.max(0, Math.min(1, obj.confidence)) : 0.5
  if (dropped) confidence = Math.min(confidence, 0.5)
  const extra = obj as { warning?: unknown; doubts?: unknown; say?: unknown }
  // V0.63 : les codes internes (E3, T12) ne sortent jamais dans une phrase affichée
  const plain = (x: string) => plainRefs(x.trim(), refs, ctx, said)
  const warning = typeof extra.warning === 'string' && extra.warning.trim() ? plain(extra.warning).slice(0, 400) : undefined
  const doubts = [...(Array.isArray(extra.doubts) ? extra.doubts.filter((d): d is string => typeof d === 'string' && !!d.trim()).map((d) => plain(d).slice(0, 200)) : []), ...extraDoubts].slice(0, 8)
  const say = typeof extra.say === 'string' && extra.say.trim() ? plain(extra.say).slice(0, 1200) : undefined
  if (warning) confidence = Math.min(confidence, 0.6)
  const plan: AiPlan = {
    commands, confidence, summary: summarize(commands, ctx), dropped, lines: commands.map((c) => summarize([c], ctx)),
    ...(warning ? { warning } : {}), ...(doubts.length ? { doubts } : {}), ...(say ? { say } : {}),
  }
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

const clip = (x: string, n = 48) => (x.length > n ? `${x.slice(0, n - 1).trim()}…` : x)
const IMP = ['mineure', 'utile', 'importante', 'critique']
const URG = ['pas pressé', 'bientôt', 'urgent', 'immédiat']
/** Ce que change une modification, en clair : « projet Voyage, importance haute, titre → … ». */
function editLabel(p: TaskPatch, ctx?: Ctx): string {
  const out: string[] = []
  if (p.title) out.push(`titre → « ${clip(p.title, 40)} »`)
  if (p.projectId !== undefined) out.push(p.projectId ? `projet ${ctx?.projects?.find((x) => x.id === p.projectId)?.name ?? '…'}` : 'sans projet')
  if (p.importance !== undefined) out.push(`importance ${IMP[p.importance] ?? p.importance}`)
  if (p.urgency !== undefined) out.push(`urgence ${URG[p.urgency] ?? p.urgency}`)
  if (p.dueAt !== undefined) out.push(p.dueAt ? `le${fmt(p.dueAt).replace(/[()]/g, '')}` : 'sans date')
  if (p.hardDeadline !== undefined) out.push(p.hardDeadline ? `deadline${fmt(p.hardDeadline).replace(/[()]/g, '')}` : 'sans deadline')
  if (p.durationMin !== undefined) out.push(p.durationMin ? `durée ${p.durationMin} min` : 'durée estimée')
  if (p.addDetails) out.push(`détails + « ${clip(p.addDetails, 40)} »`)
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
    switch (c.kind) {
      case 'task': return `${c.thread ? 'Fil' : c.waitingOn ? `En attente ${deWho(c.waitingOn.who)}` : 'Tâche'} : ${c.title}${c.thread && c.nudgeEveryDays ? (c.nudgeEveryDays === 1 ? ' (relance chaque jour)' : ` (relance tous les ${c.nudgeEveryDays} jours)`) : ''}${c.hardDeadline ? ` avant${fmt(c.hardDeadline)}` : fmt(c.dueAt)}`
      case 'listAdd': return `${c.newList ? 'Dans la nouvelle liste' : name(ctx?.lists, c.listId, 'name')} : ${c.items.join(', ')}`
      case 'list': return `Créer la liste « ${c.name} »`
      case 'listCheck': return `Cocher : ${name(ctx?.listItems, c.itemId, 'text')}`
      case 'complete': return `Fait : ${name(ctx?.tasks, c.taskId, 'title')}`
      case 'snooze': {
        const when = c.to === 'tomorrow' ? 'à demain' : c.to === '+1h' ? 'd’une heure' : c.to === 'later' ? 'de quelques jours' : /^\d{4}-\d{2}-\d{2}/.test(c.to) ? `au ${c.to.slice(8, 10)}/${c.to.slice(5, 7)}` : ''
        return `Reporter « ${clip(name(ctx?.tasks, c.taskId, 'title'))} »${when ? ` ${when}` : ''}`
      }
      case 'increment': return `${name(ctx?.resolutions, c.resolutionId, 'name')} +${c.n}`
      case 'session': return `Séance : ${name(ctx?.tasks, c.taskId, 'title')}`
      case 'note': return `Note : ${c.title}`
      case 'project': return `Projet : ${c.name}`
      case 'edit': return `« ${clip(name(ctx?.tasks, c.taskId, 'title'))} » : ${editLabel(c.patch, ctx)}`
      case 'tidy': return 'Ranger les doublons'
      case 'formatNotes': return c.projectId ? `Mettre en forme les notes de ${name(ctx?.projects, c.projectId, 'name')}` : c.all ? 'Mettre en forme toutes les notes' : 'Mettre en forme la note'
      case 'delete': return `Supprimer : ${c.target.type === 'task' ? name(ctx?.tasks, c.target.id, 'title') : c.target.type === 'listItem' ? name(ctx?.listItems, c.target.id, 'text') : name(ctx?.notes, c.target.id, 'title')}`
      case 'toNote': return `En note : ${name(ctx?.tasks, c.taskId, 'title')}`
      case 'toList': return `${name(ctx?.lists, c.listId, 'name')} ← ${name(ctx?.tasks, c.taskId, 'title')}`
      case 'moveItem': return `${name(ctx?.lists, c.listId, 'name')} ← ${name(ctx?.listItems, c.itemId, 'text')}`
      case 'moveNote': return c.projectId ? `Ranger la note « ${clip(name(ctx?.notes, c.noteId, 'title'))} » dans ${name(ctx?.projects, c.projectId, 'name')}` : `Sortir la note « ${clip(name(ctx?.notes, c.noteId, 'title'))} » de son projet`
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
        const what = [c.title ? `renommée « ${c.title} »` : '', c.projectId ? `rangée dans ${name(ctx?.projects, c.projectId, 'name')}` : c.projectId === null ? 'sortie de son projet' : '', c.append ? 'complétée' : ''].filter(Boolean)
        return what.length ? `Note ${n} ${what.join(', ')}` : `Modifier la note ${n}`
      }
      case 'mergeNotes': return `Réunir ${c.noteIds.length ? `${c.noteIds.length} notes` : 'les notes'}${c.query ? ` sur « ${c.query} »` : ''}${c.title ? ` dans « ${c.title} »` : ''}`
      case 'projectEdit': return `${c.remove ? 'Supprimer' : 'Modifier'} le projet : ${name(ctx?.projects, c.projectId, 'name')}`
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

/** Moteur de Jarvis (V0.23) : Auto (Haiku 5.5 par défaut, Sonnet 5.5 pour les demandes difficiles) ou Sonnet 5.5 toujours. */
export type AiEngine = 'auto' | 'sonnet'
export interface AiEndpoint { url: string; token: string; engine?: AiEngine }
/** Fonction de l'app à l'origine de l'appel : le Worker tient un journal par fonction (Réglages › Jarvis). */
export type AiFeature = 'commande' | 'question' | 'briefing' | 'notes' | 'synthese' | 'coherence' | 'recherche-notes' | 'liens' | 'site' | 'taches-note' | 'banc' | 'liste' | 'reponse-mail' | 'veille' | 'mail-jarvis' | 'partage' | 'titre-note' | 'doublons' | 'hygiene' | 'recap'
/** Ce que la boîte aux lettres doit savoir pour choisir le modèle : moteur réglé, poids de la demande, fonction. */
export const engineOf = (ep: AiEndpoint, tier: 'fast' | 'heavy' = 'fast', feature?: AiFeature) => ({ engine: ep.engine ?? 'auto', tier, ...(feature ? { feature } : {}) })
/** Sonnet réfléchit plus longtemps : on lui laisse le temps de répondre (Haiku reprend par Sonnet en cas d'échec). */
export const aiTimeout = (_ep: AiEndpoint, tier: 'fast' | 'heavy' = 'fast') => (tier === 'heavy' ? 90000 : 60000)

export class AiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function post(ep: AiEndpoint, path: string, body: BodyInit, type: string, fetchImpl: typeof fetch, timeout = 20000): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeout)
  try {
    const res = await fetchImpl(ep.url + path, { method: 'POST', body, cache: 'no-store', signal: ctrl.signal, headers: { Authorization: `Bearer ${ep.token}`, 'Content-Type': type } })
    if (res.status === 402) throw new AiError((await res.text().catch(() => '')).replace(/^IA \(Claude\) : /, 'Jarvis IA en pause : ') || 'Jarvis IA en pause : plafond mensuel atteint', 402)
    if (!res.ok) throw new AiError(res.status === 503 ? 'IA non configurée (clé Claude ANTHROPIC_KEY manquante dans le Worker)' : res.status === 429 ? 'Trop de demandes à l’IA : réessaie dans une minute' : `IA : erreur ${res.status}`, res.status)
    return res
  } catch (e) {
    if (e instanceof AiError) throw e
    throw new AiError('IA injoignable (hors ligne ?)', 0)
  } finally { clearTimeout(timer) }
}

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
  return text.length > HEAVY_TEXT || multiCount(text) >= 3 || HEAVY_WORDS.test(text) ? 'heavy' : 'fast'
}
/** Itinéraire ou programme : plusieurs étapes à poser dans l'agenda, Sonnet les suit mieux. */
const TRIP_LIKE = /\b(?:itin[ée]raire|programme du s[ée]jour|carnet de voyage|jour\s*\d+\s*:)/i
/** V0.44 : Haiku passe la main à Sonnet seulement s'il ne trouve rien ou s'il devine vraiment (avant : sous 0,75). */
export const ESCALATE_BELOW = 0.5

export async function askAi(ep: AiEndpoint, text: string, ctx: Ctx, now: Date = new Date(), fetchImpl: typeof fetch = fetch, attached?: string, forceTier?: 'fast' | 'heavy', feature?: AiFeature): Promise<AiPlan> {
  const { messages, refs } = buildMessages(text, ctx, now, attached)
  const tier = forceTier ?? tierOf(text, attached)
  const send = async (list: Array<{ role: string; content: string }>) => {
    const body = JSON.stringify({ messages: list, json: true, maxTokens: attached ? 4000 : 3000, ...engineOf(ep, tier, feature ?? (attached ? 'taches-note' : 'commande')) })
    const res = await post(ep, '/ai/chat', body, 'application/json', fetchImpl, aiTimeout(ep, tier))
    return ((await res.json()) as { content?: string }).content ?? ''
  }
  // V0.56 : pour une demande de l'utilisateur, l'IA peut chercher dans l'app avant d'agir (pas pour un e-mail ou un partage reçu)
  let content: string
  if (feature === undefined) {
    const { converse, LookSession, LOOK_RULES } = await import('./lookup')
    content = (await converse([{ ...messages[0], content: messages[0].content + LOOK_RULES }, ...messages.slice(1)], new LookSession(refs, now), send)).content
  } else content = await send(messages)
  const plan = sanitizePlan(parseAiReply(content, refs, now, ctx, `${text}\n${attached ?? ''}`), text, ctx)
  // Haiku hésite ou ne trouve rien → on redemande à Sonnet (le Worker reprend déjà les réponses illisibles)
  // (une simple réponse, ou une incohérence déjà relevée, n'a pas besoin d'un second avis payant)
  const settled = plan.warning || (plan.say && !plan.commands.length)
  // V0.45 : pas de second avis pour un contenu joint : « rien à faire » est une réponse normale pour un e-mail ou un lien,
  // et ce qui est incertain arrive de toute façon dans l'Inbox, à valider (c'était un appel Sonnet de plus à chaque fois)
  if (ep.engine !== 'sonnet' && tier === 'fast' && !forceTier && !settled && !attached && (!plan.commands.length || plan.confidence < ESCALATE_BELOW)) {
    return askAi(ep, text, ctx, now, fetchImpl, attached, 'heavy', feature)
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
  const res = await post(ep, '/ai/transcribe', blob, blob.type || 'audio/mp4', fetchImpl)
  const { text } = (await res.json()) as { text: string }
  return (text ?? '').trim()
}

/** V0.29 : fiche d'un élément de liste (lien, photo, document, note vocale) tirée de son contenu, en un appel Haiku. */
export interface ItemCard { title?: string; kind?: ListItemKind; summary?: string; info: ListItemInfo }
export async function describeForList(ep: AiEndpoint, content: string, listName: string, fetchImpl: typeof fetch = fetch): Promise<ItemCard> {
  const messages = [
    { role: 'system', content: `Tu ranges un élément dans la liste « ${listName} » de l'utilisateur. D'après son contenu, réponds en JSON seul : {"title": nom court et parlant (60 caractères max), "kind": un de ${LIST_ITEM_KINDS.filter((k) => k !== 'item').join(', ')}, "summary": 1 à 3 phrases en français qui disent ce que c'est et pourquoi c'est intéressant, "address", "hours", "price", "author", "when", "where" (seulement s'ils sont dans le contenu)}. N'invente rien : laisse vide ce que tu ne sais pas.` },
    { role: 'user', content: content.slice(0, 12000) },
  ]
  const res = await post(ep, '/ai/chat', JSON.stringify({ messages, json: true, maxTokens: 600, ...engineOf(ep, 'fast', 'liste') }), 'application/json', fetchImpl, aiTimeout(ep, 'fast'))
  const { content: out } = (await res.json()) as { content: string }
  let o: Record<string, unknown> = {}
  try { o = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)) as Record<string, unknown> } catch { return { info: {} } }
  const s = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined)
  const info: ListItemInfo = {}
  for (const k of ['address', 'hours', 'price', 'author', 'when', 'where'] as const) { const v = s(o[k], 160); if (v) info[k] = v }
  const kind = LIST_ITEM_KINDS.find((k) => k === o.kind)
  return { ...(s(o.title, 80) ? { title: s(o.title, 80) } : {}), ...(kind ? { kind } : {}), ...(s(o.summary, 600) ? { summary: s(o.summary, 600) } : {}), info }
}

/** V0.26 : capture d'écran ou photo jointe dans la discussion → texte retranscrit (dates, heures, lieux, références). */
export async function readImage(ep: AiEndpoint, blob: Blob, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await post(ep, '/ai/read-image', blob, blob.type || 'image/jpeg', fetchImpl, 45000)
  const { text } = (await res.json()) as { text?: string }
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
