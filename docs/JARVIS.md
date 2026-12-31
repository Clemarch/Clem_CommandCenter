# Jarvis : l'assistant du Cockpit (V0.3 local, V0.4 IA, V0.6 répond, V0.8 se corrige, V0.23 Claude, V0.25 contexte total, V0.26 mémoire longue)

Jarvis comprend des phrases en français et les exécute dans le Cockpit, **sans réseau et à 0 €**. Chaque action affiche un bandeau avec **Annuler**. Ce qu'il ne comprend pas n'est jamais perdu : la phrase devient une tâche (barre du Cockpit) ou part dans l'Inbox (Siri, capture).

## V1.04 : ne rien perdre

- **Une copie chaque jour**, au lieu d'une par semaine. Au-delà de 1,4 Mo elle part en morceaux, et une coupure de réseau n'oblige plus à tout refaire. Le serveur garde une copie par jour pendant 7 jours, une par semaine pendant 4 semaines, une par mois pendant 3 mois, puis une par trimestre.
- **Elle ne rate plus en silence.** Réglages › Données dit pourquoi l'envoi a échoué et propose « Copier maintenant ». L'app réessaie seule toutes les demi-heures. Après trois jours sans copie, l'accueil le dit aussi.
- **Tu choisis la date à restaurer** parmi les copies gardées, et plus seulement la dernière.
- **Un +1 garde son jour, même en voyage.** Noté à 0 h 30 à Helsinki, il reculait d'un jour au retour, et changeait d'année le 1er janvier. Chaque fait garde maintenant le décalage de l'iPhone. Ce qui a déjà été noté pendant un voyage en cours est repris, une fois.
- **Une case cochée dans Rappels compte une seule fois, le jour où elle est cochée.** Rappels la renvoie pendant 7 jours. Quand l'app relevait plusieurs envois d'un coup, elle notait deux séances pour une, et datait tout du jour de son ouverture. Une phrase dite à Siri, ou hors ligne, garde aussi son heure.
- **Un élément décoché reste décoché.** Rappels le recochait à la synchro suivante.
- **Le journal garde le nom de ce que tu as fait**, même après la corbeille : tâche, élément de liste, séance, projet terminé.
- **Tes rendez-vous passés n'ont plus de limite.** Avant : 400 jours et 4 000 rendez-vous. Un rendez-vous annulé n'y entre plus ; un rendez-vous ajouté puis passé pendant que l'app était fermée y entre.

**Comment c'est fait** :
- `lib/localTime.ts` : `off`, le décalage de l'iPhone en minutes, et `here()`, qui replace un fait au jour de l'endroit où il a eu lieu. Les +1 se comptent toujours par `entriesHere()`. `guards.test.ts` le vérifie.
- `bridge/backup.ts` et `worker/backup.js` : `/backup/part` envoie et rend une copie en morceaux. L'app et le serveur d'avant comprennent encore l'ancienne copie d'un seul bloc.
- Base en version 5 : la table `past` (rendez-vous passés). L'ancien réglage `calPast` reste jusqu'à la première copie qui contient la table.
- `remindersBridge.ts` : l'heure de chaque dépôt suit ses lignes (`#at`). Un élément décoché prend un nouveau rappel, comme une tâche remise à faire. Les scripts Scriptable ne changent pas.
- `v104.test.ts` : une année inventée, avec un voyage, donne les mêmes comptes sous cinq fuseaux horaires, puis après une restauration sur un téléphone vide.

## V1.03 : le widget de l'écran d'accueil n'est plus figé

- **La cause** : le connecteur Google Drive de Claude coupe la fin d'un fichier qui contient des emojis. Le « 🔁 » ajouté aux cartes Rappels en V0.96 rendait donc le résumé illisible, et le widget gardait son ancien contenu. La copie dans le Drive ne contient plus d'emoji, ni ce que le widget n'affiche pas (`worker/drive.js`).
- **Cockpit fermé** : le serveur vérifie la copie tous les quarts d'heure. Elle suit les e-mails relevés, et un dépôt raté est refait.
- **Le lendemain** : le widget montre ce qui devient à faire ce jour-là, sans attendre l'ouverture du Cockpit. Il redemande ses données toutes les 15 minutes au lieu de 30 (iOS choisit le moment exact).

## V1.02 : un vrai conseil quand tu demandes un conseil

« Par quoi commencer la guitare ? », « quel film ce soir ? », « un menu avec mes recettes », « que visiter en Finlande ? » : toutes ces demandes attendent un avis, pas une action.

**La réponse attendue**, quel que soit le sujet :

1. **Il part de ce que tu as gardé.** Les listes et notes du sujet sont lues en entier, résumés compris. Ce qui vient de lui porte « Mon idée, pas dans tes listes ». Rien de gardé : il le dit, puis donne ses idées.
2. **Il tranche.** Apprendre : 3 à 6 étapes, du plus facile au plus dur, chacune préparée par les précédentes. Choisir : un choix, et deux autres au plus. Enchaîner (menu, visites) : l'ordre où les faire. Des idées : 3 à 5 pistes différentes, la meilleure d'abord.
3. **Ça se lit d'un coup d'œil.** Une ou deux phrases, puis une étape par ligne : quoi, pourquoi maintenant, combien de temps, et le lien vers le réel ou l'élément gardé.
4. **Tu peux commencer tout de suite.** « Pour commencer » donne la première séance, précise et courte.
5. **Il ne touche à rien.** Ni ajout à une liste, ni doublon supprimé. Un bouton propose la suite, avec Annuler : « En faire un projet » pour un apprentissage ou un but de fond, « En faire un plan à cocher » pour un menu ou des visites (une tâche et ses étapes). Une action part seulement si tu la demandes (« … et mets-le samedi »), et tu la valides.
6. **Il répond d'abord, il demande ensuite.** Une seule question, facultative, si ta réponse changerait le conseil (niveau, temps, budget). « Plutôt plus court » ou « j'ai déjà fait la 2 » refait le conseil.

**Un apprentissage est un projet, jamais une tâche.** « Débuter la guitare », « apprendre le finnois », « préparer un marathon » ne se cochent pas un soir : ce sont des projets, et leurs étapes sont les tâches. Un projet du même sujet déjà ouvert (« Guitare ») reçoit les étapes, sans doublon. La règle vaut aussi quand tu le dictes directement. Restent des tâches : une séance (« apprendre la guitare samedi »), une date limite à moins de trois semaines, une leçon ou un texte à savoir, et ce que tu appelles toi-même « tâche » ou « rappel ». « Non, c'est une tâche » ou « non, un fil tous les 2 jours » corrige.

**Ce qui clochait** : le « ? » final était effacé avant d'être cherché. Une question qui ne commençait pas par un mot interrogatif partait donc comme un ordre, et l'IA rangeait au lieu de répondre.

**Comment c'est fait** :
- `adviceAsk.ts` reconnaît la demande. Si les mots ne suffisent pas, l'IA le signale (`"advice":true`) et la question repart par le bon chemin.
- `advice.ts` choisit quoi lire, donne la consigne, puis vérifie la réponse : ordre par difficulté, liens réels, doublons, longueur.
- `undertaking.ts` distingue un projet d'une tâche, pour les conseils, la lecture locale et l'IA.
- `AdviceSteps.tsx` affiche les étapes, gardées dans l'historique.
- Un conseil part à Sonnet, qui raisonne mieux sur l'ordre : quelques centimes de dollar par demande (estimation).
- Banc d'essai : 3 cas de plus (`conseil-…`), qui jugent l'ordre, les liens et l'absence d'action.

## V1.01 : des propositions liées entre elles

- **Deux partages, une même nouvelle liste** : seule la première proposition montre « Créer la liste ». La suivante dit que la liste est déjà proposée et ne sera créée qu'une fois.
- **Tout se met à jour** : une proposition acceptée, et l'autre range dans la liste créée, même si tu la renommes ou la déplaces ensuite. Annulée ou jetée, l'autre propose de nouveau la création.
- **Une correction suit** : le nom ou le projet corrigé sur l'une change aussi sur l'autre.
- **Le même nom** : Jarvis sait ce qui attend dans l'Inbox et reprend le nom exact. « Livre à lire » et « Livres à lire » comptent comme une seule liste. Deux projets différents gardent chacun leur liste.
- **Pareil ailleurs** : un nouveau projet n'est créé qu'une fois ; deux notes proposées sous le même titre n'en font qu'une, complétée ; un élément déjà dans la liste garde les deux liens ; un événement identique n'est pas ajouté deux fois.

## V0.99 : des titres en mots-clés, et tous les liens Instagram relus

- **Titres en mots-clés, pas des phrases** : 2 à 5 mots et 45 signes au plus pour une note, un Reel ou un élément de liste ; un verbe et des mots-clés pour une tâche (« Réserver train Ait Baha »). La règle est dans `src/domain/keywords.ts` et dans chaque consigne donnée à l'IA. Un titre qui invente un nom ou un nombre est refusé. Livres, films, musiques et BD gardent leur titre exact.
- **Tâches déjà là** : les titres trop longs sont relus une fois à l'ouverture, avec Annuler. L'ancien titre reste dans les détails.
- **Réglages › Jarvis › Relire mes liens Instagram** (`src/domain/reread.ts`) : relit les liens des listes, des notes et des carnets, l'un après l'autre. Le nombre et le coût s'affichent avant de lancer. App fermée, la suite reprend à l'ouverture.
  - Élément de liste : nom court, et les champs vides se remplissent (type, résumé, prix, où l'acheter, description).
  - Texte technique recopié (« Jarvis --- [Reel Instagram… ») : remplacé par son récap, même à l'intérieur d'un carnet.
  - Lien seul sur une ligne : ce que c'est s'écrit juste au-dessus.
  - Ce que tu as écrit reste. Chaque changement montre l'avant, et s'annule seul ou avec tous les autres, même plus tard.
- **Coût** : environ 0,3 centime de dollar par lien avec Haiku 5.5, et jusqu'à 2,8 centimes quand Instagram refuse la page et que le serveur doit chercher sur le web.
- **Un Reel resté brut n'entre plus seul dans un carnet** : il attend d'être mis au propre.

## V0.98 : une seule liste par nom, et des BD complètes, même déjà rangées

- **Plus de liste en double** : deux partages en attente proposaient chacun de créer la même liste. Une liste du même nom est maintenant réutilisée, et la proposition le montre avant l'accord (`src/domain/jarvis/sameList.ts`). Les doublons déjà là sont réunis une fois, avec Annuler ; la liste vidée va à la corbeille.
- **BD déjà rangées** : celles qui n'ont ni « BD : » ni auteurs sont complétées à l'ouverture, 6 par passage, avec Annuler (`src/domain/jarvis/comicsTidy.ts`). Chaque élément n'est traité qu'une fois.
- **« Top 5 BD… » sans aucun titre** : une recherche web retrouve la sélection, et chaque titre devient un élément, à vérifier avant d'accepter. Introuvable : Jarvis demande les titres ou une capture. Le nom de la sélection, son résumé et le compte qui l'a publiée partent à la recherche.
- **Plus de ligne « à compléter »** dans une description.

## V0.97 : retrouver les tâches validées

- **Section « Faites depuis 48 h »**, repliée en bas de l'onglet Tâches (`src/features/cockpit/DoneRow.tsx`). Toucher la coche remet la tâche à faire, avec Annuler.
- **Page « Tâches faites »** : tout l'historique, par jour, avec une recherche et un filtre par projet. Rien n'est effacé. Les fantômes ont leur propre page.
- **Remettre à faire, c'est revenir en arrière** (`reopenTask`, `src/domain/actions`) : la tâche retrouve sa date, et la coche est défaite partout (suivi, liste, tâche découpée, prochaine occurrence). Jarvis fait pareil. Si la série a déjà continué, la tâche revient une seule fois, sans se répéter.
- **App Rappels** : un rappel coché le reste, et Cockpit Sync le renvoie pendant 7 jours, ce qui refermait la tâche. Une tâche remise à faire prend donc un nouveau rappel. Une tâche supprimée puis cochée dans Rappels ne recrée plus d'occurrence.

## V0.96 : le type de chaque carte, et moins de réveils de l'écran

- Chaque carte de l'écran verrouillé commence par son type, comme le widget « Cockpit du jour » : ⚪️ tâche, 🔁 fil continu, ⏳ en attente (`TYPE_SIGN`, `src/domain/lock.ts`).
- Une carte de Rappels tient plus de 4 heures en pratique : Cockpit Sync ne la fait revenir qu'après 4 heures, au lieu de 50 minutes. Les passages de 7 h, 13 h et 19 h suffisent. Ce qu'on sait d'iOS : [Écran verrouillé](ECRAN_VERROUILLE.md).
- La fenêtre « Synchro faite » dit combien de cartes sont posées et à quelle heure, ou pourquoi il n'y en a pas.

## V0.95 : dire à Jarvis quoi faire d'un e-mail, en une phrase

- **Une case texte sur chaque élément de l'Inbox**, même quand Jarvis n'a rien proposé (`src/features/inbox/FicheReply.tsx`). Avant, elle n'existait que sur certaines propositions : un e-mail n'avait que des boutons.
- **Des mini tags guident la phrase** : Tâche, Agenda, Note, Liste, Suivi (`src/domain/jarvis/tags.ts`). « Tâche » + « payer avant le 20 » : Jarvis lit l'e-mail et crée cette tâche. Un tag sans phrase range tel quel, sans IA.
- **Ta phrase est un ordre** quand Jarvis n'avait rien proposé ou que tu as choisi un tag : c'est fait tout de suite, avec Annuler. Il montre d'abord et attend s'il a un doute, s'il range ailleurs que demandé, ou si l'action modifie ou supprime quelque chose.
- **Jarvis dit ce qui le bloque** : l'alerte d'un e-mail sans action (adresse inconnue, date passée, message suspect) était perdue et la carte ne montrait que les boutons. Elle reste maintenant sur la carte.
- **Un e-mail se lit d'un coup d'œil** : expéditeur, objet, début du message ; un appui montre la suite.

## V0.94 : une réponse à Jarvis donne toujours quelque chose, et les BD ont leurs auteurs

- **Ta réponse se voit tout de suite** sous la proposition, avec « Jarvis lit ta réponse… ». Si elle échoue (réseau, réponse trop lente, IA en pause), la raison reste écrite sur la fiche et ton texte revient dans le champ. Avant, seul un message de 3 secondes le disait (`src/features/inbox/FicheReply.tsx`). Le champ grandit avec le texte.
- **« Oui applique les 2, mais mets plutôt… »** : Jarvis corrige, puis range, avec Annuler. S'il reste un doute, ou si les actions ne sont plus les mêmes, il montre la correction et attend (`appliesToo` dans `src/domain/jarvis/reply.ts`). « Oui applique les 2 » se comprend sans IA.
- **Une action mal écrite par l'IA** est redemandée à Sonnet au lieu d'être perdue ; la liste à créer peut être désignée par son nom.
- **BD = bande dessinée** : l'élément s'écrit « BD : Titre — Auteurs ». Auteurs absents du contenu : une recherche web, une seule par proposition, 6 titres au plus, et seuls les titres partent (`src/domain/jarvis/comics.ts`). Non trouvés : c'est dit, rien n'est inventé.

## V0.93 : des cartes qui tiennent plus d'une heure

- iOS ne promet qu'une heure à une notification « Time Sensitive ». Cockpit Sync fait donc revenir chaque carte de plus de 50 minutes à chacun de ses passages, au lieu de trois fois par jour. Lancé toutes les heures de 7 h à 21 h, il garde les 5 cartes toute la journée. Guide : [Écran verrouillé](ECRAN_VERROUILLE.md).
- Une tâche prévue à une heure précise garde sa carte le jour même, même si 5 autres sont plus urgentes.

## V0.92 : Bark coupé, ses anciennes relances aussi

- Le serveur garde les relances de Bark 30 jours à l'avance. Si Bark avait été coupé avant la V0.83, elles restaient dans sa file et sonnaient encore, avec les dates d'avant un report. Le Cockpit les efface maintenant à la première ouverture, et recommence tant que le serveur n'a pas répondu (`barkToClear`, `src/domain/bark.ts`).
- Un appareil qui n'a jamais réglé Bark ne touche toujours pas aux relances d'un autre.

## V0.91 : changer les plans en une phrase, et Jarvis voit tout

- **Une phrase, plusieurs demandes** : « Demain on part à 9h en bus aux cascades. Oublie tout ce qui concerne la randonnée. » va en entier à l'IA (Sonnet). Avant, une règle de l'iPhone n'en lisait qu'un bout, et retirait les cascades. Une règle ne répond plus que si la phrase ne demande qu'une chose (`oneRequest` dans `src/domain/jarvis/gate.ts`). « Supprime le musée » reste immédiat.
- **Annulé, gardé, nouveau** : l'IA trie les événements du jour avant d'agir. Le guide n'a pas besoin d'être mis à jour : tes changements passent par-dessus, et les versions suivantes gardent les moments que tu as retirés.
- **Sans réseau**, un changement de plans attend au lieu d'être deviné. Une action refusée est dite (« Pas fait : … »).
- **Changer de projet d'un coup** : « associe tous les objets dessin du projet Loisirs au projet Dessin » range tâches, notes et listes ensemble. L'IA voit maintenant dans quel projet est chaque note et chaque liste.
- **Une tâche validée n'est plus proposée** : les questions restées ouvertes (« Je décale ? », « Tout reporter à demain », plan du jour) se corrigent ou se ferment quand tes tâches changent (`src/domain/jarvis/asks.ts`).

### Jarvis voit tout

- **Ce qu'il cherche en plus** (`src/domain/jarvis/lookup.ts`, `sight.ts`) : e-mails relevés et leur texte, jours passés (rendez-vous, tâches faites, séances, focus, sommeil et pas), météo sur 8 jours, Inbox et ses propositions, corbeille, tâches archivées, missions, synchro et pannes. Une tâche lui arrive avec son étape, sa durée, sa répétition, la personne attendue, ses pièces jointes et ses séances ; un élément de liste avec son lien, son adresse, son prix et ses notes.
- **Notes d'un événement de l'iPhone** : Cockpit Sync V0.91 envoie leurs 400 premiers signes. Script à recopier dans Scriptable, sinon tout marche sauf ces notes.
- **Ce qu'il sait faire en plus** (`moreActions.ts`, `more.ts`) : rouvrir une tâche faite ou sortir de la corbeille, corriger un passage de note, changer mots-clés, étape et personne attendue, dates et étapes d'un projet, corriger ou supprimer une liste ou un suivi, corriger un élément ou en faire une tâche, accepter ou écarter une entrée de l'Inbox, trier les e-mails.
- **Un e-mail ne donne jamais d'ordre** : dès que Jarvis a lu un e-mail ou une entrée de l'Inbox, ce qu'il propose attend ton oui, même en mode Autonome. Trier un e-mail demande toujours.
- **Avec beaucoup de données**, l'objet dont tu parles arrive toujours à l'IA (avant, il pouvait être coupé), et ce qui n'est pas montré lui est signalé.
- **Ce qu'il ne voit toujours pas** : une photo ou un mémo vocal pas encore lu, les documents verrouillés. La santé et la fiche suivent le réglage « L'IA peut lire ma fiche », les notes le leur.
- **Contrôle** : `eyes.test.ts` pose une marque unique dans 49 informations de l'app et vérifie que chacune se retrouve. Un nouveau champ s'ajoute là.

### Le widget de l'écran d'accueil suit tout de suite

- **Une tâche faite part du widget** : le résumé est déposé 1 à 2 secondes après chaque changement, et encore quand tu quittes l'app. Avant, il attendait la synchro de 5 minutes ou la prochaine ouverture.
- **Titres entiers** : le résumé garde 120 caractères au lieu de 60, et dit si une ligne est un fil continu.
- **Accents des e-mails réparés** : « crï¿½ation » redevient « création », dans le widget et dans E-mails (`mendText`, `worker/mail.js`). Quand l'expéditeur a perdu l'accent, il est deviné.

### Titres entiers et projet des listes

- Un titre trop long passe à la ligne au lieu de finir par « … », dans toutes les pages.
- Chaque liste dit à quel projet elle est rattachée.

## V0.90 : les tâches urgentes en cartes sur l'écran verrouillé

- **Cartes** remplace **Personne** dans « Qui fait sonner tes tâches » (V0.88). Cockpit Sync donne une heure aux 5 tâches ou fils les plus urgents : leur carte Rappels, « Time Sensitive », reste sur l'écran verrouillé. Guide : [Écran verrouillé](ECRAN_VERROUILLE.md).
- Une carte non cochée revient au premier passage après 7 h, 13 h ou 19 h, même si tu l'as balayée. Une carte cochée laisse la place à la suivante. Une tâche reportée dans Rappels garde l'heure que tu lui donnes.
- Une carte n'a qu'une ligne : au-delà de 38 caractères, elle perd ses petits mots (« Réserver rando vers cascades Oued Zem »). Le titre complet reste dans le Cockpit.
- L'agenda en fond d'écran (V0.88, script Cockpit Fond) est retiré.

## V0.86 : des tâches de voyage qui disent quoi, où et quand

- **Relues avec le carnet** : chaque tâche ouverte tirée d'un carnet, ou rangée dans le projet d'un voyage avec un titre obscur, est relue une fois avec la première page du PDF et les jours qui restent. « Réserver le billet ONX Ticket » devient « Réserver le train pour Ait Baha — Beni Mellal, sam. 2 janv. » (`src/domain/jarvis/clearTitles.ts`). Sonnet s'en charge, un appel par carnet.
- **Rien d'inventé** : un nom, un nombre ou une date absents du carnet font refuser le titre. Sans limite écrite, la tâche reçoit la veille du jour concerné.
- **Une action par tâche** : « Réserver le dîner du 31 et la randonnée du 29 » devient deux tâches. Une action déjà couverte par une autre tâche s'en va. Hors voyage aussi (« Appeler la banque et envoyer le dossier »).
- **Annuler** remet tout. Un titre écrit ou rétabli par toi n'est pas touché, et la version suivante du PDF garde ces tâches tant que sa phrase ne change pas.

## V0.85 : tes tâches en permanence sur l'écran verrouillé, sans bruit

- **Cockpit Widget** montre sur l'écran verrouillé ce qui est à faire maintenant ou en retard, et les fils en retard. Plus d'agenda. Deux widgets côte à côte font 6 lignes, et la ligne au-dessus de l'heure donne le compte. Guide : [Écran verrouillé](ECRAN_VERROUILLE.md).
- Le résumé contient aussi ce qui devient à faire dans les 7 jours : le widget le montre à son heure, même sans ouvrir le Cockpit (`src/domain/lock.ts`). Sans réseau, la dernière liste reste affichée.
- **Qui fait sonner tes tâches** a un troisième choix, **Personne** : ni Bark ni Rappels ne sonnent, sauf les alarmes.

## V0.84 : supprimer un document périmé

- **Tous les documents se suppriment**, itinéraires compris : en bas de la fiche, **Supprimer le document**. Avant, un itinéraire n'avait pas ce bouton.
- **Ce qui en vient est listé d'abord** : les tâches encore ouvertes et les événements à venir. Tout est coché ; décoche ce que tu gardes. L'événement d'un billet, ou un événement que tu as créé ou déplacé, n'y figure pas. Le projet reste (`src/domain/docDelete.ts`).
- **À la voix** : « supprime l'itinéraire Portugal », « supprime ce document ». Jarvis montre la liste et attend ta réponse.
- **Annuler** remet tout. Dans l'app Fichiers, le document passe dans **Retirés**.

## V0.83 : Rappels ou Bark, et des alertes qui ne réveillent plus personne

- **Qui fait sonner tes tâches** (Réglages › Notifications) : Rappels, même sans réseau, ou Bark. Revenir à Rappels vide la file du serveur, puis propose de lancer Cockpit Sync.
- **Une tâche critique sans date sonne enfin dans Rappels** : au prochain créneau de 9 h, 14 h ou 19 h. Avant, elle prenait l'heure de sa création, déjà passée.
- **Bark plus doux** : sons calmes, volume 2 sur 10 au lieu de 7 et 8, plus de sonnerie de 30 secondes. Le réglage Fort, Doux ou Coupé vaut aussi pour les alarmes, et « Fort » ne dépasse plus 4 sur 10.

## V0.82 : la description complète d'un élément de liste

- **Un lien gardé dans une liste** : ce qui aurait fait une note (le récap du Reel ou de la page) va en entier dans la **Description** de l'élément, sous son nom (`pageDescription` dans `src/domain/jarvis/keepLink.ts`). Une page sans récap n'y va que si elle est courte ; sinon Jarvis écrit l'utile. Quand un lien donne plusieurs éléments, chacun reçoit ce qui le concerne.
- **Ton avis compte** : ce que tu dis de l'élément en l'envoyant ou en répondant sur la fiche va dans sa description.
- **Ajouter un lien dans une liste**, ou « Relire et résumer » : la description se remplit si elle est vide. Ce que tu as écrit n'est jamais remplacé.

## V0.81 : des titres clairs, des liens qui restent

- **Titres illisibles** : Jarvis relit seul les titres des tâches ouvertes et réécrit ceux qu'on ne comprend pas (coupés, trop longs, sans verbe, une simple adresse) : verbe d'abord, 60 caractères au plus (`src/domain/jarvis/clearTitles.ts`). À l'ouverture, puis peu après une nouvelle tâche. Un nombre ou une date absents du texte font refuser le titre. Annuler rend l'ancien, et un titre que tu as écrit ou rétabli n'est plus touché. Une tâche liée à un document verrouillé n'est jamais envoyée.
- **Carnet de voyage** : dans « À réserver », ce qui précède les deux points dit de quoi il s'agit. Le titre devient « Réserver : Train pour… », le reste va dans les détails. La version suivante du PDF garde les titres réécrits.
- **Un lien partagé** : chaque élément de liste garde l'adresse d'où il vient. Une note qui répète l'élément entre dans ses détails au lieu de rester seule (`src/domain/jarvis/keepLink.ts`). Restent des notes : les recettes, les astuces et conseils, et ce que tu demandes en note. À la première ouverture, les éléments déjà rangés retrouvent leur lien, avec Annuler.
- **Élément de liste** : nom, description, résumé et lien se modifient sur place. La description ne part pas dans une liste partagée.
- **Bandeaux** : cinq secondes au plus (huit quand il y a un choix), et un glissement du doigt les enlève. Le doigt posé les retient.
- **Projet sans tâche** : c'est normal. Ni le Bilan ni Jarvis ne le signalent.

## V0.80 : confier une mission

- **Page Jarvis › Missions**, ou « Mission : trouve… » dans la conversation. Jarvis écrit un plan de trois à cinq étapes et son coût estimé ; tu le corriges, tu le lances ou tu l'abandonnes. Rien ne se cherche avant.
- **App fermée** : les étapes avancent sur ton serveur (`worker/mission.js`, mené par l'alarme de l'objet durable). Chacune est enregistrée : une coupure reprend à l'étape en cours. Tu peux arrêter puis reprendre. Un message arrive à la fin, jamais entre 22 h et 7 h.
- **Une seule question** au plus, sans bloquer la mission. Répondre après coup refait la conclusion, sans nouvelle recherche.
- **Le résultat** : une recommandation, un tableau, les sources, ce qui n'a pas été vérifié, et des suites (tâche, agenda, adresse) que tu ajoutes une par une, avec Annuler.
- **Ce qu'il ne peut pas faire** : réserver, payer, écrire, créer un compte. Aucun outil n'existe pour ça. Haiku cherche et lit, sans connaître ton agenda : il ne reçoit que le texte de l'étape. Sonnet prépare et conclut, sans accès au web. Une page n'est citée que si elle a vraiment été trouvée ou ouverte.
- **Limites** : 10 recherches, 15 minutes et 0,50 $ par mission, 4 $ par mois. Une étape déjà partie peut dépasser un peu. À la limite, il rend ce qu'il a, et le dit. Quand le budget du mois approche de la fin, les missions s'arrêtent avant le reste de Jarvis.
- **Ce qui part** : ta demande, ton voyage, ton agenda de 14 jours, tes projets et des titres de tâches, triés comme le dossier de la V0.79. Une mission est effacée du serveur après 30 jours, ou quand tu la supprimes.

## V0.79 : Jarvis travaille app fermée

- **Un dossier de travail réduit** est gardé sur ton serveur : tâches en cours, agenda de 14 jours, projets actifs, jours de voyage préparés, noms des listes (`src/domain/jarvis/workfile.ts`). Jamais : documents verrouillés, santé, banque, papiers, « Mon contexte », mémoire, notes, texte des e-mails. Le tri se fait par mots avant l'envoi ; un rendez-vous privé garde sa place sans son nom. Tout s'efface après 7 jours sans ouvrir l'app, ou dès que tu coupes (Réglages › Jarvis › Travailler app fermée).
- **Deux passages par jour**, à l'heure de l'endroit : le matin (message à 7h31) et le soir (19h01). Si le résumé de l'app part au même moment, les deux n'en font qu'un. Entre les deux, un regard tous les quarts d'heure (`worker/work.js`).
- **Il surveille, sans IA** : un e-mail qui change un trajet ou une réservation des cinq prochains jours, une réponse que tu attendais, la pluie, l'orage ou la forte chaleur sur une sortie. L'IA n'est appelée que pour expliquer un changement trouvé.
- **Il sait se taire** : trois messages par jour au plus (tâches critiques à part ; les briefings que tu as demandés comptent, mais partent toujours), rien entre 22 h et 7 h. Trois « Pas utile » de suite font taire un sujet, que tu peux reprendre.
- **Il ne modifie rien** : une proposition attend ton oui dans la page Jarvis, avec Annuler.
- **Préparer le lendemain en voyage** : dès 16 h, l'accueil montre l'heure du départ, les billets, la météo, la nuit, les adresses et ce que ton carnet dit de l'argent liquide (`src/domain/jarvis/tomorrow.ts`). Lisible sans réseau.
- **Un partage est compris aussitôt** : l'app fermée, sa fiche se prépare sur le serveur avec la même demande que l'app ; l'app la vérifie à l'ouverture. E-mails, sujets privés et longs documents attendent l'app.
- **Page Jarvis › App fermée** : ce qu'il a fait, pourquoi, le coût, et **Utile / Pas utile**.

## V0.78 : l'Inbox en quelques décisions, tes adresses à l'arrivée

- **Vider l'Inbox** : ce que Jarvis a déjà compris est regroupé en quatre groupes au plus (périmé ou déjà gardé, dans tes listes, à faire et à l'agenda, en notes). Un toucher par groupe, sauf ce que tu décoches, avec Annuler (`src/domain/jarvis/tidyInbox.ts`). Un doute ou un choix reste à regarder un par un. Le regroupement se fait sans IA ; elle ne regarde que ce qui n'a jamais été compris (20 éléments au plus), sans rien ranger, et jamais un e-mail.
- **Une fois par semaine**, à l'ouverture, si au moins quatre éléments sont prêts, Jarvis te le dit.
- **Tu arrives quelque part** : deux jours avant, puis sur place, l'accueil montre les adresses que tu y as gardées, avec horaires, prix et lien vers Plans (`src/domain/jarvis/addresses.ts`). Lisible sans réseau. « Près de ton hôtel » veut dire : même rue ou même quartier dans l'adresse ; aucune distance n'est calculée.

## V0.77 : répondre à Jarvis, relier, et apprendre de tes choix

- **Répondre sur la fiche** : « plutôt samedi soir », « compare avec les deux autres », « c'est pour l'anniversaire de … ». La proposition est corrigée sur place, avec Annuler ; le lien ou l'image d'origine reste (`src/domain/jarvis/reply.ts`). Un oui, le nom d'une suite déjà proposée ou « laisse tomber » se comprennent sans IA. Ce que tu dis est marqué **dit par toi**.
- **Relié à ta vie** : pour lire un contenu, Jarvis reçoit aussi le voyage, les projets, et ce que tu as déjà gardé de semblable (éléments de liste, notes, tâches), trouvé par les mots et par le sens (`src/domain/jarvis/kin.ts`). La fiche montre les objets reliés ; l'app n'accepte que ceux qui existent. Le sens passe par Cloudflare comme pour les documents : ni note verrouillée, ni aucune note si tu ne les partages pas avec l'IA.
- **Pas deux fois la même chose** : même lien ou même nom déjà dans une liste, c'est dit avant d'ajouter.
- **Apprendre de tes choix** : quand Jarvis hésitait ou s'est trompé et que tu ranges trois fois de suite le même genre de contenu au même endroit, il propose une règle dans l'Inbox. Rien n'est retenu sans ton oui ; les règles se corrigent et s'effacent dans Réglages, « Règles de rangement » (`src/domain/jarvis/choices.ts`).

## V0.76 : Jarvis comprend ce que tu lui envoies

- **Un lecteur par source** (`worker/readers.js`) : Google Maps et Plans (nom, adresse, position), YouTube (titre, chaîne, description entière), TikTok (légende, lieu, images d'un diaporama), et les publications Instagram à plusieurs images (six lues au plus). Un site qui refuse d'être lu : Jarvis demande une capture d'écran au lieu d'inventer.
- **L'IA qui décide voit l'image**, en plus du texte lu dessus (`src/lib/aiImage.ts`). Une image envoyée par la feuille de partage rejoint la capture, et suit l'élément rangé (`src/domain/jarvis/sharedImage.ts`).
- **Une fiche** en tête de la proposition : ce que c'est, pourquoi tu l'as sans doute gardé, et chaque information avec son origine, **lu**, **déduit** ou **web**. L'app vérifie : une information dite « lue » qui n'est pas dans le contenu devient « déduite », et un numéro ou un prix venu de nulle part n'entre pas dans une liste (`src/domain/jarvis/fiche.ts`).
- **Une seule suite quand c'est évident**, deux ou trois à choisir quand elles se valent (envie, cadeau, à acheter).
- **Un lieu sans adresse ou sans horaires est cherché sur le web**, une seule fois, 6 lieux au plus ; seuls son nom, sa ville et sa description partent (`src/domain/jarvis/places.ts`).
- **Une note en vrac** est mise au propre, et ses tâches proposées à part.
- **Un événement qui tombe sur un autre** est signalé avant de l'ajouter.

## V0.75 : un Jarvis plus rapide, qui se corrige du doigt

- **Toucher pour corriger.** Dans une proposition ou une réponse de Jarvis, le projet, la liste, la date, le titre sont surlignés : un toucher les change, sans refuser le reste. La correction sert de leçon (`src/domain/jarvis/editable.ts`, `src/features/jarvis/EditableLine.tsx`).
- **Copier une note en texte simple**, d'un toucher, sans titres ni gras ni puces Markdown (`copyText`, `src/lib/markdown.ts`).
- **Une consigne en deux parties** : un socle court, toujours le même (gardé en mémoire chez Claude, donc presque gratuit et plus rapide), et les règles du sujet seulement quand la phrase en parle (`src/domain/jarvis/prompt.ts`). La seconde lecture par Sonnet a toutes les règles.
- **Un seul délai.** L'app dit au serveur combien de temps elle attend ; le serveur s'arrête juste avant, et ne passe la main à Sonnet que s'il en a le temps (`src/domain/jarvis/aiNet.ts`, `worker/mailbox.js`).
- **La réponse s'écrit au fur et à mesure** dans la conversation.
- **Les vraies raisons.** Connexion coupée : la demande est gardée et repart seule (20 s, 1 min, 3 min, puis au retour du réseau). IA trop lente ou en panne : Jarvis le dit, ne change rien, et **Réessayer** refait la même demande.
- **« Non laisse tomber », « en fait non », « rien, merci »** ne défont jamais ce qui est déjà fait.
- **E-mails** : seuls les envois automatiques de services connus (billets, factures, livraisons) sont analysés sans rien demander. Une personne, un doute, un sujet privé (santé, banque, impôts, démarches) : ils attendent **Analyser** (`fromService`, `worker/mail.js`).
- **Banc d'essai refait** (Réglages › État et coûts) : 72 demandes et entrées inventées suivent le vrai chemin de l'app, sur des données à part, à une date fixe ; bonne action, bons détails et temps de réponse, sans mélanger les pannes et les incompréhensions (`src/domain/jarvis/bench/`). **Garder comme exemple** y ajoute les tiennes, qui restent sur l'appareil.

## V0.74 : tes documents dans Fichiers, et les anciens voyages remis en ordre

- **Un dossier « Cockpit » dans l'app Fichiers**, tenu par le script Cockpit Sync V0.25 : tes documents rangés par genre, lisibles sans réseau. Un fichier déposé dans **À ranger** arrive dans Documents. Mode d'emploi : [SYNCHRO_BOITE_AUX_LETTRES.md](SYNCHRO_BOITE_AUX_LETTRES.md), 3.5 bis (`src/bridge/folder.ts`, `worker/folder.js`).
- **Les versions d'un même voyage rangées à part** avant la V0.71 se fondent dans la plus récente, une seule fois, au premier lancement. Jarvis le dit et propose le ménage du Calendrier ; Annuler reste possible (`src/domain/tripCatchup.ts`).
- **Banque, impôts et paie** : un nouveau relevé, RIB, avis d'impôt ou bulletin de paie est verrouillé pour l'IA d'office, comme la santé et les papiers officiels.

## V0.73 : le Calendrier tient tes décisions

- **Une étape retirée le reste.** « Iso Salo ne fait plus partie du voyage », « on ne va plus à Oulu », « enlève Vanha Porvoo du 27 décembre du voyage » : le programme, le Calendrier et les tâches nées du guide l'oublient, et les prochaines versions du guide ne la remettent pas (Jarvis le dit). Un billet n'est jamais retiré sans te demander. « Remets Iso Salo dans le voyage » la fait revenir.
- **Un moment retiré** (« enlève le massage ») le reste aussi d'une version à l'autre, même décalé de trois jours au plus. Un trajet effacé à la main dans l'app Calendrier n'est pas remis.
- **Un début et une fin, toujours.** La journée entière est réservée aux villes (« 📍 Helsinki »), aux anniversaires, et à ce que tu dis « toute la journée ». Sans heure, Jarvis te la demande ; pour un document, il l'estime et l'écrit (« à vérifier »).
- **Billet et guide en désaccord.** Le billet gagne, le programme n'affiche plus que lui, et Jarvis demande « Quelle heure est la bonne ? ».
- **Visites et repas** dans un calendrier « Voyage » à part ([mode d'emploi](CALENDRIER.md#visites-et-repas-du-voyage-v073)).
- **Rappel à l'arrivée** : si le trajet change d'heure, le rappel suit. Celui que tu as déplacé toi-même est laissé.

Code : `tripPlace.ts`, `eventTime.ts`, `tripMirror.ts`, `tripDiff.ts` (`clashAsk`), `arrival.ts` (`followArrivals`).

## V0.72 : Jarvis cherche dans les documents

- **Chaque document est coupé en passages, avec leur page**, dès son arrivée, sur l'iPhone (`src/domain/docIndex.ts`). Sa fiche dit où il en est : « 38 pages, 142 passages : Jarvis cherche dedans ».
- **Trois recherches fondues** : les mots exacts, les formes proches (faute de frappe, pluriel) et le sens (« argent liquide » trouve « dollars »). Le sens vient de vecteurs calculés une fois par passage chez Cloudflare (Workers AI, modèle bge-m3, `worker/embed.js`), dans le quota gratuit de 10 000 neurones par jour ; au-delà, l'appel est refusé, pas facturé. Sans réseau, les mots suffisent.
- **« Selon le PDF du Maroc » ne cherche que dans le PDF du Maroc.**
- **Une réponse tirée d'un document montre sa page**, à un toucher. L'app vérifie que la phrase citée est vraiment dans le document ; sinon, elle le dit.
- **Sans IA**, Jarvis montre le passage lui-même. La recherche du Cockpit donne aussi les passages.
- **Confidentialité** : un document verrouillé n'est cherchable que par toi. Aucun de ses passages ne part, ni vers Claude, ni vers Cloudflare. Couper « L'IA peut lire mes notes » arrête tout envoi.
- **« Rappelle-moi de retirer de l'argent quand j'arrive dans la prochaine ville »** : une tâche à l'heure d'arrivée du prochain trajet, prise dans le Calendrier d'abord, dans le guide sinon (`src/domain/jarvis/arrival.ts`). Une heure estimée est dite estimée.
- « Bus Vanha Porvoo → Vanha Vaasa, 2h » dure 2 h dans le programme (1 h avant).

## V0.71 : aucun document perdu

- **Un seul chemin pour tous les fichiers** : raccourci « Vers Cockpit », pièce jointe d'un e-mail, ajout dans l'app. Le fichier d'origine est gardé d'abord, lu ensuite, et rangé dans **Documents**. Avant, le raccourci n'envoyait que le texte d'un PDF, et une pièce jointe n'était gardée que si Jarvis créait un événement ou une tâche.
- **Tous les formats** : PDF, images, Word, Excel, PowerPoint, OpenDocument, billets Wallet, calendriers, e-mails, tableurs, texte. Leur texte est lu sur l'iPhone, sans IA (`src/lib/fileText.ts`). Un format inconnu est gardé quand même.
- **Une barre de suivi** en tête des Documents : copie, lecture, rangement, ou la raison d'un échec avec **Réessayer**. Un passage coupé reprend tout seul (`src/domain/intake.ts`, `worker/inbound.js`).
- **Une nouvelle version remplace l'ancienne même si son titre ou ses dates changent** : un voyage se reconnaît à sa destination et à ses dates. Ses anciens trajets quittent le Calendrier, et les tâches qu'il ne demande plus s'en vont si tu n'y as pas touché.
- **« D'après le PDF du Maroc » prend le Maroc**, et seulement le jour demandé. S'il n'est pas là, Jarvis le dit au lieu de prendre un autre voyage.
- **Une phrase de résumé n'est plus une tâche** (« En bref : deux jours de Draa… »).
- **Santé et papiers officiels verrouillés d'office** : l'IA ne les lit pas tant que tu ne l'autorises pas sur leur fiche. Les pages d'un PDF partagé ne partent plus à l'IA sous forme d'images.
- **À faire une fois** : ajouter le champ `fichier` au raccourci ([mode d'emploi](CAPTURER_PARTOUT.md), §1).

## V0.70 : des notifications lisibles, sans doublon

- **Rappels se tait aussi pour les tâches critiques.** Il garde la liste ; seules les alarmes y sonnent encore. Décocher « Rappels ne sonne plus en double » rend le secours sans réseau.
- **Un titre long n'est plus coupé** : le début en gras, la suite juste dessous. Le texte ne répète plus « Importante · Immédiat », que l'icône dit déjà ; il garde le projet, le retard, la date limite et la personne attendue.
- **Son des critiques** : Fort, Doux ou Coupé (Réglages › Notifications › Relances urgentes).

## V0.69 : une seule date, limite en option

- **La fiche d'une tâche montre une date**, celle où elle revient et sonne. « + Ajouter une date limite » n'apparaît qu'en petit dessous ; « avant vendredi » dit à Jarvis la remplit toujours. La fenêtre ne se règle plus dans la fiche ; une tâche qui en a déjà une la garde, et peut la perdre d'un ✕.
- **La date limite sonne avant l'heure** : à 9 h les deux jours d'avant et le jour même, 2 h avant, puis à l'heure dite. Un report choisi est respecté : rien ne sonne avant lui (`src/domain/rules/limit.ts`).
- **Un report ne cache plus la limite** : la carte dit « Revient dimanche 09:00 · limite mardi 18:00 ».
- **Reporter après la limite prévient**, dans la feuille de report, le bandeau et la réponse de Jarvis, sans bloquer.

## V0.68.1 : une tâche reste sous le doigt quand tu la règles

- **Toucher Imp ou Urg ne déplace plus la tâche tout de suite.** Elle garde sa place tant que tu règles, puis rejoint la bonne section 4 s après le dernier toucher. Avant, elle partait à chaque toucher, parfois dans « Prévu plus tard », qui est replié.
- **Si elle change de section, un bandeau dit laquelle**, avec **Voir**. Même chose pour la place dans la liste complète d'un projet, sans bandeau : elle n'y change pas de section.

## V0.68 : Jarvis tient le Calendrier au niveau du guide

- **Une nouvelle version du guide arrive** (v15 puis v16) : les trajets et réservations nouveaux s'ajoutent au Calendrier, ceux qui ont changé d'heure sont déplacés, et ceux qui venaient d'une ancienne version sont retirés. Jarvis dit ce qu'il a fait, avec **Annuler**. Un événement que tu as créé ou déplacé toi-même n'est pas touché ; une ressemblance sans certitude est demandée.
- **« Mets à jour le calendrier avec la v16 »** fait la même chose tout de suite, sans IA.
- **« Tu as bien mis à jour le calendrier ? »** : la réponse porte toujours un bouton qui corrige. Jarvis peut proposer de créer, déplacer ou supprimer n'importe quel événement, et ne renvoie plus au travail à la main.
- **Annuler** marche aussi plus tard dans la discussion pour tout ce qui touche au Calendrier, même après le passage de Cockpit Sync : un événement effacé est recréé.
- Réglage « L'IA propose toujours » ou « Demander avant d'ajouter » : rien ne part sans ton accord, tout est à cocher.
- Les changements arrivent dans l'app Calendrier au prochain passage de Cockpit Sync, ou avec **Envoyer au Calendrier de l'iPhone maintenant**.

## V0.67 : aucune relance perdue

- **Une tâche créée ou modifiée part au serveur en une seconde**, et aussi quand tu quittes l'app. Avant, le serveur l'apprenait à la synchro suivante (5 min, app ouverte), alors que Rappels était déjà muet : une relance proche pouvait ne sonner nulle part.
- **Critique sans date ou tâche en retard** : elle resonne jusqu'à ce qu'elle soit faite, à 9 h, 14 h et 19 h pour une critique ou une alarme, à 9 h pour les autres. L'heure prévue d'une critique sonne en silencieux, ces rappels non.
- **Toutes les relances sont « time sensitive »** et traversent les modes Concentration ; critiques et alarmes sonnent en plus en silencieux.
- **Refusée par Bark**, une relance repart à la minute suivante au lieu d'être perdue.
- **Réglages › Notifications › Relances urgentes** montre la prochaine relance, le dernier envoi et le dernier passage du serveur. « Essayer une vraie relance » suit le même chemin qu'une vraie.

## V0.66 : des relances qui sonnent vraiment, par Bark

- **Les relances des tâches et des fils passent par l'app gratuite Bark** (facultatif, [mode d'emploi](BARK.md)). Une critique sonne même en silencieux, une urgente traverse les modes Concentration. Sept genres, chacun avec son icône, sa couleur et son son. Trois relances calmes ou plus à la même heure n'en font qu'une.
- **Titres chiffrés** entre le serveur du Cockpit et l'iPhone (AES-256-GCM). Sans clé de chiffrement, la notification reste neutre.
- **Pas de doublon** : Rappels garde la tâche sans la faire sonner, sauf les critiques et les alarmes, en secours (Cockpit Sync V0.24).
- **Notifications du Cockpit plus sûres** : à la minute près au lieu de 5, livraison immédiate, affichées par iOS même si le code de l'app échoue. Deux rendez-vous du même calendrier ne s'écrasent plus, et une synchro au mauvais moment n'efface plus une notification sur le point de partir.

## V0.65 : tes billets travaillent pour toi

- **Le billet corrige le programme.** Le carnet dit bus à 8h, ton billet 9h45 : l'accueil et la fiche du billet montrent la suite de la journée aux nouvelles heures, avec **Décaler la journée** (annulable) ou **Laisser**. Les écarts du carnet sont gardés, une réservation ne bouge jamais, et ce qui ne tient plus est écrit. Corriger toi-même l'heure d'un trajet propose la même chose. Tout se calcule sur l'iPhone (`src/domain/tickets.ts`).
- **Le billet au bon moment.** De deux heures avant le départ jusqu'à l'arrivée, il est en tête de l'accueil avec sa référence et **Voir le billet** en plein écran. **Masquer** le retire pour ce départ.
- **Les billets en image** (capture d'écran, photo reçue par e-mail) sont des documents comme les PDF. Leur texte n'est lu par l'IA que si tu touches **✨ Lire cette image**.
- **Plus de mini-note depuis un e-mail.** Une information courte complète l'événement ou la tâche concernée ; sinon Jarvis la dit simplement. Une donnée de référence (code d'accès, wifi) s'ajoute à une note du même sujet, ou attend ton accord.

## V0.64 : un PDF reçu par e-mail est un document, pas une note

- Le PDF d'un e-mail (billet, réservation, facture) va seulement dans **Documents**. Plus de note « Pièce jointe … de l'e-mail de … » : l'e-mail d'origine est écrit sur la fiche. Une image reçue par e-mail reste une note avec sa photo.
- **Un nom clair** : le titre de l'événement que Jarvis en a tiré, sinon l'objet s'il est parlant (sans « Fwd: » ni numéro), sinon le trajet, sinon le fichier.
- **Son projet** : celui des tâches créées, sinon le projet du pays du billet, sinon le voyage à ces dates, sinon les mots propres au projet. S'il n'est pas évident, la fiche demande « Dans quel projet ? ». Cela vaut aussi pour un PDF ajouté à la main.
- Le même PDF reçu deux fois par e-mail n'est gardé qu'une fois. **Annuler** retire aussi le document.
- Les notes de ce genre déjà créées redeviennent des documents à l'ouverture de l'onglet Notes, sauf si tu y as écrit.

## V0.63 : des notifications qui se lisent d'un coup d'œil

- **Une proposition tient en deux lignes** : le sujet (« Bus Vanha Rauma → Vanha Porvoo »), puis ce qui change (« Départ ~~08h00~~ 09h45 · 1 doublon à retirer »). « Appliquer » agit, « Voir » ouvre la fiche. Le bandeau reste jusqu'à ta décision ; fermé, la proposition attend dans l'Inbox.
- **La fiche** : une case par action, avant → après, et les remarques de l'IA à part, sous « À savoir ». La page Jarvis et l'Inbox montrent la même chose.
- **Plus de codes internes** (E27, T3) : l'IA ne doit plus les écrire, et ceux qui passent sont retirés ou remplacés par le nom de l'objet (`src/domain/jarvis/proposal.ts`).
- **Les autres messages** suivent un seul modèle : ce qui s'est passé, sur quoi, un bouton. Quand un écran est à ouvrir en plus d'« Annuler », on touche le texte. Un long message se déplie d'un toucher. Les bandeaux ne recouvrent plus les boutons Jarvis et crayon.

## V0.62 : des Réglages courts

- **Un sommaire au lieu d'une longue page** (7 085 px et 105 boutons ou champs avant, moins de 1 000 px après). Chaque ligne dit son état et ouvre une page courte : Jarvis, Ce que Jarvis sait de toi, Journée et tâches, Calendrier, Notifications, E-mails, Données, État et coûts, Raccourcis et guides.
- **« Tout fonctionne »** en tête, ou seulement ce qui cloche (IA en pause, boîte refusée, synchro en erreur, Google Drive), avec un accès direct à la page concernée.
- **Le banc d'essai et « Tester l'IA »** sont dans État et coûts ; la copie des photos et fichiers dans Données.
- **Retirés** : la carte E-mails (elle doublait la page E-mails), « Sauvegarder sans médias », « Relire maintenant » (la fiche est relue à l'enregistrement et chaque jour), les compteurs de captures, l'interrupteur de la carte « Maintenant » s'il est éteint, et Rappels à la main une fois la synchro branchée.

## V0.61 : un accueil lisible

- **L'introduction du Cockpit tient en lignes courtes** : quand à gauche, quoi à droite (le moment en cours, le suivant, les deux tâches qui comptent ; le soir, ce qui est fait et ce qui reste). Toucher une tâche l'ouvre. Elle est écrite sur l'iPhone, sans appel à l'IA.
- **Le haut des pages n'est plus flou.** iOS 26 et 27 floutent le haut des apps installées ; une bande opaque fixée au bord (`.top-edge`, `src/index.css`) les en empêche.

## V0.59.1 : des boutons clairs sur les documents

- Deux boutons par document, sur sa carte et sur sa fiche : **Ouvrir le PDF** et **Demander à Jarvis** (la conversation s'ouvre avec le document déjà cité). « Tout le programme › » ou « Dates et détails › » ouvre la fiche.
- Sur la fiche, **Ajouter ses dates à l'agenda** (ou trajets et réservations) n'apparaît que s'il reste une date à venir.

## V0.59 : la page « Jarvis »

Une seule page dit où en est Jarvis. On l'ouvre par « N à décider › » sur l'accueil, par « Activité de Jarvis » en bas de l'accueil, ou par « Activité » en haut de la conversation.

- **À toi de décider** : questions et propositions de la conversation (7 jours au plus, le jour même pour le plan du jour), propositions de l'Inbox, santé des données, événements à envoyer, captures à ranger. On répond sur place.
- **En cours** : ce que Jarvis traite, les captures à lire, les demandes en attente du réseau, les événements en route vers le Calendrier.
- **Fait** : les actions tirées des 40 derniers échanges, avec « Ouvrir » et « Annuler », et un filtre « De lui-même ».

Rien n'est enregistré en plus : la page relit l'historique, l'Inbox et les événements (`src/domain/jarvis/activity.ts`).

## V0.58 : une sauvegarde complète, et qui se restaure

- **Photos, PDF et vocaux dans la copie automatique.** Avant, seuls les textes partaient. Chaque fichier part une fois vers la boîte aux lettres, les PDF d'abord, 40 Mo par jour au plus. Réglages › Données montre l'avancement et propose de tout envoyer d'un coup (en Wi-Fi). 400 Mo au total ; un fichier disparu de l'iPhone est gardé 60 jours.
- **La restauration sur un iPhone neuf marche.** Elle s'arrêtait à la première liste d'office (Courses), avant les notes. Et la copie vide de l'app neuve pouvait remplacer la bonne : elle attend maintenant.
- **Le rappel dit vrai.** Il ne se tait que si tout est copié depuis moins de 14 jours. La copie automatique incomplète et un partage annulé ne l'éteignent plus.
- **Accueil** : un retard est celui de la tâche (« il reste à réserver le bus »), plus celui de son sujet (« le bus est en retard »).

## V0.56 : Jarvis lit toute la phrase et va voir avant de répondre

- **Les règles n'ont plus le dernier mot.** Avant, une règle qui reconnaissait un bout de phrase répondait pour toute la phrase (« … en lien avec la v12 ? » donnait « Je ne trouve rien sur « v12 » », sans que l'IA soit consultée). Quand l'IA est là, une règle ne répond que si elle explique toute la phrase : « j'ai quoi demain ? », « ajoute du lait aux courses » restent instantanés. Une condition, une raison, une exception ou une vérification va à l'IA. Hors ligne, rien ne change. Le tri est dans `gate.ts`.
- **Jarvis cherche lui-même.** L'IA peut demander à l'app, jusqu'à 3 fois avant de répondre : chercher des mots partout (tâches faites comprises, notes, PDF, listes, agenda, Inbox), lire un objet en entier, voir l'agenda entre deux dates, relire son propre journal, vérifier l'état du voyage (version, import, ce qui est ou non dans le Calendrier). Lecture seule ; les documents verrouillés et les notes non partagées restent fermés ; un e-mail ou un partage reçu ne peut rien faire chercher. Voir `lookup.ts`.
- **« Tu as bien fait… ? »** : il vérifie, il ne recommence pas.
- **Pas sûr de lui** : Sonnet reprend la question une fois.
- **Tâches tirées d'un carnet** : les titres gardent les mots du document, sans phrase coupée, et la santé des données ne les réécrit plus. Les titres déjà abîmés sont réparés une fois (avec Annuler), si le PDF est gardé. Quand elle raccourcit un autre titre, l'original reste dans les détails.
- **Banc d'essai** : 8 phrases de compréhension de plus.

## V0.54 : des projets dans le bon ordre, et chaque pays à sa place

- **Onglet Projets, trois sections qui disent leur règle** : *Maintenant* (une date dans les 7 jours, un départ dans les 14, ou un voyage en cours), *En cours* (des choses à faire, rien d'urgent), *En réserve* (rien à faire : idées et infos gardées). Seul le premier de *Maintenant* s'affiche en grand, avec la raison. Ranger une note ou un réel dans un projet ne le fait plus remonter. « ··· » › Toujours en premier pour en épingler un.
- **Un autre pays est mis à part** : dans Finlande, « une guesthouse à Tafraout » (au Maroc) apparaît sous « À part : Maroc », avec sa date limite. Un geste le range dans le projet du pays (créé s'il manque) ; « Garder ici » l'accepte dans le projet. Un texte qui ne parle que d'un autre pays n'est plus proposé pour ce projet.
- **« Par quoi commencer »** remplace « Pour que ça devienne un projet » ; la présentation *Idée* s'appelle *Collection*.

## V0.53 : la page projet vivante

- **La page suit le contenu du projet.** Cinq présentations : *Au jour le jour* (voyage en cours, rendez-vous du projet aujourd'hui), *Préparatifs* (avant un départ ou une date de fin), *Chantier* (étapes et tâches), *Fil continu* (séances, sans fin), *Idée*. Le Cockpit choisit tout seul, par des règles sur l'iPhone, sans IA. Rien ne bouge pendant que tu lis.
- **Tu peux changer, après aperçu.** « ··· » › Présentation : chaque présentation est montrée avec ton vrai projet dedans ; « Choisir celle-ci » l'applique, « Revenir à l'automatique » l'enlève. En dessous, épingle un bloc en haut ou masque-le.
- **Le carnet à portée de main.** Les rubriques remplies (où manger, à voir…) s'ouvrent depuis la page, sans la quitter.
- **Documents du projet** : ses PDF avec leur date utile (« à payer dans 3 j »), les plus pressés d'abord ; un toucher ouvre la fiche.
- **Ajouter sur place.** Une seule barre en bas : la destination (tâche, note, liste) est devinée, visible et modifiable avant l'envoi. Tout s'annule.
- **Onglet Projets.** Il remplace l'onglet Listes : le projet du moment en grand, puis ce qui avance, puis ce qui mûrit. Les listes sont à un geste, en haut, et l'onglet garde le dernier côté ouvert.

## V0.52 : la page Documents, et corriger un PDF en répondant

- **Notes | Documents** : l'onglet Notes a deux faces. Documents réunit tous les PDF (voyage, billet, réservation, facture, devis, contrat, santé, papier officiel, notice, planning), rangés par projet, avec une recherche dans leur texte. En tête, « Utile maintenant » : le voyage en cours, et ce qui tombe dans les 7 jours. Une note vide qui ne portait qu'un PDF n'encombre plus la liste des notes.
- **Une fiche par PDF**, lue sur l'iPhone, hors ligne et sans IA : type, dates (échéance ou rendez-vous), montant, référence. **Ajouter ses dates à l'agenda** les propose à cocher : une échéance devient une tâche avec date limite, le reste un événement, sans doublon. « Résumer » demande l'IA.
- **Itinéraires de tout pays** : la mise en page de ton carnet, mais aussi « Jour 1 - Samedi 6 mars : … », « 08:30 … », « Hôtel : … », en français ou en anglais. Un planning de chantier n'est pas pris pour un voyage.
- **Répondre pour corriger**, sans IA pour les phrases simples :
  - programme : « le bus est à 9h », « décale le massage à 20h », « enlève la visite du temple », « ajoute un dîner à 21h au programme de mercredi ». Le PDF ne change pas ; l'agenda du Cockpit suit, et l'événement du Calendrier aussi s'il y est ;
  - document : « l'échéance est le 12 », « c'est un contrat », « le montant est 90 € », « c'est payé », « range ce document dans Maison », « renomme ce document en … », « mets les dates de ce document dans l'agenda ».
- **Nouvelle version** d'un itinéraire : la fiche dit ce qui change, garde tes retouches quand le moment existe encore (sinon Jarvis le dit) et les 5 derniers PDF.
- **Verrouiller** un document : son texte, les notes et le programme qui en viennent ne partent jamais vers l'IA. Son titre peut être cité, et les tâches déjà créées restent des tâches ordinaires.

## V0.51 : tes documents et ta journée en voyage

- **Un itinéraire est reconnu partout** : trombone de Jarvis, Capture › PDF, ou bouton « Ranger cet itinéraire » dans une note qui contient déjà le PDF. Les carnets courts (« Du 22 au 26 décembre 2026 », « À réserver ou vérifier ») sont lus aussi. S'il tombe pendant un voyage déjà rangé, il va dans le même projet.
- **Le programme du jour est dans l'agenda** du Cockpit : visites et repas (🧭), trajets et réservations (🎫). Les créneaux libres, « organise ma journée », les séances d'habitudes et les créneaux proposés par e-mail en tiennent compte. « Après-midi libre » laisse la place aux tâches. Une durée absente du carnet est estimée, jamais au-delà du moment suivant.
- **Calendrier de l'iPhone** : seuls les trajets et réservations sont proposés, à cocher. « génère les événements de la v12 » le redemande, sans doublon et sans IA. Si la version n'existe pas, Jarvis le dit et part de la dernière.
- **Longs PDF, quel que soit le sujet** : Jarvis cherche le passage utile dans tout le document (mots et dates de ta phrase), au lieu de lire seulement le début. « Résume » ou « tous les événements » : lu jusqu'à 60 000 caractères.
- **Ses questions** ne sont plus coupées et montrent leurs vraies réponses. Une réponse écrite (« la bleue je voulais dire ») repart avec ta demande d'origine.

## V0.50.1 : attentes, plus de façons de le dire

- **Nouvelles formes comprises** : « délègue à Marie l’organisation du pot », « demande à Paul de faire les plans », « j’attends que Léa me rappelle », « relance Paul pour le devis lundi ». Les articles sont gardés : « Réponse du notaire », « Délégué au plombier », « En attente de la mutuelle ».
- **Ce que tu attends** : « qu’est-ce que j’attends ? », « j’attends quoi de Paul ? », « mes délégations », « qu’ai-je délégué à Marie ? » : la liste, la plus ancienne d’abord, avec celles à relancer.
- « c’est quand la dernière fois que… », « propose-lui 2 créneaux… » sont compris ; les notes de compte rendu sans IA ont un titre en majuscule.

## V0.50 : mémoire et équilibre (vague 4)

- **Journal de vie** (Suivi) : une ligne par jour, sans rien écrire : rendez-vous, tâches faites, focus, suivis, notes, nuit et pas. « qu’est-ce que j’ai fait hier ? », « mon journal de la semaine ».
- **Questions sur ton passé** : « quand suis-je allé chez le dentiste ? », « la dernière fois que j’ai vu Léa ». Les rendez-vous finis sont gardés 13 mois à chaque synchro (à partir de maintenant : le Calendrier n’envoie pas le passé), avec les tâches faites, les suivis commentés et les notes.
- **Où va ton temps** (Suivi, et « où va mon temps ? ») : minutes par projet sur 7 ou 30 jours (focus sur ses tâches, tâches faites avec leur durée, rendez-vous dont le titre nomme le projet), et chaque suivi face à son objectif.
- **Habitudes placées dans l’agenda** : un suivi avec un objectif par semaine (« Sport 3 fois par semaine ») : bouton « Placer les séances de la semaine » dans sa fiche, ou « place mes séances de sport ». Les séances qui manquent vont dans les trous, un jour chacune, près de ton heure habituelle, hors rendez-vous et deep work. Cocher une séance compte +1. Un seul Annuler.
- **Santé** : « santé sommeil 6h40 pas 8432 », envoyé chaque matin par une automatisation (voir [Capturer partout § 6 quater](CAPTURER_PARTOUT.md#6-quater-santé--nuit-et-pas-v050)). Nuit de moins de 6 h : journée proposée allégée (3 blocs au plus), dit sur l’accueil.
- Pas de rétrospective du mois ni de revue guidée.

## V0.49 : coordination (vague 3)

- **Compte rendu après une réunion** : une carte « Compte rendu » sur l’accueil jusqu’à 6 h après la fin d’une réunion (point, call, comité, rendez-vous client…, pas le dentiste ni le sport), et une notification 5 min après (Réglages › Notifications › Comptes rendus). « Dicter le compte rendu » ouvre Jarvis avec « Compte rendu de « Point équipe » (lundi 21 déc.) : » : dicte en vrac au micro du clavier. Jarvis propose la note « CR · Point équipe · 21 déc. » (Décisions, À faire, En attente des autres, Notes), tes tâches datées, les relances de ce que les autres doivent rendre et les prochains rendez-vous ; tu coches et tu valides. Sans IA, la dictée devient la note.
- **Délégation et réponses attendues** : « délègue la compta à Paul pour vendredi », « j’attends le devis de Marc », « Paul doit me renvoyer le contrat avant jeudi ». La tâche est « en attente » (⏳ Paul sur la carte) et revient à la date dite, sinon dans 3 jours à 9 h. Sur sa fiche : **Reçu ✓**, ou **Relancer** (message prêt pour Messages, WhatsApp ou Mail, plus direct à la 2e relance ; la tâche revient 3 jours plus tard).
- **Créneaux à proposer** : « propose 3 créneaux d’1 h à Paul la semaine prochaine », « mes dispos demain » : de vrais créneaux libres (9 h–19 h en semaine, 15 min de marge autour des rendez-vous, un par jour, matin puis après-midi) et un message prêt, avec « Copier » ou « Envoyer… ». Une réponse à un e-mail qui parle de se voir propose ces créneaux d’elle-même.
- **Conversations en tâches** : une capture d’écran d’un fil WhatsApp ou SMS (« Écran → Cockpit ») est lue en entier : ce que tu as promis devient une tâche, ce que l’autre a promis une attente avec relance, un rendez-vous fixé un événement.
- L’agenda partagé n’est pas fait, comme tu l’as demandé.

## V0.48.2 : liste ou note, consignes en un toucher, captures de Reels

- **Liste ou note.** Une liste énumère des choses à choisir plus tard (adresses, films, musiques, cadeaux) ; une note garde le savoir qu'on relit (astuces, avis, pièges, budget, saisons). Un contenu qui mélange les deux donne les deux. Pour un pays ou une ville, deux objets qui grossissent au fil des partages : **Adresses <pays>** (un élément 📍 par lieu) et **<Pays> : astuces et avis** (sections par thème, complétée sans doublon). Voir [Capturer partout § Liste ou note](CAPTURER_PARTOUT.md#liste-ou-note--la-règle-v048).
- **« Népal », « garde », « range » passent par l'IA** pour faire ce tri. Seul « note ça » reste une note immédiate sans IA. Sans IA, rien n'est perdu : une note dans le projet.
- **Musique** : une capture de Shazam, Spotify ou Apple Music, ou la consigne « à écouter », donne un élément 🎵 dans **Musique à écouter**.
- **Menu de consignes** dans les raccourcis Vers Cockpit et Écran → Cockpit : 🤖 Jarvis décide, 🎵 À écouter, 📍 Bonne adresse, 💡 Astuces et avis, ✅ À faire, 📝 Note, ✏️ Préciser…
- **Inbox** : Tâche, Note, Liste et Suivi se cochent, plusieurs à la fois, puis **Ranger** (un seul Annuler pour tout).
- **Reel + capture d'écran** : « Copier le lien », puis toucher le dos : la boîte aux lettres lit le Reel (légende, audio) et la capture ensemble.

## V0.48 : carnets de projet

- **Un carnet par projet** au lieu de dix notes éparses. Dans Notes, un projet qui a 3 notes séparées ou plus affiche « Réunir en carnet ». En un geste, le carnet (« 📓 Carnet · Finlande », épinglé) réunit les notes du projet, et celles sans projet dont le texte parle du projet (« libraire à vanha rauma »). Il les range par rubrique : Itinéraire, Où dormir, Où manger, À voir et à faire, Transports, Réservations, Pratique, Achats, Contacts, Lectures et liens, Divers. Chaque passage garde son titre et sa date. Annuler défait tout.
- **Ensuite, tout seul** : une note du projet (ou reconnue au texte) entre dans le carnet quand tu la quittes, avec un bandeau « ajoutée au carnet Finlande › Où manger » et Annuler. Une note arrivée d'ailleurs (Jarvis, Inbox, partage) y entre quand elle n'a pas bougé depuis 10 minutes.
- **Rien ne se perd** : les notes d'origine sont dans « Sources », en bas du carnet. « Ressortir » en refait une note à part, qui n'y revient plus d'elle-même. Supprimer le carnet rend toutes ses notes. Les notes épinglées et celles d'un carnet de voyage (PDF d'itinéraire) restent à part.
- **Coût IA** : 0 € pour reconnaître le projet, choisir la rubrique et ajouter. L'IA sert seulement à « ✨ Mettre au propre », à la demande : un appel Haiku par rubrique qui a du nouveau et au moins deux passages. Une version qui perdrait un chiffre, un lien ou des mots est refusée, et la rubrique reste telle quelle. Le coût est suivi dans Réglages › État et coûts, ligne « Carnets mis au propre ».
- **Projet reconnu** (V0.47.2) : les noms de lieux d'un projet (« Vanha Rauma », « Cap Hanko ») comptent même écrits en minuscules, et un mot qui revient dans 3 éléments du projet suffit.

## V0.46 : santé des données en continu, notes toutes titrées, e-mails sans note d'office

- **Ce que Jarvis fait seul, chaque jour** (au contrôle des données, et avec « Corriger avec Jarvis » dans Suivi), avec Annuler :
  - un titre pour chaque note qui n'en a pas, anciennes comprises (Haiku pour une vraie phrase, les mots eux-mêmes pour 2 ou 3 mots, le texte du PDF ou de la photo pour une note faite d'un fichier) ; une note en cours d'écriture est laissée tranquille ;
  - les titres trop longs raccourcis (le reste va dans les détails), les consignes restées dans un titre, les doublons, les dépendances vers une tâche supprimée ;
  - l'importance et l'urgence des tâches qui n'en ont pas, de façon sobre : urgence 3 seulement si la date tombe dans les 2 jours, 2 dans la semaine, sinon 1 au plus. Une importance « critique » passe toujours par ta validation.
- **Ce que Jarvis prépare et te demande** (Suivi › Santé des données › « À valider », et la conversation) : ranger une tâche ou une note dans le bon projet, regrouper sous un même projet ce qui parle du même sujet, créer un projet s'il manque, proposer la prochaine action d'un projet actif, une nouvelle date. Décoche ce que tu ne veux pas ; ce qui est décoché ou refusé n'est plus reproposé pendant 14 jours.
- **Jamais de découpage en étapes** par la santé des données (V0.47.1) : il en créait beaucoup trop. Les grosses tâches et celles reportées souvent restent signalées « à toi de voir » ; pour découper, demande-le : « Jarvis, découpe … ». Quand tu le fais, seule la première étape garde l'urgence de la tâche.
- **Réparation (V0.47.1, une fois)** : les étapes créées par les corrections de la V0.46 reprennent un niveau normal, et les importances ou urgences estimées seules par Jarvis reviennent à ce qu'elles étaient (si tu n'y as pas touché). Suivi affiche ensuite « N étapes créées en découpant tes tâches » avec **Retirer les étapes** (les tâches d'origine restent, Annuler possible) ou **Garder**.
- **Propositions lisibles, jamais en double (V0.56.3)** : chaque ligne dit quoi et à quoi (« Ranger la note « Dessin du chat » dans Loisirs », « Reporter « Soirée sushis » à demain »). Rien n'est fait tant que tu n'appliques pas. Chaque ligne est relue avec l'état du moment : ce qui est déjà en place (rangé à la main entre-temps) ou dont l'objet a disparu passe dans « déjà fait ou sans objet », sans case, et n'est jamais refait ; si tout est déjà fait, la proposition se ferme seule. Une même action proposée deux fois ne compte qu'une fois, 10 changements au plus à la fois, et Jarvis ne relie plus des notes entre elles ou à des tâches (les liens entre notes se calculent seuls).
- **Autonomie** (Réglages › Jarvis) : « Propose d'abord » met tout à valider ; « Autonome » applique tout, sauf les suppressions.
- **E-mails** : une note tirée d'un e-mail attend toujours ton accord dans l'Inbox. Jarvis ne résume jamais un e-mail en note : l'e-mail reste dans la boîte.

## V0.44 : Mon contexte, échéances de vie, météo des sorties, rappels par lieu, Haiku d'abord

- **Plus jamais « Tâche : … » dans un titre.** L'étiquette en tête (« Tâche : », « Tâche appeler… », « Nouvelle tâche - », « Rappel : », « To-do : ») est retirée partout : réponse de l'IA, Inbox, e-mails, modification d'un titre. Les tâches déjà créées ainsi sont corrigées une fois à l'ouverture. « Tâches administratives » ou « Rappel vaccin » (des sujets) restent tels quels.
- **Tu choisis où ça va.** Dans la capture, « Vers : Auto · Tâche · Agenda · Note ». Auto laisse Jarvis ranger comme avant. Agenda crée un événement du Calendrier (date lue dans la phrase, sinon Haiku la cherche ; sans date, rien n'est créé et Jarvis demande quand). Dans l'Inbox, chaque capture a maintenant **Tâche · Agenda · Note · Liste · Suivi · Jeter**.
- **Haiku d'abord, pour coûter moins.** Haiku 5.5 traite les tâches, captures, e-mails, rangements (« range », « toutes les… », « cale »), la mise en forme des notes, les synthèses, la cohérence et la veille. Sonnet 5.5 n'intervient que pour planifier ou replanifier, découper, arbitrer, un long document joint (plus de 3 000 signes ou un itinéraire), trois demandes ou plus dans une phrase, ou si Haiku ne trouve rien ou devine (confiance sous 0,5 au lieu de 0,75). Entre 0,5 et 0,75, Jarvis propose au lieu d'agir.
- **Mon contexte** (Réglages › Ce que Jarvis sait de toi › Mon contexte) : un petit fichier texte sur ta vie (proches, anniversaires, papiers, logement, santé, préférences), importable et exportable en .txt. Il est relu tout seul :
  - **chaque jour, sans IA** : chaque date devient une échéance de vie ou un anniversaire. Un événement journée entière part au Calendrier (anniversaire 45 jours avant, échéance dans l'année) et, quand il est temps, une tâche de rappel datée avec la date limite : « Renouveler le passeport » 4 mois avant, « Prendre rendez-vous pour le contrôle technique » 1 mois avant, « Revoir ou résilier : Assurance » 2 mois avant, « Préparer l'anniversaire de Maman (50 ans) » 7 jours avant avec les idées déjà notées dans la liste Cadeaux. « (rappel 3 semaines avant) » dans la ligne change l'avance. Jamais deux fois la même occurrence.
  - **chaque semaine, par Haiku** (moins d'un centime) : jusqu'à 3 points d'attention que rien d'autre ne couvre, affichés dans « À l'horizon » sur l'accueil avec un bouton Tâche.
  - **à chaque demande** : Jarvis en reçoit un résumé (1 500 signes au plus) pour te connaître. Interrupteur « Jarvis peut lire ma fiche ».
- **Météo sur tes sorties** (n°27) : pluie (50 % et plus), orage, neige, forte chaleur (32 °C), vent fort (50 km/h) ou gel sur un événement en extérieur des 7 prochains jours, avec une alternative (« Prévois un plan B à l'abri, ou décale »). Gratuit et sans compte (Open-Meteo) ; seul le lieu part (la ville pour une adresse), jamais le titre. Visible dans « À l'horizon », annoncé une fois, et en tête des alertes du widget dans les 48 h.
- **Rappels par lieu** (n°28) : « quand je serai au supermarché, acheter des piles » donne une tâche taguée « courses ». En arrivant au magasin, une automatisation Raccourcis lance le script Scriptable **Cockpit Ici**, qui affiche la liste Courses et ces tâches dans une notification. Voir [Capturer partout § Rappels par lieu](CAPTURER_PARTOUT.md#6-bis-rappels-par-lieu-v044).
- **Écran verrouillé** (n°53) : le widget Scriptable « Cockpit Widget » montre le prochain rendez-vous avec un compte à rebours tenu à jour par iOS (« dans 25 min »). Trois formats : rectangulaire, rond (minutes restantes), en ligne au-dessus de l'heure. Mets à jour le script avec `scriptable/Cockpit Widget.js` (V0.44).
- **Carte « Maintenant »** masquée par défaut (la fonction n°33 est écartée) ; l'interrupteur a disparu des Réglages en V0.62.

## V0.42.1 : « Annuler » survit à la fermeture

- Fermer la discussion juste après une action (moins d'une minute) montre son bandeau « Annuler » : avant, il n'apparaissait que si la réponse arrivait après la fermeture.
- Un bandeau « Annuler » qui expire pendant qu'une fenêtre est ouverte réapparaît en bas à sa fermeture (60 s au plus).

## V0.42 : autopilote, l'agenda qui se planifie seul

- **Plan du jour chaque matin** : à ta première ouverture entre 6 h et 14 h, Jarvis prépare le plan de la journée et te le propose dans sa conversation (« Caler » ou « Laisser »). En Autonome, il le pose directement, avec Annuler. Réglages › Journée et tâches pour l'arrêter.
- **Marge autour des rendez-vous** : 10 minutes par défaut (0, 5, 10 ou 15 au choix) avant et après chaque rendez-vous. Le plan du jour, « trouve-moi 1 h » et le recalage après un imprévu la respectent ; l'agenda affiché ne change pas.
- **Durées apprises** : le temps passé en focus sur chaque tâche finie est comparé à son estimation. Dès 3 tâches mesurées, les estimations sont corrigées (« +30 % par rapport à tes estimations »). Une durée donnée à la main n'est jamais modifiée.
- **Tes meilleures heures** : à partir des tâches importantes cochées et des séances de focus, Jarvis repère tes 3 heures d'affilée les plus productives ; le travail important y va d'abord (« tes meilleures heures » dans le plan).
- **Que faire maintenant** : la carte « Maintenant » choisit la tâche la plus pressante qui tient dans le temps libre avant ton prochain rendez-vous (« 30 min · tu as 50 min avant « Point équipe » »), avec un bouton Focus.
- **Annonces polies** : une annonce de Jarvis en arrière-plan attend qu'un bandeau avec Annuler ait disparu au lieu de l'écraser.

## V0.41 : hors ligne sans faille, listes fluides, gestes natifs

- **Actions hors réseau** : archiver, Spam, corbeille, reporter… un e-mail sans réseau (métro, avion) marche quand même. L'action est gardée sur l'iPhone, le message disparaît de la liste, et tout part dans l'ordre dès que le réseau revient (Jarvis le signale). Une vraie erreur du serveur n'est jamais mise en attente : elle s'affiche tout de suite.
- **E-mails lisibles hors ligne** : les 40 derniers e-mails ouverts restent lisibles sans réseau (« copie gardée sur cet iPhone »), et les 3 premiers à traiter sont lus d'avance quand l'app est au repos (sans les marquer comme lus dans ta boîte).
- **Listes longues fluides** : les blocs hors de l'écran (jours d'e-mails, sections de notes) ne sont plus mis en page ni dessinés, et la recherche (notes, e-mails, recherche globale) ne ralentit plus la saisie : le texte de chaque note est préparé une fois, le filtrage suit juste après la frappe.
- **Gestes natifs** : ouvrir un écran glisse depuis la droite, revenir glisse depuis la gauche, changer d'onglet est un fondu. Au retour, l'écran précédent reprend à l'endroit où tu l'avais laissé. Retour haptique sur iPhone (iOS 18) quand un balayage valide une action ou un retour.

## V0.40.1 : correctif de l'écran blanc

- **Cause** : en ajoutant la vérification de taille à la CI (V0.40), le réglage qui indique à la publication l'adresse de l'app (`/Clem_CommandCenter/`) s'est retrouvé sur la mauvaise étape. L'app publiée cherchait ses fichiers à la racine du site, et l'écran restait blanc.
- **Correctif** : le réglage est remis sur la publication, et la CI vérifie désormais que les fichiers sont bien servis sous `/Clem_CommandCenter/`.
- **Filets de secours** : une nouvelle version prend la main dès qu'elle est installée (plus besoin d'un bouton qu'un écran cassé ne peut pas afficher). Si rien ne s'affiche au bout de 10 s, l'app vide son cache et recharge une fois. Un écran d'une ancienne version introuvable recharge l'app au lieu d'afficher une erreur.

## V0.40 : démarrage plus rapide, mesuré sur ton iPhone

- **Démarrage instantané** : seul l'accueil est chargé au lancement. Les autres écrans (Listes, Notes, Suivi, Réglages, E-mails, Recherche, fiches…) et le Calendrier arrivent à l'ouverture, et sont préchargés en arrière-plan dès que l'app est au repos : la navigation reste immédiate, même hors ligne. Le fichier de démarrage passe de 1 167 ko à 859 ko (276 ko compressés).
- **Budget surveillé** : la CI échoue si ce fichier dépasse 300 ko compressés (`npm run budget`).
- **Mesure réelle** : chaque lancement note le temps jusqu'à l'accueil affiché (20 derniers, sur l'iPhone). « État du Cockpit » montre la médiane (vert sous 1,5 s, orange sous 3 s) et prévient si une nouvelle version démarre 30 % plus lentement.

## V0.39.1 : Spam à portée de pouce, pastilles de retard dans le widget

- **E-mails** : **Spam** rejoint la rangée principale (Jarvis, Tâche, Archiver, Corbeille, Spam). « Lire » se fait en touchant l'aperçu déplié (« Lire le message ›»).
- **Widget Claude** : au bout de chaque ligne, une pastille : ✓ verte dans les temps, horloge orange un peu en retard, ⚠ rouge très en retard. Le retard est pesé par l'importance (une tâche importante en retard d'un jour est déjà rouge, une petite tâche le devient à 3 jours ; échéance ferme dépassée = rouge). Les lignes vont du plus rouge au plus vert.

## V0.39 : e-mails lisibles, accueil allégé, Note Cockpit

- **Titres des tâches** : une tâche créée depuis un e-mail ne prend plus la consigne donnée à Jarvis (« analyse ce mail… ») comme titre. Le titre vient de ta précision, sinon de l'objet de l'e-mail. Les titres déjà abîmés sont réparés au prochain bilan du jour.
- **Aperçu des e-mails** : plus de restes de HTML ni de CSS, les liens « protégés » (urldefense, Safe Links, Google) retrouvent leur vraie adresse et s'affichent en court (« colissimo.fr » ou leur libellé). Le message ouvert est mis en forme comme une note (titres, puces, gras, liens), la partie citée se replie, et l'onglet **Original** montre l'e-mail tel qu'envoyé, sans script, images bloquées jusqu'à **Afficher les images**.
- **Boutons d'un e-mail** : une rangée avec icônes (Lire, Jarvis, Tâche, Archiver, Corbeille) ; le reste derrière **Plus**, rangé par intention (plus tard, indésirable et expéditeur).
- **Accueil** : la date et le salut remontent au niveau des boutons, un bouton **E-mails** rejoint l'Inbox en haut à droite, la barre Jarvis laisse la place au bouton flottant (toujours visible), et la vue Aujourd'hui / Calendrier / Tâches se choisit d'un rond en entonnoir.
- **Widget Claude** : plus de colonne « Focus / Fil » ni de « Focus du jour » ; l'heure seulement quand il y en a une, 6 lignes en grand (10 en très grand, 3 en moyen), bandeau des compteurs affiné.
- **Note Cockpit** : le raccourci pour remplacer le réflexe de l'app Notes (bouton Action, Centre de contrôle, écran verrouillé, et l'automatisation « quand j'ouvre Notes »). Guide : [Capturer partout §5 bis](CAPTURER_PARTOUT.md#5-bis-note-cockpit--à-la-place-de-lapp-notes-v039).

## V0.38 : le tri du Cockpit se voit dans ta boîte (dossier « À lire »)

- **Nouveau choix dans « Dossiers de la boîte » : À lire.** Par défaut, le Cockpit crée ce dossier dans la boîte. Ce qu'il met de côté (onglet À lire, expéditeurs ignorés) quitte alors la Réception : tout de suite pour l'existant, puis à chaque relève. « Ne pas ranger » garde l'ancien comportement.
- **Chaque message rangé reste suivi** (son dossier et son adresse là-bas, donnés par le serveur). Le relire, ouvrir une pièce jointe, Archiver, Corbeille, Spam ou l'envoyer à Jarvis marchent comme avant. **Reclasser → À traiter** le ramène dans la Réception.
- Une boîte qui ne sait pas dire où elle range (pas d'UIDPLUS) n'est pas touchée. L'écran des dossiers l'explique.
- **Widget Claude :** Google Drive renvoie le fichier en Markdown (`[` devient `\[`). Le widget le relit correctement : c'était la cause de « Pas de données ».
- Les boîtes réglées en V0.37 reproposent l'écran une fois, pour le choix « À lire ».

## V0.37.2 : l'écran des dossiers s'ouvre vraiment, et un guide e-mails + widget

- **Correctif :** l'écran « Dossiers de la boîte » affichait « Boîte aux lettres pas encore à jour (redéploie le Worker) » pour chaque boîte. Sa demande arrivait sur l'ancienne liste « Ranger dans… », qui porte le même chemin. Chaque méthode a maintenant sa route, et un test passe par le vrai routeur du Worker.
- **Guide** [E-mails et widget Claude](MAIL_ET_WIDGET.md), aussi dans Réglages › Raccourcis et guides. Il explique ce que chaque action change dans ta vraie boîte, quoi choisir pour chaque fournisseur, et pas à pas : Google Cloud, Cockpit, Claude, widget.

## V0.37.1 : dossiers de chaque boîte (Spam, Corbeille, Archiver)

- **Le bug** : « Dossier Indésirables introuvable dans cette boîte » (La Poste). Le Cockpit devinait le dossier par son attribut IMAP ou un nom exact ; La Poste ne marque pas ses dossiers et les range sous un chemin.
- **Dossiers de la boîte** : à la première ouverture d'une boîte (et pour toute nouvelle boîte), un écran liste ses vrais dossiers et propose la correspondance (Spam, Corbeille, Archiver ; « Créer « Archives » » par défaut). Tu confirmes une fois, c'est gardé par boîte (`/mail/folders`, `/mail/folders/save`). Toujours accessible dans E-mails › ⚙︎ › Dossiers de chaque boîte.
- **Si un dossier manque quand même** : l'écran s'ouvre au lieu de l'erreur, et l'action (Spam, Corbeille…, aussi « pour tous » depuis la fiche expéditeur) repart toute seule après l'enregistrement.
- **Devinette élargie** : noms reconnus n'importe où dans le chemin (« INBOX/Indésirables », « Pourriels », « Quarantaine »…).

## V0.37 : le résumé du Cockpit dans Google Drive, pour le widget Claude de l'iPhone

- **Pourquoi** : un widget fait par Claude ne peut pas garder la clé du Cockpit. Il lit donc un fichier de ton Google Drive avec le connecteur Google Drive de ton compte Claude, qui s'identifie à ta place.
- **Connecter** : Réglages › Raccourcis et guides › « Google Drive (widget Claude) ». Connexion « Drive seul » (droit `drive.file` : le Cockpit ne voit que le fichier qu'il crée), séparée des boîtes e-mail (rien n'est relevé). Prends le même compte Google que ton Drive dans Claude.
- **Le fichier** « Cockpit widget.json » est réécrit à chaque résumé (synchro, quand quelque chose change, au plus une fois par heure sinon) : focus du jour, prochains rendez-vous (6), retards, Inbox, alertes, séries, et maintenant **tâches en attente** (jours d'attente), **fils continus** (jours depuis la dernière séance, à reprendre d'abord), **projets qui finissent dans les 14 jours**, et les **e-mails** comptés par le Worker (à traiter, relances, en attente, 3 derniers).
- **Déconnecter** : toucher la ligne Drive dans État du Cockpit.

## V0.36 : répondre aux e-mails, fins de projet, état du Cockpit, tests de parcours

- **Répondre avec Jarvis** (e-mail ouvert) : une consigne facultative (« ok pour mardi »), Haiku rédige 3 à 8 lignes dans le ton de l'expéditeur (tutoiement compris), tu retouches, **Ouvrir dans Mail** prépare destinataire, « Re: » et texte. Le Cockpit n'envoie rien lui-même. Après l'envoi, l'e-mail passe **En attente de réponse** 4 jours : la réponse clôt l'attente, sinon il revient « relance ». Pas de bouton pour les robots (no-reply) ni les newsletters. Sans IA : une trame à compléter. Fonction « Réponses aux e-mails » dans l'usage de l'IA.
- **Résumé du matin** : la notification de 7h30 ajoute « ✉️ N à traiter · M relances à faire (dernier : …) », compté par le Worker au moment d'envoyer, sans se connecter aux boîtes.
- **Fins de projet** : notification 3 jours avant la fin (9h) avec ce qui reste, puis le lendemain de la fin (10h) le bilan. Dans le projet, la fin passée affiche le **Bilan** (fait, reste, notes) avec **Clore le projet** et **Repousser au …** (Annuler compris). Lien `?go=project&id=…`. Réglable dans Notifications (« Fins de projet »).
- **Notes** : la recherche des Notes lit aussi le texte des PDF joints ; **📝 Note de ce rendez-vous** depuis l'agenda (modèle Réunion, quand et où, projet deviné, tag « réunion », même RDV = même note) ; une note de plus de 250 mots (dictée) propose **Résumer** (résumé en tête, Annuler).
- **État du Cockpit** en tête des Réglages : dépense de l'IA du mois et projection (cible 5 $, plafond du Worker), boîtes e-mail, synchro, notifications, avec un voyant chacun.
- **Tests de parcours** (`e2e/`, Playwright, iPhone 14 simulé) : accueil, Jarvis crée une tâche et Annuler, bulle Jarvis, nouvelle note par `?go=note`, capture claire, e-mails (déplier, lire, spam, réponse rédigée puis attente), état du Cockpit, bilan de projet. Lancés à chaque PR (job `e2e`), le déploiement attend qu'ils passent. En local : `npm run e2e`.
- **Synchro** : une réponse de forme inattendue donne un message clair au lieu d'une erreur JavaScript.
- **Raccourci « Note rapide »** : pas-à-pas dans `CAPTURER_PARTOUT.md` §5 (widget Raccourcis ou bouton Action).

## V0.35 : tâches multiples rangées, notes triées, e-mails en attente

- **Plusieurs tâches en une capture** : « Avant jeudi 18h • A • B » donne une tâche par puce, même échéance ; « titre : précisions » sépare titre et détails. Annuler retire tout.
- **Projet trouvé tout seul** (`projectGuess.ts`, sans IA) : chaque projet a son vocabulaire (nom, étapes, tâches, notes, listes). Un nom propre propre au projet (« Olympiastadion ») ou deux mots forts suffisent ; rien en cas de doute. Utilisé pour toute tâche créée sans projet (règles locales ou IA) et pour les notes.
- **Après chaque note** : « Jarvis propose » (ranger dans un projet, réunir avec une note du même sujet) ; en quittant une note sans projet, le toast propose « Ranger ».
- **Vue Notes** : « Par date / Par projet », une couleur stable par projet (pastille, bord, en-tête), suggestions de projet sur les notes sans projet.
- **Nouvelle note en un geste** : `?go=note` (et `?go=jarvis`), raccourcis du manifeste (appui long sur Android/ordinateur) ; sur iPhone, raccourci « Note rapide » (« Jarvis note : … ») sur le bouton Action ou le toucher au dos.
- **Bouton Jarvis** : ne se cache plus quand un champ garde le focus clavier fermé (on lit la hauteur visible, `visualViewport`).
- **E-mails « En attente »** : « Attendre… » (2 j, 4 j, 1 sem., 2 sem.) ; la réponse de l'expéditeur clôt l'attente et arrive À traiter avec la raison ; sans réponse, retour À traiter « relance ».
- **Moins de connexions aux boîtes** : vérification au plus 1 fois par 10 min et par boîte, relève automatique de La Poste 1 fois par heure (le bouton Relever relève tout).

## V0.34.1 : ne jamais faire bloquer un compte, « où en est X ? » plus juste

- **Disjoncteur d'identifiants** : après un refus (mot de passe changé), le Cockpit ne se reconnecte plus avec le même secret, ni à la relève (15 min) ni aux vérifications (chaque minute quand E-mails est ouvert). Des essais répétés depuis des adresses Cloudflare font bloquer le compte par le fournisseur (cas La Poste : l'iPhone lui-même ne pouvait plus se connecter). Reprise automatique quand le secret change ; « Réessayer la connexion » fait un seul essai à la demande.
- **Pause par boîte** (`/mail/pause`) : plus aucune connexion à cette boîte, même forcée, jusqu'à « Réactiver ».
- **« Où en est X ? »** : rendez-vous en double fusionnés (iPhone + brouillon), titres longs coupés au mot, pas de 📅 devant un titre qui a déjà son emoji, « 2 éléments » au lieu de « (2) », et quand la date de fin est dépassée par des rendez-vous qui suivent, bouton « Repousser la fin au … ».

## V0.34 : e-mails fiables (audit dans un iPhone simulé)

- **Les lignes ne répondaient plus** : le fond coloré du balayage (V0.32) recouvrait chaque ligne et avalait tous les appuis ; on ne pouvait ni ouvrir un e-mail ni balayer. Le fond passe sous le contenu (`pointer-events-none`), vérifié au doigt simulé (Playwright, iPhone 14) et gardé par un test.
- **Spam qui revenait dans Archivés** : la vue Archivés comptait l'état `spam`. Les indésirables ont leur propre liste (« 🚫 N indésirables › »), Archivés ne garde qu'archivés et corbeille.
- **Une ligne touchée se déplie** avec toutes les actions (Lire, Jarvis, Tâche…, Archiver, À lire/À traiter, Reporter…, Corbeille, Spam, Désabonner, Expéditeur), sans ouvrir le message. `MailActions` est partagé entre la liste et le message ouvert.
- **Message ouvert** : le texte entier se charge tout seul, les actions sont en haut ; le bouton « Dossier… » est retiré (aucun dossier utilisé, Archiver suffit).
- **Fiche expéditeur** (toucher son nom) : ses derniers e-mails, puis Archiver / Corbeille / Spam pour tous, Se désabonner, règle pour la suite. Le ménage rapide propose aussi Spam et Désabonner, et passe sous la liste.
- **Tâche… avec consigne** : « payer avant le 20, projet Admin » part avec l'e-mail ; la consigne remplace « trie cet e-mail » en tête de ce que Jarvis reçoit.
- **Désabonnement** : adresses `mailto:` reconnues ; quand l'expéditeur n'accepte pas le désabonnement en un geste, sa page (ou Mail) s'ouvre dans le geste même (Safari bloquait l'ouverture après une attente).
- **« Où en est X ? »** : date de fin sans heure inventée, alerte si elle est passée, 3 prochains rendez-vous ou échéances, reste à faire, dernier mouvement, listes du projet, plus de « déc.. ».

## V0.33 : situations suivies, e-mails reportés, modèles de notes

- **« Où en est X ? »** (et la carte « Où ça en est » en tête de chaque projet) : avancement, échéances dépassées, suite (tâches datées et rendez-vous du Calendrier liés au projet par ses tâches ou ses mots clés : nom, étapes), ce qui attend un tiers (« Attendre… », « Relancer… », tag #attente), documents rangés, et points d'attention (fin proche encore chargée, rien n'a bougé depuis 14 jours). Calculé à la demande, sans IA (`domain/situation.ts`).
- **E-mails « Plus tard »** : ce soir, demain matin, lundi, ce week-end, dans une semaine. Le message sort des onglets, attend dans « Reportés » et revient seul à sa date, là où il était.
- **Modèles de notes** sur une note vierge : Réunion, Appel, Idée, Voyage, Lecture, Liste à cocher. Les cases remplies deviennent des tâches proposées sous la note.

## V0.32 : e-mails plus rapides à traiter

- **Filtre par boîte** : les pastilles (Toutes, iCloud, La Poste, Gmail) filtrent tous les onglets, compteurs et ménage compris ; chaque pastille montre ses messages ouverts, ou son souci.
- **Lots plus anciens** : quand À traiter, À faire et À lire sont vides, le Cockpit récupère tout seul les 30 messages suivants encore dans la boîte de réception, plus anciens que ce qu'il connaît (par boîte), triés sans IA. Bouton « Récupérer 30 e-mails plus anciens » au bas d'À traiter. Les messages encore à traiter ne sont plus oubliés après 90 jours.
- **Balayer** une ligne : ← Archiver ; → À lire (dans À traiter) ou À traiter (dans À lire).
- **Recherche** dans la liste (expéditeur, objet, extrait), sans accents ni majuscules.
- **Pourquoi ici ?** : chaque message dit la règle ou l'indice du tri local (règle, newsletter, promo, no-reply, mot d'action repéré).
- **Se désabonner en un geste** : si l'expéditeur l'accepte (en-tête `List-Unsubscribe-Post`, RFC 8058), la boîte aux lettres envoie la demande elle-même, sans IA ni page à ouvrir ; sinon sa page s'ouvre.
- **Quel bouton choisir ?** (bouton ? en haut) : Jarvis, Archiver, À lire, Corbeille, Spam, Se désabonner, Masquer, Dossier en une ligne chacun. « Ranger… » des dossiers devient « Dossier… » (Ranger reste pour les pièces jointes).

## V0.31.3 : correctif, toucher un champ ne casse plus l'écran

- **Bug** : depuis la V0.31.2, toucher un champ (la barre Jarvis sous « Bonsoir », une note, une recherche) faisait planter les boutons flottants, et avec eux tout l'écran. Cause : deux hooks React combinés par un `||`, le second n'était plus appelé pendant la saisie.
- **Filet** : chaque morceau d'interface (boutons flottants, conversation Jarvis, capture, focus…) est isolé ; une panne le fait disparaître sans emporter l'app. Un écran en panne affiche « Réessayer » et « Recharger l'app » au lieu d'une page blanche.

## V0.31.2 : méthode de tri des e-mails, billets joints au Calendrier, boutons qui ne se chevauchent plus

- **Méthode (GTD + Inbox Zero + graymail)** : quatre onglets. **À traiter** = le sas (nouveaux messages qui demandent un tri). **À faire** = ce que Jarvis a projeté (événement, tâche) ou que tu gardes pour agir ; « Archiver les N déjà projetés » vide l'onglet d'un geste. **À lire** = newsletters, promos, notifications légitimes (sans IA). **Archivés** = traité, retrouvable par la recherche. **Indésirable** déplace dans le dossier Spam de la boîte (jamais de suppression automatique).
- **Promos mieux reconnues** : un envoi en masse au ton promotionnel (soldes, -50 %, « rendez-vous » commercial) va dans À lire, sauf s'il porte une vraie réservation, une facture ou une livraison. Les entités HTML (`&zwnj;`…) et caractères invisibles ne salissent plus les extraits.
- **Apprendre à Jarvis** : « Pas important · À lire », « Important · À traiter » et « Indésirable » dans un message sont des corrections retenues (30 dernières). Réglages › E-mails : tes consignes écrites (envoyées avec chaque e-mail analysé, avec les 12 dernières corrections), et des **règles suggérées** dès qu'un expéditeur a été corrigé ou rangé deux fois (Créer / Non, sans IA, 0 €).
- **Billets joints** : quand Jarvis tire un événement ou des tâches d'un e-mail avec un PDF ou une image (billet de bus, carte d'embarquement), le Cockpit range le fichier dans une note du projet, le joint aux tâches créées, et ajoute dans les notes de l'événement du Calendrier un lien privé (`/f/<id>`, 24 caractères aléatoires, gardé 120 jours, 1,9 Mo max).
- **Interface** : la barre de sélection des e-mails passe au-dessus de la barre d'onglets et masque Jarvis et Retour le temps de la sélection ; le ✎ des Notes passe à gauche ; les onglets ne passent plus à la ligne.

## V0.31.1 : statut des boîtes en direct, connexion Google réparée, pièces jointes rangées

- **Statut en direct** : à l'ouverture d'E-mails (puis chaque minute), `POST /mail/probe` teste la connexion de chaque boîte (identifiants seulement). Pastille 🟢 connectée, 🔴 accès refusé (de ton côté : mot de passe changé ou révoqué, autorisation Google retirée), 🟠 service indisponible (fournisseur ou réseau, nouvel essai seul), ⚪️ réglage manquant ; depuis quand, et dernière connexion réussie. Réglages › E-mails.
- **Connexion Google** : Safari bloquait sans rien dire la page Google ouverte après l'attente réseau. L'onglet s'ouvre au toucher (ou la page s'ouvre par-dessus l'app installée), avec un lien de secours.
- **Pièces jointes** : listées à la lecture d'un message ; « Ranger… » les met dans une note « 📎 objet » du projet suggéré (PDF lisible et cherchable). Jarvis sait quels fichiers accompagnent un message analysé.

## V0.31 : centre e-mails, connexion Google, notes repensées

- **Centre E-mails** (Inbox › carte ✉️ E-mails, Réglages › E-mails, carte « Courrier du jour » de l'accueil) : chaque message relevé est **indexé et visible** (objet, extrait, expéditeur), plus rien n'est caché. Onglets À décider, Importants, De côté, Traités ; lecture du message entier à la demande ; **actions dans la vraie boîte** : Archiver, Ranger dans un dossier, Corbeille, Marquer lu (IMAP `UID MOVE`, ou `COPY` + `\Deleted` + `UID EXPUNGE`), Rien à faire ; sélection multiple ; **Ménage rapide** par expéditeur bavard (tout archiver ou à la corbeille + règle, lien de désabonnement). **Analyse automatique** réglable (⚙︎) : allumée, les messages importants partent seuls à Jarvis ; éteinte, rien ne part sans toi. Premier passage : 7 jours, 30 messages par boîte ; relève légère (en-têtes + 12 Ko de texte) pour tenir dans le forfait gratuit de Cloudflare.
- **Gmail avec portail d'entreprise** : connexion **« Se connecter avec Google »** (OAuth, `AUTHENTICATE XOAUTH2`), comme l'app Mail de l'iPhone. Une fois : un client OAuth Google à ton nom (application publiée « En production »), secrets `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET`, puis E-mails › ⚙︎ › Connecter un compte Google. Seul un jeton de renouvellement est gardé (D1). Pas à pas dans le « Guide e-mails ». Secours si l'école bloque : transfert vers La Poste.
- **Notes** : liste façon Notes (Épinglées, Aujourd'hui, Hier, 7 jours, 30 jours, mois), recherche sur tous les mots, filtres (À classer, Utiles maintenant, projets, tags), « Ranger dans <projet> » suggéré d'après le texte. Bouton **✎** flottant : la note s'ouvre clavier prêt, le titre est facultatif (première ligne). 📌 épingler, 🎙️ **dicter** au curseur (Whisper), 📷 **photo** dans la note. **En note** dans la feuille de capture ; `?note=1` ouvre une note vierge ; « Jarvis note : … » (Siri, raccourci, consigne `note`) crée la note directement, sans IA ni Inbox.
- **Fil par situation** : un message ou une capture qui parle de la même chose qu'une tâche ouverte (même n° de colis, de commande ou de dossier, ou titre voisin de moins de 30 jours) **met à jour cette tâche** (date, précisions datées) au lieu d'en créer une deuxième.
- **Copie automatique hebdomadaire** des données (sans médias, gzip) dans la boîte aux lettres (`POST /backup`, 4 gardées) ; Réglages › Données › Restaurer la copie automatique.

## V0.30 : recherche partout, listes partagées, clé des raccourcis

- **Rechercher cherche partout** : tâches, projets, listes (le nom, et dans chaque élément son résumé, son adresse, ses horaires, son prix), notes, **texte des PDF** rangés (ouverts là où ils sont : note, tâche ou liste), et l'Inbox à ranger. Tous les mots tapés doivent apparaître, dans n'importe quel ordre, sans tenir compte des accents ; un extrait montre où. « #tag » et « Chercher avec Jarvis » restent là.
- **Partager une liste en lecture seule** : en bas d'une liste › **Créer le lien**. Un lien de 24 caractères aléatoires, que tout le monde peut ouvrir sans compte et sans rien pouvoir changer (page simple, claire ou sombre). Texte, résumés, adresses (avec Plans) et liens seulement : ni photos, ni documents, ni vocaux, ni notes. Le lien suit tes modifications (mise à jour quelques secondes après un changement, quand la liste est ouverte). **Arrêter** coupe le lien pour de bon.
- **Clé des raccourcis** (facultative) : Réglages › Raccourcis et guides › Raccourci « Vers Cockpit » › Créer la clé, puis secret `SHORTCUT_TOKEN` dans Cloudflare. Elle ne sait que déposer dans le Cockpit : si un raccourci fuit, tu la changes sans toucher à la synchro. Voir [CAPTURER_PARTOUT.md](CAPTURER_PARTOUT.md#clé-des-raccourcis-recommandé-v030).
- **Le Worker ne répond qu'à l'app** depuis un navigateur (github.io et le développement local). Les raccourcis et Scriptable ne sont pas concernés. Autre domaine : variable `ALLOWED_ORIGINS`.
- **E-mails** : l'écran devient « Tri des e-mails » (Réglages › E-mails › Règles de tri) : l'état des boîtes, ce que Jarvis a tiré des derniers messages, tes règles, et les messages mis de côté. Plus d'écran de lecture : ton app Mail s'en charge.

## Listes thématiques (V0.28, V0.29)

Les listes sont dans l'onglet **Projets**, côté **Listes** (en cartes : ce qu'elles contiennent, le dernier ajout, la dernière photo). Dans une liste : ajoute un mot, un lien (lu et résumé), une 🖼️ photo, un 📄 document, une 🎙️ note vocale (transcrite et résumée) ou une 📝 note écrite ; filtre par type et trie (récents, par type, A → Z, par lieu) ; change le type d'un élément ou fais-le relire.

Une liste (onglet Projets › Listes › « + », ou créée par Jarvis) peut tout contenir : « Recommandations Finlande », « Liste cadeaux »… Chaque élément a un type, un résumé et des infos utiles :

| Type | Exemple | Infos gardées |
|---|---|---|
| 📍 lieu | resto, visite, boutique (lien Google Maps, capture Plans) | adresse, horaires, prix, « Ouvrir dans Plans » |
| 🔗 lien | Reel ou post Instagram, article | résumé de ce que montre la page |
| 🖼️ photo | capture d'écran, photo | la photo jointe + ce qu'on y lit |
| 📝 note | une idée écrite, avec la note liée si elle est longue | — |
| 💡 idée, 🎁 produit, 🎬 vidéo, 📚 livre, 📅 événement, 🍳 recette, 👤 contact | | auteur, prix, quand, où |
| 📄 document, 🎙️ note vocale (V0.29) | PDF, devis, billet ; un mémo dicté | le fichier joint, son résumé |

**Ce que fait Jarvis d'une photo ou d'un lien** (feuille de partage « Vers Cockpit », 📎 dans Jarvis, ou lien seul arrivé par Rappels) : il lit l'image ou la page, en fait un résumé, puis propose **plusieurs actions cochées d'avance** dans l'Inbox : l'ajouter à la bonne liste (ou créer la liste si aucune ne correspond), une note si le contenu est riche, une tâche s'il y a quelque chose à faire, un événement s'il y a une date. Tu décoches ce que tu ne veux pas, puis « Tout faire ». S'il n'y a qu'une action sûre, elle est faite directement (avec Annuler).

**Limite de Rappels** : un rappel ne transporte que du texte. Une photo envoyée par Rappels n'arrive que sous son nom (« IMG_3886 ») : partage-la avec « Vers Cockpit » ou joins-la dans Jarvis pour qu'elle soit lue.

## Plafond de dépense (V0.29)

La boîte aux lettres arrête d'appeler Claude quand la dépense du mois atteint **10 $** (compteurs de jetons, mois UTC). Jarvis local, le tri des e-mails, la synchro et le Calendrier continuent ; Claude repart le 1er du mois. Pour changer le plafond : secret `AI_MONTHLY_CAP` (en dollars, `0` = sans plafond). Le message « plafond mensuel atteint » s'affiche dans Jarvis.

## E-mails

Depuis la V0.27, la boîte aux lettres relève ta messagerie et Jarvis comprend chaque message utile : la situation (colis en point relais, billets, rendez-vous, facture, vol décalé…), puis la tâche calée sur tes horaires et ton agenda, l'événement, ou l'Inbox avec ⚠️ s'il a un doute. Depuis la V0.29 : **plusieurs boîtes** (Gmail, La Poste, iCloud…) et **tes règles de tri**. Le Cockpit n'est pas une messagerie : il ne sert pas à lire tes e-mails (ton app Mail le fait), seulement à en tirer des tâches, des événements, des notes ou des projets. Le guide pas à pas (La Poste, École par transfert, iCloud) est dans le document « Guide e-mails ».

- **Relève** (IMAP, `BODY.PEEK`) tous les quarts d'heure ; depuis la V0.31 tout est indexé et visible dans le centre E-mails, et **rien ne bouge dans la boîte sans ton geste** (archiver, ranger, corbeille, lu).
- **Tri en trois, sans IA (0 €)** :
  - **Pour Jarvis** : colis, billets, réservations, rendez-vous, factures, échéances, et les messages de vraies personnes. Un appel Haiku chacun (environ 0,1 centime).
  - **De côté** : newsletters, notifications (no-reply), pubs. Gardés (objet et extrait, sans IA) dans Réglages › E-mails › Règles de tri › Mis de côté. « Analyser avec Jarvis » si l'un d'eux compte quand même.
  - **Ignoré** : les expéditeurs que tu as choisi d'ignorer.
- **Tes règles** passent avant tout : Réglages › E-mails › **Règles de tri** (écran « Tri des e-mails »). Sur un message, « Toujours pour Jarvis », « Toujours de côté » ou « Ignorer » crée la règle pour l'expéditeur (son adresse, ou le domaine d'un envoi automatique). Tu peux aussi ajouter un domaine (`amazon.fr`) ou un mot de l'objet.
- **Activer** : deux **secrets** par boîte dans Cloudflare › Workers › `cockpit-mailbox` › Settings › Variables and Secrets. Le serveur est trouvé d'après l'adresse (Gmail, La Poste, iCloud, Outlook, Yahoo, Orange, Free, SFR).
  - 1re boîte : `IMAP_USER` (ton adresse), `IMAP_PASS` (mot de passe d'application) ;
  - 2e boîte : `IMAP_USER_2`, `IMAP_PASS_2` ; 3e : `IMAP_USER_3`, `IMAP_PASS_3` ; 4e : `IMAP_USER_4`, `IMAP_PASS_4`.
  - Autre fournisseur : ajoute `IMAP_HOST` (ou `IMAP_HOST_2`…). `IMAP_PORT` est facultatif (993).
  - Gmail perso : active la validation en deux étapes, puis crée un mot de passe d'application (myaccount.google.com › Sécurité › Mots de passe des applications). Gmail d'entreprise avec connexion unique (SSO, comme @union.edu) : connexion Google (V0.31, voir plus haut), ou transfert vers une boîte déjà branchée si l'organisation bloque. iCloud : account.apple.com › Connexion et sécurité › Mots de passe pour app. La Poste : active l'accès « logiciels de messagerie » (IMAP) dans les paramètres du webmail, puis ton mot de passe habituel.
- **Suivi** : Réglages › E-mails montre chaque boîte, sa dernière relève et sa dernière erreur (identifiants refusés, serveur muet). Le bouton **Relever maintenant** n'apparaît qu'une fois une boîte branchée (secrets posés et Worker redéployé) ; avant, il n'y a rien à relever. L'écran « Tri des e-mails » montre aussi ce que Jarvis a tiré des derniers messages.
- Pour arrêter une boîte : supprime son secret `IMAP_PASS…`.

## 0. V0.26 : suivi des longs PDF, Calendrier de l'iPhone, Reels, tri de l'Inbox, captures, mémoire longue

- **Commenter une proposition tirée d'un long PDF.** « mets plutôt des horaires », « enlève Oulu » : le PDF de la conversation est relu en entier (jusqu'à 24 000 caractères) à chaque tour, la proposition en attente est envoyée telle quelle à l'IA, qui renvoie la proposition complète corrigée (jamais une tâche qui recopie ta remarque). L'ancienne proposition est close (« Remplacée par la version suivante »). Avant, le second tour ne voyait plus le document ni la proposition : d'où les pertes de contexte. Les heures données dans un document sont utilisées (plus de journées entières quand l'heure est connue).
- **Calendrier de l'iPhone (corrigé après essai).** Trois failles empêchaient l'envoi sans rien dire : un long itinéraire dépassait la taille du casier « to-calendar » (64 ko, notes comprises), le refus était avalé en silence et « Ajouter maintenant » ouvrait Scriptable sur un casier vide ; les mêmes événements n'étaient jamais redéposés si le script avait vidé le casier sans les créer ; les événements validés avant la V0.26 restaient « à confirmer ». Maintenant : casier à 1 Mo, notes coupées à 1 200 caractères, toute erreur d'envoi affichée (accueil, toast), redépôt automatique après 10 min tant qu'ils attendent, et le bouton de Jarvis envoie aussi les brouillons et les erreurs.
- Un événement que tu valides dans la discussion part directement vers le Calendrier, même si « Demander avant d'ajouter » est activé (ta validation vaut accord). Sous la réponse, **📅 Envoyer au Calendrier de l'iPhone maintenant** lance Cockpit Sync tout de suite ; sinon il passe au prochain passage du script (7 h, 13 h, 19 h).
- **Liens et Reels Instagram.** La boîte aux lettres lit la légende et l'aperçu, et pour un Reel **transcrit l'audio** (Whisper, gratuit) ; une publication sans texte voit son image décrite (Haiku, environ 0,1 centime). Un lien envoyé sans consigne est rangé : une note dans le projet qui correspond, ou un élément d'une liste qui correspond (restos, à voir…), et un événement s'il est daté.
- **Liens « analyse et range ».** Jarvis dit toujours ce que c'est, écrit une note résumée (quoi, où, prix, horaires, source) au titre parlant, la range dans le projet qui correspond ou crée le projet s'il en faut un, ou demande lequel. Instagram fermant souvent sa page aux serveurs, une publication illisible est cherchée et lue par Claude avec ses outils web (Haiku, environ 2 centimes, seulement dans ce cas). Si rien n'est lisible, Jarvis le dit et demande de quoi il s'agit au lieu de créer une note vide.
- **Tri de l'Inbox.** Jarvis comprend la situation d'un message (qui, quoi, où, quand c'est possible, ce que ça change) avant d'agir : passage dans un lieu à horaires, événement daté, échéance, changement d'un élément connu, simple info. Exemple : un colis à retirer (point relais, consigne, poste, magasin) devient une tâche « Retirer … » calée sur un créneau où le point est ouvert et ton agenda libre (17 h 30 en semaine, 10 h le week-end, sinon au plus près), avant la date limite, avec adresse, horaires et code de retrait. Horaires absents ou plus de créneau avant la limite = doute signalé. Billets de concert ou de spectacle = événement à l'heure, plus « Télécharger les billets » si besoin. Dès que l'IA relève une incohérence ou un doute (adresse inconnue, date passée, possible hameçonnage), rien n'est appliqué en silence : l'élément reste dans l'Inbox avec ⚠️ et les points à vérifier, et un toucher applique.
- **Captures d'écran.** 📎 accepte aussi une image dans la discussion : elle est lue (textes, dates, heures, lieux, références, montants) puis exploitée comme un PDF (« crée la tâche », « ajoute au calendrier », ou sans consigne). Les photos ajoutées à l'Inbox (Capture › Photo) sont lues aussi, puis rangées comme un partage ; la légende sert de consigne.
- **Mémoire longue.** Les échanges qui sortent du fil (40 derniers) restent sur l'iPhone, une ligne chacun (600 au plus). À chaque demande, les 4 plus proches reviennent dans le contexte (« Échanges passés liés »), pour rester cohérent avec ce qui a déjà été dit. « Effacer l'historique » vide la conversation affichée ; **Réglages › Ce que Jarvis sait de toi › Ce qu'il a retenu › Tout oublier** efface la mémoire longue.
- **Recherche hybride.** En plus du réseau pondéré (mots exacts + liens), un vecteur local par objet (racines des mots + trigrammes) retrouve une note malgré une faute de frappe ou une autre forme du mot (« massajes à Vana Rauma » → « Massages Vanha Rauma »). Tout est calculé sur l'iPhone, 0 €. Ce n'est pas un modèle d'embeddings neuronal : les synonymes purs (« vol » ↔ « avion ») restent à la charge de l'IA, qui voit les titres.
- **Coût.** Rien de neuf par demande, hors une ligne de mémoire et le document relu quand tu commentes une proposition (Haiku, quelques dixièmes de centime). Transcription des Reels gratuite (Groq) ; lecture d'une capture ou description d'une image : environ 0,1 centime.

## 0. V0.25 : Jarvis lit tout, se souvient, et te contredit quand il le faut

- **Plus besoin de « @ ».** Écris comme tu parles (« mets le bateau en urgent », « et pour la suivante ? »). Pour chaque demande, l'iPhone choisit lui-même, sans IA, ce que Jarvis doit voir : les objets évoqués dans les derniers échanges (marqués ★ pour l'IA : « la », « ça » = le plus récent), les tâches, notes, projets, suivis et listes liés à ta phrase dans toute l'app (faites comprises), la fiche des projets en cours (dates, étapes, description) et le voyage. « @ » marche encore, il n'est plus nécessaire.
- **Il lit vraiment tes notes.** Avant, l'IA ne voyait que les titres (ou 450 caractères pour une question), et jamais un PDF : une note créée depuis un PDF a un corps vide. Maintenant, quand ta demande s'appuie sur une note (« d'après mon itinéraire », « crée les événements », « que dit… », « lis… »), son texte complet, PDF compris, est envoyé (quelques milliers de caractères au plus). Le texte d'un PDF est extrait une fois sur l'iPhone puis gardé. Résumer, faire un plan ou extraire les tâches d'une note lisent aussi ses PDF.
- **PDF → calendrier + tâches.** « crée les événements et les tâches de mon itinéraire Finlande » : un événement par étape (séjour = journée entière de l'arrivée au départ, trajet = à l'heure), puis une tâche par billet ou réservation à faire, avec une date limite avant le trajet et le projet du voyage. Jarvis liste ce qui manque ou paraît douteux (« À vérifier : … »). Dès 4 actions, tu coches avant d'appliquer (sauf en mode Autonome) ; chaque action garde son Annuler.
- **Joindre un PDF dans la conversation** : 📎 à gauche du champ. Le PDF est lu sur l'iPhone, gardé dans une note (comme Capture › PDF), et son texte part avec ta demande. Envoyé sans texte : « lis ce document, crée les événements et les tâches utiles, dis-moi ce qui manque ».
- **Lecteur de liens (web, Instagram).** Colle un lien dans ta phrase (« garde ça pour la Finlande https://instagram.com/p/… ») : la boîte aux lettres lit la page (titre, description, date et lieu d'un événement, texte principal ; pour Instagram, la légende de la publication) sans IA, puis Jarvis en fait une note, des tâches ou des événements reliés au bon projet. Le lien lu apparaît au-dessus de ton message ; touche-le pour l'ouvrir. Une page illisible (privée, hors ligne) n'empêche rien : la phrase est traitée sans elle, et le lien va dans les détails de la tâche, jamais dans son titre.
- **Esprit critique.** Chaque demande est confrontée aux projets, au voyage, aux notes et à l'agenda. Un train pour Shanghai le 16 alors que tu es à Vanha Rauma ce jour-là, une date hors du séjour, un doublon, un chevauchement : Jarvis n'applique rien, affiche « ⚠️ Ça ne colle pas » avec l'explication, et propose **Corriger comme proposé**, **Garder ma demande** ou **Aucune** (« ok » = corriger).
- **Réponses directes.** Une question glissée dans une commande reçoit une réponse, sans rien créer. Les questions (« qu'est-ce que je fais à Vanha Rauma ? ») lisent aussi les notes et PDF utiles.
- **Champ de saisie refait.** Le champ grandit avec le texte (retours à la ligne, long collage) jusqu'à environ 6 lignes puis défile ; le curseur se place et se déplace normalement (un toucher sur la marge du champ ne le ramène plus en arrière). Sur iPhone, Retour va à la ligne et la flèche bleue envoie ; sur ordinateur, Entrée envoie et Maj+Entrée va à la ligne. La barre du Cockpit garde Retour = envoyer.
- **Conversation plus fiable.** Le fil reste collé au dernier message (clavier ouvert, champ qui grandit) mais ne saute plus quand tu relis plus haut : « ↓ Nouveau message » te ramène en bas. Les longs liens ne débordent plus. Jarvis montre qu'il travaille (« Je lis le PDF… », « Je lis la page… »). Une question qui a échoué propose **↻ Réessayer**. **Annuler** est un vrai bouton sous chaque action (« Tout annuler » pour un lot, Annuler ligne par ligne au-dessus). Quand la conversation est ouverte, plus de bandeau en double par-dessus.
- **Coût.** La lecture des liens et le choix du contexte se font sans IA (0 €). Le contexte envoyé reste court (fiches projets, objets liés, une ou deux notes lues en entier seulement quand la demande s'y appuie). Haiku reste le modèle par défaut ; un contenu joint (PDF, page) passe à Sonnet. Une réponse simple ou une incohérence relevée ne déclenche plus de second avis payant.

## 0. V0.24 : titres propres, mots-règles, lots, conversation stable

- **Mots-règles** (Réglages › Ce que Jarvis sait de toi › Mots-règles) : des mots qui ne vont jamais dans un titre mais règlent quelque chose. Par défaut : hyper, très, méga, super… devant important/urgent = niveau max ; assez, plutôt = 2 ; un peu = 1 ; pas = 0 ; « continue », « en continu » = fil continu ; « parfois », « de temps en temps » = fil relancé chaque semaine ; « souvent » = tous les 2 jours ; « vite fait » = 15 min ; « gros morceau » = 2 h. Touche un mot pour le changer, ajoute les tiens (ex. « boulot » = tag #travail), ou remets ceux par défaut. Jarvis local et Claude les appliquent tous les deux.
- **Renommer selon une consigne** : « @fil renomme-le, il doit être court, clair et efficace » → Claude réécrit le titre actuel au lieu de recopier la consigne.
- **Réunir des notes** : « fusionne toutes mes notes sur la Finlande » → une note, une section par note, PDF et photos inclus, originales à l'archive. Marche sans IA. Annulable.
- **Lots** : « range chaque tâche sans projet dans son projet », « toutes les tâches du projet X à lundi » : Claude fait une action par objet, et pose une question si la cible est floue.
- **Conversation figée** : Jarvis s'ouvre en plein écran, seul l'historique défile, bouton **Fermer** en haut. La barre du bas et les boutons flottants restent collés en bas, même après le clavier.

## 0. V0.23 : Jarvis passe sur Claude, et te prévient sur l'iPhone

### Le modèle (Réglages › Jarvis › Modèle)

Plus de modèle gratuit pour comprendre tes phrases : tout passe par Claude.

| Choix | Ce qui comprend tes phrases | Coût estimé |
|---|---|---|
| **Auto** (recommandé) | **Claude Haiku 5.5** pour le quotidien : capturer, ranger, créer, dater, extraire les tâches d'un texte, trier, répondre. **Claude Sonnet 5.5** prend le relais pour planifier ou replanifier la journée ou la semaine, découper un projet en étapes, « et si… », synthétiser ou vérifier des notes, plusieurs actions d'un coup, un long texte, et dès que Haiku hésite ou rend une réponse invalide. | environ 1 centime pour 10 demandes simples, 1,5 à 2 centimes par demande confiée à Sonnet : 1 à 3 $ par mois à usage normal |
| **Sonnet toujours** | Claude Sonnet 5.5 pour tout | 1 à 4 $ par mois |

Jarvis local (sans réseau, 0 €) essaie toujours en premier : une phrase « carrée » ne part jamais vers Claude.

- **Recherche web** (« quels horaires pour le musée ? ») : Claude cherche lui-même, environ 1 centime par recherche.
- **Dictée** : Groq Whisper reste là, uniquement pour transcrire ta voix (gratuit). Il ne comprend rien, il écrit.
- **Pas de traitement différé** (Batch API) : les digests et le rangement automatique sont calculés sur l'iPhone, sans IA, donc à 0 €. Il n'y a rien à envoyer en lot.

**Suivi par fonction** (Réglages › État et coûts › Tester l'IA › Usage de l'IA) : pour chaque fonction (commandes, questions, notes, photos, recherche web…) le nombre d'appels, la part passée à Sonnet, les passages de Haiku à Sonnet (↑), les échecs, le temps moyen et le coût sur 30 jours, plus la part des actions de l'IA que tu as annulées ensuite. Le Worker garde ce journal 30 jours (jamais tes phrases, seulement des compteurs).

**L'abonnement Claude Pro ne couvre pas l'app** : Pro sert à claude.ai, l'API se paie à part, à l'usage, sur la console Anthropic.

### Activer Claude et la dictée (une fois)

1. Ouvre **platform.claude.com** (l'ancienne console.anthropic.com ; compte distinct de claude.ai). **Settings › Billing** : ajoute une carte et 5 à 10 $ de crédit. **Settings › Limits** : fixe une limite mensuelle, par exemple 10 $, pour ne jamais être surpris.
2. **API Keys › Create Key**, nom `Cockpit`. **Copie la clé tout de suite** (elle commence par `sk-ant-` et ne se réaffiche plus).
3. Tableau de bord Cloudflare › **Workers & Pages** › `cockpit-mailbox` › **Settings › Variables and Secrets › + Add** : Type **Secret**, nom `ANTHROPIC_KEY`, valeur = la clé. **Deploy**.
4. Garde le secret `GROQ_KEY` s'il existe : il sert maintenant **uniquement à la dictée**. S'il n'existe pas et que tu veux dicter : clé gratuite sur [console.groq.com/keys](https://console.groq.com/keys), puis même chemin, nom `GROQ_KEY`.
5. Vérifie que le Worker a la version V0.23 : Cloudflare › `cockpit-mailbox` › **Deployments**, le dernier déploiement doit venir de GitHub après la fusion de la V0.23 (Workers Builds). Copier-coller `mailbox.js` à la main ne suffit plus, il utilise le SDK officiel d'Anthropic.
6. Dans le Cockpit : **Réglages › État et coûts › Tester l'IA**. Attendu : « IA prête (Claude Haiku 5.5 et Sonnet 5.5) ». « Clé Claude absente » : l'étape 3 n'est pas enregistrée. « Dictée non configurée » : étape 4.

Les clés restent dans Cloudflare : jamais dans l'app ni sur l'iPhone.

### Appeler Jarvis : écrire ou parler, au choix

- **Dans l'app** : le bouton bleu **✦ Jarvis | 🎙** en bas à droite (dès que tu ouvres un onglet, une page ou fais défiler). **Jarvis** ouvre la conversation avec le clavier prêt ; **🎙** démarre la dictée. Sur une tâche, une note ou un projet, l'objet est cité d'office. Sur le Cockpit, la barre Jarvis en haut fait la même chose.
- **Hors de l'app**, sans l'ouvrir : deux raccourcis, **Jarvis** (taper, ou dicter avec le micro du clavier) et **Jarvis voix** (micro direct), à créer une fois : [Capturer partout §5](CAPTURER_PARTOUT.md#5-raccourcis--jarvis--taper-et--jarvis-voix--parler). Mets-les sur le **bouton Action**, **Toucher le dos**, le **Centre de contrôle**, l'**écran verrouillé**, ou dis « Dis Siri, Jarvis voix ». La phrase est exécutée à la prochaine ouverture du Cockpit.
- **Widget Scriptable** (V0.23) : en taille moyenne ou grande, deux boutons **⌨︎ Écrire à Jarvis** et **🎙 Parler** lancent ces raccourcis. Remplace le script dans Scriptable par `scriptable/Cockpit Widget.js`.
- **Adresses directes** (Mac, Safari) : `…/Clem_CommandCenter/?jarvis=clavier`, `?jarvis=micro`, `?capture=1`. Sur iPhone, iOS ouvre ces liens dans Safari et non dans l'app de l'écran d'accueil (données séparées) : passe plutôt par les raccourcis.

### Ce qui change dans la conversation

- **Une phrase floue n'est jamais une tâche** dans la conversation : Jarvis demande « C'est une tâche à créer ? » avec **Crée la tâche**, **Réponds-moi**, **Non**. La barre du Cockpit, elle, crée toujours une tâche.
- **Écran de revue** : dès 2 actions proposées, une case par action. Décoche ce que tu ne veux pas, puis **Appliquer 2** (ou **Tout appliquer**, ou **Rien**). « ok » applique tout.
- **Annuler une seule action d'un lot** : sous un lot appliqué, chaque action a son **Annuler** ; le **Annuler** général défait le reste.
- **Réponses rapides** sous le dernier message qui a créé ou touché une tâche : **Fait**, **Demain**, **Plus tard**.
- **Mémoire** (Réglages › Ce que Jarvis sait de toi) : « Jarvis, retiens que mes voyages commencent par un drapeau ». Tout est lisible, modifiable, effaçable, et envoyé à l'IA avec chaque demande.
- **Banc d'essai** (Réglages › État et coûts) : 20 phrases types, plus tes phrases réussies (bouton **Ajouter mes phrases réussies**), rejouées à blanc avec le modèle de ton choix. Tu vois le score et les phrases ratées. Rien n'est créé. Coût affiché avant de lancer.

### Les PDF

V0.25 : Jarvis lit le texte des PDF (voir plus haut). Capture › **PDF** : un carnet de voyage devient toujours projet, notes et tâches (lu sur l'iPhone, sans IA). **Tout autre PDF** crée une note à son nom avec le PDF joint, lisible hors ligne : tu y écris ce qu'il faut en retenir. Dans une note, **Joindre un PDF** en ajoute un ; **Retirer** l'enlève (annulable).

### Les notifications iPhone

Réglages › **Notifications › Activer les notifications**, depuis le Cockpit ouvert **depuis l'écran d'accueil** (iOS 16.4 ou plus ; Safari seul ne peut pas). iOS demande la permission, une notification d'essai arrive.

- **Briefing** 1 h avant chaque rendez-vous (notes, décisions, points ouverts).
- **Digest** à 7h30 (priorités, vigilances) et **bilan** à 19h.
- **Imprévus** : une tâche calée qui tombe sur un rendez-vous, 30 min avant.

Le Cockpit calcule les notifications des 36 prochaines heures à chaque synchro et les confie au Worker, qui les envoie à l'heure (déclencheur toutes les 5 minutes, gratuit). Toucher une notification ouvre la conversation de Jarvis. Limite : un rendez-vous ajouté dans l'app Calendrier n'est pris en compte qu'à la prochaine ouverture du Cockpit.

## 0 bis. V0.22.1 : répondre à Jarvis en un mot

- Quand Jarvis propose quelque chose, il liste **une action par ligne** (« « Diaporama Oslo » : importance critique ») et pose la question avec deux boutons, **Oui, applique** / **Non**.
- Tu peux aussi taper ou dire **« ok », « oui », « vas-y », « non », « la 2 »** : la réponse va à sa dernière question (30 min), sans repasser par l'IA. Un « ok » ou un « merci » sans question en attente ne crée **jamais** de tâche.
- Appliquer depuis le bandeau ferme la question : un « ok » plus tard ne la rejoue pas.

## 0 bis. V0.22 : Jarvis organise, protège et prépare

- **Durée dans la phrase.** « préparer le devis demain (2h) », « réviser pendant 1h30 » : la tâche garde sa durée, utilisée partout (charge du jour, plan, Calendrier).
- **Découper une tâche.** « découpe la refonte du site en étapes » : Jarvis (IA) crée des sous-tâches numérotées, avec leur durée, dans le même projet. La fiche de la tâche montre les **Étapes** (progression, temps restant) et un bouton « Ajouter des étapes avec Jarvis ». La tâche mère se coche toute seule quand toutes ses étapes sont faites.
- **Dépendances.** « le devis attend le rendez-vous banque » : la tâche bloquée affiche ⏳, sort de « Maintenant » et du plan tant que l'autre n'est pas faite. Une tâche qui en débloque d'autres remonte. Les boucles sont refusées.
- **Événements.** « déplace la réunion Dupont à 15h », « supprime le déjeuner de jeudi » : Jarvis modifie aussi les événements de ton Calendrier iPhone (script Scriptable V0.22 requis, voir docs/CALENDRIER.md), avec Annuler. Toucher un événement dans la vue calendrier ouvre sa fiche : briefing et « Dire à Jarvis ».
- **Organiser la journée.** « organise ma journée » / « organise demain » : les tâches sont calées dans les trous (avec leur durée), le travail de fond dans les plages deep work. Carte **Charge du jour** dans le Cockpit : temps prévu face au temps libre, avec « Organiser ma journée » et « Replanifier ».
- **Imprévus.** Un rendez-vous qui tombe sur une tâche calée, ou un créneau passé : Jarvis propose de décaler (« Décaler / Laisser ») ou décale tout seul en mode Autonome. Tu peux aussi dire « replanifie » ou « j'ai un imprévu ».
- **Deep work.** « protège mes matinées de 9h à 11h30 » ou Réglages › Journée et tâches : plages protégées, jours au choix, option « Bloquer aussi dans le Calendrier ». Le contrôle des données signale les rendez-vous qui empiètent.
- **Briefings.** Carte dans le Cockpit dans les 3 h avant un rendez-vous, et message de Jarvis une heure avant : notes liées, ce qui a déjà été décidé, points ouverts. « prépare ma réunion » à tout moment.
- **Digest.** Le matin : priorités, rendez-vous, vigilances. Le soir : bilan, reports en un geste (« Tout reporter à demain »), aperçu de demain. « mon digest », « fais-moi le bilan ».
- **Notes.** Sur une note ouverte ou citée : « résume cette note », « synthèse », « extrais les actions » (tâches liées à la note).
- **Recherche par le sens.** Recherche › « Par le sens » : les notes et tâches proches même sans les mots exacts ; « Chercher avec Jarvis » pour une recherche par l'IA.
- **Ce qui demande l'IA.** Découper, poser une dépendance, modifier un événement, chercher les contradictions entre notes et « Chercher avec Jarvis » passent par Jarvis IA (section 5). Le reste (durées, plan, replanification, deep work, briefings, digest, recherche par le sens locale) marche sans réseau.
- **Cohérence.** Une fois par semaine (ou « cherche les incohérences ») : notes qui se contredisent, informations datées ou dépassées, dépendances cassées, grosses tâches sans étapes. Résultat dans Suivi et dans la conversation.

## 0 ter. V0.21 : Jarvis, le centre de tout

- **Tout passe par Jarvis.** Le Raccourci iPhone, le partage, les captures de l'Inbox commençant par « Jarvis » : chaque demande est traitée par Jarvis et apparaît dans sa conversation, avec son origine (« via raccourci », « via partage », « rangé tout seul », « contrôle », « Calendrier »). Une entrée du Raccourci est traitée à la prochaine ouverture (ou synchro) du Cockpit : tes données vivent sur le téléphone, la boîte aux lettres ne peut pas agir à sa place.
- **Tous les pouvoirs.** Créer, modifier, supprimer : tâches (avec durée), fils continus, événements, suivis (« crée un suivi Sport, 3 fois par semaine »), notes (« ajoute à la note Voyage … »), projets (« renomme le projet … », « mets le projet … en pause ») ; et relier : « range cette note dans le projet Voyage », « lie la tâche … à la note … ».
- **Il demande quand il hésite.** Une question avec des réponses à toucher apparaît dans la conversation ; ta réponse repart avec la phrase d'origine.
- **On voit quand il travaille.** Une pastille « Jarvis s'en occupe… » en haut de l'écran ; la toucher ouvre la conversation.
- **Autonomie réglable** (Réglages › Jarvis) : *Propose* (tu valides tout ce que fait l'IA), *Équilibré* (défaut : agit quand il est sûr, confirme les suppressions multiples), *Autonome* (agit dès qu'il est assez sûr ; Annuler reste toujours possible).
- **Contrôle quotidien des données.** Une fois par jour (ou « Jarvis, contrôle des données »), 21 contrôles : objets sans projet, tâches sans importance ni urgence choisies, consignes restées dans les titres, titres trop longs, doublons, retards de plus d'une semaine, tâches reportées 3 fois, dates limites dépassées, critiques sans date, projets actifs sans prochaine action, endormis depuis 30 jours, au-delà de leur date cible, terminés avec des tâches ouvertes, fils jamais commencés, notes vides, chevauchements avec tes rendez-vous, journée surchargée, Inbox qui traîne, objectifs en retard. Résultat dans la conversation et dans **Suivi › Santé des données**. Depuis la V0.46, Jarvis corrige seul la forme et te propose le fond (voir plus haut).
- **Suivi** montre aussi la charge des 7 jours (durées prévues face au temps libre) et les 7 derniers jours ; « ＋ Nouveau suivi » crée un suivi avec objectif.
- **Calendrier dans les deux sens.** Seules les tâches calées à une heure vont au Calendrier (plus de blocs à 9 h pour « dans la journée »), avec leur vraie durée. Un créneau déplacé ou étiré dans l'app Calendrier déplace la tâche. Voir docs/CALENDRIER.md.

## 0 bis. V0.20 : le micro marche, et Jarvis dit ce qu'il a compris

- **Micro** : dans l'app installée, iOS laissait la reconnaissance vocale de Safari démarrer sans jamais rien renvoyer. Le micro enregistre maintenant ta voix et la fait transcrire par Whisper (via ta boîte aux lettres), plus juste que la dictée du clavier. Il s'arrête tout seul quand tu te tais (ou touche ■). Le bouton micro flottant écoute dès l'ouverture.
- **Réponse immédiate** : la discussion affiche « Compris, je m'en occupe… » dès l'envoi, puis ce qui a été fait (avec Annuler, Pas ça).
- **Blocs de temps** : « @tâche crée une seule tâche pour tout cet après-midi afin de réserver le bateau et l'hébergement » cale la tâche citée de 14 h à 18 h, avec ce titre. Aussi : « bloque mon après-midi pour… », « fais-en une tâche pour demain matin », « garde-moi le créneau de 14h à 16h pour… », « mets une tâche ce soir pour appeler maman ». Matin 9–12 h, après-midi 14–18 h, soir 19–21 h, journée 9–18 h.
- **Plus jamais la consigne dans le titre** : « peux-tu me créer une tâche pour appeler la banque » donne « Appeler la banque ».
- **Pas de doublon** : « rappelle-moi cet aprem de réserver le bateau » alors que la tâche existe la cale au lieu d'en créer une seconde.

## 0 bis. V0.19 : corriger sans rien perdre

- **Annuler n'écrase plus tes retouches** : depuis l'historique, seuls les champs que Jarvis a changés reviennent en arrière. Si tu as modifié la tâche entre-temps (titre, date…), ta modification reste, et Jarvis te dit ce qu'il a gardé.
- **Deux lectures quand il hésite** : si l'IA n'est pas sûre (« @tâche pas pour l'instant » : reporter ou supprimer ?), le bandeau propose les deux, un toucher choisit. « Ni l'un ni l'autre » ferme sans rien faire.
- **Hors ligne** : une consigne qui a besoin de l'IA attend le réseau au lieu de devenir une tâche. Elle part toute seule au retour du réseau ; la discussion indique combien de demandes attendent.
- **Durée** : « @tâche ça prend 1h30 », « durée 45 min », « prévois une heure ».
- **Chercher dans l'historique** : un champ apparaît en haut de la discussion à partir de 8 échanges.
- **Balayer une ligne** d'« Aujourd'hui » : vers la droite = fait, vers la gauche = reporter.

## 0 ter. V0.18 : Jarvis comprend ce que tu demandes sur une tâche

- **Citer = pastille** : « @ » puis quelques lettres, choisis une tâche, une note ou un projet. Elle devient une pastille colorée et courte (bleu tâche, ambre note, violet projet) à côté de ton texte ; tu peux en citer plusieurs. ✕ ou la touche Effacer retire la dernière.
- **L'intention est lue dans toute la phrase** : « @Réserver la barque On ne sait pas encore ce qu'on fera là-bas, tu peux supprimer » supprime la tâche. Aussi : « pas nécessaire » (supprime), « pas nécessaire pour l'instant » / « pas maintenant » (plus tard, sans culpabilité), « c'est bon j'ai réservé » (fait), « décale à lundi et mets-la en urgent », « priorité absolue », « pas pressé », « renomme en … », « ajoute aux détails : … », « mets-la dans le projet … », « avant vendredi » (deadline), « passe-la en note », « focus 25 min ». Sur plusieurs pastilles, l'action vaut pour chacune.
- **La page ouverte est citée d'office** (bouton Jarvis flottant sur une tâche, une note ou un projet) : « supprime », « reporte à lundi » s'appliquent à elle ; une autre phrase (« appeler le garage demain ») reste une nouvelle tâche.
- **Une consigne ne devient plus jamais une tâche** : si Jarvis ne comprend pas quoi faire, la phrase reste dans la barre et il te le dit. Sans @, « la barque, tu peux la supprimer » retrouve la tâche par ses mots.
- **IA plus fine** : le grand modèle gratuit de Groq (GPT-OSS 120B) reçoit les objets cités, des exemples, et un garde-fou écarte toute tâche qui recopierait ta consigne.
- **Il apprend de toi** : touche Annuler puis redemande autrement, ou corrige (« non, je voulais… ») : la leçon est retenue et envoyée à l'IA les fois suivantes. Réglages › Ce que Jarvis sait de toi › **Ton vocabulaire** (avec Oublier).
- Dans la discussion, la suite parle des mêmes objets : « supprime-la » s'exécute, une question continue la discussion.

## 1. Dans l'app

- **Citer avec @** (V0.17) : tape « @ » puis quelques lettres dans la barre Jarvis, et choisis une tâche, un projet ou une note. La demande porte alors sur cet objet : « @Réserver le bateau trouve-moi le site », « @Roadtrip qu'est-ce qui reste à faire ? », « @Roadtrip acheter un adaptateur » (la tâche va dans le projet).
- **Titres courts** (V0.17) : « fais-moi penser qu'il faut absolument réserver le bateau » devient la tâche « Réserver le bateau ».
- **Bouton Jarvis flottant** (rond bleu en bas à droite, sur toutes les pages, V0.15) : la même barre, d'où que tu sois. Sur une page de tâche, il sait laquelle est ouverte : « trouve-moi le site pour faire ça » (ou le bouton « 🔎 Trouver le site ») cherche sur le web le site pour réserver, acheter ou faire la démarche, et ajoute les adresses aux détails de la tâche, avec Annuler (V0.16). Sans recherche web disponible, l'IA propose les sites qu'elle connaît, marqués « à vérifier ».
- **Barre du Cockpit** (« Tâche ou commande pour Jarvis… ») : tape une phrase, ou touche le **micro**. Le micro utilise la reconnaissance vocale de Safari. Si iOS la refuse dans l'app installée, le champ s'ouvre : touche alors 🎙 sur le clavier pour dicter.
- **Capture (＋)** : une phrase qui commence par « Jarvis » est exécutée tout de suite au lieu d'aller dans l'Inbox.
- Le **?** de la barre montre des exemples ; touche-en un pour l'essayer.

## 1 bis. Rangement automatique des captures

Les captures claires sont rangées toutes seules, avec **Annuler** qui les remet dans l'Inbox. Ça vaut pour celles faites dans l'app (＋) et pour celles venues de Rappels.

- Exemple : « rappelle-moi de mettre mes gants demain matin 8h30 » devient la tâche « Mettre mes gants » pour demain à 08:30.
- Si la synchro ajoute l'échéance du rappel, « (le 07/12 à 08:30) », c'est elle qui compte.
- Les autres captures attendent dans l'**Inbox** : icône en haut du Cockpit, avec le nombre à trier.
- Dans l'Inbox, « Tâche » lit aussi la date dans la phrase.
- Réglage : **Réglages › Jarvis › Ranger seul les captures claires**.

**Relance et sonnerie :**
- « avec relance 5 min après » ajoute une relance.
- « avec alarme » ou « sonnerie » demande une vraie sonnerie de réveil.
- Ces deux options se règlent aussi dans la fiche de la tâche, rubrique Temps.
- Elles passent dans Rappels et Horloge par la synchro : le Cockpit, comme toute app web sur iPhone, ne peut pas sonner lui-même.

## 2. Ce que Jarvis comprend

| Pour… | Exemples |
| --- | --- |
| Ajouter à une liste | « ajoute du lait et des œufs aux courses », « courses : pain, beurre », « mets un livre de cuisine dans cadeaux camille » |
| Cocher un élément | « j'ai acheté le lait », « coche pain complet dans les courses » |
| Créer une tâche | « appeler le plombier demain 18h », « rappelle-moi de payer les impôts avant le 15, c'est important », « réserver l'hôtel pour le projet roadtrip europe #voyage » |
| Cocher une tâche | « plombier c'est fait », « j'ai fini de déclarer les impôts » |
| Reporter | « reporte les impôts à lundi », « repousse le dentiste à plus tard », « décale le plombier d'une heure », « reporte gants à 8h30 » |
| Relance et sonnerie à la création | « mettre mes gants demain 8h30, rappel 5 min après », « … avec une relance de 10 min et une sonnerie », « … rappel 5 min avant » (l'heure est avancée de 5 min) |
| Modifier une tâche | « ajoute une relance de 5 min à gants », « mets une sonnerie sur gants », « enlève la relance des gants », « mets impôts en critique », « plombier c'est urgent », « renomme gants en Mettre les gants » |
| Ranger | « supprime les doublons », « corrige les rappels », « range le Cockpit » : fusionne les tâches en double (la première est gardée et reprend les réglages des autres) et transforme « …, rappel 5 min après » resté dans un titre en vraie relance. Un seul Annuler. |
| Suivis | « +1 sport », « +1 natation en piscine », « +2 lecture », « j'ai fait de la natation », « un point en culture » |
| Fils continus | « nouveau fil : apprendre le finnois », « séance photos : album 2019 », « j'ai avancé sur le tri des photos » |
| Notes | « note : le code du portail est 1234 », « mémo : … », « idée : … », « retiens que la clé est chez la voisine » |
| Mettre en forme des notes | « mets en forme la note Japon », « structure les notes du projet Pérou », « mets à jour mes notes avec des titres et du gras », « rends cette note plus lisible ». Titres, gras, listes, tableaux, blocs repliables, sans rien ajouter ni retirer ; un seul Annuler. En lot : 15 notes à la fois, celles déjà mises en forme sont sautées. Aussi le bouton **✨ Mettre en forme** dans une note. Seule fois où le texte d'une note part à l'IA, parce que tu le demandes ; hors ligne, une mise en forme simple est faite sur place. |
| Courses en vrac | « il manque du café », « on n'a plus de beurre », « acheter des piles » (sans date : liste Courses) |
| Supprimer | « supprime la tâche plombier », « efface le lait et le beurre des courses », « vire la note code du portail » |
| Transformer | « transforme trier les photos en fil tous les 3 jours », « passe appeler la banque en note », « passe trier les photos en tâche » |
| Focus | « focus 30 min sur les impôts », « lance une session de travail d'une heure », « pomodoro », « 3 pomodoros sur le rapport », « +10 min », « arrête le focus », « pendant le focus, autorise WhatsApp et Spotify », « interdis YouTube », « pendant le focus, n'autorise que Messages », « focus lecture », « crée un profil sport de 45 min avec Musique », « autorise Instagram 2 min » (montage : [synchro §3.8](SYNCHRO_BOITE_AUX_LETTRES.md)) |
| Déplacer | « mets réserver l'hôtel dans le projet Pérou », « sors le plombier du projet », « déplace le pain dans cadeaux camille », « range appeler maman dans les courses » |
| Projets | « nouveau projet déménagement » |

Dates comprises : aujourd'hui, demain (avant 4 h du matin, « demain » veut dire le matin qui vient), ce soir, demain (matin, soir), après-demain, lundi… dimanche, ce week-end, la semaine prochaine, dans 3 jours / 2 heures, le 15, le 20 décembre, 12/01, à 18h, 14h30, midi. « Avant le… » ou « d'ici… » posent une **deadline** (l'importance monte à « Importante »). « Important », « critique », « urgent » règlent les niveaux ; `#tag` ajoute un tag ; « pour le projet X » range la tâche dans le projet.

## 2 bis. Corriger Jarvis et lui apprendre ton langage (V0.8)

**Corriger** : juste après une action, commence par « non », « tu t'es trompé », « corrige », « plutôt » ou « je voulais ». La correction s'applique à ce que Jarvis vient de faire (pendant 30 minutes) :

| Tu dis | Effet |
| --- | --- |
| « non, je voulais un fil continu avec rappel tous les 2 jours » | La tâche devient un fil, relancé si 2 jours passent sans séance. Jarvis retient la règle pour le premier mot du titre. |
| « non, plutôt jeudi 18h » | Nouvelle date. |
| « non, mets-le dans les courses » | La tâche devient un élément de la liste Courses. |
| « non, dans le projet Pérou » | Rangée dans le projet. |
| « non, c'est une note » / « non, c'est une tâche pour demain » | Change de nature. |
| « non, je voulais dire Appeler la plombière » | Nouveau titre. |
| « non, chaque semaine » | La tâche se répète. |
| « annule », « non, laisse tomber » | Défait la dernière action. |

**Apprendre** : « retiens que quand je dis bouffe, c'est la liste Courses », « retiens que quand je dis apprendre, c'est un fil tous les 2 jours », « retiens que quand je dis pérou, c'est le projet Roadtrip ». Après une correction en fil continu, la règle est retenue toute seule. Réglages › Ce que Jarvis sait de toi › **Ton vocabulaire** liste les règles, avec **Oublier**.

Ce que les règles locales ne comprennent pas part à l'IA (si elle est activée), qui reçoit aussi la dernière action pour pouvoir la corriger.

## 3. « Dis Siri, Jarvis » (hors de l'app)

Depuis la V0.10, le plus simple est le raccourci direct (sans l'app Rappels), la feuille de partage (photos, e-mails, captures, avec une consigne) : voir [Capturer partout](CAPTURER_PARTOUT.md). La méthode ci-dessous reste valable, et marche hors ligne.

Une PWA ne peut pas être ouverte ni écrite par Siri. Jarvis passe donc par l'app Rappels : Siri dépose ta phrase dans la liste `Inbox`, et le Cockpit l'exécute **à sa prochaine ouverture** (un bandeau « Siri · … » le confirme, avec Annuler).

### Créer le Raccourci « Jarvis » (2 minutes)

1. App **Raccourcis** › **＋**. Nomme-le **Jarvis** (c'est la phrase que Siri reconnaîtra).
2. Action **Dicter le texte** : langue *Français*, *Arrêter l'écoute* : *Après une pause*.
3. Action **Ajouter un nouveau rappel** : titre = `Jarvis ` puis la variable *Texte dicté* (garde l'espace après Jarvis) ; liste = `Inbox` (une ancienne liste `Cockpit · Inbox` est lue aussi, depuis la V0.5.1).
4. Action **Énoncer le texte** (facultatif) : « C'est noté ».
5. Si tu as installé la [synchro automatique](SYNCHRO_BOITE_AUX_LETTRES.md) : ajoute à la fin **Exécuter le raccourci** › « Rappels → Cockpit », pour que la commande parte tout de suite vers la boîte aux lettres.

Utilisation : « Dis Siri, Jarvis », puis ta phrase (« ajoute du pain aux courses »). Ça marche aussi écran verrouillé, avec AirPods ou CarPlay.

Accès rapides sur iPhone 14 : **Réglages › Accessibilité › Toucher › Toucher le dos › Toucher deux fois › Jarvis**, ou un widget Raccourcis sur l'écran d'accueil.

**Notes vocales depuis l'écran verrouillé** : avec ton bouton Jarvis sur l'écran verrouillé, dis « note : … », « mémo : … », « idée : … » ou « retiens que … ». La phrase devient une note à la prochaine ouverture du Cockpit, rangée dans un projet si tu dis « pour le projet X », et reliée aux tâches proches par le réseau. Les corrections marchent aussi par Siri : « non, c'est une tâche pour demain ».

### Sans la synchro automatique

La phrase attend dans Rappels jusqu'au prochain passage du Raccourci « Rappels → Cockpit » (copier-coller, voir [le pont Rappels](IOS_REMINDERS_BRIDGE.md)). Elle est exécutée dès qu'elle arrive dans le Cockpit.

## 4. Limites (local)

- Une commande par phrase. « Pour samedi : pain, appeler maman et la natation » mélange trois actions : c'est Jarvis IA qui s'en charge (section 5).
- Les tâches sont retrouvées par leurs mots (« plombier » trouve « Appeler le plombier »). Si deux tâches se ressemblent, la plus proche gagne : vérifie le bandeau, et Annuler si besoin.
- Pas de suppression par la voix : supprimer reste un geste dans l'app.
- Chaque commande est journalisée localement (comprise ou non) : c'est ce qui servira à mesurer l'usage avant de choisir une IA en V0.4.

## 4 bis. Poser une question (V0.6)

Dans la barre, une question ouvre la discussion avec Jarvis au lieu d'exécuter une commande. Il répond, cite tes tâches, notes, suivis et projets (touche-les pour les ouvrir) et propose des actions : **rien ne s'applique sans « Appliquer »**. Pose une question de suite dans le champ du bas (« et demain ? »).

Sans IA, hors ligne :

| Tu demandes | Jarvis répond |
| --- | --- |
| « j'ai quoi demain ? », « qu'est-ce que j'ai aujourd'hui » | l'agenda du jour (tâches, deadlines, rendez-vous du calendrier) et un plan à appliquer |
| « qu'est-ce que j'ai cette semaine ? » | ce qui est daté d'ici dimanche |
| « qu'est-ce qui est en retard ? » | retards, reports en série, dérive ; « Tout reporter à demain » |
| « par quoi je commence ? » | le focus du jour ; « Caler ça dans ma journée » |
| « organise ma journée », « fais-moi un plan pour demain » | des blocs horaires dans tes trous ; « Appliquer ce plan » donne l'heure à chaque tâche (les rappels suivent) |
| « trouve-moi 1h30 demain pour le dossier admin » | le premier créneau libre ; « Bloquer » crée la tâche à cette heure (ou cale la tâche existante) |
| « où j'en suis au sport ? » | semaine, mois, année, dernière fois, série |
| « où en est le projet roadtrip ? » | tâches faites / total, étape en cours, prochaine étape |
| « qu'est-ce que j'ai sur le Pérou ? » | les objets les plus liés (réseau) |
| « bilan de la semaine » | le résumé de la revue (écran « Ma semaine ») |
| « où on dort jeudi ? », « où on dort ce soir » | la nuit prévue par le carnet de voyage, et la note de l'étape |
| « qu'est-ce qu'on fait demain ? », « on fait quoi aujourd'hui » | le jour du carnet : étape, titre, premières heures du programme, où on dort, ce qu'il reste à faire ce jour-là |
| « qu'est-ce qui reste à réserver ? » | les réservations du voyage encore à faire, la plus pressée d'abord |
| « quand est-ce qu'on est à Vanha Rauma ? » | les jours passés à cet endroit, et dans combien de jours |
| « dans combien de jours on part ? », « … on rentre ? » | le compte à rebours du voyage |
| « combien de focus cette semaine ? » | minutes de focus sur 7 jours, par jour, séances menées au bout, sujet principal, focus en cours |

Avec l'IA : toutes les autres questions (« comment je prépare le Pérou ? », « qu'est-ce que je néglige ? », « regroupe ce qui concerne la maison »). Jarvis reçoit l'agenda, le focus, le radar, la semaine, les jours à venir du voyage en cours et les objets les plus liés à ta question, choisis par le réseau pondéré, avec des extraits de notes si le réglage « l'IA peut lire des extraits de mes notes » est activé (Réglages › Jarvis). « Demander à l'IA plutôt » relance une question courante auprès de l'IA.

Durée d'une tâche dans le plan : ajoute un tag `#30min`, `#2h`… sinon Jarvis estime (15 min pour appeler, payer, réserver ; 45 min pour un fil ; 1 h si importante ; 30 min sinon).

**Par Siri** : « Jarvis, j'ai quoi demain » dicté dans la liste Inbox de Rappels ouvre la discussion avec la réponse à la prochaine ouverture du Cockpit.

**Réseau** (accueil › « Réseau : thèmes et liens », ou « Réseau › » sous « Lié à ») : les thèmes, les objets importants sans lien, une vue en étoile autour de chaque objet, et les rattachements proposés par l'IA (une fois par jour).

## 5. Jarvis IA (avant la V0.23)

> Depuis la V0.23, l'IA est Claude (voir §0) et Groq ne sert plus qu'à la dictée. Cette section décrit la logique, toujours valable ; les étapes Groq ci-dessous ne servent plus que pour la dictée.

Jarvis local comprend vite et sans réseau les phrases « carrées ». Pour le reste, une IA gratuite prend le relais :

- **Phrases floues** : « faudrait que je voie le dentiste un de ces jours » devient « Prendre rendez-vous chez le dentiste ».
- **Plusieurs demandes d'un coup** : « ajoute du pain aux courses et rappelle-moi d'appeler maman demain » donne un élément de liste et une tâche datée, avec un seul Annuler.
- **Mémos vocaux** : ceux de la capture sont transcrits (en français), puis rangés comme une phrase tapée.
- **Captures de Rappels** : celles que Jarvis local ne comprend pas sont rangées par l'IA (type, projet, tags, date).

Comment elle décide :

1. Jarvis local essaie toujours en premier. S'il comprend, rien ne part sur Internet.
2. Sinon, ou si la phrase enchaîne plusieurs demandes, l'IA propose des actions et une note de confiance.
3. **Sûre d'elle** : elle agit, et le bandeau affiche « Jarvis IA · … » avec **Annuler**.
4. **Pas sûre** : rien n'est fait. La phrase reste dans l'Inbox avec un bouton « Jarvis propose : … ». Un appui l'applique.
5. Hors ligne, ou si l'IA est en panne : Jarvis local fait comme avant, rien n'est perdu.

Ce qui est envoyé : la phrase, l'heure, et les **noms** de tes listes, suivis, projets et tâches en cours (pour que l'IA puisse dire « coche Lait » ou « ajoute au projet Déménagement »). **Jamais tes notes.** Le Worker ne garde rien, à part un compteur d'appels par jour.

### Activer l'IA (2 minutes, une fois)

Il faut que la synchro automatique (boîte aux lettres) soit déjà installée : voir [le guide de la synchro](SYNCHRO_BOITE_AUX_LETTRES.md).

1. **Créer une clé Groq gratuite** : dans Safari, ouvre [console.groq.com/keys](https://console.groq.com/keys) et connecte-toi (compte Google ou e-mail, aucune carte bancaire). Touche **Create API Key**, nomme-la `cockpit`, puis **Copier**. Elle commence par `gsk_`.
2. **La donner au Worker** : tableau de bord Cloudflare › Worker `cockpit-mailbox` › **Settings** › **Variables and Secrets** › **+ Add**. **Type** : **Secret**. **Variable name** : `GROQ_KEY`. **Value** : appui long › Coller. Touche **Deploy**.
3. **Tester** : Cockpit › **Réglages** › **État et coûts** › **Tester l'IA**. Le message « IA prête » confirme. « Clé Groq absente » veut dire que l'étape 2 n'est pas enregistrée ; « Worker trop ancien » que le Worker n'a pas encore reçu la mise à jour V0.4 (elle se déploie toute seule depuis GitHub, sinon recolle `worker/mailbox.js`).

La clé Groq reste dans Cloudflare : elle n'est jamais dans l'app ni sur l'iPhone.

### Limites gratuites

Groq offre, par jour, environ **1 000 phrases** et **2 000 mémos vocaux** (30 phrases par minute). Réglages › État et coûts affiche ton usage du jour. Si une limite est atteinte, l'IA se met en pause une heure et Jarvis local continue seul. Ces chiffres serviront à décider, en V0.5, s'il faut une IA payante (par exemple pour lire tes notes).

On peut couper l'IA à tout moment : Réglages › Jarvis › « Utiliser l'IA ».
