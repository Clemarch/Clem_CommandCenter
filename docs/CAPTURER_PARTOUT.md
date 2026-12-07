# Capturer partout (V0.10)

Une tâche, une note ou une commande Jarvis en 2 secondes, depuis l'iPhone verrouillé, l'Apple Watch, le Mac, la feuille de partage ou Telegram. Tout arrive dans le casier `to-cockpit` de ta [boîte aux lettres](SYNCHRO_BOITE_AUX_LETTRES.md). Le Cockpit l'exécute ou le range à sa prochaine ouverture, et toutes les 5 minutes quand il est ouvert. Rien ne passe plus par l'app Rappels.

Prérequis : la boîte aux lettres installée (adresse `https://cockpit-mailbox.<ton-compte>.workers.dev` et clé secrète).

| Interface | Ce que ça fait | Mise en place |
| --- | --- | --- |
| Raccourci « Jarvis » direct | Tu dictes, la phrase part au Cockpit (même écran verrouillé, montre, CarPlay, Mac). | 3 min (§1) |
| Feuille de partage « Vers Cockpit » | Lien, texte ou capture d'écran depuis n'importe quelle app ; le texte des images est lu sur l'iPhone. | 3 min (§2) |
| Bot Telegram « Jarvis » | Texte et vocaux depuis le téléphone, le Mac ou le web ; « j'ai quoi aujourd'hui ? » répond tout de suite. | 5 min (§3) |
| Accès rapides | Centre de contrôle, écran verrouillé, toucher le dos, Apple Watch, barre des menus du Mac. | 2 min (§4) |

## 1. Raccourci « Jarvis » direct (remplace la version Rappels)

1. App **Raccourcis** › ouvre ton raccourci **Jarvis** (ou **＋** pour un nouveau, nommé `Jarvis`).
2. Supprime l'action « Ajouter un nouveau rappel ».
3. Garde **Dicter le texte** (langue Français, arrêter l'écoute après une pause).
4. Ajoute l'action **Texte** et écris `Jarvis ` puis insère la variable *Texte dicté*.
5. Ajoute **Obtenir le contenu de l'URL** :
   - URL : `https://cockpit-mailbox.<ton-compte>.workers.dev/box/to-cockpit` ;
   - touche **Afficher plus** › **Méthode** : `POST` ;
   - **En-têtes** › **Ajouter un nouvel en-tête** : clé `Authorization`, valeur `Bearer ` suivi de ta clé secrète ;
   - **Corps de la requête** : **Fichier**, Fichier = la variable *Texte*.
6. Ajoute **Énoncer le texte** : « C'est noté » (facultatif).

Le raccourci contient ta clé : ne le partage pas. Sans réseau, la phrase est perdue. Garde l'ancienne version (Rappels) sous un autre nom si tu veux une capture hors ligne.

Tout ce que Jarvis comprend marche : « ajoute du pain aux courses », « appeler le plombier demain 18h », « note : le code est 1234 », « non, c'est un fil », « focus 30 min sur les impôts ». Une question (« j'ai quoi demain ? ») ouvre la réponse dans le Cockpit.

## 2. Feuille de partage « Vers Cockpit »

1. **Raccourcis** › **＋** › nomme-le `Vers Cockpit`.
2. Touche **ⓘ** (Détails) › active **Afficher dans la feuille de partage**. Types acceptés : **URL**, **Texte**, **Images**, **Pages web Safari**.
3. Actions :
   1. **Obtenir le type** de *Entrée du raccourci*.
   2. **Si** *Type* **contient** `Image` :
      - **Extraire le texte de l'image** depuis *Entrée du raccourci* (la lecture se fait sur l'iPhone, gratuite) ;
      - **Texte** : `Partage photo : ` puis *Texte de l'image*.
   3. **Sinon** : **Texte** : *Entrée du raccourci*.
   4. **Fin si**, puis **Obtenir le contenu de l'URL**, réglé comme au §1 (POST, en-tête Authorization, corps = *Si le résultat*).
   5. **Afficher la notification** « Envoyé au Cockpit ».

Utilisation : dans Safari, Photos, Mail, WhatsApp… touche **Partager** › **Vers Cockpit**. Le Cockpit range seul ce qui est clair. Une facture avec « à payer avant le 15 » devient une tâche datée. Un lien attend dans l'Inbox, avec le domaine reconnu. Le reste attend aussi dans l'Inbox, ou passe par l'IA si elle est activée.

Pour forcer une commande, commence le texte partagé par `Jarvis ` (par exemple un mail copié « Jarvis note : … »).

## 3. Bot Telegram « Jarvis » (gratuit)

1. Dans Telegram, ouvre **@BotFather** › `/newbot`. Nom : `Jarvis Cockpit`. Identifiant : ce que tu veux, finissant par `bot`. Il te donne un **jeton** (`123456:ABC…`) : copie-le.
2. Cloudflare › **Workers & Pages** › `cockpit-mailbox` › **Settings** › **Variables and Secrets** › **Add** › type **Secret**, nom `TG_TOKEN`, valeur = le jeton › **Deploy**.
3. Cockpit › **Réglages** › **Synchro automatique** › **Brancher le bot Telegram**. La réponse affiche `/start 123456`.
4. Dans Telegram, ouvre ton bot et envoie exactement ce `/start 123456`. Il répond « C'est relié ✓ ». Seule cette conversation est écoutée.

Ensuite :

- Écris comme à Jarvis : « ajoute du lait aux courses », « rappelle-moi d'appeler maman dimanche », « note : … ».
- **Vocal** : il est transcrit (si l'IA est activée, secret `GROQ_KEY`), puis traité de la même façon. Le bot te renvoie ce qu'il a compris.
- **Photo avec légende** : la légende devient une note (l'image n'est pas gardée).
- « J'ai quoi aujourd'hui ? » répond tout de suite avec tes prochains rendez-vous, le focus du jour, les retards et l'Inbox. Il se sert du résumé que le Cockpit dépose pour le widget.
- `/aide` rappelle tout ça.

Le bot ne voit rien d'autre de ton Cockpit que ce résumé du jour. Tes messages transitent par Telegram et ton Worker, puis sont effacés après avoir été relevés.

WhatsApp n'est pas proposé : son API pour les bots est payante et demande une entreprise vérifiée.

## 4. Accès rapides

- **Centre de contrôle** (iOS 18 et plus) : ouvre le Centre de contrôle › **+** en haut à gauche › **Ajouter une commande** › **Raccourcis** › choisis **Jarvis**. Fais de même avec le raccourci **Focus Cockpit**.
- **Écran verrouillé** : appui long sur l'écran verrouillé › **Personnaliser** › écran verrouillé › touche une des deux commandes du bas › **Raccourcis** › **Jarvis**.
- **Toucher le dos** : Réglages › Accessibilité › Toucher › Toucher le dos › Toucher deux fois › **Jarvis**.
- **Apple Watch** : dans Raccourcis, **ⓘ** du raccourci Jarvis › **Afficher sur l'Apple Watch**. Ajoute la complication **Raccourcis** à ton cadran.
- **Mac** : les raccourcis se synchronisent par iCloud. Sur le Mac, **ⓘ** › **Épingler dans la barre des menus**, et **Ajouter un raccourci clavier** (par exemple ⌃⌥J). Telegram Desktop marche aussi.

## 5. Idées en plus

- **Lieux** : Raccourcis › Automatisation › **Arriver** au supermarché › **Afficher la notification** « Liste Courses » avec ouverture du Cockpit.
- **Étiquettes NFC** (environ 5 € les 10) : Automatisation › **NFC** › toucher l'étiquette de la salle de sport envoie `Jarvis +1 sport` par le §1.
