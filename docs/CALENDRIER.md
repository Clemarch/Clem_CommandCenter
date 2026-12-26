# Événements vers le Calendrier (V0.14)

Un billet, une invitation, une capture d'écran, un e-mail ou une phrase dite à Jarvis devient un événement du Calendrier de l'iPhone, dans le calendrier de ton choix (le tien, ou celui partagé avec Inoushka).

## Ce qu'il faut faire une fois

1. **Remplace le script « Cockpit Sync »** par la V0.13 (même méthode que d'habitude, [section 2.2](SYNCHRO_BOITE_AUX_LETTRES.md)).
2. Lance-le une fois depuis Scriptable. La fenêtre **Synchro faite ✓** doit finir par **Script V0.13**.
3. Ouvre le Cockpit › **Réglages** › **Calendrier** :
   - **Par défaut** : touche le calendrier où vont tes événements ;
   - **Partagé avec Inoushka** : touche le calendrier que vous partagez ;
   - **Me demander avant d'ajouter** : à activer si tu préfères valider chaque événement.

Tes calendriers apparaissent après le premier passage du script. Seuls ceux qui sont modifiables sont proposés (pas les jours fériés ni les abonnements).

**Choisir le compte (iCloud, Gmail…)** : chaque compte a ses propres calendriers. Choisir le calendrier, c'est choisir le compte. Un calendrier Gmail porte souvent ton adresse comme nom. Si deux calendriers ont le même nom, renomme l'un d'eux dans l'app Calendrier (touche **Calendriers** en bas › **ⓘ**).

## Au quotidien

| Tu fais | Résultat |
| --- | --- |
| Billet d'avion en PDF › **Partager** › **Vers Cockpit** › « mets au calendrier » | L'événement « Vol Paris → Bangkok (AF166) », avec l'aéroport, le terminal et la référence. Plus deux tâches : **faire l'enregistrement en ligne** la veille, à l'heure du vol, et **partir pour l'aéroport** 2 h 30 avant, avec sonnerie. |
| Capture d'une invitation › **Vers Cockpit** › « ajoute avec Inoushka » | L'événement dans le calendrier partagé, avec le lieu. Si l'invitation demande une réponse avant une date : une tâche « Répondre ». |
| E-mail de réservation (hôtel, resto, train) › **Vers Cockpit** › « rendez-vous » ou « calendrier » | L'événement ; un hôtel donne son arrivée et son départ, à l'heure. Un train ajoute « partir pour la gare » 45 min avant. |
| Jarvis : « ajoute à l'agenda dîner chez Paul samedi 20h » | Fait sans réseau. « de 14h à 16h », « pendant 2 h », « à Lyon » sont compris. |
| Jarvis : « mets dans l'agenda partagé ciné vendredi 21h » | Dans le calendrier partagé. Marche aussi avec « avec Inoushka », « pour nous », ou le nom d'un calendrier. |

Sans le mot « agenda » ou « calendrier », une phrase reste une tâche (« rappelle-moi d'appeler le dentiste jeudi 14h »). Une capture sans consigne est lue par l'IA : si c'est clairement un billet ou une invitation, elle propose l'événement ; si elle n'est pas sûre, la proposition attend dans l'Inbox.

Sur l'accueil, la carte **Vers le calendrier** montre chaque événement capturé :

- touche-le pour changer l'heure, le lieu ou **le calendrier** (une pastille par calendrier) ; les tâches liées suivent l'heure ;
- **Ajouter maintenant** ouvre Scriptable une seconde et crée l'événement tout de suite. Reviens au Cockpit avec **◀** en haut à gauche. Sinon il est créé au prochain passage de Cockpit Sync (7 h, 13 h, 19 h, ouverture de Rappels) ;
- **Supprimer** ou **Annuler** retire l'événement, aussi du Calendrier s'il y était déjà, et ses tâches pas encore faites ;
- un événement que tu as effacé à la main dans Calendrier n'est jamais recréé : la carte affiche « Pas ajouté : introuvable ».

Le bouton **＋ Événement** de l'accueil crée un événement à la main.

## Visites et repas du voyage (V0.73)

Les trajets et les réservations vont dans ton calendrier habituel. Les visites et les repas du guide peuvent aller dans un calendrier à part, que tu masques quand tu veux.

1. App **Calendrier** › **Calendriers** (en bas) › **Ajouter un calendrier** › nomme-le **Voyage**. Le Cockpit ne peut pas le créer lui-même : Scriptable ne sait créer que des listes de rappels.
2. Lance **Cockpit Sync** une fois, puis ouvre le Cockpit : les 30 prochains jours s'y rangent au passage suivant du script. Le script n'a pas besoin d'être remplacé.

Ils suivent le programme : retirés, déplacés ou renommés avec lui. Un moment déplacé dans l'app Calendrier déplace le programme. Si tu renommes le calendrier « Voyage », le Cockpit retire ces créneaux et s'arrête là.

## Tes tâches à heure fixe dans le Calendrier (V0.15)

Chaque tâche qui a une heure (« appeler le notaire demain 9h ») devient un **vrai événement** d'1 h dans ton calendrier **ESSEC** (repéré par son nom), qui s'ouvre comme les autres. Réglages › Calendrier › **Mes tâches à heure fixe aussi** : choisis un autre calendrier, 30 min, 1 h ou 1 h 30, ou coupe-le.

- L'événement suit la tâche : reportée, il bouge ; renommée, il change ; supprimée ou cochée avant l'heure, il part. Cochée pendant ou après, il reste (trace de ta journée).
- L'heure retenue : « Me la remontrer le », sinon la deadline si elle tombe en journée. Une tâche datée sans heure (minuit) ou une deadline de fin de journée n'en crée pas.
- Il est créé au prochain passage de Cockpit Sync, comme les autres événements.

**Les pastilles grises** dans Calendrier sont tes **Rappels** (le petit rond), pas des événements : c'est pour ça qu'elles ne s'ouvrent pas pareil. Ils restent utiles pour les notifications. Pour ne voir que les événements : app **Calendrier** › **Calendriers** (en bas) › décoche **Rappels planifiés**.

## Faut-il donner au Cockpit l'accès à tes mails ?

Non, pas maintenant. Ce que ça apporterait est faible, et ce que ça coûterait est réel :

- **Le bruit** : la plupart des mails datés sont des promotions, des newsletters ou des rappels de commande. Même avec un bon filtre, il faudrait trier des propositions, ce qui est l'inverse du but.
- **Pas d'accès simple** : l'iPhone ne laisse aucune app lire Mail. Il faudrait brancher ton compte (Gmail ou iCloud) sur le serveur, avec un mot de passe d'application stocké chez Cloudflare.
- **La vie privée** : tout ton courrier passerait par le serveur et par l'IA gratuite, pour quelques billets par mois.
- **Le partage suffit** : un vrai billet ou une vraie invitation, tu les vois passer. Deux touchers (**Partager** › **Vers Cockpit**) donnent un événement juste, avec ton intention (« avec Inoushka »).

Ce qui existe déjà sans rien brancher : l'iPhone repère seul les billets et réservations dans Mail et les propose dans Calendrier, à accepter d'un toucher. Ce sont des « suggestions de Siri », pas l'assistant vocal. Pour les voir : **Réglages** › **Apps** › **Calendrier**, active ce qui parle de suggestions ou d'événements trouvés dans les apps (le libellé change selon la version d'iOS).

Si un jour ça manque vraiment, la bonne solution sera une **adresse de transfert** (par exemple `cockpit@ton-domaine`) : tu transfères un mail, et seul ce mail est lu. Il faut un nom de domaine (environ 10 € par an) ; dis-le-moi si tu veux le faire.

## Si ça coince

| Ce que tu vois | Que faire |
| --- | --- |
| « Tes calendriers apparaîtront ici… » | Le script n'est pas en V0.13, ou n'a pas encore tourné : recolle-le et lance-le une fois. |
| « Événements du Cockpit : erreur (… 404 …) » dans la fenêtre du script | La boîte aux lettres n'est pas à jour : elle se redéploie seule depuis GitHub après la fusion, attends quelques minutes. |
| L'événement reste « En route vers le Calendrier » | Touche **Ajouter maintenant** (ou, dans la discussion de Jarvis, **📅 Envoyer au Calendrier de l'iPhone maintenant**), ou lance Cockpit Sync. Depuis la V0.26, un événement validé dans la discussion n'attend plus de second accord, même avec « Demander avant d'ajouter ». Vérifie que Scriptable a l'**accès complet** au Calendrier (Réglages › Apps › Scriptable › Calendriers). |
| Il est dans le mauvais calendrier | Touche-le sur l'accueil, choisis la bonne pastille, **Enregistrer** : il est déplacé au passage suivant. |


## Vue calendrier dans le Cockpit (V0.18)

Accueil › **Calendrier** (à côté de « Aujourd'hui » et « Tâches ») :

- **Jour, Semaine, Mois**, flèches ‹ › et « Revenir à aujourd'hui ». Les tâches à heure précise, les deadlines (⚑) et les événements de l'iPhone (en vert) sont au même endroit ; une ligne rouge marque l'heure.
- **La nuit** : la grille s'ouvre à 6 h, et plus tôt les jours où un événement commence avant. Les heures sont celles du fuseau de l'iPhone : un concert à 20h à Paris s'affiche à 2h à Bangkok.
- **Glisser une tâche** : appui long (un tiers de seconde) sur une tâche, puis glisse-la vers un créneau. Elle est calée au quart d'heure près, avec Annuler. En vue Mois, glisse-la vers un autre jour (elle garde son heure). La page défile toute seule près des bords.
- **À caler** : la barre collée en haut liste les tâches sans heure qui comptent (en retard, du jour, importantes, critiques). Glisse-les dans la grille, ou relâche une tâche sur cette barre pour lui retirer son heure.
- **Toucher un créneau vide** : choisis la tâche à y caler. Sous la journée, « Prochain créneau libre d'1 h » en un toucher. « Jarvis, organise » propose un plan.
- Une tâche calée part dans le calendrier des tâches (ESSEC) comme avant.
- **V0.19 · 3 jours** : sur iPhone, la vue « 3 jours » remplace avantageusement la semaine (titres lisibles). Le choix de vue est gardé.
- **V0.19 · Durée** : étire une tâche par sa poignée du bas (vues Jour et 3 jours) pour changer sa durée, au quart d'heure, avec Annuler. Aussi dans la fiche (**Durée**) ou à Jarvis : « @tâche ça prend 1h30 ». Sans durée choisie, l'estimation d'avant s'applique (#30min, type de tâche).
- Le script **Cockpit Sync V0.18** envoie 5 semaines d'agenda (au lieu de 14 jours) pour la vue Mois : recolle-le dans Scriptable. Sans lui, tout marche, la vue Mois montre seulement 14 jours d'événements.

## Synchro dans les deux sens (V0.21)

- **Cockpit → Calendrier** : seules les tâches **calées à une heure** (glissées dans la vue calendrier, « de 14 h à 18 h », heure choisie dans la fiche) deviennent un créneau, avec **leur durée**. Une tâche « dans la journée » (9 h par défaut) n'en fait plus : les anciens blocs de 9 h sont retirés à la synchro suivante.
- Chaque changement de tâche part vers la boîte aux lettres **2 à 3 secondes après** (plus seulement toutes les 5 minutes).
- **Calendrier → Cockpit** : déplace ou étire le créneau d'une tâche dans l'app Calendrier, la tâche suit (heure et durée) à la synchro suivante. Jarvis le note dans sa conversation.

### Ce qui limite le « temps réel »

Le Cockpit et le Calendrier ne se parlent qu'à travers le script Scriptable, et iOS ne le lance que sur une automatisation. Pour que ce soit quasi immédiat, ajoute deux automatisations **App › Calendrier** (« Est ouverte » et « Est fermée ») qui lancent **Cockpit Sync** avec le paramètre `tout`, comme pour Rappels (docs/SYNCHRO_BOITE_AUX_LETTRES.md, section 3). Le bouton « Ajouter maintenant » de la vue calendrier lance aussi le script tout de suite.

## Modifier tes événements et deep work (V0.22)

- **Recopie le script** `scriptable/Cockpit Sync.js` (V0.22) dans Scriptable : il sait maintenant modifier le titre, l'heure et le lieu d'un événement existant de ton Calendrier, sans toucher au reste (invités, notes, alertes). Le Cockpit détecte la version du script : tant qu'il est plus ancien, Jarvis refuse de modifier un événement iPhone et te le dit.
- Jarvis peut déplacer, renommer ou supprimer un événement (« décale la réunion Dupont à 15h »), avec Annuler.
- **Deep work** : avec « Bloquer aussi dans le Calendrier », tes plages protégées apparaissent comme événements « 🎯 Deep work » ; les décocher les retire.
- Le Cockpit repère les rendez-vous ajoutés sur une tâche calée et propose de la décaler.
- Pour que ce soit quasi immédiat, garde les deux automatisations Calendrier « Est ouverte » / « Est fermée » (section précédente).
