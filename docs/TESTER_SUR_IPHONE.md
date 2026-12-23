# Tester le Cockpit sur iPhone

## Adresse de l'app

`https://clemarch.github.io/Clem_CommandCenter/`

Chaque fusion sur `main` relance les tests puis déploie automatiquement (onglet **Actions** du dépôt, environ 1 minute).

> **Une seule fois** : dépôt GitHub › **Settings › Pages › Build and deployment › Source : GitHub Actions**. Sans ce réglage, le déploiement échoue.

## Installer (une seule fois)

1. Ouvre l'adresse dans **Safari** (pas Chrome : sur iPhone, seul Safari installe correctement les web apps).
2. Bouton **Partager** › **Sur l'écran d'accueil** › **Ajouter**.
3. Ouvre le Cockpit **depuis l'icône**. C'est important : Safari et l'app installée ont des données séparées.
4. Coupe le réseau (mode Avion) et relance l'app : elle doit s'ouvrir normalement.

## Après chaque mise à jour

1. Ouvre l'app depuis l'icône. Au retour au premier plan, elle vérifie s'il y a une nouvelle version.
2. Un bandeau « **Nouvelle version prête · Mettre à jour** » apparaît en haut : touche-le.
3. Vérifie la version en bas du Cockpit ou dans **Réglages › Version** (`v0.1.0 · <commit> · <date>`). Le code commit doit correspondre au dernier commit de `main`.
4. Si rien ne bouge : **Réglages › Version › Vérifier**, puis si besoin **Recharger à neuf** (vide le cache de l'app, **garde tes données**).
5. En tout dernier recours : fermer l'app (balayer vers le haut dans le sélecteur d'apps) et la rouvrir.

⚠️ Ne supprime pas l'icône pour « réinstaller » : cela efface toutes les données. Fais d'abord **Réglages › Données › Sauvegarder**.

## Parcours de test V0.1 (5 minutes)

1. **Capture** : ＋ › tape « Acheter du lait » › Capturer. ＋ › photo. ＋ › micro (mémo vocal) puis arrêt.
2. **Inbox** : bandeau « à trier » › la suggestion « → Courses » est proposée › tape-la › « Annuler » dans le toast › refais-le.
3. **Tâches** : dans « Nouvelle tâche… », ajoute « Déclarer les impôts » › ouvre-la › Imp. + Urg. › elle passe dans *Maintenant*.
4. **Reports** : glisse une carte vers la gauche (ou ⏱) › *Demain*. Reporte trois fois une tâche sans Imp./Urg. : elle part *À la dérive*.
5. **Fait** : glisse vers la droite (ou le rond) › « Annuler » fonctionne.
6. **Récurrence** : ouvre une tâche › Récurrence › *Après validation* › +2 semaines › Fait : la suivante apparaît dans *Prévu plus tard*.
7. **Listes** : Courses › ajoute plusieurs éléments d'affilée (le clavier reste ouvert) › touche un élément › *Promouvoir en tâche*.
8. **Suivi** : +1 sur Sport. *Le Fil du Cockpit* compte tout seul un jour d'utilisation.
9. **Notes** : crée deux notes qui parlent du même sujet : la section *Liée à* apparaît d'elle-même. Les tâches, listes et suivis concernés affichent aussi « Notes liées ».
10. **Recherche** : loupe en haut du Cockpit › tape 2 lettres : tâches, éléments de listes et notes.
11. **Suivi automatique** : dans une tâche, « Compte pour » › Sport : la valider ajoute +1 à Sport.
12. **Brouillon** : commence une capture, ferme l'app, rouvre : le texte est toujours là.
13. **Sauvegarde** : Réglages › Données › Sauvegarder › Enregistrer dans Fichiers.
14. **Badge** : Réglages › Notifications › Activer le badge (iOS demande l'autorisation des notifications ; l'app n'en envoie pas).
15. **Pont Rappels** : voir [`IOS_REMINDERS_BRIDGE.md`](IOS_REMINDERS_BRIDGE.md).

## Nouveautés V0.2 à tester

1. **Niveaux** : sur une carte, touche « Imp » plusieurs fois (0 → 3 points) puis « Urg ». Ajoute une deadline à demain : l'urgence passe seule à 3. Force-la à 1, puis « Revenir au calcul auto ».
2. **Fil continu** : crée « Trier les photos », ouvre-le › Fil continu › « Me le rappeler après 1 jour ». Le lendemain il apparaît dans « Fils à relancer » ; touche ＋ pour noter une séance.
3. **Projet** : Projets › ＋ Projet « Voyage Thaïlande » › icône 🌴 › ajoute 2 tâches et une note. La progression se met à jour quand tu valides une tâche.
4. **Tags** : dans une note, écris « #voyage » ; la loupe › « #voyage » retrouve la note et les tâches taguées.
5. **Apparence** : Réglages, bas de page › Auto, puis bascule l'iPhone en mode sombre.

## Développement local (ordinateur)

```bash
npm install
npm run dev        # http://localhost:5173 (et l'adresse réseau pour l'iPhone, même Wi-Fi)
npm test           # tests des règles métier et du pont
npm run build      # build de production dans dist/
```

Le service worker n'est actif qu'en build (`npm run build && npm run preview`). Pour tester l'installation sur iPhone, il faut une adresse HTTPS : utilise GitHub Pages.
