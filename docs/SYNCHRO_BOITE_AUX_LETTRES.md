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
- Le copier-coller (Réglages › Pont app Rappels) reste disponible en secours.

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

1. Ouvre le Cockpit **depuis son icône** (pas dans Safari) › **Réglages** › **Synchro automatique**.
2. **Adresse** : celle du Worker, **sans** `/health`. **Clé** : appui long › Coller (le presse-papier contient encore la clé).
3. Touche **Tester et activer**. Le message « Synchro active » confirme. « Boîte aux lettres : erreur 500 » veut dire qu'il manque la base (étape 4) ou la clé (étape 6) ; « Clé refusée » que la clé diffère de celle du Worker.

Bonus : chaque mise à jour de la boîte aux lettres publiée sur GitHub se déploie ensuite toute seule.

### Méthode B : coller le code (plus simple depuis un ordinateur)

1. Crée la base : **Storage & Databases › D1 SQL Database › Create**, nom `cockpit-mailbox`.
2. Crée le Worker « Hello World » `cockpit-mailbox`, touche **Edit code**, efface tout et colle le contenu de [`worker/mailbox.js`](../worker/mailbox.js) (bouton *Raw* sur GitHub, puis tout sélectionner), puis **Deploy**. Sur iPhone, si le menu de l'éditeur refuse de coller, essaie un appui long dans la zone de code puis **Coller** dans la bulle d'iOS.
3. Lie la base : **Settings › Bindings › Add › D1 database**, *Variable name* `DB`, base `cockpit-mailbox`.
4. Puis les étapes 5 à 8 de la méthode A.

> En ligne de commande : `npx wrangler deploy` dans `worker/`, puis `npx wrangler secret put TOKEN`.

---

## 2. Côté Rappels : le script « Cockpit Sync » (recommandé)

Un seul script de l'app gratuite **Scriptable** fait tout l'échange avec Rappels, dans les deux sens : [`scriptable/Cockpit Sync.js`](../scriptable/Cockpit%20Sync.js). Les Raccourcis n'ont plus qu'une action chacun.

1. **Installer Scriptable** depuis l'App Store (gratuit), l'ouvrir une fois (il crée son dossier dans iCloud Drive).
2. **Mettre le script dans Scriptable** : ouvre le fichier `Cockpit Sync.js` (pièce jointe dans le fil du projet, ou sur GitHub), touche **Partager › Enregistrer dans Fichiers › iCloud Drive › Scriptable › Enregistrer**. Il apparaît dans Scriptable sous le nom « Cockpit Sync ».
3. **Premier lancement** : dans Scriptable, touche **Cockpit Sync**. Il demande l'adresse du Worker (sans `/health`) et la clé `TOKEN`, puis les autorisations d'accès à Rappels et aux notifications : accepte. Il crée la liste `Cockpit · Inbox` s'il le faut et affiche « Synchro faite ✓ ».
4. **Automatisations** (section 3) : action **Scriptable › Run Script** (« Exécuter le script »), script **Cockpit Sync**.

Paramètre facultatif de l'action : `push` (seulement Rappels → Cockpit), `pull` (seulement Cockpit → Rappels), `reglages` (changer l'adresse ou la clé). Sans paramètre : les deux sens.

### Raccourci de capture « Vers Cockpit » (3 actions, sans Scriptable)

1. **Demander une entrée** : type Texte, question « Quoi ? ».
2. **Obtenir le contenu de l'URL** : URL `https://cockpit-mailbox.<ton-compte>.workers.dev/box/to-cockpit?key=<ta clé>` ; **Afficher plus** › Méthode **POST** › Corps de la requête **Fichier** › Fichier = *Entrée fournie*.
3. **Afficher la notification** : « Capturé ✓ ».

La capture arrive dans le Cockpit à sa prochaine ouverture. Sans réseau, le Raccourci échoue : utilise alors la commande « Nouveau rappel » (liste par défaut `Cockpit · Inbox`), que Cockpit Sync rapatriera.

---

## 2 bis. Alternative sans Scriptable : adapter les Raccourcis


Les trois Raccourcis du [pont Rappels](IOS_REMINDERS_BRIDGE.md) gardent leur logique ; seules l'entrée et la sortie changent. Dans chacun, ajoute en tête deux actions **Texte** :

- `Adresse` : `https://cockpit-mailbox.<ton-sous-domaine>.workers.dev`
- `Clé` : ta clé secrète

Chaque appel à la boîte aux lettres est une action **Obtenir le contenu de l'URL** (*contenu URL*) : touche la flèche pour déplier, puis
- **Méthode** : GET ou POST selon le cas ;
- **En-têtes** : `Authorization` = `Bearer ` suivi de la variable `Clé` (avec l'espace) ;
- **Corps de la requête** (pour POST) : **Fichier**, puis choisis la variable texte à envoyer.

### B. « Cockpit → Rappels »

1. Remplace **Obtenir le presse-papiers** par **Obtenir le contenu de l'URL** : `Adresse` + `/box/to-reminders`, méthode **GET**.
2. Les étapes 2 et 3 (séparer, répéter, créer ou modifier les rappels) ne changent pas : la dernière ligne `#cursor:…` est ignorée comme l'en-tête.
3. À la fin, ajoute :
   1. **Correspondre au texte** : expression `#cursor:(\d+)` sur le *Contenu de l'URL* de l'étape 1.
   2. **Obtenir le groupe à l'index** 1.
   3. **Obtenir le contenu de l'URL** : `Adresse` + `/box/to-reminders/ack?upto=` + *Groupe*, méthode **POST**.
4. Supprime la notification finale (une automatisation n'en a pas besoin).

Si le Raccourci s'arrête en route (réseau coupé), rien n'est acquitté : tout repart au passage suivant, sans doublon grâce aux `ccid`.

### C. « Rappels → Cockpit »

1. Les étapes 1 à 6 ne changent pas.
2. Juste avant l'étape 6, ajoute : **Si** `Lignes` **n'a aucune valeur** › **Arrêter ce raccourci**.
3. Remplace **Copier dans le presse-papiers** par **Obtenir le contenu de l'URL** : `Adresse` + `/box/to-cockpit`, méthode **POST**, corps **Fichier** = le texte final (`Paquet` + lignes).
4. L'étape 8 (marquer l'Inbox comme terminée) reste après l'envoi : si l'envoi échoue, le Raccourci s'arrête avant et rien n'est perdu.
5. Supprime la notification « Ouvre le Cockpit… ».

### A. « Vers Cockpit » (capture)

Garde-le tel quel (il écrit dans `Cockpit · Inbox`, ce qui marche même sans réseau) et ajoute une dernière action : **Exécuter le raccourci** › « Rappels → Cockpit ». Avec du réseau, la capture est dans la boîte aux lettres dans la seconde ; sans réseau, elle partira au prochain passage.

### D. Nouveau : « Synchro Cockpit »

Deux actions : **Exécuter le raccourci** « Rappels → Cockpit », puis **Exécuter le raccourci** « Cockpit → Rappels ». C'est lui que lancent les automatisations horaires.

Dans chaque Raccourci : **ⓘ › Confidentialité › Autoriser l'exécution lorsque verrouillé**.

---

## 3. Automatisations

App **Raccourcis › Automatisation › ＋**. Pour chacune : **Exécuter immédiatement**, et désactive **Avertir lors de l'exécution**.

| Déclencheur | Raccourci |
|---|---|
| Heure de la journée · 7:00 · tous les jours | Synchro Cockpit (ou directement Scriptable › Cockpit Sync) |
| Heure de la journée · 13:00 | Synchro Cockpit |
| Heure de la journée · 19:00 | Synchro Cockpit |
| App · Rappels · **Est ouverte** | Cockpit → Rappels |
| App · Rappels · **Est fermée** | Rappels → Cockpit |

Ajoute d'autres heures si tu veux des relances plus fraîches : chaque passage coûte deux requêtes.

---

## 4. Dépannage

| Symptôme | Cause probable |
|---|---|
| Réglages › Synchro affiche « Clé refusée » | La clé du Cockpit ou d'un Raccourci diffère du secret `TOKEN` du Worker. |
| « Adresse injoignable » | Adresse mal copiée, ou `/health` ajouté à la fin. |
| « Boîte aux lettres : erreur 500 » | La liaison D1 `DB` ou le secret `TOKEN` manque : vérifie l'onglet Bindings (méthode A, étape 4) et le secret (étape 6). |
| `/health` affiche « Hello World! » | Le code de la boîte aux lettres n'est pas encore déployé : vérifie l'étape 3 (Settings › Build › Git repository doit afficher `Clem_CommandCenter`) puis l'étape 4 (un build vert dans Deployments). Un build ne part qu'au changement suivant sur `main`. |
| Build rouge dans Deployments | Le nom du Worker doit être exactement `cockpit-mailbox` et le Root directory `worker`. Ouvre le build pour lire l'erreur, ou envoie-moi une capture. |
| Rien n'arrive dans Rappels | Lance « Cockpit → Rappels » à la main depuis Raccourcis pour voir l'erreur. Les automatisations n'affichent rien. |
| « Casier plein » | Plus de 500 dépôts en attente : ouvre le Cockpit, il relève tout. |

## 5. Ce que fait le Worker (référence)

| Requête | Effet |
|---|---|
| `GET /health` | Test, sans clé |
| `POST /box/to-cockpit` | Dépose un texte : paquet `COCKPIT/1 TO_COCKPIT` ou texte libre (une capture) |
| `POST /box/to-reminders?replace=1` | Le Cockpit remplace son paquet `COCKPIT/1 TO_REMINDERS` |
| `GET /box/<casier>` | Relève en texte, dernière ligne `#cursor:<n>` (`?format=json` pour le Cockpit) |
| `POST /box/<casier>/ack?upto=<n>` | Efface ce qui a été relevé |

Clé : en-tête `Authorization: Bearer <clé>` ou paramètre `?key=<clé>`.
