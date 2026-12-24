# Pont Cockpit ↔ app Rappels & Raccourcis iOS

Le Cockpit est une PWA. Sur iPhone, une PWA **ne peut pas** :
- envoyer une notification à heure fixe sans serveur ;
- lire ou écrire dans l'app Rappels ;
- être ouverte par un Raccourci (un Raccourci « Ouvrir l'URL » ouvre Safari, dont les données sont séparées de l'app installée).

> **Nouveau : synchro automatique.** Avec la boîte aux lettres gratuite décrite dans [SYNCHRO_BOITE_AUX_LETTRES.md](SYNCHRO_BOITE_AUX_LETTRES.md), plus besoin de copier-coller. Ce document reste la référence des formats et des Raccourcis ; le presse-papier sert de secours.

Le pont contourne ces limites avec **le presse-papier** et **trois Raccourcis**. L'app Rappels se charge de ce qu'elle fait très bien : les alarmes, l'écran verrouillé, l'Apple Watch, Siri et les widgets.

```
 Cockpit ──(Réglages › Vers Rappels : copie)──▶ Raccourci « Cockpit → Rappels » ──▶ app Rappels (alarmes)
 Partout ──▶ Raccourci « Vers Cockpit » ──▶ liste Rappels « Inbox »
 app Rappels ──▶ Raccourci « Rappels → Cockpit » (copie) ──▶ Cockpit (Réglages › Depuis Rappels)
```

---

## 1. Préparer l'app Rappels (une fois)

Crée ces listes dans Rappels (le nom doit être **exact**, majuscules et accents compris) :

| Liste Rappels | Rôle |
|---|---|
| `Inbox` | Captures faites hors de l'app |
| `Tâches` | Tâches importantes, urgentes ou datées, avec alarmes |
| `Courses` | Miroir de la liste Courses |
| `Cadeaux Inoushka` | Miroir de la liste Cadeaux Inoushka |

Une nouvelle liste miroir créée dans le Cockpit apparaît dans Rappels sous le même nom `<Nom>`. Les listes portent les mêmes noms que dans le Cockpit, sans préfixe.

---

## 2. Formats échangés

Le code est dans `src/bridge/remindersBridge.ts` (fonctions pures, testées).

**Cockpit → Rappels** (ce que « Vers Rappels » copie) :

```
COCKPIT/1 TO_REMINDERS 2026-12-06T09:00:00.000Z
ccid:6f1c…|Tâches|Haute|2026-12-07 09:00|0|Déclarer les impôts
ccid:a2b4…|Courses|Aucune||0|Lait
```
Champs : `identifiant | liste | priorité | échéance (heure locale) | fait (1/0) | titre`.

**Rappels → Cockpit** (ce que le Raccourci copie) :

```
COCKPIT/1 TO_COCKPIT
Inbox|Non|ccin:20261206093012-4821|Rappeler le plombier
Tâches|Oui|ccid:6f1c…|Déclarer les impôts
Courses|Non||Beurre
```
Champs : `liste | terminé (Oui/Non/1/0) | identifiant éventuel | titre`.

Le Cockpit accepte aussi du **texte simple** : chaque ligne devient une capture dans l'Inbox.

### Identifiants anti-doublons
- `ccid:<uuid>` : objet né dans le Cockpit. Le Raccourci l'écrit dans les **notes** du rappel et s'en sert pour retrouver le rappel au lieu d'en créer un second.
- `ccin:<horodatage-aléatoire>` : capture née dans Rappels. Le Cockpit la mémorise : importer deux fois le même paquet ne crée rien de plus.
- Un rappel ajouté à la main dans `Courses` (sans identifiant) est reconnu par `liste + titre`.

### Ce qui est envoyé vers Rappels
« Fort » = niveau 2 ou 3 (Importante/Critique, Urgent/Immédiat).

| Importance × Urgence | Priorité Rappels | Alarme |
|---|---|---|
| Importance forte + urgence forte | Haute | À l'échéance (relance toutes les 2 h avec « +1h » dans le Cockpit) |
| Importance forte seule | Moyenne | Prochain 9 h (ou date de réapparition) |
| Urgence forte seule | Basse | Début de la fenêtre |
| Ni l'une ni l'autre | n'est envoyé que s'il est daté | aucune |

Les fils continus ne sont pas envoyés vers Rappels.

Avec [Bark](BARK.md) (V0.66), les tâches et les fils que Bark annonce portent l'option `muet` : Rappels les garde sans heure, donc sans sonner.

Les tâches faites et les éléments cochés déjà envoyés repartent avec `fait = 1`, pour être cochés dans Rappels.

---

## 3. Les trois Raccourcis

Ouvre l'app **Raccourcis** › **＋**. Les noms d'actions ci-dessous sont ceux d'iOS en français ; tape le début du nom dans la recherche d'actions. Si une action porte un nom légèrement différent sur ta version d'iOS, cherche le mot-clé indiqué entre parenthèses.

### A. « Vers Cockpit » (capture express, depuis partout)

1. **Recevoir** l'entrée de la feuille de partage : Texte, URL, Safari (réglage « Afficher dans la feuille de partage » activé). *Si aucune entrée* : **Demander une entrée** (Texte, « Quoi ? »).
2. **Formater la date** : Date actuelle, format personnalisé `yyyyMMddHHmmss`.
3. **Nombre aléatoire** entre 1000 et 9999.
4. **Texte** : `ccin:` + *Date formatée* + `-` + *Nombre aléatoire*.
5. **Ajouter un nouveau rappel** (*rappel*) : titre = *Entrée du raccourci*, liste = `Inbox`, notes = *Texte* (étape 4).
6. (Option) **Afficher la notification** « Capturé ✓ ».

Où le placer :
- **Écran verrouillé** : personnaliser l'écran verrouillé › widgets › Raccourcis › « Vers Cockpit ».
- **Bouton Action** (iPhone 15 Pro et plus) ou **Toucher le dos** (Réglages › Accessibilité › Toucher › Toucher le dos) pour un iPhone 14.
- **Widget** Raccourcis sur l'écran d'accueil.
- **Siri** : « Dis Siri, Vers Cockpit ».
- **Feuille de partage** : partager un lien Safari ou un texte vers « Vers Cockpit ».

> Astuce dictée : à l'étape « Demander une entrée », touche le micro du clavier : la dictée iOS transcrit gratuitement sur l'appareil.

### B. « Cockpit → Rappels » (envoyer les relances)

À lancer juste après avoir touché **Réglages › Raccourcis et guides › Rappels à la main › Vers Rappels** dans le Cockpit.

1. **Obtenir le presse-papiers**.
2. **Séparer le texte** par *Nouvelles lignes*.
3. **Répéter avec chaque élément** :
   1. **Si** *Élément répété* **commence par** `ccid:` (sinon on ignore la ligne d'en-tête).
   2. **Séparer le texte** *Élément répété* par *Personnalisé* `|`.
   3. **Obtenir l'élément de la liste** : index 1 → variable `Id` ; index 2 → `Liste` ; index 3 → `Priorité` ; index 4 → `Échéance` ; index 5 → `Fait` ; index 6 → `Titre`.
   4. **Rechercher des rappels** (*rechercher rappels*) où *Notes* **contient** `Id`, limite 1.
   5. **Si** *Rappels* **n'a aucune valeur** :
      - **Si** `Fait` est `0` : **Ajouter un nouveau rappel** : titre `Titre`, liste `Liste`, notes `Id`, priorité `Priorité`, alerte `Échéance` (si non vide ; passer par **Obtenir les dates de l'entrée** sur `Échéance`).
   6. **Sinon** :
      - **Si** `Fait` est `1` : **Modifier le rappel** (*rappel*, propriété « Est terminé » / « Terminé ») → activé.
      - **Sinon** : **Modifier le rappel** → titre `Titre`, date d'échéance `Échéance`, priorité `Priorité`.
4. **Afficher la notification** « Rappels à jour ».

### C. « Rappels → Cockpit » (rapatrier captures et cochages)

1. **Rechercher des rappels** : liste = `Inbox`, *non terminés* → variable `Inbox`.
2. **Rechercher des rappels** : liste **commence par** ``, **terminé**, date de fin **dans les 7 derniers jours** → variable `Cochés`.
3. **Rechercher des rappels** : liste **commence par** `` (sauf Inbox), non terminés, *Notes* **ne contient pas** `ccid:` → variable `Ajouts` (éléments ajoutés à la main dans Rappels).
4. **Texte** : `COCKPIT/1 TO_COCKPIT` → variable `Paquet`.
5. Pour chacune des trois variables, **Répéter avec chaque élément** :
   1. **Correspondre au texte** (*correspondre*) sur les *Notes* de l'élément, expression `cc(id|in):[A-Za-z0-9._-]+`.
   2. **Texte** : *Liste de l'élément* `|` *Terminé* `|` *Correspondances* `|` *Titre*.
   3. **Ajouter à la variable** `Lignes`.
6. **Combiner le texte** `Lignes` avec *Nouvelles lignes*, puis **Texte** : `Paquet` + saut de ligne + texte combiné.
7. **Copier dans le presse-papiers**.
8. **Répéter avec chaque élément** de `Inbox` : **Modifier le rappel** → terminé (ils restent visibles 7 jours dans « Terminés », ce qui permet de réimporter sans perte : le Cockpit ignore les doublons).
9. **Afficher la notification** « Ouvre le Cockpit › Réglages › Depuis Rappels ».

Ensuite, dans le Cockpit : **Réglages › Raccourcis et guides › Rappels à la main › Depuis Rappels**. iOS demande l'autorisation de coller : accepte. Si la lecture est refusée, appuie longuement dans le champ « colle ici » puis **Coller**, et touche « Importer ce texte ».

---

## 4. Routine conseillée

- **Le matin** : Cockpit › *Vers Rappels* → lance « Cockpit → Rappels ». Les alarmes du jour sont en place.
- **Dans la journée** : capture avec « Vers Cockpit » depuis l'écran verrouillé, coche tes courses dans Rappels si c'est plus pratique.
- **Le soir** : « Rappels → Cockpit » → Cockpit › *Depuis Rappels*. Tes captures arrivent dans l'Inbox, les cochages sont reportés.

## 5. Limites connues (V0.1)

- Sans la boîte aux lettres, chaque transfert demande un tap.
- Les noms d'actions Raccourcis varient selon la version d'iOS ; la logique reste la même.
- La relance « toutes les 2 h » d'une tâche Important + Urgent est déclenchée par tes reports `+1h` puis un nouvel envoi ; Rappels ne sait pas répéter une alarme toutes les 2 h tout seul.
- Phase 2 envisagée : notifications Web Push (serveur gratuit), Raccourcis iCloud prêts à installer.
