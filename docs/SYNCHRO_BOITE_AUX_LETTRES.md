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

1. **Compte** : crée un compte gratuit sur [dash.cloudflare.com](https://dash.cloudflare.com/sign-up). Aucune carte bancaire n'est demandée.
2. **Worker** : si tu as déjà créé `cockpit-mailbox` avec « Hello World », garde-le. Sinon : **Compute (Workers) › Workers & Pages › Create › Start with Hello World**, nom `cockpit-mailbox` (exactement), **Deploy**.
3. **Brancher GitHub** : ouvre le Worker › **Settings › Build › Git repository › Connect**. Choisis **GitHub**, autorise l'app Cloudflare sur le seul dépôt `Clem_CommandCenter`, puis sélectionne ce dépôt.
4. **Réglages du build** (même écran) :
   - **Branch** : `main`
   - **Build command** : laisser vide
   - **Deploy command** : `npx wrangler deploy`
   - **Root directory** (ou *Path*) : `worker`

   Enregistre. Cloudflare lance un premier déploiement ; sinon, il partira au prochain changement sur `main`.
5. **Vérifier** : onglet **Deployments** du Worker, le dernier build doit être vert. La base D1 est **créée et liée automatiquement** (liaison `DB`), rien à recopier. Une base `cockpit-mailbox` créée à la main auparavant ne sert plus : tu peux la supprimer.
6. **Clé secrète** : crée une clé de 20 caractères ou plus. Le plus simple : app **Mots de passe › ＋ › Nouveau mot de passe**, nom « Cockpit boîte aux lettres », garde le mot de passe fort proposé. Puis dans le Worker : **Settings › Variables and Secrets › Add**, type **Secret**, nom `TOKEN`, valeur = ta clé (ici, le collage se fait dans un champ normal et fonctionne). Les déploiements suivants ne l'effacent pas.
7. **Test** : ouvre `https://cockpit-mailbox.<ton-sous-domaine>.workers.dev/health` dans Safari. Tu dois lire `ok cockpit-mailbox 1`. L'adresse exacte est affichée en haut de la page du Worker.
8. **Cockpit** : ouvre l'app depuis son icône › **Réglages › Synchro automatique**. Colle l'adresse (sans `/health`) et la clé, puis **Tester et activer**.

Bonus : chaque mise à jour du Worker publiée sur GitHub se déploie toute seule.

### Méthode B : coller le code (plus simple depuis un ordinateur)

1. Crée la base : **Storage & Databases › D1 SQL Database › Create**, nom `cockpit-mailbox`.
2. Crée le Worker « Hello World » `cockpit-mailbox`, touche **Edit code**, efface tout et colle le contenu de [`worker/mailbox.js`](../worker/mailbox.js) (bouton *Raw* sur GitHub, puis tout sélectionner), puis **Deploy**. Sur iPhone, si le menu de l'éditeur refuse de coller, essaie un appui long dans la zone de code puis **Coller** dans la bulle d'iOS.
3. Lie la base : **Settings › Bindings › Add › D1 database**, *Variable name* `DB`, base `cockpit-mailbox`.
4. Puis les étapes 6 à 8 de la méthode A.

> En ligne de commande : `npx wrangler deploy` dans `worker/`, puis `npx wrangler secret put TOKEN`.

---

## 2. Adapter les Raccourcis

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
| Heure de la journée · 7:00 · tous les jours | Synchro Cockpit |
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
| « Boîte aux lettres : erreur 500 » | La liaison D1 `DB` ou le secret `TOKEN` manque : vérifie l'onglet Deployments (méthode A, étape 5) et le secret (étape 6). |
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
