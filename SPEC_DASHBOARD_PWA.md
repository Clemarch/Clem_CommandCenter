# Spécification & Carnet de Vibe Coding — Dashboard PWA + Rappels + Jarvis (v6)

> **Statut :** Brouillon de travail évolutif — prêt pour V0.1.  
> **Note à Claude Code :** Ce document et ces specs ne sont qu'un **brouillon**. C'est à toi de **comprendre le projet dans son ensemble**, d'apporter **tes convictions et tes propres améliorations en amont** avant de commencer à coder, puis de proposer un plan d'exécution clair.  
> **Cible prioritaire (Phase 1 / V0.1) :** **iPhone en PWA (Offline-First)** + pont vers l'app Rappels / Raccourcis iOS.  
> **Phase 2 :** Ordinateur / desktop, métriques d'objectifs avancées sur les résolutions, calendrier et enrichissements IA.  
> **Contrainte budget / IA :** **Aucun budget prévu** et **aucun outil LLM imposé au départ**. Pas de gros modèle LLM local dans le navigateur iPhone 14 ; priorité aux règles locales déterministes à 0 € et à une architecture prête à brancher une IA plus tard sans bloquer la V0.1.

---

## 1. Vision, UX/UI & Direction Artistique

### Principes clés
- **iPhone & Offline-First d'abord :** toute capture (texte, note, lien, photo/screenshot, audio) s'enregistre immédiatement en local (`IndexedDB` via Dexie) sans réseau et est mise en attente (`Inbox` / file locale) pour traitement ultérieur.
- **0 € au démarrage / Pas de LLM lourd sur iPhone 14 :** les traitements immédiats (tri, récurrences, compteurs, relances, associations simples par mots-clés/racines) tournent en local sans coût.
- **Reports fréquents assumés + relance pilotée :** repousser *souvent, souvent* est normal (compteur/trace discret sans culpabilité), tandis que la matrice `Important × Urgent` pilote l'intensité des relances.
- **Zéro liaison manuelle des notes :** association automatique entre notes et autres objets (sans lien manuel ni notation/scoring manuel).

### Direction artistique & ergonomie iPhone
- **Ambiance :** *Cockpit Éditorial Sombre / Tactile* — surfaces ardoise/charbon graduées (éviter le noir pur agressif et les tableaux blancs froids ; éviter les animations de bulles/gravité qui nuisent à la lisibilité).
- **Typographie :** sans-serif lisible sur mobile + chiffres tabulaires (`tabular-nums`) pour les compteurs de reports, délais de récurrence et compteurs de résolutions.
- **Navigation à une main :** barre de navigation basse (3 à 4 destinations max) + capture rapide accessible au pouce ; max 3 infos clés au repos par carte.
- **Gestion des mises à jour PWA sur iOS :** afficher la version de build et un bouton de rechargement/mise à jour propre pour faciliter les tests directs sur iPhone après chaque mise à jour.

---

## 2. Modèle d'Objets (Style CRM / Notion) & Boîte de Réception

- **Inbox :** point d'entrée rapide (texte, lien, photo/screenshot compressé, enregistrement audio brut en local) fonctionnel hors ligne, avec statut de traitement et action `Annuler` / `Ajuster`.
- **Tâche :** `important` (deadline obligatoire ou conséquence forte/terrible), `urgent` (fenêtre temporelle), récurrence fixe ou *« +X jours/semaines après validation »* (`completedAt + délai`), `snoozeCount`, intensité de relance dérivée de la matrice, relations vers notes/listes/résolutions.
- **Listes V0.1 :**
  - `Courses`
  - `Cadeaux`
  - `Inoushka`
  *(Extensibles à d'autres listes ; items texte, lien ou photo/screenshot compressé, promouvables en tâche.)*
- **Résolutions V0.1 (Compteurs de suivi — métriques d'objectifs en Phase 2) :**
  Chaque résolution démarre avec un **compteur de suivi** (« où j'en suis ») + historique d'incréments :
  1. **Le Fil du Cockpit** *(utilisation de l'app)*
  2. **Sport** *(course, escalade, etc.)*
  3. **Culture** *(cinéma, théâtre, musées, etc.)*
  4. **Liens & Proches** *(contacter / voir les personnes que je vois pas assez)*
  5. **Lecture**
- **Note :** contenu libre (esprit Obsidian) relié automatiquement par similarité/mots-clés locaux vers d'autres notes, tâches, listes et résolutions (sans lien manuel ni scoring manuel).

---

## 3. Règles Métier & Pont iOS

### 3.1 Matrice 2 Axes (`Important × Urgent`) & Intensité de Relance
- Pré-remplissage léger + **2 toggles à 1 clic** sur la carte (`Imp.` / `Urg.`).
- **Garde-fou :** aucune logique automatique ne doit rétrograder une tâche marquée *Important* par l'utilisateur.
- **Intensité de relance (indépendante de la récurrence) :**
  - *Important + Urgent :* relance fréquente et insistante tant que non traité.
  - *Important + Moins urgent :* relance persistante mais mesurée.
  - *Moins important + Urgent :* actif sur la fenêtre utile ; archivage doux si la fenêtre passe.
  - *Moins important + Moins urgent :* tolère les reports fréquents, passage aisé en *Drift / Ghost* ou vers une liste.

### 3.2 Récurrences Fixes & « +X Jours/Semaines Après Validation »
- Récurrence fixe ou calculée à partir de la **date réelle de validation** (`completedAt + X jours/semaines`), avec historique des passages.

### 3.3 Pont PWA ↔ App Rappels & Raccourcis iOS
- Préparer `src/bridge/remindersBridge.ts` et `docs/IOS_REMINDERS_BRIDGE.md` pour l'accès depuis le Lock Screen, l'écran verrouillé et l'écran d'apps via l'app Rappels et Raccourcis iOS (listes miroirs, capture rapide vers l'Inbox, identifiants anti-doublons).

### 3.4 Calendrier & Jarvis
- **Calendrier :** à préciser après explication dédiée.
- **Jarvis :** capture possible hors ligne dans l'Inbox/file ; mise à jour des objets (listes, notes, résolutions, tâches) sans budget imposé au départ.

---

## 4. Stack V0.1
- **Vibe coding & versioning :** Claude Code + GitHub.
- **PWA iPhone :** React + Vite + TypeScript + Dexie (`IndexedDB`) + Tailwind CSS / design tokens sombres éditoriaux.
