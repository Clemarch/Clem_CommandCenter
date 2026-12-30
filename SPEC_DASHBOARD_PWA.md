# Spécification & Carnet de Vibe Coding — Dashboard PWA « Cockpit » + Rappels + Jarvis (v7)

> **Statut :** v23 — V0.17 construite (mentions @ dans Jarvis, titres de tâche à l'essentiel, compteur d'usage Groq ; V0.16.1 : l'onglet Notes ne se fige plus). v22 — V0.16 construite (Jarvis trouve le site pour réaliser une tâche et l'ajoute, page de tâche encore resserrée, titres de groupe plus lisibles, Réglages condensés avec raccourcis repliés). v21 — V0.15 construite (tâches à heure fixe en créneaux d'1 h dans le calendrier École, exceptions de focus immédiates, tâches en haut de l'accueil, Jarvis et Retour flottants, pages de tâche compactes, notes utiles et tri intelligent des notes). v20 — V0.13 construite (focus : pomodoros, +5, notifications à l'heure app fermée, bilan ; Jarvis répond sur le voyage). v19 — V0.12.2 construite (carnets : tâches avec contexte et niveaux, une note par partie, PDF lisible dans le Cockpit). v18 — V0.12 construite (carnets de voyage : un PDF d'itinéraire devient projet, notes par jour, tâches datées, carte « En voyage ») ; V0.11 : focus plus simple (profils, bouton de l'écran verrouillé, exceptions courtes). Les sections [v23], [v22], [v21], [v20], [v19], [v18], [v17], [v16], [v15], [v14], [v13], [v12], [v11], [v10], [v9], [v8.1] et [v8] résument les changements depuis la V0.1. L'ordre des versions suivantes est celui du plan stratégique (V0.4 IA, V0.5 tableau de bord).
> **Historique :** v6 = brouillon initial (voir l'historique git). v7 = analyse des manques, décisions d'architecture, règles métier précisées, plan d'exécution.
> **Cible V0.1 :** iPhone 14 en PWA installée sur l'écran d'accueil, **offline-first**, **0 €**, + pont vers l'app Rappels / Raccourcis iOS.
> **Phase 2 :** desktop, métriques d'objectifs sur les résolutions, calendrier, notifications push, sync, enrichissements IA, Jarvis vocal.
> **Contrainte budget / IA :** aucun budget, aucun LLM imposé. Pas de modèle lourd dans Safari iOS. Règles locales déterministes, architecture prête à brancher une IA plus tard.

Les ajouts de la v7 sont signalés par **[v7]**.

---

## [v23] V0.17 : mentions, titres courts, usage de l'IA

- **V0.16.1** : `parseInline` relisait `lastIndex` après `make()` (qui relance `parseInline` avec les mêmes expressions sticky) : boucle sans fin dès qu'un gras contenait un « h ». L'onglet Notes se figeait. Fin du motif lue avant `make()`.
- **Mentions @** (`jarvis/mentions.ts`) : « @ » + lettres dans la barre Jarvis propose tâches actives, projets et notes. Une tâche mentionnée est la cible de « trouve-moi le site » ; une question passe l'objet en tête du contexte de l'IA (`buildAnswerContext(…, focus)`, avec ses voisins) ; une tâche créée avec un projet mentionné y est rangée.
- **Titres à l'essentiel** (`rules/title.ts`, `essentialTitle`) : formules d'amorce retirées (« fais-moi penser », « rappelle-moi de », « il faut » devant un infinitif, « n'oublie pas », « penser à », « je dois »), insistances et ponctuation finale ; le contexte « — lieu, date » est gardé. Appliqué à chaque création (`createTask`), dans « Ranger » (`tidyTasks`), et une fois au démarrage sur les tâches existantes (`shortenTitles`, annoncé avec Annuler). Consigne de l'IA mise à jour.
- **Compteur d'usage Groq** : `/ai/status` renvoie aussi les 30 derniers jours ; Réglages › Jarvis montre l'usage du jour par type (phrases, recherches web, mémos, images) et 14 jours en barres.

## [v22] V0.16 : Jarvis sur la tâche ouverte, pages resserrées

- **« Trouve-moi le site pour faire ça »** (`jarvis/site.ts`) : depuis le bouton Jarvis flottant sur une page de tâche (la phrase, ou le bouton « 🔎 Trouver le site pour faire cette tâche »), ou depuis le lien sous les détails. Recherche web Groq (`browser_search`, modèles GPT-OSS, relayée par `/ai/chat` avec `search: true`), repli sur les sites connus de l'IA marqués « à vérifier ». Seules les adresses http(s) de la réponse sont gardées (une par domaine, sans moteurs de recherche) et ajoutées aux détails sous « Pour le faire : », avec Annuler.
- **Page de tâche** : groupes Priorité, Quand, Rangement (le type Tâche / Fil continu y passe) ; dates sur une ligne avec ✕ ; détails sur 2 lignes qui s'allongent ; « Lié à » en petit titre.
- **Titres de groupe** (`.kicker`) plus contrastés partout (ink-2, gras).
- **Réglages** : apparence et version en une carte ; Jarvis, Calendrier, Tâches, Données ; tous les raccourcis, scripts, guides, badge et l'ancien pont Rappels à la main dans une section repliée (`Fold`). Textes obsolètes retirés.

## [v21] V0.15 : retours du 7 décembre

- **Focus** : bloc « Permises pendant ce focus » dans la feuille (2 min, 10 min, jusqu'à la fin, pastilles pour rebloquer) ; `allowInSession` / `revokeInSession` ne touchent que la session. Script Cockpit Focus V0.14 : relit la boîte avant de bloquer (plus d'attente du cache de 60 s), et la notification de blocage rappelle la commande d'exception.
- **Accueil** : les tâches (Maintenant, Focus du jour) passent avant le voyage, l'agenda et les événements ; puces d'actions plus petites.
- **Partout** : bouton Jarvis flottant au-dessus de la barre d'onglets (feuille avec la barre Jarvis, micro, retour à la page après la commande) et pastille **Retour** dès qu'on a défilé dans une page empilée. Rangés pendant la saisie.
- **Page de tâche** : actions (Fait, Reporter, Focus) sous le titre, notes utiles, réglages resserrés ; fenêtre et récurrence repliées ; relance et sonnerie sur une ligne.
- **Notes et réseau pondéré** : `notesFor` (liens directs et à deux pas, « même projet » seul ne suffit pas, seuil 0,35, raison affichée) alimente « Notes utiles » ; `rankNotes` (diffusion depuis les tâches vivantes pondérées par leur pression, mêlée au poids propre) trie la liste des notes « Utiles maintenant » avec « Pour : <tâche> ». Tris Récentes et A–Z.
- **Calendrier** : `syncTaskEvents` crée un brouillon `cctask:<id>` par tâche active à heure fixe (« me la remontrer », sinon deadline en journée ; ni minuit ni 23 h), de la veille à 30 jours, 60 au plus, dans le calendrier choisi en réglage, 1 h par défaut (30 min, 1 h 30). Il suit la tâche ; il part si elle est supprimée, perd son heure ou est faite avant le créneau. Ces créneaux ne s'affichent ni dans la carte des événements ni deux fois dans l'agenda (filtrés à l'arrivée du Calendrier).

## [v20] V0.13 : Focus impeccable, Jarvis répond sur le voyage

- **Pomodoros** (`focus.ts`) : `cycle { rounds, rest }` sur la session et les profils (profil **Pomodoro** 4 × 25 / 5, ajouté aussi aux profils déjà enregistrés tant qu'il n'est pas supprimé : `focusPomodoroRemoved`). `focusPhase` déduit séance ou pause de l'heure (rien à tenir à jour, app fermée comprise), `isAllowed` laisse tout passer en pause, `workedMinutes` ne compte que le travail.
- **Réglage** : sans durée, la dernière (`focusLastMinutes`) ; `extendFocus` (+5 du bandeau, « +10 min », « encore 5 minutes ») ; feuille : en cours (+5, Arrêter), bilan 7 jours (`focusWeek` : minutes par jour, séances, jours d'affilée, sujet principal), profils modifiables (reprendre, ✕), « Enchaîner » 1 à 4 × avec pause 5/10/15, apps choisies pour cette session.
- **Script Cockpit Focus V0.13** : même calcul de phase (pause = « ok »), notifications programmées (`setTriggerDate`) pour chaque fin de séance, de pause et du focus, une fois par session (Keychain `cockpit.focus.scheduled`), retirées si la session s'arrête, change ou se prolonge ; `focus:pomodoro` renvoie la durée totale pour le mode iOS.
- **Jarvis répond sur le voyage et le focus** (`jarvis/tripAnswer.ts`, sans réseau) : où on dort, programme d'un jour, reste à réserver, quand on est à un endroit, compte à rebours, combien de focus. Reconnu même sans « ? ». L'IA reçoit les 14 prochains jours du voyage (`tripContext`).

## [v19] V0.12.2 : Carnets de voyage, retours

- **Tâches** (`trip.ts`) : chaque tâche a une importance (Maintenant / au plus tard → 3, réserver → 2, acheter, demander → 1) et une date qui fait monter l'urgence (`deadline` pour réserver, `windowEnd` sinon). Titre avec contexte : renvois « (voir …) » et suite « , et … » retirés, « demain » et « de dimanche » remplacés par la date, puis « — <étape>, <jour> » (étape = `placeOf` de « On dort », sinon celle de la veille). Clés inchangées (pas de doublon). « Décider : Ils… » garde la phrase qui dit qui.
- **Règle générale** (`matrix.ts`) : une tâche avec échéance n'est jamais « Pas pressé » (urgence au moins 1).
- **Notes** (`tripNotes`) : « L'essentiel » (avec le coup d'œil) et une note par partie, avec ses jours (« ▸ jeu. 3 déc. · … »). Plus de note par jour, plus de note « Sources ». Les notes d'un rangement plus ancien qui n'existent plus vont à la corbeille. Programme de chaque jour gardé dans meta `trips` (`days[].body`, `place`, `noteKey`) pour la carte d'accueil.
- **Mise à jour des tâches** : une tâche encore à faire et pas renommée (meta `taskTitles`) suit le carnet (titre, dates, niveaux).
- **PDF dans le Cockpit** (`pdfjs-dist` legacy, chargé à la demande, en cache hors ligne) : Capture → PDF (`tripPdf.ts`) lit le texte sur l'iPhone (`lib/pdfText.ts` : lignes, paragraphes, pages), range le carnet et garde le PDF (pièce jointe, `trips[].pdfId`, protégée du ménage). Lecteur plein écran `ui/PdfViewer.tsx` (pages dessinées, ouverture à la page d'un jour). Projet : « Lire le carnet ». Accueil : Aujourd'hui (feuille du programme), L'essentiel, PDF.

## [v18] V0.12 : Carnets de voyage

- **Lecture locale** (`src/domain/trip.ts`, sans IA ni limite de taille) : `looksLikeTrip` (période « du … au … » + jours « LUNDI 7 DÉCEMBRE — … » ou « Version N du … » + parties numérotées), `parseTrip` → titre, sous-titre, période, version et changements, « L'essentiel » (une ligne par rubrique), parties (titres du sommaire), jours (date déduite de la période, férié, « On dort », texte recollé par `reflow`), tâches (`Maintenant`, `<Jour> N au plus tard` → échéance, `à décider`, `Aujourd'hui, à faire : …` découpé par verbe, `réserver le/la…` à l'impératif avec l'heure de la puce). Pieds de page retirés. `unflatten` remet les lignes d'un texte mis à plat (ancien Cockpit Sync).
- **Rangement** (`src/domain/tripImport.ts`, meta `trips`) : projet lié (ou du même nom, ou créé avec ✈️), notes `essentiel` / `section:*` / `day:AAAA-MM-JJ` réécrites à chaque version (tag `voyage`), tâches par clé stable (jamais recréées, même faites), jours passés ignorés, version plus ancienne refusée, Annuler global (UndoLog). Résumé des jours gardé pour l'accueil.
- **Entrée** : `runPendingOnce` reconnaît un carnet avant tout le reste (feuille de partage, Rappels, texte collé), y compris un carnet arrivé avant la V0.12 et resté dans l'Inbox.
- **Chemin Rappels** : Cockpit Sync V0.12 garde les lignes d'un long rappel de l'Inbox (U+2029 dans le paquet, notes ajoutées au-delà de 400 caractères) ; le Cockpit les décode. Casier `to-cockpit` et `/capture` : 1 Mo au lieu de 64 Ko.
- **Accueil** : carte « En voyage » (matin, journée, soir) : titre du jour, férié, où on dort, demain, boutons « Programme du jour » et « L'essentiel · J-n ».
- **V0.12.1 (correctif)** : un carnet déjà rangé comme tâche géante par l'ancien Cockpit Sync (titre > 400 caractères) est repris à la synchro : la tâche devient le carnet puis disparaît (Annuler la rend et ne la reprend plus, meta `tripRescueSkip`). Titres envoyés aux Rappels coupés à 300 caractères ; casier `to-reminders` à 1 Mo (fin de l'erreur 413).

## [v17] V0.11 : Focus plus simple

- **Profils** (meta `focusProfiles`, par défaut Travail profond 50 min, Admin 25 min, Lecture 30 min) : boutons « En un geste » dans la feuille Focus, « Garder » enregistre la durée et les apps comme profil. Jarvis : `focusStart.profile` (« focus lecture », « mode admin 40 min »), `focusProfile` (créer, modifier, « enregistre ce focus comme profil X », supprimer, avec Annuler). L'IA connaît les noms des profils.
- **Exceptions courtes** : `focusAllow.forMin` (« autorise Instagram 2 min ») → `passes` [{ app, until }] dans la session, respectées par `isAllowed` et par le script.
- **Bouton de l'écran verrouillé** : le script Cockpit Focus accepte `focus:bascule`, `focus:<profil>`, `focus:<minutes>`, `focus:stop`. Il écrit l'état dans le casier `focus` (`origin: 'iphone'`) et renvoie les minutes (0 = coupé) au raccourci « Focus Cockpit ». Le casier porte aussi les profils, la liste par défaut et la dernière durée (`focusState`). À chaque synchro, `pullFocus` → `adoptFocus` adopte un lancement ou un arrêt venu de l'iPhone (une seule fois, meta `focusSeenAt`) : la session est comptée comme les autres, sans relancer le raccourci iOS.

## [v16] V0.10 : Capturer partout

- **Feuille de partage « Vers Cockpit »** (guide `docs/CAPTURER_PARTOUT.md`) : formulaire posté sur `POST /capture` du Worker, avec `consigne` (tapée ou dictée), `texte` (e-mail, PDF, page, lien lus sur l'iPhone) et fichiers. Images (9 au plus, JPEG/PNG, 3 par appel) lues par Groq vision (`qwen/qwen3.8-27b`, variable `VISION_MODEL` pour changer), tableaux gardés en Markdown, une ligne « # Titre » en tête ; vocaux transcrits (Whisper). Déposé dans `to-cockpit` : `Jarvis <consigne>\n---\n<contenu>`.
- **Côté Cockpit** (`src/domain/jarvis/capture.ts`) : « note ça pour X », « garde … pour le projet X » ou le seul nom du projet → note dans le projet, contenu complet, sans IA. Consigne-tâche (« rappelle-moi de payer ça vendredi ») → tâche avec le contenu en détails (`details`, nouveau champ des commandes `task`). « Crée les tâches » ou pas de consigne → l'IA reçoit le contenu (7 000 caractères) et répond avec des actions ; `"body":"@contenu"` recopie le contenu complet côté app. Peu sûre : proposition dans l'Inbox. Sans IA ou en échec : note de secours (rien n'est perdu). Hors ligne : réessai au passage suivant.
- **Raccourcis dérivés** : « Écran → Cockpit » (toucher le dos, capture de l'écran), « Photo → Cockpit » (appareil photo), « Jarvis » dicté direct vers `to-cockpit`.
- **Réglages › Synchro** : « Partager vers le Cockpit » copie l'adresse `/capture` et l'en-tête d'autorisation.
- Le bot Telegram du premier jet a été retiré (pas utilisé).

## [v15] V0.9 : Mode focus

- **Sessions** (`src/domain/focus.ts`) : meta `focus` { tâche, titre, début, fin prévue, apps autorisées }. À l'arrêt (bouton, Jarvis ou fin du minuteur, même après fermeture), un événement `focus.session` garde minutes prévues et réelles ; 5 min ou plus sur un fil = une séance. `focusMinutes()` prépare les durées réelles (V0.11).
- **Liste blanche** : meta `focusAllow` (par défaut Messages, Plans, Musique), réglable dans la feuille Focus ou par Jarvis (`focusAllow` : autorise, interdis, n'autorise que). L'état part dans le casier `focus` de la boîte aux lettres.
- **Blocage** : script Scriptable `Cockpit Focus` appelé par une automatisation Raccourcis « app ouverte » (avec « Obtenir l'app actuelle ») ; il répond `bloquer` hors liste pendant la session, et le Raccourci renvoie à l'écran d'accueil. Réglages, Raccourcis, Scriptable, Téléphone et Horloge passent toujours. Plan B `*` : bloque toutes les apps cochées. Le mode de concentration iOS « Cockpit » est lancé par le raccourci `Focus Cockpit` (option).
- **Interface** : bandeau minuteur en haut (Arrêter), bouton Focus sur l'accueil et dans chaque tâche, feuille de lancement (15 à 90 min, apps autorisées).

## [v14] V0.8 : Jarvis comprend tout

- **Corrections** (`stripCorrection`, `parseCorrection` dans `src/domain/jarvis/parse.ts`) : une phrase qui commence par « non », « tu t'es trompé », « corrige », « plutôt », « je voulais »… s'applique à la **dernière action** de Jarvis (meta `jarvisLast`, valable 30 min) : fil continu ou tâche, relance du fil tous les N jours, répétition, date, projet, liste, note, titre, niveaux, ou « annule ». « Je voulais » seul est faible : si la suite est une commande complète, c'est une nouvelle demande.
- **Réorganisation en langage libre** (`parseReorganize`) : supprimer (plusieurs à la fois), transformer en fil, tâche ou note, déplacer dans un projet ou une liste, sortir d'un projet, relancer un fil tous les N jours. Nouvelles commandes `delete`, `toNote`, `toList`, `moveItem`, `moveNote`, `cancelLast`, `learn`, `batch`, et `edit` étendu (thread, nudgeEveryDays, dueAt, projectId, recurrence). Toutes annulables.
- **Règles apprises** (meta `jarvisRules`) : dictées (« retiens que quand je dis bouffe, c'est la liste Courses ») ou retenues après une correction en fil continu (« apprendre… » = un fil tous les 2 jours). Appliquées à la création de tâches et à la recherche de listes, projets et suivis. Visibles et effaçables dans Réglages › Jarvis.
- **Synonymes** : mémo, idée, retiens que (notes) ; il manque, on n'a plus, acheter (liste Courses) ; bouclé, rendu, posté (cocher) ; recule, glisse (reporter) ; nouveau sujet, chantier (fils) ; il faudrait que je, je vais devoir (tâches).
- **IA** : le contexte envoyé mentionne la dernière action, et le modèle connaît les nouvelles actions (delete, toNote, toList, moveItem, cancel, edit étendu).

## [v13] Suivis : objectifs et heatmap (avance sur la V1.0)

- **Objectif chiffré** par suivi (`goal: { n, per: week | month | year }`, `src/domain/rules/goals.ts`) : fait, attendu à ce jour, statut (atteint, en avance, dans les temps, en retard), barre avec repère « attendu ». Visible sur la ligne du suivi, dans sa fiche, dans « où j'en suis au sport ? », et au radar quand il est en retard à 2 jours ou moins de la fin de la période.
- **Heatmap** des 26 dernières semaines (une case par jour, lundi en haut) et **jours forts** (« Tu avances surtout le samedi et le dimanche », sur 90 jours).

## [v12] V0.6 : Planifier et relier

- **Réseau pondéré** (`src/domain/rules/graph.ts`, pur et testé ; `src/domain/network.ts` pour la base, avec cache) : tâches, notes, suivis, projets et listes sont des nœuds avec un poids propre (pression, fraîcheur, activité). Les liens combinent plusieurs raisons, w = 1 − Π(1 − wᵢ) : structure (même projet 0,85, tâche née d'une note 0,95, tâche qui compte pour un suivi 0,85), liens des notes, tags communs (plus forts s'ils sont rares), texte proche (TF-IDF cosinus, 6 voisins au plus), mention d'un nom, activité le même jour, et liens de sens trouvés par l'IA. Les listes ne se relient pas par le texte (« Courses » ≠ course à pied).
- **Diffusion** (PageRank personnalisé en 2 ou 3 pas) : « Lié à » sur chaque tâche, note, projet, liste et suivi (remplace « Notes liées »), et choix du contexte envoyé à l'IA pour une question. **Thèmes** (propagation d'étiquettes, nommés par le projet, le suivi ou le tag partagé) et objets isolés dans l'écran **Réseau** (vue en étoile navigable).
- **Liens de sens par l'IA** : une fois par jour au plus (ou à la demande), Jarvis lit les titres (et les débuts de notes si permis) et renvoie des liens pondérés et des rattachements tâche/note → projet, proposés avec Rattacher / Non.
- **Jarvis répond** (`src/domain/jarvis/answer.ts`) : la barre distingue commande et question. Hors ligne : agenda d'un jour, semaine, retards (avec « Tout reporter à demain »), par quoi commencer, plan du jour, « trouve-moi 1 h (demain) pour X », où j'en suis d'un suivi, où en est un projet, ce que j'ai sur un sujet, bilan de la semaine. Le reste part à l'IA avec le contexte choisi par le réseau (agenda, focus, radar, semaine, objets liés avec leurs voisins, extraits de notes si le réglage le permet). L'IA répond en JSON : texte, objets cités (cliquables), actions proposées qui ne s'appliquent qu'avec « Appliquer ». Discussion avec questions de suite (3 derniers échanges). Une question dictée à Siri ouvre la discussion à l'ouverture de l'app.
- **Plan du jour** (`src/domain/rules/plan.ts`) : blocs horaires dans les trous de l'agenda (focus d'abord, puis deadlines proches, fils, et deux tâches sans date « si tu as le temps »), durée estimée (tag #30min / #2h, 15 min pour appeler/payer…, 45 min un fil, 60 min si importante), 15 min d'air entre deux blocs. « Appliquer » donne l'heure à chaque tâche (un seul Annuler) : les rappels suivent.
- **Agenda de l'iPhone** : le script Cockpit Sync envoie les événements des 14 prochains jours (dépôt `COCKPIT-CAL/1`, seulement s'ils ont changé, anniversaires et fériés ignorés). Ils s'affichent dans l'agenda (vert, 📅) et le plan et les créneaux les évitent.
- **Revue de la semaine** : faites, créées, séances, notes, suivis, par projet, ce qui glisse, à venir, et analyse IA à la demande.
- **Widget d'écran d'accueil** (`scriptable/Cockpit Widget.js`) : le Cockpit dépose un résumé (focus, prochains rendez-vous, retards, Inbox, séries) dans le casier `widget` du Worker, au plus une fois par heure s'il change.
- **⌘K** (Mac, iPad avec clavier) : recherche dans le réseau, ou commande / question. Colonne centrée sur grand écran.
- **Réglage** « Pour répondre, l'IA peut lire des extraits de mes notes » (activé ; décision 3 du plan revue).

## [v11] V0.5 : Voir (accueil tableau de bord)

- **L'onglet Cockpit devient un tableau de bord** (`src/features/dashboard/DashboardView.tsx`), règles pures et testées dans `src/domain/rules/dashboard.ts`. L'ancienne liste par sections reste à un tap : « Toutes les tâches ».
- **Introduction** en lignes courtes (V0.61) : quand à gauche, quoi à droite : le moment en cours, le suivant, les deux tâches qui comptent ; le soir, ce qui est fait et ce qui reste. Écrite sur l'iPhone, sans appel à l'IA ; toucher une tâche l'ouvre.
- **Agenda du jour** : frise 8 h–20 h, tâches à heure précise (30 min par défaut), deadlines du jour, créneaux libres d'au moins 1 h, trait rouge « maintenant ». Les événements iOS arrivent en V0.6.
- **Focus du jour** : 3 tâches au plus (dont un seul fil continu), choisies par la pression de la matrice, l'échéance et le retard.
- **Radar** : deadlines à moins de 72 h, retards importants, reports en série, fils oubliés, projets figés depuis 14 jours ou proches de leur fin, séries en danger, Inbox qui traîne, tâches à la dérive.
- **Projets actifs** (couverture, étape en cours, progression, prochaine action) et **suivis** (série 🔥, +1 en un tap).
- **Humeur selon l'heure** : matin (agenda, focus), journée (carte « Maintenant » avec Fait/Reporter et prochain créneau), soir (bilan du jour et « Tout reporter à demain » en un geste, avec un seul Annuler).

## [v10] V0.4 : Jarvis IA (0 €)

- **Relais IA dans la boîte aux lettres** (`worker/mailbox.js`) : `/ai/status`, `/ai/chat` (JSON), `/ai/transcribe` (Whisper, fr). Fournisseur : Groq, offre gratuite (≈ 1 000 phrases et 2 000 mémos par jour). La clé `GROQ_KEY` est un secret du Worker, jamais dans l'app. Le Worker ne garde qu'un compteur par jour (`ai_usage`).
- **Jarvis IA dans l'app** (`src/domain/jarvis/ai.ts`) : local d'abord ; l'IA seulement si la phrase n'est pas comprise ou enchaîne plusieurs demandes. Contexte envoyé : noms des listes, éléments non cochés, suivis, projets, tâches en cours, avec des identifiants courts (L1, T3…) vérifiés au retour. Jamais les notes.
- **Décision 2 appliquée** : confiance ≥ 0,75 → exécution avec un seul Annuler ; sinon proposition gardée sur la capture (« Jarvis propose : … » dans l'Inbox, bouton Appliquer).
- **Mémos vocaux** : transcrits puis rangés comme du texte.
- **Pannes** : hors ligne, la capture est réessayée plus tard ; clé absente ou quota atteint, l'IA se met en pause (6 h / 1 h) et Jarvis local continue.
- **Mesure** (décision 4) : compteur du jour dans Réglages › Jarvis IA, événements `jarvis.*` marqués `ai`.
- Guide d'activation : `docs/JARVIS.md` section 5.

## [v9] V0.3 : Jarvis local (0 €, hors ligne)

- **Analyseur** `src/domain/jarvis/parse.ts` : une phrase → une `Command` (listAdd, listCheck, task, complete, snooze, increment, session, note, project), ou `null`. Règles à la main, testées. Dates françaises dans `dates.ts` (« demain 18h », « avant le 15 » = deadline, « dans 3 jours », jours, mois, heures). Tâches et éléments retrouvés par mots racinisés ; suivis par nom, description et synonymes (« natation » → Sport).
- **Exécution** `run.ts` : uniquement via la couche d'actions, toujours un Annuler. Barre du Cockpit : non compris → tâche simple. Capture commençant par « Jarvis » → exécutée. Siri : « Jarvis … » arrivé dans l'Inbox par Rappels → exécuté à l'ouverture (`runPendingJarvisInbox`), non compris → reste dans l'Inbox. Chaque phrase est journalisée (`jarvis.done` / `jarvis.missed`) pour mesurer l'usage avant la V0.4.
- **Voix** : Web Speech API `fr-FR` si iOS l'autorise, sinon dictée du clavier. Guide du Raccourci Siri : `docs/JARVIS.md`.
- **Notes, palier 1** : poids d'une note (récence, ouvertures, liens, tâches importantes liées, date à venir) ; « À relire » en tête des Notes ; liens dans les deux sens (une tâche calcule ses notes proches à l'affichage, tags et projet communs rapprochent) ; actions repérées dans une note (« il faut », « penser à », `- [ ]`, verbes d'action, dates) → « Créer la tâche » ou « Ignorer », la tâche garde `sourceNoteId`.
- **Étapes de projet** : `Project.stages` (nom, début, fin), frise avec repère « aujourd'hui », étape en cours, filtre des tâches par étape, `Task.stageId`.
- Pas de migration de schéma (champs non indexés).

## [v8.1] V0.2.1 : retours sur la V0.2

- **Fils continus :** section « Fils continus » toujours ouverte dans le Cockpit. Le rôle d'une séance est expliqué dans l'éditeur : une séance = « j'ai avancé dessus », elle remet le compteur de relance à zéro et ajoute +1 au suivi lié. Chaque séance peut être retirée (avec Annuler) : son +1 de suivi part avec et la « dernière séance » est recalculée (`deleteThreadSession`, la séance garde `resolutionEntryId`).
- **Séries 🔥 :** `Resolution.streak = { every, unit: 'day' | 'week' }`, réglable dans la fiche d'un suivi (aucune, chaque jour, tous les 2 ou 3 jours, chaque semaine, toutes les 2 semaines). Règle pure `computeStreak` : une période compte si son total est positif ; la série tient tant que l'écart entre deux périodes comptées ne dépasse pas N ; record conservé ; indication « avant ce soir / avant mercredi soir ». « Le Fil du Cockpit » démarre en quotidien.
- **Projets :** date de début (`startDate`) et de fin (`targetDate`), avec « Commence dans… / Jour X sur Y ». Rattacher une tâche, une note ou une liste existante depuis le projet (feuille de choix filtrable) ; une liste se range aussi dans un projet depuis son écran. Couverture : recherche Wikimedia Commons (API publique, sans clé, `origin=*`) lancée seulement à la demande, image compressée et gardée en local, crédit auteur/licence affiché ; ou photo de la galerie.
- **Tags :** forme canonique unique. Accents et casse ignorés (#Sante → #santé, la première orthographe gagne) ; synonymes en `meta.tagAliases` (#health → #santé) ; fusion et renommage dans Réglages › Tags, avec détection des doublons hérités ; suggestions des tags existants pendant la saisie ; la recherche `#tag` suit les alias. Règles déterministes ; l'IA (V0.4+) pourra proposer des fusions, mais via les mêmes actions.

## [v8] V0.2 : ce qui change (retours après les premiers tests)

Cette section prime sur le reste du document quand ils divergent.

1. **Importance et urgence sur 4 niveaux (0 à 3)** au lieu de deux interrupteurs.
   - Importance : Mineure, Utile, Importante, Critique. Toujours ton choix ; une deadline obligatoire la monte à « Importante » ; **aucune règle ne la baisse jamais**.
   - Urgence : Pas pressé, Bientôt, Urgent, Immédiat. **Calculée depuis l'échéance** (passée ou < 24 h → 3 ; < 72 h → 2 ; < 7 j → 1 ; fenêtre ouverte → au moins 2), forçable à la main, avec « Revenir au calcul auto ».
   - Sur la carte : deux pastilles à 3 points ; un tap fait monter d'un cran (3 → 0). Dans la fiche : contrôle segmenté.
   - Relance selon le croisement (16 cases) : seuil « fort » = niveau 2 pour les 4 grands quadrants (Maintenant, Aujourd'hui, export Rappels), et une « pression » 0–15 (importance × 3 + urgence × 2) pour trier finement.
2. **Fil continu** (type de tâche) pour les activités sans fin : trier les photos, avancer un sujet. Ni date ni fin ; une séance se note en 1 tap (avec note facultative et historique) ; le fil remonte dans « Fils à relancer » après N jours sans séance (réglable, 7 par défaut) ; il peut compter pour un suivi (+1 par séance).
3. **Projets** (objet à part entière) : nom, emoji, statut (Idée, En cours, En pause, Terminé), date cible, description, progression. La page d'un projet regroupe ses tâches et fils, ses notes, ses listes, et les notes liées automatiquement. Supprimer un projet garde tout son contenu.
   **Tags** en complément, pour les thèmes transversaux (#santé, #admin) : sur les tâches et les notes, saisis à la main ou détectés dans le texte d'une note ; recherche « #tag ».
4. **Design « Verre clair »** façon iOS : fond lumineux avec halos doux, cartes en verre dépoli, coins arrondis (20 px), ombres légères, barre d'onglets flottante, accent bleu système, nouveau logo (anneau + coche sur dégradé bleu). Mode sombre en option : Clair (défaut), Auto, Sombre.
5. **Réglages expliqués** : chaque section commence par une phrase qui dit à quoi elle sert. Nouveau réglage : nombre de reports avant « À la dérive ».
6. **Migration** v1 → v2 automatique (et pour les sauvegardes importées) : Important → importance 2, Urgent → urgence 2, la source (ton choix / règle) est conservée.

Hors de ce fil (traités à part) : assistant vocal, synchronisation Rappels plus poussée, analyse et pondération des notes.

---

## 0. [v7] Ce que l'iPhone permet vraiment (contraintes qui structurent tout)

Ces limites de Safari iOS en PWA changent la conception. Elles sont listées d'abord parce que plusieurs promesses du brouillon en dépendent.

| Sujet | Réalité iOS (PWA installée) | Conséquence pour le Cockpit |
|---|---|---|
| **Notifications locales programmées** | Une PWA ne peut pas se réveiller seule pour envoyer une notification à une heure donnée. Les notifications web passent uniquement par Web Push, qui exige un serveur d'envoi. | En V0.1, **les relances sonnantes sont déléguées à l'app Rappels** (alarmes natives fiables, Lock Screen, Apple Watch) via le pont. Dans l'app, la « relance » = ordre d'affichage, mise en avant et badge. Web Push = Phase 2 (serveur gratuit type Cloudflare Worker à évaluer). |
| **Ouvrir la PWA depuis un Raccourci** | Un Raccourci qui « ouvre une URL » ouvre **Safari**, pas la PWA installée. Or Safari et la PWA installée ont **des stockages séparés**. | On ne fait **jamais** transiter de données par une URL vers Safari. Le pont passe par le **presse-papier** + l'app Rappels (voir §5). |
| **Partager vers l'app (Share Target)** | Non supporté sur iOS. La PWA n'apparaît pas dans la feuille de partage. | Capture depuis la feuille de partage = Raccourci « Vers Cockpit » qui dépose dans une liste Rappels `Cockpit · Inbox`, importée ensuite dans l'app en 1 tap. |
| **Persistance IndexedDB** | Les apps installées sur l'écran d'accueil ne subissent pas l'effacement « 7 jours sans visite » de Safari, mais supprimer l'icône supprime **toutes les données**. Aucune sauvegarde iCloud automatique. | `navigator.storage.persist()` demandé au premier lancement + **export/import de sauvegarde JSON** dès la V0.1 + rappel doux de sauvegarde (toutes les 2 semaines). |
| **Données Safari ≠ données PWA** | Tester dans Safari puis installer = deux bases différentes. | Écran d'accueil de l'app : si l'app tourne dans Safari (non installée), bandeau « Installe-moi » avec les étapes. |
| **Mise à jour du service worker** | iOS garde parfois l'ancienne version en cache. | Version de build affichée + bouton « Mettre à jour » + bouton de secours « Forcer le rechargement » (désinscrit le SW et vide les caches, **sans toucher aux données**). |
| **Audio** | `MediaRecorder` fonctionne (format `audio/mp4`/AAC). La reconnaissance vocale web est peu fiable en PWA et nécessite le réseau. | V0.1 : audio brut stocké localement, sans transcription. Pour dicter du texte : la **dictée du clavier iOS** (gratuite, sur l'appareil). Transcription = Phase 2. |
| **Photos / screenshots** | Les photos HEIC sont décodées par Safari. | Compression locale via canvas → JPEG ~1600 px max, qualité 0,8 (~200–400 Ko). Original non conservé. |
| **Badge d'icône** | Badging API supportée pour les PWA installées, après autorisation des notifications. | Optionnel V0.1 : badge = nombre de tâches « Important + Urgent » en retard. |

---

## 1. Vision, UX/UI & Direction Artistique

### Principes clés
- **iPhone & Offline-First d'abord :** toute capture (texte, lien, photo/screenshot, audio) s'enregistre immédiatement en local (IndexedDB via Dexie), sans réseau, dans l'**Inbox**.
- **0 € / pas de LLM lourd :** tri, récurrences, compteurs, relances et liaisons de notes tournent en règles locales.
- **Reports fréquents assumés :** reporter souvent est normal. Trace discrète (`snoozeCount`), jamais de rouge punitif. La matrice `Important × Urgent` pilote l'intensité des relances.
- **Zéro liaison manuelle des notes :** liens calculés automatiquement.
- **[v7] Capture < 3 secondes :** depuis l'ouverture de l'app, un tap sur le bouton central, on tape, on valide. Le tri vient après.
- **[v7] Tout est réversible :** chaque action destructrice ou de tri affiche un toast `Annuler` (5 s). Suppression = corbeille (soft delete), purge après 30 jours.
- **[v7] Une seule porte d'écriture :** toutes les modifications passent par une couche d'« actions » typées (`captureInbox`, `completeTask`, `snoozeTask`, `incrementResolution`…). C'est elle que Jarvis appellera plus tard, sans réécrire l'app.

### Direction artistique : *Cockpit Éditorial Sombre / Tactile*
- **[v7] Palette (design tokens) :**
  - Fonds gradués : `--bg-0 #111417` (fond), `--bg-1 #171B20` (carte), `--bg-2 #1E242B` (carte active / feuille), `--line #2A323B` (séparateurs).
  - Texte : `--ink-1 #E8ECEF` (principal), `--ink-2 #A3ADB8` (secondaire), `--ink-3 #6B7682` (méta).
  - Accent unique : ambre cockpit `--accent #E0A458` (actions, focus).
  - Signaux non punitifs : `--imp #D98E6B` (cuivre, Important), `--urg #6FA8DC` (bleu acier, Urgent), `--ok #7FB58A` (sauge, fait). **Pas de rouge vif.**
- **Typographie :** pile système (`-apple-system`, SF Pro), donc 0 Ko de police et rendu natif. Titres éditoriaux en graisse 600 avec interlettrage resserré ; méta en petites capitales espacées. `font-variant-numeric: tabular-nums` sur tous les chiffres. Taille ≥ 16 px dans les champs (sinon iOS zoome).
- **Mouvement :** transitions courtes (150–200 ms) en fondu/glissement, respect de `prefers-reduced-motion`. Pas de bulles ni de gravité.
- **Carte au repos = 3 infos max :** titre, 1 ligne de contexte (échéance ou fenêtre ou liste), 1 zone de signaux (pastilles `Imp.` / `Urg.` + `↻` si récurrente + `×3` discret si reportée). Le reste s'affiche en dépliant la carte.

### [v7] Navigation à une main
Barre basse fixe, respectant `safe-area-inset-bottom`, avec 4 destinations + bouton de capture central :

```
[ Cockpit ]  [ Listes ]  ( ＋ )  [ Notes ]  [ Suivi ]
```

- **Cockpit** : la vue du jour. En haut, compteur Inbox (« 3 à trier ») ; puis sections *Maintenant* (Imp.+Urg.), *Aujourd'hui*, *Bientôt*, *À la dérive* (repliée).
- **Listes** : Courses, Idées cadeaux (+ créer une liste).
- **＋ Capture** : feuille basse qui s'ouvre clavier actif. Boutons : texte (défaut), photo, audio, coller.
- **Notes** : liste + recherche + notes liées.
- **Suivi** : les 5 résolutions avec gros bouton `+1`.
- **Réglages** (icône engrenage en haut du Cockpit) : version, mise à jour, sauvegarde, pont Rappels, aide installation.
- Gestes : swipe droite sur une tâche = fait ; swipe gauche = menu report (`+1h`, `Demain`, `Plus tard`). Chaque geste a aussi un bouton visible (accessibilité, découvrabilité).
- Zones de tap ≥ 44 × 44 pt. Actions principales dans le tiers bas de l'écran.

### Mises à jour PWA sur iOS
- Version affichée dans Réglages et en pied du Cockpit : `v0.1.0 · a1b2c3d · 2026-12-06` (semver + hash git + date de build, injectés par Vite).
- Quand une nouvelle version est disponible : bandeau discret « Nouvelle version prête · Mettre à jour ».
- Bouton de secours « Forcer le rechargement » (désinscrit le service worker, vide le Cache Storage, recharge ; IndexedDB intact).

---

## 2. Modèle d'objets & Inbox

### [v7] Conventions communes à tous les objets
- `id` : `crypto.randomUUID()` (stable, sert aussi d'identifiant anti-doublon pour Rappels).
- `createdAt`, `updatedAt` : ISO 8601 avec fuseau. `deletedAt?` : soft delete (corbeille, et utile pour une future sync).
- Dates « métier » (échéances, fenêtres) en heure locale, calculées en **jours calendaires** (pas en multiples de 24 h, pour survivre aux changements d'heure).
- Base Dexie versionnée (`db.version(n)`) avec migrations écrites dès la v1.
- **Journal d'événements** (`events`) : chaque fait marquant (capture, tri, fait, report, incrément, import) est consigné. Il alimente les historiques, les futures métriques de Phase 2 et le contexte de Jarvis.

### Tables Dexie (V0.1)

```ts
inbox        { id, kind: 'text'|'link'|'photo'|'audio', text?, url?, attachmentId?,
               source: 'app'|'reminders'|'clipboard', status: 'new'|'triaged'|'dismissed',
               suggestion?: { target: 'task'|'list'|'note'|'resolution', refId?, reason },
               triagedTo?: { type, id }, createdAt, updatedAt, deletedAt? }

tasks        { id, title, details?, status: 'active'|'done'|'drift'|'ghost',
               important: boolean, importantSource: 'user'|'rule',
               urgent: boolean, urgentSource: 'user'|'rule',
               hardDeadline?: date,            // deadline obligatoire → Important
               windowStart?: datetime, windowEnd?: datetime,  // fenêtre utile → Urgent
               dueAt?: datetime,               // prochaine apparition (après report)
               snoozeCount: number, lastSnoozedAt?,
               recurrence?: Recurrence, seriesId?,
               links: { notes: id[], listItemId?, resolutionId? },
               remindersSync?: { exportedAt, hash },
               completedAt?, createdAt, updatedAt, deletedAt? }

Recurrence = { mode: 'fixed', rule: { every: n, unit: 'day'|'week'|'month', weekdays?: number[] } }
           | { mode: 'afterCompletion', every: n, unit: 'day'|'week' }

lists        { id, name, slug, icon?, order, builtIn: boolean, mirrorToReminders: boolean }
listItems    { id, listId, text, url?, attachmentId?, done: boolean, doneAt?,
               promotedTaskId?, order, createdAt, updatedAt, deletedAt? }

notes        { id, title, body (markdown léger), attachmentIds: id[], keywords: string[],
               createdAt, updatedAt, deletedAt? }
noteLinks    { id, fromId, toType: 'note'|'task'|'list'|'resolution', toId, score, reason }
               // score interne, jamais affiché ni modifiable

resolutions  { id, name, slug, description, order, autoTrack?: 'appUsage' }
resolutionEntries { id, resolutionId, at, delta: +1|-1, comment? }

attachments  { id, blob: Blob, mime, bytes, width?, height?, durationMs? }
events       { id, at, type, entityType, entityId, payload }
meta         { key, value }   // schemaVersion, lastBackupAt, lastUsageDay, installId…
```

### Inbox
- Point d'entrée unique, hors ligne : texte, lien, photo/screenshot compressée, audio brut.
- **[v7] Tri en 1 tap** : chaque élément affiche une **suggestion locale** (ex. « → Courses » si le texte commence par *acheter, prendre, racheter* ; « → Lecture +1 » si *lu, fini le livre* ; « → Note » pour un lien seul ou un texte long ; « → Tâche » par défaut). Boutons : `✓ suggestion`, `Tâche`, `Liste…`, `Note`, `Suivi…`, `Jeter`.
- Statuts : `new` → `triaged` / `dismissed`. Toast `Annuler` après chaque tri ; `Ajuster` = ouvrir l'objet créé.
- Les règles de suggestion sont un simple tableau de motifs (`src/domain/rules/inboxRules.ts`), facile à enrichir sans IA.

### Tâches
Champs principaux : voir table. Points précisés en v7 :
- **Important** = deadline obligatoire **ou** conséquence forte. Si `hardDeadline` est renseignée, `important` est pré-coché (`importantSource: 'rule'`).
- **Urgent** = fenêtre de temps. Une tâche est pré-marquée urgente si sa fenêtre ou sa deadline tombe dans les **48 h**.
- `dueAt` = moment où la tâche réapparaît dans le Cockpit (modifié par les reports).

### Retrouver une liste (V1.00)
Pensé pour des centaines de listes. Règles pures dans `src/domain/lists/browse.ts`, écran dans `src/features/projects/ListsPane.tsx`.
- **Thème** de chaque liste, sans IA ni réseau : son nom, puis son contenu (livres, musique, recettes), puis son projet. Il se corrige dans la liste (`List.theme`) ; « Automatique » le rend à la règle.
- **Ranger** : par thème (Cadeaux en tête, 4 listes par thème au-delà de 12 listes, le reste derrière « Voir les N listes »), derniers ajouts, A → Z, par projet. Le choix est gardé sur l'appareil.
- **Chercher** : nom, projet, thème et éléments non cochés (nom, résumé, détails, prix, lieu). Accents, pluriels, ordre et petits mots ne comptent pas : « kdo camille bd » trouve la BD de « Cadeaux Camille ». Les noms passent avant les contenus ; toucher un élément ouvre sa fiche. La recherche reste en place au retour.

### Listes V0.1
`Courses` et `Idées cadeaux` (une seule liste de cadeaux ; créées au premier lancement, renommables, extensibles). **[v7.1]** Correction : la v0.1.0 créait à tort deux listes de cadeaux ; la v0.1.1 les fusionne automatiquement au lancement, sans perte d'éléments.
- Ajout rapide en haut de liste (champ toujours visible, Entrée = ajouter et garder le focus).
- Item : texte, lien ou photo. Cocher = barré + descend en bas ; « Vider les cochés ».
- **Promotion en tâche** : l'item garde un lien vers la tâche créée, et se coche quand la tâche est faite.

### Résolutions V0.1 (compteurs de suivi)
Compteur « où j'en suis » + historique horodaté, `+1` en un tap, `−1` possible (correction), commentaire optionnel.
1. **Le Fil du Cockpit** *(utilisation de l'app)* — **[v7] automatique** : +1 par jour où l'app est ouverte (au premier lancement du jour). Pas de saisie manuelle.
2. **Sport** *(course, natation…)*
3. **Culture** *(cinéma, théâtre, musées…)*
4. **Liens & Proches** *(contacter / voir les personnes que je ne vois pas assez)*
5. **Lecture**

Affichage : total + « cette semaine » + « ce mois » (simples compteurs). Objectifs et graphiques = Phase 2.

### Notes
- Contenu libre (titre facultatif, corps markdown léger, pièces jointes).
- **[v7] Auto-liaison locale, sans IA :**
  1. Normalisation : minuscules, accents retirés, mots vides français retirés, racinisation légère (suffixes courants : *-ment, -tion, -ations, -euses, -s…*).
  2. Mots-clés de la note = termes les plus significatifs (TF-IDF sur le corpus local).
  3. Similarité cosinus avec les autres notes, tâches, items de liste et résolutions ; plus correspondance exacte d'un titre ou d'un nom de liste/résolution cité dans le texte.
  4. On garde les 5 meilleurs liens au-dessus d'un seuil. Le score est interne (jamais affiché ni éditable).
  5. Recalcul à l'enregistrement, en tâche de fond (`requestIdleCallback` ou `setTimeout`), en < 50 ms pour quelques milliers de notes.
- Affichage : section « Liée à » en bas de la note (puces cliquables), et « Notes liées » sur les tâches/listes/résolutions concernées.
- Recherche plein texte locale sur notes, tâches et items.

---

## 3. Règles métier

### 3.1 Matrice `Important × Urgent` & intensité de relance
- Pré-remplissage léger (règles du §2) + **2 toggles en 1 tap** sur la carte (`Imp.` / `Urg.`).
- **Garde-fou absolu :** si `importantSource === 'user'` et `important === true`, aucune règle ne peut le désactiver. Testé unitairement. Plus largement, une règle ne modifie jamais un champ dont la source est `user`.
- **[v7] Intensité de relance**, chiffrée (indépendante de la récurrence) :

| Quadrant | Place dans le Cockpit | Relance dans Rappels (exportée) | Après N reports | Fenêtre passée |
|---|---|---|---|---|
| **Imp. + Urg.** | Section *Maintenant*, en tête | Alarme à l'échéance + relance toutes les 2 h (via « +1h » rapide), priorité haute | Jamais de dérive automatique | Reste visible en tête, ton neutre « échéance passée » |
| **Imp. seul** | *Aujourd'hui* ou *Bientôt* | 1 alarme / jour à 9 h | Après 5 reports : question douce « La découper ? La planifier ? » | Reste active |
| **Urg. seul** | *Aujourd'hui* pendant la fenêtre | 1 alarme au début de la fenêtre | — | Archivage doux en `ghost` (restaurable), toast d'information |
| **Ni l'un ni l'autre** | *Bientôt*, puis *À la dérive* | Pas d'alarme (liste Rappels sans heure) | Après 3 reports : passe en `drift` (section repliée) ; proposition « → liste » | — |

- **Échéance lointaine** (`quietUntil`) : sans date de retour choisie et sous le niveau « Urgent », une tâche datée attend dans *Prévu plus tard* (ou *Bientôt*, la dernière semaine) et remonte dans *Aujourd'hui* 3 jours avant sa date (mineure, utile), 7 jours (importante) ou 14 jours (critique). « Organiser ma journée » suit la même règle ; dans Rappels, l'alarme quotidienne des importantes commence ce jour-là, à 9 h.
- **Fils continus** : un fil sans séance depuis son délai est **en retard** partout (accueil, liste, widget, Jarvis). L'accueil a une carte à part sous les tâches : le *fil du jour* (un autre chaque jour parmi ceux qui attendent) et une jauge par fil. Les fils ne prennent plus de place dans la liste du jour.
- **Fils dans Rappels** : chaque fil a un rappel daté du jour où il passe en attente (10 h, 13 h, 16 h ou 19 h selon le fil), qui resonne chaque jour tant qu'il attend. Identifiant `ccid:<fil>.s<tour>` : cocher le rappel note une séance, et le tour suivant est un nouveau rappel.
- **Drift** (à la dérive) = tâche toujours vivante, hors du champ de vision principal, revue en 1 geste.
- **Ghost** = archivée en douceur, invisible sauf filtre « Fantômes », restaurable à tout moment.

### 3.2 Reports (sans culpabilité)
- Actions rapides : **`+1h`**, **`Demain`** (demain 9 h), **`Plus tard`** (dans 3 jours à 9 h ; réglable).
- Chaque report : `snoozeCount += 1`, `lastSnoozedAt`, événement journalisé.
- Affichage : petit `×N` gris en chiffres tabulaires, seulement à partir de 2 reports. Jamais de rouge, jamais de message culpabilisant.
- `snoozeCount` est remis à 0 quand la tâche est faite (l'historique reste dans `events`).

### 3.3 Récurrences
- **Fixe** : tous les N jours/semaines/mois, ou jours de la semaine précis. L'occurrence suivante est calculée depuis la **date prévue**, pas la date de validation.
- **Après validation** : `prochaine = date(completedAt) + N jours/semaines`, à 9 h (ou à l'heure de l'occurrence d'origine).
- **[v7] Règles de cas limites :**
  - Une seule occurrence active par série. Les occurrences fixes manquées **ne s'empilent pas** : en validant tard, on saute directement à la prochaine date future (pas de « dette » de 5 passages).
  - Reporter une occurrence ne décale que cette occurrence, pas la série.
  - Valider = la tâche passe en `done` (conservée en historique) + création de l'occurrence suivante avec un nouvel `id` et le même `seriesId`. Annuler la validation supprime l'occurrence créée.
  - Les 31 du mois → dernier jour du mois quand il n'existe pas.
  - Historique de la série consultable sur la carte dépliée (dates prévues vs réelles).

---

## 4. Capture hors ligne
- Texte : enregistré à chaque frappe validée, jamais perdu (même si l'app est tuée).
- Lien : détection automatique d'URL ; bouton « Coller » qui lit le presse-papier (autorisation iOS au tap). Pas de récupération du titre de page en V0.1 (pas de serveur) : on garde l'URL et le domaine.
- Photo/screenshot : `<input type="file" accept="image/*">` (appareil photo ou photothèque), compression locale (§0).
- Audio : enregistrement `MediaRecorder` (maximum 5 min), lecture dans l'Inbox. Pas de transcription en V0.1.
- Quota : affichage de l'espace utilisé dans Réglages.

---

## 5. Pont PWA ↔ App Rappels & Raccourcis iOS

**[v7] Principe :** la PWA ne peut ni lire ni écrire dans Rappels, et un Raccourci ne peut pas parler directement à la PWA installée. Le **presse-papier** sert de canal, avec un format JSON versionné et des identifiants stables. Chaque transfert se déclenche par un tap explicite.

### 5.1 Sens PWA → Rappels (relances natives, Lock Screen, Watch)
1. Dans l'app : bouton « Envoyer vers Rappels » (Réglages ou carte) → copie un paquet JSON dans le presse-papier.
2. Raccourci « Cockpit → Rappels » (à installer une fois) : lit le presse-papier, et pour chaque élément cherche un rappel existant dont les notes contiennent `ccid:<id>` ; le met à jour, ou le crée sinon (titre, date, alarme, priorité, liste).
3. Listes miroirs : `Cockpit · Tâches` (toutes les tâches envoyées, la priorité Rappels reflète le quadrant), `Cockpit · Courses`, `Cockpit · Idées cadeaux`.

### 5.2 Sens Rappels → PWA (capture rapide hors de l'app)
1. Raccourci « Vers Cockpit » (feuille de partage, widget, Lock Screen, bouton Action, Siri) : ajoute le texte/lien dans la liste Rappels `Cockpit · Inbox`, avec une note `ccin:<uuid>`.
2. Raccourci « Rappels → Cockpit » : lit `Cockpit · Inbox` et les éléments cochés des listes miroirs, produit le paquet JSON dans le presse-papier, puis on ouvre le Cockpit.
3. Dans l'app : bouton « Importer depuis Rappels » (et détection au premier plan : « Un paquet Cockpit est dans le presse-papier · Importer ? »). Les doublons sont ignorés grâce aux identifiants. Après import, le Raccourci peut marquer les rappels comme traités.

### 5.3 Format d'échange (`src/bridge/remindersBridge.ts`)

**[v7.1]** Le format retenu est du **texte ligne à ligne** plutôt que du JSON : les Raccourcis iOS découpent très bien du texte (par lignes puis par `|`), alors que fabriquer du JSON y est fragile (guillemets dans les titres). Le JSON reste accepté en import.

```
COCKPIT/1 TO_REMINDERS 2026-12-06T09:00:00.000Z
ccid:<uuid>|Cockpit · Tâches|Haute|2026-12-07 09:00|0|Déclarer les impôts

COCKPIT/1 TO_COCKPIT
Cockpit · Inbox|Non|ccin:20261206093012-4821|Rappeler le plombier
```
- Anti-doublons : `ccid` (objets du Cockpit) et `ccin` (captures venues de Rappels) ; `hash` évite de réécrire un rappel inchangé.
- Le module expose des fonctions pures (`selectForExport`, `buildExportPacket`, `parseImportPacket`, `planImport`), testées unitairement.
- `docs/IOS_REMINDERS_BRIDGE.md` : mode d'emploi pas à pas pour créer les 3 Raccourcis, les placer sur l'écran verrouillé, le widget, l'écran d'apps et le bouton Action. Les Raccourcis iCloud partageables seront fournis si possible ; sinon, recette détaillée action par action.
- **Risque à valider sur ton iPhone :** comportement exact du presse-papier entre Raccourcis et PWA (autorisation « Coller »). Plan B : partage via fichier `.json` (feuille de partage → Fichiers → import dans l'app).

---

## 6. [v7] Sauvegarde & sécurité des données
- Export complet en JSON (+ pièces jointes en base64, ou sans pièces jointes pour un fichier léger) via la feuille de partage iOS → Fichiers/iCloud Drive.
- Import avec aperçu (« 124 tâches, 37 notes… ») puis fusion par `id` (la plus récente gagne).
- Rappel doux tous les 14 jours dans le Cockpit si aucune sauvegarde.
- Aucune donnée ne quitte l'iPhone sans action explicite.

---

## 7. Calendrier & Jarvis (préparation, hors V0.1)
- **Calendrier :** à préciser après explication dédiée. Piste : export `.ics` des tâches datées (0 €).
- **Jarvis :** en V0.1, uniquement des fondations :
  - la couche d'actions typées (§1) = futur « jeu d'outils » de l'assistant ;
  - le journal `events` = sa mémoire de contexte ;
  - l'Inbox accepte déjà audio et texte hors ligne = sa file d'entrée.
  - Phase 2 : un interpréteur de commandes en langage naturel simple et local (« ajoute du lait aux courses », « +1 sport »), puis branchement optionnel d'un LLM distant quand un budget/outil sera choisi.

---

## 8. Stack & architecture V0.1

- **Front :** React 19 + Vite + TypeScript strict.
- **Données :** Dexie 4 (IndexedDB) + `dexie-react-hooks` (`useLiveQuery`) pour un affichage réactif sans store global.
- **Style :** Tailwind CSS 4 configuré sur les design tokens du §1 (`@theme`).
- **PWA :** `vite-plugin-pwa` (Workbox), stratégie `prompt` pour les mises à jour, précache de toute l'app (fonctionne 100 % hors ligne après la 1re visite). Manifest `display: standalone`, icônes `apple-touch-icon`, `viewport-fit=cover`, barre d'état `black-translucent`, `100dvh`.
- **Dates :** `date-fns` (calculs en jours calendaires, locale `fr`).
- **Tests :** Vitest sur toute la logique métier (matrice, garde-fou Important, reports, récurrences, auto-liaison, pont Rappels).
- **Hébergement 0 € :** GitHub Pages (dépôt public) déployé par GitHub Actions à chaque push sur `main`, après les tests. URL : `https://clemarch.github.io/Clem_CommandCenter/`. Prérequis unique : *Settings › Pages › Source : GitHub Actions*.

### Arborescence
```
src/
  app/          App.tsx, routes, BottomNav, UpdateBanner, InstallHint
  features/
    cockpit/    vue du jour, sections, TaskCard, SnoozeSheet
    inbox/      CaptureSheet, InboxList, TriageBar
    lists/      ListsView, ListView, QuickAdd
    notes/      NotesView, NoteEditor, RelatedNotes
    resolutions/ ResolutionsView, CounterCard
    settings/   Settings, Backup, BridgePanel, Version
  domain/
    actions/    seule porte d'écriture (captureInbox, completeTask, snoozeTask…)
    rules/      matrix.ts, snooze.ts, recurrence.ts, inboxRules.ts, linking.ts
  db/           schema.ts (Dexie, migrations), seed.ts
  bridge/       remindersBridge.ts
  lib/          image.ts (compression), audio.ts, text.ts (normalisation FR), version.ts
  ui/           composants de base (Button, Sheet, Toast, Toggle, Chip)
docs/
  IOS_REMINDERS_BRIDGE.md
  TESTER_SUR_IPHONE.md
```

---

## 9. [v7] Périmètre V0.1 (fait / pas fait)

**Dans la V0.1 :** Cockpit du jour, capture (texte, lien, photo, audio), Inbox avec tri suggéré, tâches avec matrice, reports, récurrences (fixe + après validation), Drift/Ghost, 3 listes + promotion en tâche, 5 compteurs de résolutions (dont Fil du Cockpit automatique), notes avec auto-liaison et recherche, sauvegarde JSON, pont Rappels (module + doc + Raccourcis), version + mise à jour, aide à l'installation.

**[v7.1] Ajouté pendant la construction :** recherche globale (tâches, éléments, notes), « Notes liées » sur tâches/listes/suivis, tâche « qui compte pour » un suivi (+1 automatique à la validation), brouillon de capture conservé, bandeau d'installation, badge d'icône (après autorisation des notifications), purge de la corbeille à 30 jours (avec pièces jointes orphelines), délai de « Plus tard » réglable (2 à 14 jours), suppression des listes personnelles.

**Hors V0.1 :** notifications push, sync multi-appareils, desktop dédié, transcription audio, récupération du titre des liens, objectifs/graphiques de résolutions, calendrier, Jarvis vocal, IA.

---

## 10. [v7] Plan d'exécution V0.1 (réalisé)

Chaque étape est un commit testable ; la PR V0.1 est déployée en préversion dès l'étape 1.

1. **Socle** : Vite + React + TS + Tailwind + tokens + vite-plugin-pwa + déploiement GitHub Pages + version affichée + bouton de mise à jour + aide installation. *Test iPhone : installer l'app, voir la version, couper le réseau, relancer.*
2. **Données** : schéma Dexie, migrations, seed (3 listes, 5 résolutions), couche d'actions, journal d'événements, `storage.persist()`.
3. **Règles métier + tests** : matrice et garde-fou, reports, récurrences, suggestions d'Inbox, auto-liaison.
4. **Capture & Inbox** : feuille de capture (texte, lien, photo compressée, audio), tri en 1 tap, toast Annuler.
5. **Cockpit & tâches** : sections, cartes 3 infos, toggles Imp./Urg., swipe fait/report, Drift/Ghost, récurrences.
6. **Listes & Suivi** : ajout rapide, cochage, promotion en tâche, compteurs `+1`, Fil du Cockpit automatique.
7. **Notes** : éditeur, recherche, liens automatiques.
8. **Sauvegarde & pont Rappels** : export/import JSON, `remindersBridge.ts`, `docs/IOS_REMINDERS_BRIDGE.md`.
9. **Finition** : passe accessibilité et une main, safe areas, `docs/TESTER_SUR_IPHONE.md`.
