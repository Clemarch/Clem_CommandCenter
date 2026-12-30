# Relances urgentes par Bark (V0.66)

> **Depuis la V0.83, c'est un choix** : Réglages › Notifications › **Qui fait sonner tes tâches**. **Cartes** (V0.88) coupe les sons, sauf les alarmes, et garde les plus urgentes sur l'[écran verrouillé](ECRAN_VERROUILLE.md). **Rappels** sonne même sans réseau et respecte le mode silencieux. **Bark** sonne en silencieux pour les critiques et les alarmes, mais a besoin de réseau. Pour revenir à Rappels : touche **Rappels**, puis **Lancer Cockpit Sync**.

Une app web ne peut pas envoyer de notification urgente sur iPhone. L'app gratuite **Bark** peut : le Cockpit lui confie les relances de tes tâches et de tes fils. Compte 5 minutes, une seule fois.

## 1. Copier ta clé Bark

1. Ouvre **Bark**. La première carte montre une adresse : `https://api.day.app/TA-CLÉ/…`
2. Copie-la. L'adresse entière convient, le Cockpit en retire la clé.

Garde-la pour toi : elle permet à n'importe qui de t'envoyer des notifications.

## 2. Créer la clé de chiffrement

Sans elle, tes notifications disent seulement « Tâche urgente », sans titre. Avec elle, le serveur de Bark ne peut pas lire tes titres.

1. Cockpit › **Réglages › Notifications › Qui fait sonner tes tâches › Créer une clé de chiffrement**. Elle est copiée (32 caractères).
2. Colle-la tout de suite dans une note provisoire : le Cockpit ne la garde pas.

## 3. Ajouter les deux clés dans Cloudflare

1. [dash.cloudflare.com](https://dash.cloudflare.com) › **Workers & Pages** › **cockpit-mailbox**.
2. **Settings** › **Variables and Secrets** › **+ Add**.
3. Type **Secret**, nom `BARK_KEY`, valeur = l'adresse ou la clé de l'étape 1.
4. **+ Add** encore : type **Secret**, nom `BARK_SECRET`, valeur = la clé de l'étape 2.
5. **Deploy**.

## 4. Donner la clé de chiffrement à Bark

Dans Bark, ouvre **Encryption Settings** (icône de clé, sur l'écran principal) :

| Champ | Valeur |
| --- | --- |
| Algorithm | `AES256` |
| Mode | `GCM` |
| Padding | `noPadding` |
| Key | la clé de l'étape 2 |

Touche **Done**, puis efface la note provisoire. Si ta version demande aussi un **IV**, mets `000000000000` : le Cockpit en envoie un nouveau à chaque fois.

Si l'écran principal de Bark signale **Critical Alerts Disabled**, touche la carte et autorise les alertes critiques dans les réglages iOS. Sans elles, les critiques et les alarmes ne sonnent pas en silencieux.

Dans les réglages iOS › Notifications › **Bark**, laisse **Time Sensitive Notifications** activé. Dans chaque mode Concentration que tu utilises (Focus › Apps), autorise aussi les notifications Time Sensitive.

## 5. Activer et essayer

1. Cockpit › **Réglages › Notifications › Qui fait sonner tes tâches › Bark**.
2. Touche **Essayer** à côté de chaque genre.
3. Touche **Essayer une vraie relance (1 min)**, puis verrouille l'iPhone. Elle suit le même chemin qu'une vraie relance. Les lignes au-dessus disent la prochaine relance, le dernier envoi et si le serveur vérifie l'heure.
4. Si Bark affiche « Decryption Failed », la clé ou un réglage de l'étape 4 diffère de Cloudflare.

## 6. Éviter les doublons avec Rappels

Recolle **Cockpit Sync V0.24** dans Scriptable (`scriptable/Cockpit Sync.js`). Rappels garde alors tes tâches sans les faire sonner, sauf les alarmes, qui servent aussi à l'app Horloge. Depuis la V0.70, les critiques ne sonnent donc plus que par Bark, qui a besoin de réseau : décoche **Rappels ne sonne plus en double** avant une journée sans connexion. Avec l'ancien script, tout marche, mais chaque relance arrive deux fois.

## Les sept genres

| Icône | Genre | Quand | Insistance |
| --- | --- | --- | --- |
| Rouge, « ! » | Critique | importance et urgence au maximum, ou « Immédiat » choisi à la main | sonne même en silencieux |
| Violet, réveil | Alarme | « avec alarme » | sonne même en silencieux |
| Orange, éclair | Urgente | urgence « Urgent » ou « Immédiat » | traverse les modes Concentration, son appuyé |
| Jaune, étoile | Importante | importance « Importante » ou « Critique » | traverse les modes Concentration |
| Turquoise, sablier | En attente | quelqu'un à relancer | traverse les modes Concentration |
| Bleu, cloche | Rappel | tâche datée, sans enjeu | traverse les modes Concentration |
| Vert, boucle | Fil continu | un fil à reprendre | traverse les modes Concentration |

Pour changer un son ou une insistance : `BARK_KINDS` dans `worker/bark.js`. iOS ne permet pas de colorer le fond d'une notification : la couleur vient de l'icône.

## Tâche en retard ou critique sans date

Elle resonne jusqu'à ce qu'elle soit faite : 9 h, 14 h et 19 h pour une critique ou une alarme, 9 h pour les autres. Ces rappels traversent les modes Concentration, mais ne sonnent pas en silencieux. Ils sont prévus trois jours à l'avance ; ouvrir le Cockpit les prolonge.

## Son, taille et place à l'écran (V0.70)

- **Son en silencieux** : Fort, Doux ou Coupé, au même endroit que les essais. Doux par défaut depuis la V0.83, et il vaut aussi pour les alarmes, qui ne sonnent plus 30 secondes. Coupé, elles s'affichent même en Ne pas déranger, sans son.
- **Titre** : iOS impose sa taille et le coupe à une ligne. Un titre long continue donc dans le texte, en dessous. Pour tout agrandir : réglages iOS › Display & Brightness › Text Size.
- **Rester à l'écran** : après un déverrouillage, iOS range d'ordinaire les notifications dans le Notification Centre. Réglages iOS › Notifications › Bark › Banner Style › **Persistent** garde la bannière jusqu'à ce que tu la touches quand l'iPhone est déverrouillé.

## À savoir

- Toucher la notification ouvre Bark, pas le Cockpit : iOS ne laisse pas une autre app ouvrir une app web installée.
- Les briefings, le résumé du matin et les comptes rendus restent des notifications du Cockpit, qui l'ouvrent au bon endroit.
- Les relances sont prévues 30 jours à l'avance, 60 au plus. Une tâche cochée dans Rappels peut encore sonner dans Bark tant que le Cockpit n'a pas été rouvert.
- Bark en panne : la relance part comme une notification du Cockpit, si elles sont activées.
- Clé retirée de Cloudflare : Bark se coupe à la synchro suivante, et Rappels sonne de nouveau.
