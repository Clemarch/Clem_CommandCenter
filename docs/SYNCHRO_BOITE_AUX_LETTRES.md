# Synchro automatique Cockpit ↔ Rappels (boîte aux lettres)

Le Cockpit ne peut ni lire Rappels ni être ouvert par un Raccourci. On passe donc par une **boîte aux lettres** : un petit serveur gratuit chez Cloudflare (un *Worker* et une base *D1*). Chaque côté y dépose ce qu'il a de nouveau et relève ce qui l'attend.

```
Cockpit ──dépose──▶ [to-reminders] ──relève──▶ Raccourci « Cockpit → Rappels » ──▶ app Rappels
Cockpit ◀─relève─── [to-cockpit]  ◀─dépose─── Raccourci « Rappels → Cockpit » ◀── app Rappels
```

- Le Cockpit synchronise **à chaque ouverture**, toutes les 5 minutes quand il est ouvert, et dépose une dernière fois quand tu le quittes.
- Côté Rappels, ce sont les **automatisations Raccourcis** (7 h, 13 h, 19 h, ouverture et fermeture de Rappels).
- Coût : 0 €. Le compte gratuit Cloudflare autorise 100 000 requêtes par jour ; le Cockpit en fait quelques dizaines.
- Confidentialité : seuls les titres, listes, priorités et échéances transitent, protégés par HTTPS et ta clé secrète. Ce qui est relevé est effacé aussitôt, et rien ne reste plus de 30 jours.
- Le copier-coller (Réglages › Raccourcis et guides › Rappels à la main) reste proposé tant que la synchro n'est pas branchée.

---

## 1. Installer la boîte aux lettres (une fois, 15 minutes)

Tout se fait dans Safari, sur l'iPhone ou le Mac. Sur iPhone, l'éditeur de code de Cloudflare refuse souvent le collage (« Unable to read from the browser's clipboard ») : la méthode A évite tout copier-coller, Cloudflare va chercher le code lui-même sur GitHub.

### Méthode A : depuis GitHub, sans copier-coller (recommandée sur iPhone)

Écran par écran, dans Safari sur l'iPhone. Les libellés de Cloudflare sont en anglais : ils sont recopiés tels quels **en gras**.

**Ce qu'il te faut à la fin** : un seul Worker, nommé `cockpit-mailbox`, relié à GitHub, avec une base D1 et une clé `TOKEN`. **Pas de domaine ni de route** : l'adresse gratuite `cockpit-mailbox.<ton-compte>.workers.dev` suffit. Un domaine ou une route ne servent qu'à avoir une adresse personnalisée.

#### Étape 1. Ouvrir la liste des Workers

1. Va sur [dash.cloudflare.com](https://dash.cloudflare.com) et connecte-toi (compte gratuit, sans carte bancaire).
2. Touche le menu ☰ en haut à gauche, puis **Compute (Workers)** › **Workers & Pages**.
3. Tu vois la liste de tes *applications*. Il doit y avoir `cockpit-mailbox`, avec son adresse en `….workers.dev` dessous.
   - Si `cockpit-mailbox` n'existe pas : touche **Create application** › **Start with Hello World!**, remplace le nom proposé par `cockpit-mailbox` (exactement, en minuscules), puis **Deploy**. Reviens ensuite à la liste.

#### Étape 2. Supprimer un Worker en trop (si tu en as un)

Si la liste montre un autre Worker créé par un import GitHub (par exemple `clem-commandcenter`, « No active routes »), il ne sert à rien : il contient le code du Cockpit, pas celui de la boîte aux lettres.

1. Touche son **nom**.
2. Fais défiler les onglets du haut vers la gauche jusqu'à **Settings** et touche-le.
3. Descends tout en bas : **Delete** (zone rouge). Tape son nom pour confirmer, puis **Delete**.

#### Étape 3. Relier `cockpit-mailbox` à GitHub

1. Dans la liste, touche le **nom** `cockpit-mailbox` (pas l'adresse soulignée, qui ouvrirait le site).
2. Onglet **Settings**, puis descends jusqu'à la section **Build**.
3. À la ligne **Git repository**, touche **Connect**.
4. Remplis le formulaire :

   | Champ | Valeur |
   |---|---|
   | **Git account** | ton compte GitHub `Clemarch`. S'il n'apparaît pas : **+ Add new account** › GitHub › autorise l'app Cloudflare sur le dépôt `Clem_CommandCenter` seulement. |
   | **Repository** | `Clem_CommandCenter` |
   | **Branch** | `main` |
   | **Build command** | laisser **vide** |
   | **Deploy command** | `npx wrangler deploy` (souvent déjà rempli) |
   | **Builds for non-production branches** | **décoché** (sinon chaque brouillon de modification lance un build inutile) |
   | **Root directory** (parfois **Path**, dans *Advanced settings*) | `worker` (recommandé, build plus rapide). Laissé vide, ça marche aussi : le fichier `wrangler.toml` à la racine du dépôt pointe vers la boîte aux lettres. |
   | Variables du build | aucune |

5. Touche **Connect**.

#### Étape 4. Lancer et vérifier le premier déploiement

1. Onglet **Deployments** (ou **Builds**) du Worker. Un build doit apparaître dans les deux minutes, avec le message du dernier changement GitHub.
   - Si rien n'apparaît, le build partira au prochain changement du dossier `worker` sur GitHub : demande-le-moi.
2. Attends qu'il affiche **Success** (vert), environ une minute.
   - S'il est rouge : touche-le, descends jusqu'aux dernières lignes du journal et envoie-moi une capture.
3. Onglet **Bindings** : tu dois voir une ligne **DB**, type **D1 database**. Cloudflare a créé la base tout seul, rien à recopier. Une base `cockpit-mailbox` créée à la main auparavant ne sert plus (tu peux la supprimer dans **Storage & Databases › D1**).

#### Étape 5. Créer la clé secrète

1. Ouvre l'app **Mots de passe** de l'iPhone › **＋** (en bas à droite).
2. **Site web ou libellé** : `Cockpit boîte aux lettres`. **Nom d'utilisateur** : `cockpit`.
3. Touche le champ **Mot de passe** : iOS propose un **mot de passe fort** de 20 caractères. Garde-le, puis **Enregistrer**.
4. Touche le mot de passe enregistré › **Copier le mot de passe**.

#### Étape 6. Donner la clé au Worker

1. Retour dans Safari, Worker `cockpit-mailbox` › onglet **Settings** › section **Variables and Secrets** › **+ Add**.
2. **Type** : **Secret**. **Variable name** : `TOKEN` (en majuscules). **Value** : appui long › **Coller** (ici le collage marche : c'est un champ normal).
3. Touche **Deploy** (ou **Save**). Les déploiements suivants ne l'effaceront pas.

#### Étape 7. Tester

1. Dans Safari, ouvre l'adresse du Worker suivie de `/health`, par exemple `https://cockpit-mailbox.<ton-compte>.workers.dev/health`. L'adresse exacte est sous le nom du Worker dans la liste.
2. La page doit afficher `ok cockpit-mailbox 2 · base OK · clé OK`. Si elle affiche une erreur Cloudflare, le déploiement de l'étape 4 n'est pas terminé ou a échoué.

#### Étape 8. Activer dans le Cockpit

1. Ouvre le Cockpit **depuis son icône** (pas dans Safari) › **Réglages** › **Données**.
2. **Adresse** : celle du Worker, **sans** `/health`. **Clé** : appui long › Coller (le presse-papier contient encore la clé).
3. Touche **Tester et activer**. Le message « Synchro active » confirme. « Boîte aux lettres : erreur 500 » veut dire qu'il manque la base (étape 4) ou la clé (étape 6) ; « Clé refusée » que la clé diffère de celle du Worker.

Bonus : chaque mise à jour de la boîte aux lettres publiée sur GitHub se déploie ensuite toute seule.

### Méthode B : coller le code (plus simple depuis un ordinateur)

> **Depuis la V0.23, cette méthode ne marche plus** : le Worker utilise le SDK d'Anthropic (Claude) et un second fichier (`push.js`, notifications). Utilise la méthode A (GitHub) ou `npx wrangler deploy`. Les secrets se règlent toujours à part : `TOKEN`, `GROQ_KEY` et, pour Claude, `ANTHROPIC_KEY` (voir JARVIS.md, section V0.23).

1. Crée la base : **Storage & Databases › D1 SQL Database › Create**, nom `cockpit-mailbox`.
2. Crée le Worker « Hello World » `cockpit-mailbox`, touche **Edit code**, efface tout et colle le contenu de [`worker/mailbox.js`](../worker/mailbox.js) (bouton *Raw* sur GitHub, puis tout sélectionner), puis **Deploy**. Sur iPhone, si le menu de l'éditeur refuse de coller, essaie un appui long dans la zone de code puis **Coller** dans la bulle d'iOS.
3. Lie la base : **Settings › Bindings › Add › D1 database**, *Variable name* `DB`, base `cockpit-mailbox`.
4. Puis les étapes 5 à 8 de la méthode A.

> En ligne de commande : `npx wrangler deploy` dans `worker/`, puis `npx wrangler secret put TOKEN`.

---

## 2. Côté Rappels : le script « Cockpit Sync » (recommandé)

Un seul script de l'app gratuite **Scriptable** fait tout l'échange avec Rappels, dans les deux sens : [`scriptable/Cockpit Sync.js`](../scriptable/Cockpit%20Sync.js). Tes Raccourcis n'ont plus qu'une action Scriptable chacun.

### 2.0 Les listes Rappels utilisées

Les listes portent **le même nom que dans le Cockpit, sans préfixe** :

| Liste dans Rappels | Rôle |
|---|---|
| `Inbox` | Tes captures faites hors du Cockpit. Elles partent dans le Cockpit puis sont cochées dans Rappels. |
| `Tâches` | Les tâches importantes, urgentes ou datées du Cockpit, avec une alarme à l'échéance. Et tes fils continus : cocher le rappel d'un fil note une séance, sans terminer le fil. |
| `Courses` | Miroir de la liste Courses du Cockpit. |
| `Cadeaux Camille` | Miroir de la liste Cadeaux Camille. |

À respecter :
- Le script est **tolérant** sur les majuscules, les accents, les espaces et les emojis : `inbox 📥` ou `Taches` sont reconnues comme `Inbox` et `Tâches`. Si aucune liste proche n'existe, il la crée et le signale dans son résultat.
- Un rappel de l'`Inbox` qui a une date part avec elle dans le texte : « Mettre mes gants (le 07/12 à 08:30) ».
- Une **nouvelle liste miroir** créée dans le Cockpit apparaît dans Rappels sous le même nom au passage suivant, sans rien faire. Le script retient les noms dans le trousseau de l'iPhone.
- Tes **autres listes** Rappels (perso, boulot…) ne sont jamais lues ni modifiées.
- L'ancien nom `Cockpit · …` est encore compris s'il traîne dans un vieux paquet : le préfixe est retiré, aucune liste `Cockpit · …` n'est recréée.

### 2.1 Installer Scriptable

1. Ouvre l'**App Store**, onglet **Rechercher**, tape `Scriptable`. L'app a une icône bleu foncé avec des chevrons blancs, éditeur « Simon B. Støvring ». Touche **Obtenir**.
2. Ouvre **Scriptable** une fois. L'écran s'appelle **Scripts** (vide au début). Ça crée le dossier `Scriptable` dans **iCloud Drive**. L'app est en anglais : c'est normal, elle n'est pas traduite.

### 2.2 Mettre le script dans Scriptable (ou le remplacer par la nouvelle version)

**Façon 1, par l'app Fichiers (la plus sûre)**
1. Ouvre la pièce jointe `Cockpit Sync.js` (dans le fil du projet, ou sur GitHub).
2. Touche l'icône **Partager** (carré avec une flèche vers le haut), puis fais défiler et touche **Enregistrer dans Fichiers**.
3. En haut, touche **iCloud Drive** (pas « Sur mon iPhone »), puis le dossier **Scriptable**.
4. Touche **Enregistrer** en haut à droite. Si iOS dit qu'un fichier du même nom existe, choisis **Remplacer** (c'est la mise à jour).
5. Rouvre Scriptable : la carte **Cockpit Sync** (bleu foncé) est dans **Scripts**.

**Façon 2, par copier-coller**
1. Copie tout le texte du fichier.
2. Dans Scriptable, touche **＋** en haut à droite : un script vide « Untitled Script » s'ouvre.
3. Appui long dans la zone vide, puis **Coller** dans la bulle noire d'iOS.
4. Touche le titre **Untitled Script** en haut et renomme-le exactement `Cockpit Sync`.
5. Touche **Done** en haut à gauche.

Pour une mise à jour par copier-coller : sur la carte **Cockpit Sync**, touche **⋯** (en haut à droite de la carte) pour ouvrir l'éditeur, appui long › **Tout sélectionner** › **Coller**, puis **Done**.

### 2.3 Premier lancement (une seule fois)

1. Dans **Scripts**, touche **la carte Cockpit Sync** elle-même (pas les ⋯) : le script se lance.
2. Une fenêtre **Boîte aux lettres du Cockpit** s'ouvre avec deux champs :
   - 1er champ : l'adresse du Worker, par exemple `https://cockpit-mailbox.<ton-compte>.workers.dev`, **sans** `/health` à la fin ;
   - 2e champ : la clé secrète, celle que tu as mise dans le secret `TOKEN` sur Cloudflare (et dans le Cockpit).
   Touche **Enregistrer**. Ces deux valeurs restent dans le trousseau de l'iPhone. Tu ne les retapes plus.
3. iOS demande **« Scriptable » souhaite accéder à vos rappels** : touche **Autoriser l'accès total** (ou **OK** selon ta version d'iOS). Sans ça, le script ne voit pas tes listes.
4. Une fenêtre **Synchro faite ✓** affiche par exemple « Cockpit Sync : 0 envoyé(s) au Cockpit, 12 rappel(s) mis à jour. » Touche **OK**.
5. Ouvre Rappels : la liste `Tâches` contient tes tâches importantes, et `Courses` tes courses.

**Changer l'adresse ou la clé plus tard** : dans Safari, tape dans la barre d'adresse `scriptable:///run/Cockpit%20Sync?mode=reglages` puis **Aller**, et accepte **Ouvrir dans « Scriptable »**. La fenêtre des deux champs revient, déjà remplie.

### 2.4 L'action Scriptable dans Raccourcis : à quoi elle ressemble

Partout (automatisations et raccourci de capture), tu ajoutes la même action :

1. Dans l'éditeur du raccourci, touche **Ajouter une action** (ou le champ de recherche en bas **Rechercher des apps et actions**).
2. Tape `Scriptable`. Sous l'en-tête **Scriptable**, touche **Run Script**. (Ne prends pas « Run Inline Script ».) **Depuis iOS 27**, l'action s'appelle **Run saved script named** : prends celle-là.
3. Le bloc ajouté se lit **Run `Script`** : le mot **Script** est en bleu. Touche ce mot bleu, puis choisis **Cockpit Sync** dans la liste.
4. Touche la **petite flèche ›** (ou « Afficher plus ») à droite du bloc pour le déplier. Tu vois :
   - **Parameter** : laisse vide pour les deux sens. Tape `push` pour seulement Rappels → Cockpit, `pull` pour seulement Cockpit → Rappels.
   - **Run In App** : **désactivé** (gris).
   - **Show When Run** : **désactivé** (gris). Il est activé par défaut : s'il reste vert, Scriptable s'ouvre en plein écran à chaque passage.
   - **iOS 27 (« Run saved script named »)** : le champ **Parameter** n'apparaît qu'après avoir réglé **Input Type** sur **Text**. Règle-le dès que la consigne donne un Parameter (`pull`, `push`, `focus:bascule`, *App actuelle*…).

---

## 3. Automatisations : la synchro toute seule

Chaque automatisation se crée de la même façon. Fais-la une fois en entier pour 7:00, puis répète pour 13:00 et 19:00.

### 3.1 Synchro à heure fixe (7:00, 13:00, 19:00)

1. Ouvre l'app **Raccourcis** et touche l'onglet **Automatisation** en bas de l'écran.
2. Touche **＋** en haut à droite. (Si tu n'as encore aucune automatisation, touche plutôt le bouton **Créer une automatisation personnelle** ou **Nouvelle automatisation** au milieu de l'écran.)
3. Une liste de déclencheurs s'affiche (Heure de la journée, Alarme, Arrivée, Départ, App…). Touche **Heure de la journée**.
4. Sur l'écran suivant :
   - coche **Heure de la journée** (pas « Lever du soleil ») et règle **07:00** dans la roue ;
   - sous **Répéter**, choisis **Tous les jours** ;
   - plus bas, choisis **Exécuter immédiatement** (et non « Exécuter après confirmation ») ;
   - s'il y a un interrupteur de notification à l'exécution, **désactive-le**.
   Touche **Suivant** en haut à droite.
5. Touche **Nouvelle automatisation vide**.
6. Touche **Ajouter une action**, puis fais l'action Scriptable décrite en **2.4** : **Run Script**, Script = **Cockpit Sync**, Parameter vide, **Show When Run désactivé**.
7. Touche **OK** en haut à droite. L'automatisation apparaît dans la liste avec « Tous les jours à 07:00 ».

Sur une version d'iOS plus ancienne, il n'y a pas « Exécuter immédiatement » à l'étape 4. Après **OK**, rouvre l'automatisation, désactive **Demander avant d'exécuter** et confirme avec **Ne pas demander**.

**Tester** : ouvre l'automatisation et touche **▶︎** en bas à droite de l'éditeur. Rien ne doit s'ouvrir. Une erreur arrive en notification « Cockpit Sync : échec » avec la raison.

### 3.2 À l'ouverture et à la fermeture de Rappels (synchro « à la demande »)

Deux automatisations de plus, pour que Rappels soit à jour dès que tu l'ouvres et que tes cochages partent dès que tu le quittes :

1. **Automatisation › ＋ › App**.
2. Touche **Choisir** à droite de « App », cherche **Rappels**, coche-la, touche **OK**.
3. Coche **Est ouverte** (et seulement elle), choisis **Exécuter immédiatement**, touche **Suivant**.
4. **Nouvelle automatisation vide › Ajouter une action** › **Run Script** › Cockpit Sync, **Parameter** = `pull`, **Show When Run** désactivé. **OK**.
5. Recommence avec **Est fermée** et **Parameter** = `push`.

Au total : 5 automatisations (7:00, 13:00, 19:00, Rappels ouverte, Rappels fermée). Ajoute d'autres heures si tu veux : chaque passage ne coûte que deux requêtes, très loin de la limite gratuite.

### 3.3 Raccourci de capture « Vers Cockpit » (marche même sans réseau)

Ce raccourci écrit dans la liste `Inbox` puis envoie tout de suite. Sans réseau, la capture attend dans Rappels et part au passage suivant.

1. App **Raccourcis**, onglet **Raccourcis**, touche **＋** en haut à droite. Touche le nom en haut (« Nouveau raccourci ») et renomme-le `Vers Cockpit`.
2. **Ajouter une action** › cherche `Demander` › touche **Demander une entrée**. Dans le bloc, touche **Texte** pour vérifier le type (laisse **Texte**), et touche **Invite** pour écrire `Quoi ?`.
3. Cherche `rappel` › touche **Ajouter un nouveau rappel**. Le bloc se lit « Ajouter `Rappel` à `Rappels` » :
   - touche **Rappel** (bleu) puis, dans la barre au-dessus du clavier, la variable **Entrée fournie** ;
   - touche le nom de liste (bleu, souvent « Rappels ») et choisis **Inbox**.
4. Ajoute l'action Scriptable (2.4) : **Run Script** › Cockpit Sync, **Parameter** = `push`, **Show When Run** désactivé.
5. Touche **OK**.
6. Pour l'avoir sous la main : appui long sur le raccourci › **Partager** › **Sur l'écran d'accueil**, ou **Réglages › Bouton Action › Raccourci › Vers Cockpit** sur iPhone 15 Pro et suivants, ou un widget **Raccourcis** sur l'écran d'accueil ou de verrouillage.

Variante encore plus rapide : dicte à Siri « Rappelle-moi de … » avec la liste par défaut réglée sur `Inbox` (**Réglages › Apps › Rappels › Liste par défaut › Inbox**). L'automatisation suivante l'enverra au Cockpit.

---

### 3.4 Notifications, relance et vraie sonnerie (réveil)

**Notifications** : à l'heure de l'échéance, c'est l'app **Rappels** qui te notifie (le rappel est daté avec l'heure). Si la tâche a une relance, Cockpit Sync programme en plus une notification Scriptable « Relance : … » N minutes après. Une tâche cochée (dans Rappels ou dans le Cockpit) perd sa relance. Pour que Scriptable notifie aussi à l'échéance (ancien comportement), remplace `const NOTIFY_AT_DUE = false` par `true` en haut du script ; pour couper ses relances, `const NOTIFY = false`.

**Identifiants** : depuis la V0.5.1, le lien entre un rappel et sa tâche du Cockpit est gardé dans un petit fichier de Scriptable (`cockpit-ids.json`), plus dans les notes du rappel. Au premier passage, les lignes `ccid:…` déjà présentes dans les notes sont retirées automatiquement. Si tu réinstalles Scriptable, rien n'est perdu : un rappel au même titre dans la même liste est reconnu et réutilisé.

**Fils continus** (script V0.23) : un fil en attente a son rappel, à 10 h, 13 h, 16 h ou 19 h selon le fil. Laissé sans réponse, il reste en retard et resonne le lendemain à la même heure. Pour qu'il s'affiche sur l'écran verrouillé même en mode Concentration : Réglages de l'iPhone › Notifications › Rappels, active **Écran verrouillé** et les notifications urgentes (« Time Sensitive »).

**Sonnerie type réveil** : seules les alarmes de l'app **Horloge** sonnent vraiment. Le script ne peut pas les créer lui-même, mais il donne la liste à un Raccourci. Transforme tes 3 automatisations horaires (7:00, 13:00, 19:00) ainsi :

1. Ouvre l'automatisation, touche l'action **Run Script** et mets **Parameter** = `alarmes`.
2. Sous l'action, **Ajouter une action** (ou la barre de recherche en bas), tape `Répéter` et choisis **Répéter avec chaque élément**. Vérifie que le bloc dit « Répéter avec chaque élément de **Résultat du script** » (sinon touche le mot bleu et choisis cette variable).
3. Glisse dans la boucle (entre « Répéter » et « Terminer la répétition ») l'action **Obtenir la valeur du dictionnaire** : « Obtenir la **Valeur** pour **heure** dans **Élément de répétition** ». Tape `heure` dans le champ clé.
4. Juste après, toujours dans la boucle, cherche `alarme` et ajoute **Créer une alarme** (app Horloge). Touche le champ de l'heure et choisis la variable **Valeur du dictionnaire**. Dans **Afficher plus**, le libellé peut rester vide ou recevoir une seconde **Obtenir la valeur du dictionnaire** avec la clé `libelle`.
5. **OK**.

Le script ne renvoie que les sonneries des 24 prochaines heures, chacune une seule fois. Les alarmes passées restent désactivées dans Horloge : tu peux les supprimer de temps en temps.

Sur iOS 26.2 ou plus, l'option **Urgent** d'un rappel (à activer à la main dans Rappels) fait aussi sonner comme un réveil.

---

### 3.5 Ton agenda dans le Cockpit (V0.6)

La nouvelle version de « Cockpit Sync » envoie aussi les événements de ton calendrier pour les 14 prochains jours (lecture seule, seulement quand ils changent ; anniversaires et jours fériés ignorés). Le Cockpit les affiche dans l'agenda (en vert, 📅), et « organise ma journée » ou « trouve-moi 1 h » évitent tes rendez-vous.

1. Recolle le script (section 2.2).
2. Lance-le une fois depuis Scriptable : iOS demande l'accès au **Calendrier**, touche **Autoriser l'accès complet**.
   La fenêtre **Synchro faite ✓** a maintenant une ligne **Agenda : …** et finit par **Script V0.7**. Sans ces deux lignes, c'est encore l'ancien script : recolle-le.
   Si elle dit « pas d'accès au Calendrier » sans que iOS ait rien demandé (accès refusé un jour, ou « Ajout seulement ») : **Réglages** de l'iPhone › **Apps** › **Scriptable** › **Calendriers** › **Accès complet**, puis relance.
3. Pour ne rien envoyer : en haut du script, remplace `const CALENDAR = true` par `false`. Pour ignorer un calendrier : ajoute son nom dans `CAL_SKIP`.

### 3.5 bis Tes documents dans l'app Fichiers (V0.74)

Avec **Cockpit Sync V0.25**, tes documents sont aussi dans **Fichiers › iCloud Drive › Scriptable › Cockpit**, rangés par genre (Billets, Voyages, Factures…). Ils s'ouvrent sans réseau et ne prennent pas de place en plus dans le Cockpit.

1. Remplace le script par la nouvelle version (section 2.2), puis lance-le une fois dans Scriptable.
2. La fenêtre **Synchro faite ✓** finit par **Script V0.25** et dit combien de documents ont été rangés. S'il en reste, ils arrivent aux passages suivants : 15 au plus à la fois.
3. Pour les avoir à coup sûr en avion : dans Fichiers, appui long sur le dossier **Cockpit** › **Conserver le téléchargement** (iCloud peut sinon retirer de l'iPhone un fichier ancien).

Dans l'autre sens, dépose n'importe quel fichier dans **À ranger** : au passage suivant, il part dans Documents du Cockpit, et l'original va dans **À ranger › Envoyés**.

À savoir :
- **Rien n'est effacé.** Un document supprimé du Cockpit va dans **Retirés**. Un fichier que tu effaces ou déplaces dans Fichiers n'est pas remis, et reste dans le Cockpit.
- Un document arrive ici après sa copie automatique (Réglages › Données) : souvent au passage suivant, plus tard s'il y en a beaucoup.
- Les documents de plus de 15 Mo restent seulement dans le Cockpit.
- Les documents verrouillés y sont aussi : le verrou empêche l'IA de les lire, pas toi. Ils sont alors dans ton iCloud.
- Pour ne pas avoir ce dossier : en haut du script, remplace `const FOLDER = true` par `false`.

### 3.6 Widget d'écran d'accueil (V0.6)

Le Cockpit dépose un petit résumé du jour (focus, prochains rendez-vous, retards, Inbox, séries) dans la boîte aux lettres à chaque synchro. Le script **Cockpit Widget** l'affiche.

1. Ouvre [le script](https://raw.githubusercontent.com/Clemarch/Clem_CommandCenter/main/scriptable/Cockpit%20Widget.js), sélectionne tout, copie.
2. Scriptable › **+** › colle › touche le titre en haut et nomme-le **Cockpit Widget** › **OK**.
3. Lance-le une fois dans Scriptable : il affiche l'aperçu (sinon il dit quoi faire).
4. Écran d'accueil › appui long sur un espace vide › **+** (en haut à gauche) › cherche **Scriptable** › taille **moyenne** › **Ajouter le widget**.
5. Appui long sur le widget › **Modifier le widget** › **Script** : **Cockpit Widget**. « When Interacting » : **Open URL** (le lien est déjà réglé).

Il utilise l'adresse et la clé enregistrées par Cockpit Sync. iOS le rafraîchit de lui-même (environ toutes les 15 à 30 minutes). Il existe aussi en petite taille et sur l'écran verrouillé ([guide](ECRAN_VERROUILLE.md)).

### 3.7 Briefing du matin (notification)

Au premier passage de Cockpit Sync entre 5 h et 11 h (par exemple l'automatisation de 7:00), une notification « Ta journée » résume le premier rendez-vous, le focus et les retards, une fois par jour. Elle utilise le résumé que le Cockpit dépose pour le widget : ouvre le Cockpit au moins une fois la veille. Pour l'éteindre : `const MORNING = false` en haut du script.

Pour capturer sans passer par Rappels (feuille de partage avec photos, captures, e-mails et vocaux, toucher le dos, raccourci direct) : voir [Capturer partout](CAPTURER_PARTOUT.md).

### 3.8 Mode focus : bloquer les autres apps (V0.9, revu en V0.13)

Une app web ne peut pas bloquer d'autres apps. Le vrai verrou (Temps d'écran) est réservé aux apps natives. Le montage ci-dessous s'en approche : pendant une session de focus lancée depuis le Cockpit, toute app hors de ta **liste autorisée** te renvoie à l'écran d'accueil, avec une notification « Encore 12 min sur Impôts ». Réglages, Raccourcis, Scriptable, Téléphone et Horloge restent toujours ouverts. Tu peux couper le mode toi-même : c'est une barrière, pas une prison.

La liste autorisée se règle dans le Cockpit (bouton **Focus** de l'accueil ou d'une tâche) ou à la voix : « pendant le focus, autorise WhatsApp et Spotify », « interdis YouTube », « pendant le focus, n'autorise que Messages et Plans ».

**A. Le script (2 minutes)**
1. Ouvre [Cockpit Focus.js](https://raw.githubusercontent.com/Clemarch/Clem_CommandCenter/main/scriptable/Cockpit%20Focus.js), sélectionne tout, copie.
2. Scriptable › **+** › colle › nomme-le exactement `Cockpit Focus`.
3. Touche sa carte : la fenêtre dit « Pas de focus en cours » et la liste autorisée. Il utilise l'adresse et la clé de Cockpit Sync.

**B. Le mode de concentration « Cockpit » (2 minutes)**
1. **Réglages** › **Concentration** › **+** › **Personnalisé** › nom `Cockpit` (icône au choix). Choisis qui peut te notifier pendant le focus.
2. App **Raccourcis** › **+** › nomme le raccourci exactement `Focus Cockpit`.
3. Touche le bloc **Recevoir** en haut (« Recevoir *Apps et 18 de plus* depuis *Nulle part* ») : **désélectionne tout** et ne garde que **Texte**. Sans ça, iOS ne propose que « possède n'importe quelle valeur » et pas « est ». Laisse « S'il n'y a aucune entrée : Continuer ».
   Puis action **Si** : *Entrée du raccourci* **est** `0` (touche « possède n'importe quelle valeur » pour choisir **est**, puis tape `0`).
   - Dans le **Si** : action **Définir la concentration** › **Désactiver** › *Cockpit*.
   - Dans le **Sinon** : action **Ajuster la date** › **Ajouter** *Entrée du raccourci* **minutes** à *Date actuelle*, puis **Définir la concentration** › **Activer** › *Cockpit* › **Jusqu'à** › **Heure** › *Date ajustée*.
4. Dans le Cockpit, bouton **Focus** › active « Activer aussi le mode de concentration iOS ». Au lancement d'une session, le Cockpit ouvre ce raccourci ; reviens ensuite dans le Cockpit (flèche en haut à gauche).

**C. L'automatisation qui renvoie à l'écran d'accueil (3 minutes)**
1. **Raccourcis** › onglet **Automatisation** › **+** › **App**.
2. **Choisir** : coche toutes les apps qui peuvent te distraire, y compris celles que tu autoriseras parfois (la liste autorisée fait le tri). Laisse **Est ouverte** coché. **Exécuter immédiatement**, et désactive **M'avertir lors de l'exécution**. **Suivant** › **Nouvelle automatisation vide**.
3. Action **Obtenir la concentration actuelle**, puis **Si** *Concentration actuelle* **est** `Cockpit`.
4. Dans le **Si** : action **Obtenir l'app actuelle**, puis action Scriptable **Run Script** : Script = **Cockpit Focus**, Parameter = *App actuelle* (touche la variable › **Nom**), **Show When Run** désactivé.
5. Toujours dans le **Si** : un second **Si** *Résultat* (la sortie de Run Script) **est** `bloquer` › action **Aller à l'écran d'accueil**.
6. **OK**.

Sans le mode « Cockpit » (partie B), saute l'étape 3 : le script vérifie alors à chaque ouverture d'app s'il y a une session (une demi-seconde, sans effet hors focus).

**Plan B** : si l'action « Obtenir l'app actuelle » n'existe pas sur ton iPhone, mets `*` comme Parameter. Pendant le focus, toutes les apps cochées en C2 sont alors bloquées. Ta liste autorisée, ce sont simplement les apps non cochées, et les réglages à la voix n'ont plus d'effet.

Chaque session est mesurée (minutes prévues et réelles). Une session de 5 minutes ou plus sur un fil continu compte comme une séance.

**D. Le bouton Focus de l'écran verrouillé (V0.11, 2 minutes)**

Un seul bouton lance le focus ou l'arrête, sans ouvrir le Cockpit. Le blocage marche tout de suite, et le Cockpit compte la session à sa prochaine ouverture.

1. **Raccourcis** › **+** › nomme-le `Bouton Focus`.
2. Action Scriptable **Run Script** : Script = **Cockpit Focus**, Parameter = `focus:bascule`, **Show When Run** désactivé.
3. Action **Exécuter le raccourci** › **Focus Cockpit** (partie B), avec en entrée le *Résultat* de Run Script. Saute cette étape sans le mode « Cockpit ».
4. Mets **Bouton Focus** sur l'écran verrouillé et dans le Centre de contrôle ([Capturer partout §6](CAPTURER_PARTOUT.md)), ou sur le toucher du dos.

Le premier appui lance un focus de la durée de ton dernier focus, avec ta liste autorisée. Le suivant l'arrête. Pour un profil, fais un raccourci par profil, avec en Parameter `focus:lecture`, `focus:admin` ou `focus:travail 40`. `focus:stop` arrête toujours.

**Profils et exceptions**
- Profils : la feuille Focus du Cockpit propose **Pomodoro** (4 × 25 min, pauses de 5 min, Musique), **Travail profond** (50 min, Musique), **Admin** (25 min, Mail, Messages, Safari, Calendrier, Fichiers) et **Lecture** (30 min, Livres, Kindle, Musique). Règle une durée, un enchaînement et des apps, puis **Garder** pour en faire un profil. **Modifier** : touche un profil pour le reprendre et le changer (garde-le sous le même nom), ✕ pour le supprimer. À la voix : « focus lecture », « pomodoro », « 3 pomodoros sur le rapport », « crée un profil sport de 45 min avec Musique et Strava », « enregistre ce focus comme profil écriture », « supprime le profil sport ».
- Exception courte : « autorise Instagram 2 min ». L'app passe 2 minutes, puis elle est de nouveau bloquée. La liste ne change pas.
- **Pendant un focus** (V0.15), la feuille Focus a un bloc **Permises pendant ce focus** : tape l'app, puis **2 min**, **10 min** ou **Jusqu'à la fin**. Ça ne vaut que pour la session en cours. Touche une pastille pour rebloquer l'app. Le champ « Apps autorisées » plus bas règle le **prochain** focus.
- Avec le script Cockpit Focus **V0.14**, une exception compte tout de suite : avant de bloquer, le script relit toujours la boîte aux lettres. Avec V0.13, il fallait attendre jusqu'à une minute.

**E. Pomodoros, prolonger, arrêt à l'heure (V0.13)**
- **Enchaîner** (feuille Focus) : 2, 3 ou 4 séances avec une pause de 5, 10 ou 15 min. Pendant la pause, toutes les apps sont permises ; la séance suivante rebloque toute seule. Le bandeau montre « Séance 2/4 » ou « Pause · reprise à 10:55 ».
- **+5** dans le bandeau, ou « +10 min », « encore 5 minutes » à Jarvis : prolonge la séance en cours.
- **À l'heure, même Cockpit fermé** : avec le script Cockpit Focus **V0.13**, les fins de séance, de pause et du focus arrivent en notification à la bonne heure. Le script les programme dès qu'il tourne une fois après le lancement (à l'ouverture d'une app, ou par le bouton de l'écran verrouillé). Le blocage s'arrête de lui-même à l'heure, et le Cockpit compte la session à sa prochaine ouverture.
- Sans durée (« focus », bouton « Sur mesure »), le Cockpit reprend ta dernière durée.
- **Bilan** : en haut de la feuille Focus, les 7 derniers jours (barres par jour, total, jours d'affilée, sujet principal). À Jarvis : « combien de focus cette semaine ? ».
- Le bouton de l'écran verrouillé lance aussi un profil à pomodoros (`focus:pomodoro`) ; le mode de concentration iOS dure alors tout l'enchaînement.

## 3 bis. Sans Scriptable : les anciens Raccourcis

Possible mais beaucoup plus long à construire (30 blocs). Les trois Raccourcis du [pont Rappels](IOS_REMINDERS_BRIDGE.md) gardent leur logique ; remplace « Obtenir le presse-papiers » par **Obtenir le contenu de l'URL** (`<adresse>/box/to-reminders?key=<clé>`, méthode GET) et « Copier dans le presse-papiers » par **Obtenir le contenu de l'URL** (`<adresse>/box/to-cockpit?key=<clé>`, touche **Afficher plus**, **Méthode** POST, **Corps de la requête** Fichier, Fichier = le texte). Après le GET, acquitte avec **Correspondre au texte** `#cursor:(\d+)`, **Obtenir le groupe à l'index** 1, puis un POST sur `<adresse>/box/to-reminders/ack?upto=<groupe>&key=<clé>`. Les noms de listes sont ceux du tableau 2.0 ; ignore les lignes qui commencent par `#`.

---

## 4. Dépannage

| Symptôme | Cause probable |
|---|---|
| Réglages › Données affiche « Clé refusée » | La clé du Cockpit ou d'un Raccourci diffère du secret `TOKEN` du Worker. |
| « Adresse injoignable » | Adresse mal copiée, ou `/health` ajouté à la fin. |
| « Boîte aux lettres : erreur 500 » | La liaison D1 `DB` ou le secret `TOKEN` manque : vérifie l'onglet Bindings (méthode A, étape 4) et le secret (étape 6). |
| `/health` affiche « Hello World! » | Le code de la boîte aux lettres n'est pas encore déployé : vérifie l'étape 3 (Settings › Build › Git repository doit afficher `Clem_CommandCenter`) puis l'étape 4 (un build vert dans Deployments). Un build ne part qu'au changement suivant sur `main`. |
| Build rouge dans Deployments | Le nom du Worker doit être exactement `cockpit-mailbox` et le Root directory `worker`. Ouvre le build pour lire l'erreur, ou envoie-moi une capture. |
| Rien n'arrive dans Rappels | Lance **Cockpit Sync** à la main dans Scriptable (touche la carte) : la fenêtre affiche le résultat ou l'erreur. Les automatisations n'affichent rien, sauf une notification en cas d'échec. |
| « 0 envoyé(s) au Cockpit » alors qu'un rappel attend dans `Inbox` | Lis la ligne « Listes suivies » du résultat : `Inbox (0)` veut dire que le script ne voit pas ta liste (nom trop différent, ou rappel dans une autre liste, souvent la liste par défaut de Siri). Un rappel déjà envoyé est coché dans Rappels et apparaît dans le Cockpit, sur l'accueil, carte « N à trier dans l'Inbox ». |
| Une liste `Inbox` ou `Tâches` en double apparaît | Le nom de ta liste diffère d'un caractère (accent, majuscule, espace). Renomme la tienne exactement comme dans le tableau 2.0, déplace les rappels et supprime le doublon. |
| Une nouvelle liste du Cockpit n'arrive pas | Elle doit être marquée « miroir Rappels » dans le Cockpit. Elle apparaît au passage suivant de Cockpit Sync. |
| Pas de ligne « Agenda » ni « Script V0.7 » dans la fenêtre | L'ancien script tourne encore : recolle-le (2.2), à la place de l'ancien, sous le même nom `Cockpit Sync`. |
| « Agenda : pas d'accès au Calendrier » | Réglages de l'iPhone › Apps › Scriptable › Calendriers › **Accès complet**. |
| Le focus ne bloque rien | Lance **Cockpit Focus** dans Scriptable : il doit dire « Focus en cours ». Sinon, ouvre le Cockpit (il dépose la session dans la boîte aux lettres) et vérifie la synchro. Puis vérifie l'automatisation (3.8 C) : « Exécuter immédiatement », et le nom exact `Cockpit` du mode de concentration. |
| Le Cockpit apparaît deux fois dans les apps de la concentration ou de l'automatisation | Il est installé deux fois sur l'écran d'accueil (deux « Sur l'écran d'accueil », par exemple avant et après une mise à jour). Pour iOS, chaque installation est une app à part, avec ses propres données. Ouvre les deux : garde celle qui a tes tâches, supprime l'autre (appui long › Supprimer l'app). En attendant, coche les deux, ça ne gêne rien. |
| Dans « Focus Cockpit », pas de choix « est » après *Entrée du raccourci* | Le raccourci accepte « Apps et 18 de plus » : limite **Recevoir** à **Texte** (3.8 B, étape 3). |
| « Casier plein » | Plus de 500 dépôts en attente : ouvre le Cockpit, il relève tout. |

## 5. Ce que fait le Worker (référence)

| Requête | Effet |
|---|---|
| `GET /health` | Test, sans clé |
| `POST /box/to-cockpit` | Dépose un texte : paquet `COCKPIT/1 TO_COCKPIT` ou texte libre (une capture) |
| `POST /box/to-reminders?replace=1` | Le Cockpit remplace son paquet `COCKPIT/1 TO_REMINDERS` |
| `GET /box/<casier>` | Relève en texte, dernière ligne `#cursor:<n>` (`?format=json` pour le Cockpit) |
| `POST /box/<casier>/ack?upto=<n>` | Efface ce qui a été relevé |
| `POST /box/widget?replace=1`, `POST /box/focus?replace=1` | Le Cockpit dépose le résumé du jour (widget) et l'état du focus (script Cockpit Focus) |
| `POST /capture` | Feuille de partage « Vers Cockpit » : formulaire `consigne`, `texte`, fichiers images ou audio. Images lues (Groq vision), vocaux transcrits, le tout déposé dans `to-cockpit` ([Capturer partout](CAPTURER_PARTOUT.md)) |

Clé : en-tête `Authorization: Bearer <clé>` ou paramètre `?key=<clé>`.
