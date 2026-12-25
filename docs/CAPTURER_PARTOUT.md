# Capturer partout (V0.10)

Partage n'importe quoi au Cockpit et dis en une phrase quoi en faire. Ça marche avec des photos, des captures d'écran, un e-mail, un PDF, une page web, un lien ou un vocal. Par exemple :

- 3 photos d'une grille tarifaire › « note ça pour la Thaïlande » : une note dans le projet Thaïlande, avec la grille retranscrite en tableau.
- Un e-mail › « crée les tâches » : une tâche par chose à faire, avec ses dates et la phrase du mail en détail.
- Une capture d'écran d'une conversation › « rappelle-moi de répondre à Paul demain » : une tâche, avec la capture lue en détail.
- Un lien › rien : Jarvis range seul (note, ou tâches si le contenu demande quelque chose de daté).

Tout part vers ta [boîte aux lettres](SYNCHRO_BOITE_AUX_LETTRES.md). Les images sont lues tout de suite par Claude (secret `ANTHROPIC_KEY`, environ 1 centime pour une capture d'écran) et rien n'est gardé sur le serveur une fois relevé. Le Cockpit fait le reste à sa prochaine ouverture, et toutes les 5 minutes quand il est ouvert.

Prérequis : la boîte aux lettres installée, Claude activé pour lire les images, et `GROQ_KEY` pour transcrire les vocaux. Un document (PDF, Word, tableur, billet Wallet…) arrive entier dans **Documents** depuis la V0.71, sans être lu par l'IA sur le serveur ; il faut pour ça le champ `fichier` du §1. Sans IA, le texte passe quand même et rien n'est perdu : le contenu devient une note.

| Raccourci | Ce que ça fait | Mise en place |
| --- | --- | --- |
| « Vers Cockpit » (feuille de partage) | Photos, captures, e-mails, PDF, pages, liens, vocaux, depuis n'importe quelle app. | 5 min (§1) |
| « Écran → Cockpit » | Toucher deux fois le dos de l'iPhone : capture l'écran affiché et l'envoie. | 2 min (§3) |
| « Photo → Cockpit » | Ouvre l'appareil photo, prends une affiche, un menu ou un ticket, c'est envoyé. | 2 min (§4) |
| « Jarvis » et « Jarvis voix » | Une phrase tapée ou dictée, depuis l'écran verrouillé, le bouton Action, le Centre de contrôle ou le widget. | 4 min (§5) |

## 1. Raccourci « Vers Cockpit »

Dans le Cockpit : **Réglages** › **Raccourcis et guides** › **Raccourci « Vers Cockpit »** a deux boutons, **Copier l'adresse** et **Copier l'en-tête**. Ils te donnent les deux valeurs à coller ci-dessous.

1. App **Raccourcis** › **＋** › nomme-le `Vers Cockpit`.
2. Touche **ⓘ** (en bas) › active **Afficher dans la feuille de partage**. Garde tous les types proposés (Images, Texte, URL, Pages web Safari, Fichiers PDF, Médias, Fichiers).
3. Sous la première action, si **Aucune entrée** est proposé, choisis **Utiliser le presse-papiers** : le raccourci marche aussi après un simple Copier.
4. Ajoute les actions, dans l'ordre :
   1. **La consigne** : un menu d'un toucher (recommandé, V0.48), ou une question à taper. Voir « Le menu de consignes » juste en dessous. Version simple : **Demander une entrée**, type **Texte**, question `Quoi en faire ? (vide = Jarvis range)` ; tu peux taper ou toucher le micro du clavier pour dicter.
   2. **Obtenir les images de** *Entrée du raccourci*.
   3. **Compter** *Éléments* dans *Images*, puis **Si** *Nombre* **est supérieur à** `0` (un Si posé directement sur *Images* bascule tout seul sur sa propriété *Album*, vide pour une photo qu'on vient de prendre) :
      - **Convertir** *Images* en **JPEG**, qualité 70 % (les photos de l'iPhone sont en HEIC, que l'IA ne lit pas) ;
      - **Redimensionner** *Image convertie* : largeur `1600`, hauteur automatique.
   4. **Fin si**.
   5. **Obtenir le texte de l'entrée** *Entrée du raccourci* (texte d'un e-mail, d'un PDF, d'une page ou d'un lien).
   6. **Obtenir le contenu de l'URL** :
      - URL : l'adresse copiée (`https://cockpit-mailbox.<ton-compte>.workers.dev/capture`) ;
      - **Méthode** : `POST` ;
      - **En-têtes** : clé `Authorization`, valeur = l'en-tête copié (`Bearer ` + ta clé) ;
      - **Corps de la requête** : **Formulaire**, avec quatre champs :
        - Texte, clé `consigne`, valeur *Entrée demandée* ;
        - Texte, clé `texte`, valeur *Texte* ;
        - Fichier, clé `image`, valeur *Image redimensionnée* (la sortie de Redimensionner, en JPEG ; selon la version d'iOS, aussi proposée sous le nom *Si le résultat*). Pas *Images* : elles sont encore en HEIC.
        - Fichier, clé `fichier`, valeur *Entrée du raccourci* (V0.71) : c'est lui qui apporte le document entier. Sans ce champ, seul le texte arrive.
   7. **Afficher la notification** : *Contenu de l'URL* (« Envoyé au Cockpit ✓ (3 images lues) » et le début de ce qui a été lu).

Le raccourci contient ta clé : ne le partage pas.

### Le menu de consignes (V0.48) : un toucher au lieu de taper

Sans un mot, le Cockpit devine d'après le contenu, et une capture de Spotify ou de Shazam finit déjà dans « Musique à écouter ». Mais un mot lève le doute : la même capture d'un resto peut être une bonne adresse, une astuce ou une chose à faire. Le menu le donne en un toucher, sans clavier.

Remplace l'action 4.1 par :

1. **Choisir dans le menu**, invite `Quoi en faire ?`, avec ces choix :
   `🤖 Jarvis décide` · `🎵 À écouter` · `📍 Bonne adresse` · `💡 Astuces et avis` · `✅ À faire` · `📝 Note` · `✏️ Préciser…`
2. Sous chaque choix, une action **Texte** :
   - 🤖 Jarvis décide : laisse le texte vide ;
   - 🎵 À écouter : `à écouter` ;
   - 📍 Bonne adresse : `bonne adresse` ;
   - 💡 Astuces et avis : `astuces et avis` ;
   - ✅ À faire : `à faire` ;
   - 📝 Note : `note ça` ;
   - ✏️ Préciser… : pas de Texte, mais **Demander une entrée** (type Texte, `Quoi en faire ?`) pour dicter « bonne adresse pour le Sri Lanka », « cadeau pour Inoushka », « à écouter avec Inoushka ».
3. **Fin du menu**. Dans l'action **Obtenir le contenu de l'URL**, le champ `consigne` prend *Résultat du menu*.

| Choix | Ce que le Cockpit en fait |
| --- | --- |
| 🎵 À écouter | Un élément 🎵 « Titre — Artiste » dans la liste **Musique à écouter** (créée la première fois). |
| 📍 Bonne adresse | Un élément 📍 par adresse, dans la liste d'adresses du pays ou de la ville (**Adresses Sri Lanka**…), rattachée au projet du voyage. |
| 💡 Astuces et avis | La note **« <Pays> : astuces et avis »**, complétée si elle existe, sinon créée. |
| ✅ À faire | Une tâche par chose à faire, avec ses dates. |
| 📝 Note | Une note avec tout le contenu, sans IA. |

Ajoute ce menu aussi à **Écran → Cockpit** (§3) : c'est le raccourci qui n'avait aucune question. Le menu s'affiche après la capture, il n'apparaît donc pas dessus.

### La photo arrive sous la forme « IMG_4827 » (V0.48.1)

*Obtenir le texte de l'entrée* (action 5), appliqué à une photo, ne donne que son **nom**. Si le champ Fichier `image` du formulaire est vide, seul ce nom part, et Jarvis n'a rien à lire. Le Worker refuse maintenant ce cas, et la notification du raccourci affiche « Photo non reçue : seul son nom (IMG_4827) est arrivé ». Rien n'est déposé dans le Cockpit.

À vérifier dans le raccourci :

1. Le bloc **Si** ne teste pas une propriété des images (*Album*, *Nom*…). « Si *Album* possède n'importe quelle valeur » est faux pour une photo qui vient d'être prise : la conversion est sautée et `image` part vide. Raccourcis impose *Album* dès qu'on choisit *Images* : compte les images (action **Compter**) et teste *Nombre* > 0.
1. Le champ `image` est de type **Fichier**, pas Texte.
2. Sa valeur est la variable bleue **Image redimensionnée** (ou **Si le résultat**, selon la version d'iOS). Elle ne doit pas valoir *Entrée du raccourci*, *Texte* ou *Images*, qui sont encore en HEIC.
3. **Convertir** est bien réglé sur **JPEG**.
4. Le bon envoi affiche « Envoyé au Cockpit ✓ (1 image lue) ». Si la notification dit « (texte reçu) », c'est que la photo n'est pas partie.

Filet de sécurité : si tu as ajouté le champ `fichier` (vocaux, voir plus bas), une photo JPEG ou PNG y est lue même quand `image` est vide.

Une action **Ajouter un rappel** (*Entrée du raccourci* vers la liste Inbox) ne transmet, elle aussi, que le nom de la photo, et crée une deuxième carte dans l'Inbox. Ne l'ajoute pas à ce raccourci : l'envoi à `/capture` suffit.

### Clé des raccourcis (recommandé, V0.30)

Plutôt que la clé principale (celle de la synchro, qui peut tout lire), donne aux raccourcis une clé à part qui ne sait que **déposer** dans le Cockpit (`/capture` et l'écriture dans le casier `to-cockpit`). Elle ne lit rien, n'appelle pas l'IA en direct et ne touche ni aux e-mails ni aux rappels. Si un raccourci fuit, tu la changes sans reconfigurer la synchro.

1. Cockpit › **Réglages › Raccourcis et guides › Raccourci « Vers Cockpit »** › **Créer la clé** (elle est copiée).
2. Cloudflare › Workers › **cockpit-mailbox** › Settings › **Variables and Secrets** › Add › type **Secret**, nom `SHORTCUT_TOKEN`, valeur = la clé collée › Deploy.
3. De retour dans le Cockpit : **Vérifier qu'elle est active** (« Active ✓»).
4. **Copier l'en-tête** donne maintenant `Bearer ` + la clé des raccourcis : colle-le dans le champ `Authorization` de chaque raccourci (Vers Cockpit, Dicter à Jarvis…).

Le raccourci Scriptable « Cockpit Sync » garde la clé principale : il lit les casiers.

Le Worker ne répond plus qu'à l'app (`https://clemarch.github.io`) et au développement local quand la demande vient d'un navigateur. Les raccourcis et Scriptable ne sont pas concernés. Si tu sers l'app depuis un autre domaine, ajoute la variable `ALLOWED_ORIGINS` (domaines séparés par des virgules) dans Cloudflare.

Pour un vocal (WhatsApp, Dictaphone) ou un fichier audio, ajoute un quatrième champ au formulaire : Fichier, clé `fichier`, valeur *Entrée du raccourci* (V0.29). Le serveur y garde seulement l'audio et le transcrit : une image en double y est ignorée. Avec ce champ, un seul raccourci suffit pour tout (texte, liens, images, PDF, vocaux).

### Utilisation

- **Photos** : dans Photos, sélectionne 1 à 9 photos › **Partager** › **Vers Cockpit** › dicte « note ça pour la Thaïlande ».
- **Capture d'écran** : touche la vignette en bas à gauche juste après la capture › **Partager** (en haut à droite) › **Vers Cockpit**.
- **E-mail** (app Mail) :
  - un passage : sélectionne le texte › **Partager** › **Vers Cockpit** ;
  - le mail entier : touche **Répondre** (flèche) › **Imprimer** › dans l'aperçu, touche **Partager** › **Vers Cockpit**. Le mail part en PDF, son texte est lu sur l'iPhone.
- **PDF, devis, contrat** (V0.23) : l'IA ne lit pas les PDF. Dans le Cockpit, **＋ › PDF** (ou **Joindre un PDF** dans une note) : le PDF est joint à une note, lisible hors ligne, et tu écris toi-même ce qu'il faut en retenir.
- **Page web, article** (Safari) : **Partager** › **Vers Cockpit** › « à lire ce week-end » ou rien.
- **Lieu** (Plans) : **Partager** › **Vers Cockpit** › « note ce resto pour la Thaïlande ».
- **Vocal reçu** (WhatsApp) : appui long › **Transférer** › **Partager** › **Vers Cockpit**.
- **Copié** : copie un texte dans n'importe quelle app, puis lance Vers Cockpit depuis le Centre de contrôle (§6).

### Liste ou note : la règle (V0.48)

- Une **liste** énumère des choses qu'on choisira ou cochera plus tard : adresses, restos, spots, films, musiques, livres, cadeaux. Un élément par chose, court, avec l'adresse, les horaires, le prix.
- Une **note** garde le savoir qu'on relit avant d'agir : astuces, avis, pièges à éviter, budget, saisons, usages. Rédigée, avec une section par thème (Se déplacer, Argent, Santé et sécurité, Culture et usages, Saisons et météo, À éviter, Avis), et la source de chaque avis.
- Un contenu qui mélange les deux donne **les deux**. Exemple : deux captures sur le Sri Lanka, avec 5 adresses et des conseils (train Kandy–Ella en 2e classe réservée, prévoir du liquide, éviter la côte ouest en mai). Les 5 adresses vont dans **Adresses Sri Lanka**, les conseils dans **Sri Lanka : astuces et avis**. La capture suivante sur le Sri Lanka complète ces deux-là, sans en créer d'autres.
- Une liste déjà là pour ce pays (« Recommandations Thaïlande », « Lieux Lyon ») est réutilisée telle quelle.

Dans l'**Inbox**, tu peux aussi le faire à la main : **Tâche**, **Note**, **Liste** et **Suivi** se cochent, plusieurs à la fois (une note **et** une liste), puis **Ranger**. **Annuler** défait le tout.

### Ce que Jarvis fait de la consigne

| Tu dis | Résultat |
| --- | --- |
| « note ça pour la Thaïlande », « note les tarifs pour le projet X » | Une note dans le projet, avec tout le contenu lu. Titre : ce que tu as dit, sinon le titre trouvé par l'IA. Sans IA. |
| « Sri Lanka », « garde ça pour le Sri Lanka », « range » (V0.48) | L'IA trie : les adresses dans la liste **Adresses Sri Lanka** (un élément par lieu), les astuces et avis dans la note **Sri Lanka : astuces et avis** (complétée, jamais en double). Les deux dans le projet. Sans IA : une note dans le projet. |
| « à écouter », « bonne adresse », « astuces et avis » | Voir le menu de consignes ci-dessus. |
| « crée les tâches », « qu'est-ce que je dois faire ? » | L'IA lit le contenu et crée une tâche par action, avec dates et échéances. |
| « rappelle-moi de payer ça vendredi » | Une tâche datée, avec le contenu en détail. Sans IA. |
| rien | L'IA choisit (note ou tâches). Si elle n'est pas sûre, la proposition attend dans l'Inbox. |

Comme toujours, **Annuler** défait tout, et « non, c'était pour le projet Lyon » corrige.

### Événement dans le Calendrier (V0.14)

« mets au calendrier », « ajoute avec Inoushka », « rendez-vous » sur un billet, une invitation ou une réservation : un événement dans le calendrier choisi, avec les tâches utiles (enregistrement la veille d'un vol). Voir [Événements vers le Calendrier](CALENDRIER.md).

### Carnet de voyage (V0.12, revu en V0.12.2)

Un PDF d'itinéraire au gabarit « Titre / du … au … / Version N du … / jours en capitales » (par exemple « Asie — la suite ») n'a besoin d'aucune consigne. Deux chemins :

- **Le plus simple (V0.12.2)** : dans le Cockpit, **＋ → PDF**, puis choisis le PDF dans Fichiers. Le PDF est lu sur l'iPhone (rien n'est envoyé), rangé, **et gardé pour le lire dans l'app**, hors ligne.
- Ou partage-le par **Vers Cockpit**, ou par ton raccourci vers Rappels : le texte est rangé de la même façon, mais sans le PDF à lire.

Ce que le Cockpit en fait :

- un projet ✈️ au nom du voyage, ou le projet du même nom s'il existe déjà, avec **Lire le carnet** (le PDF) ;
- une note **« L'essentiel »** (version, ce qui a changé, le haut de page et le coup d'œil) ;
- **une note par partie** du carnet (Malaisie, Thaïlande, Laos, Sri Lanka…), qui contient ses jours. Plus de note par jour ni de note « Sources » : environ 7 notes au lieu de 30 ;
- des tâches qui se comprennent seules : **l'étape et le jour** à la fin (« Réserver le longtail du lun. 7 déc. — Koh Lipe, dim. 6 déc. »), « demain » et « dimanche » remplacés par la date, les renvois (« voir l'encadré ») retirés ;
- **une importance et une urgence sur chaque tâche**, jamais 0 : « Maintenant » et « au plus tard » sont critiques, réserver est important, acheter ou demander est utile. L'urgence monte seule en approchant de l'échéance (Bientôt, puis Urgent à 3 jours, Immédiat la veille) ;
- sur l'accueil, une carte **En voyage** : le titre du jour, où on dort, demain, et trois boutons : **Aujourd'hui** (le programme du jour), **L'essentiel**, **PDF** (ouvert à la page du jour).

À la version suivante (v33…), refais la même chose. Les mêmes notes sont réécrites, sans doublon. Les tâches nouvelles s'ajoutent. Les tâches encore à faire suivent le carnet (titre, dates, niveaux), sauf si tu les as renommées. Une tâche faite ne revient pas. Une version plus ancienne que celle déjà rangée est ignorée. **Annuler** défait l'import.

Un carnet rangé avant la V0.12.2 (une note par jour) se remet en ordre au prochain envoi : les notes par jour partent à la corbeille, les tâches reçoivent leur contexte et leurs niveaux.

## 2. Ce qui passe par où

- Le texte d'un PDF ou d'une page est lu sur l'iPhone par le raccourci.
- Les images passent par ton Worker vers Claude (Haiku, Sonnet s'il hésite) qui les lit, les vocaux vers Groq Whisper qui les transcrit, puis ils sont oubliés. Le texte obtenu attend dans ta boîte aux lettres jusqu'à ce que le Cockpit le relève (30 jours au plus).
- Jusqu'à 9 images et 3 vocaux par envoi, 8 Mo par image.

## 3. « Écran → Cockpit » : toucher le dos

Envoie ce qui est affiché, sans passer par la feuille de partage.

1. **Raccourcis** › **＋** › `Écran → Cockpit`.
2. Actions :
   1. **Prendre une capture d'écran** ;
   2. puis les actions 4.1 à 4.7 du §1, en remplaçant *Entrée du raccourci* par *Capture d'écran*.

   Le plus rapide : duplique Vers Cockpit (appui long › **Dupliquer**), ajoute **Prendre une capture d'écran** en premier, et remplace les deux *Entrée du raccourci*.
3. **Réglages** › **Accessibilité** › **Toucher** › **Toucher le dos** › **Toucher deux fois** › **Écran → Cockpit**.

## 4. « Photo → Cockpit » : appareil photo direct

1. Duplique Vers Cockpit, nomme-le `Photo → Cockpit`.
2. Ajoute en premier **Prendre une photo** (afficher l'aperçu activé), et remplace les *Entrée du raccourci* par *Photo*.
3. Mets-le sur l'écran verrouillé ou dans le Centre de contrôle (§6).

Pratique pour une affiche, un menu, une carte de visite, un ticket de caisse ou un tableau blanc.

## 5. Raccourcis « Jarvis » (taper) et « Jarvis voix » (parler)

Pour une phrase sans pièce jointe (« ajoute du pain aux courses », « focus 30 min sur les impôts »), sans ouvrir l'app. La phrase part dans la boîte aux lettres et le Cockpit l'exécute à sa prochaine ouverture (Claude s'en occupe si Jarvis local ne comprend pas). Deux raccourcis, pour garder le choix :

**« Jarvis »** (clavier, avec le micro du clavier si tu veux dicter)

1. **Raccourcis** › **＋**, nomme-le exactement `Jarvis`.
2. Actions :
   1. **Demander une entrée** : type **Texte**, question `Jarvis ?` ;
   2. **Texte** : `Jarvis ` puis *Entrée demandée* (garde l'espace) ;
   3. **Obtenir le contenu de l'URL** : l'adresse du §1 en remplaçant `/capture` par `/box/to-cockpit`, `POST`, même en-tête, **Corps de la requête** : **Fichier** = *Texte*.

**« Jarvis voix »** (micro direct, mains libres) : duplique « Jarvis » (appui long › **Dupliquer**), renomme-le exactement `Jarvis voix`, et remplace **Demander une entrée** par **Dicter le texte** (Français, arrêter après une pause), puis mets *Texte dicté* dans l'action **Texte**.

Les noms comptent : les deux boutons du widget Scriptable (V0.23) lancent `Jarvis` et `Jarvis voix`.

**« Note rapide »** (V0.36 : une note dictée en un geste, depuis l'écran d'accueil)

1. Appui long sur **Jarvis voix** › **Dupliquer**, renomme la copie exactement `Note rapide`.
2. Dans l'action **Texte**, remplace `Jarvis ` par `Jarvis note : ` (garde *Texte dicté* derrière).
3. Écran d'accueil : appui long › **Modifier** › **Ajouter un widget** › **Raccourcis** › taille petite › touche le widget posé › **Raccourci** : **Note rapide**. Un toucher, tu parles, la note arrive dans le Cockpit (rangée dans son projet si Jarvis le reconnaît).

Pourquoi un raccourci et pas un lien : iOS ouvre les liens d'un widget dans Safari, qui n'a pas les données de l'app installée ; le raccourci passe par la boîte aux lettres, comme « Vers Cockpit ».

## 5 bis. Note Cockpit : à la place de l'app Notes (V0.39)

Le but : que le geste qui ouvrait Notes ouvre désormais une note Cockpit, sans réfléchir. On ne combat pas le réflexe, on le détourne : mêmes endroits, même rapidité, mais la note arrive dans le Cockpit (rangée dans son projet si Jarvis le reconnaît).

Les options comparées :

| Geste | Vitesse | Hors app | Verdict |
| --- | --- | --- | --- |
| **Bouton Action** (iPhone 15 Pro et plus) | 1 appui, même verrouillé | oui | le meilleur s'il est libre |
| **Centre de contrôle**, à la place de « Note rapide » d'Apple | 1 glissement + 1 toucher | oui | à faire dans tous les cas |
| **Écran verrouillé**, commande du bas | 1 appui long | oui | très bien |
| **Automatisation « quand j'ouvre Notes »** | 0 geste de plus | oui | le vrai casse-réflexe, à essayer |
| Toucher le dos trois fois | 3 tapes | oui | bien si le bouton Action est pris |
| Widget d'écran d'accueil, Siri | 1 toucher / la voix | oui | en complément |

Le choix est clair : un raccourci **Note Cockpit** au clavier (le micro du clavier reste là pour dicter), posé à la place de chaque entrée vers Notes. Il marche sans ouvrir l'app et même hors ligne (iOS renvoie l'envoi plus tard s'il échoue, ou te le signale).

**Créer « Note Cockpit »** (2 minutes)

1. Appui long sur **Jarvis** (§5) › **Dupliquer**, renomme la copie exactement `Note Cockpit`.
2. Touche l'action **Demander une entrée** : question `Note`, **Autoriser plusieurs lignes** activé.
3. Dans l'action **Texte**, remplace `Jarvis ` par `Jarvis note : ` (garde *Entrée demandée* derrière).
4. Touche l'icône du raccourci : choisis une couleur et le glyphe 📝, pour le reconnaître d'un coup d'œil.

**Le poser là où va ton pouce**

1. **Bouton Action** : Réglages › **Bouton Action** › fais défiler jusqu'à **Raccourci** › **Note Cockpit**.
2. **Centre de contrôle** : ouvre-le › **＋** en haut à gauche › touche le **–** de **Note rapide** (Apple) pour la retirer › **Ajouter une commande** › **Raccourcis** › **Note Cockpit**. Mets-la à la même place que l'ancienne.
3. **Écran verrouillé** : appui long › **Personnaliser** › écran verrouillé › touche la commande de gauche › **Raccourcis** › **Note Cockpit**.
4. **Le casse-réflexe** (facultatif, mais redoutable) : Raccourcis › **Automatisation** › **＋** › **App** › **Notes** › **Est ouverte** › **Exécuter immédiatement** › **Note Cockpit**. Chaque fois que tu ouvres Notes par habitude, la note Cockpit s'ouvre par-dessus : écris, c'est rangé. Garde Notes pour relire tes anciennes notes ; quand tu n'en as plus besoin, sors Notes du Dock et mets le Cockpit à sa place.

**Une icône « Note » sur l'écran d'accueil, à côté du Cockpit** (V0.45)

iOS ne sait pas ouvrir l'app installée directement sur une page précise depuis une deuxième icône : une icône web ouvre Safari, ou une deuxième copie de l'app avec ses propres données (vides). La bonne icône, c'est le raccourci **Note Cockpit**, posé comme une app :

1. Raccourcis › appui long sur **Note Cockpit** › **Partager** › **Sur l'écran d'accueil**.
2. Nom : `Note`. Touche l'icône pour choisir une photo (une capture de l'icône du Cockpit avec un ✎, par exemple), puis **Ajouter**.
3. Range-la à côté du Cockpit. Un toucher : le champ s'ouvre, tu écris (ou dictes avec le micro du clavier), c'est envoyé, même hors ligne.

La note arrive dans le Cockpit à la prochaine ouverture, **avec un titre** trouvé par Jarvis (V0.45) et rangée dans son projet si Jarvis le reconnaît. Pour écrire longuement dans l'app elle-même, le crayon bleu ✎ est maintenant sur toutes les pages, à gauche de Jarvis.

**Écrire dans le Cockpit**

- La première ligne devient le titre. Tu peux écrire en mise en forme simple : `- ` pour une puce, `[ ] ` pour une case, `**gras**`.
- Commence par le nom d'un projet (« Rénovation : appeler le carreleur ») pour que Jarvis la range dedans.
- Pour une note longue avec photos, ouvre l'app : bouton **＋** › **Note**.

## 6. Accès rapides

- **Centre de contrôle** (iOS 18 et plus) : ouvre le Centre de contrôle › **＋** en haut à gauche › **Ajouter une commande** › **Raccourcis** › choisis **Vers Cockpit**, **Photo → Cockpit** ou **Jarvis**.
- **Écran verrouillé** : appui long sur l'écran verrouillé › **Personnaliser** › écran verrouillé › touche une des deux commandes du bas › **Raccourcis** › **Photo → Cockpit** ou **Jarvis**.
- **Toucher le dos** : §3 (deux fois) ; trois fois peut lancer **Jarvis**.
- **Bouton Action** (iPhone 15 Pro et plus) : Réglages › **Bouton Action** › **Raccourci** › **Note Cockpit** (§5 bis), **Jarvis voix**, **Jarvis** ou **Note rapide**.
- **Widget Scriptable « Cockpit Widget »** (V0.23) : en taille moyenne ou grande, deux boutons **⌨︎ Écrire à Jarvis** et **🎙 Parler** lancent ces deux raccourcis. Mets à jour le script dans Scriptable avec `scriptable/Cockpit Widget.js`.
- **Écran verrouillé, compte à rebours** (V0.44) : appui long sur l'écran verrouillé › **Personnaliser** › widgets › **Scriptable** (rectangulaire, rond, ou au-dessus de l'heure) › touche-le › Script **Cockpit Widget**. Le prochain rendez-vous s'affiche avec « dans 25 min », mis à jour par iOS à la minute.
- **Siri** : « Dis Siri, Jarvis voix ».
- **Mac** (si tu en as un) : les raccourcis arrivent par iCloud. Vers Cockpit apparaît dans le menu **Partager** et dans **Actions rapides** du Finder.

## 6 bis. Rappels par lieu (V0.44)

En arrivant au supermarché, à la pharmacie, au bureau… l'iPhone te montre ce que le Cockpit a pour cet endroit.

**Ce qui compte pour un lieu**
- la liste qui porte son nom (« Courses » pour le supermarché) ;
- les tâches avec son tag : `courses`, `pharmacie`, `bureau`, `maison`, `colis` (poste, point relais), `bricolage`, `gare`, `boulangerie`, ou un tag libre `lieu-garage` ;
- Jarvis pose le tag tout seul : « quand je serai à la pharmacie, prendre du Doliprane », « au garage, demander le devis ».

**Installer (une fois)**
1. Scriptable › **＋** › colle `scriptable/Cockpit Ici.js` › nomme-le **Cockpit Ici** (il utilise la clé déjà enregistrée par Cockpit Sync).
2. Raccourcis › **Automatisation** › **＋** › **Arriver** › choisis le lieu (ton supermarché) › **Exécuter immédiatement**.
3. Action **Scriptable › Run Script** : Script **Cockpit Ici**, Parameter : `courses` (ou `pharmacie`, `bureau`, `garage`…). Décoche « Run In App ».
4. Recommence pour chaque lieu. Rien à faire là-bas : pas de notification.

## 6 ter. Reels Instagram (V0.47)

Partage un Reel ou une publication au Cockpit, sans rien dire : il le lit et le range selon son thème.

### Le raccourci « Reel → Cockpit » (2 min, sans consigne)

1. App **Raccourcis** › **＋** › nomme-le `Reel → Cockpit`.
2. Touche **ⓘ** › active **Afficher dans la feuille de partage**, types **URL** et **Texte**.
3. Ajoute **Obtenir le contenu de l'URL** :
   - URL : l'adresse `…/capture` (Réglages › Raccourcis et guides › Raccourci « Vers Cockpit » › **Copier l'adresse**) ;
   - **Méthode** `POST`, **En-têtes** : `Authorization` = l'en-tête copié (clé des raccourcis) ;
   - **Corps** : **Formulaire**, un champ Texte, clé `texte`, valeur *Entrée du raccourci*.
4. Ajoute **Afficher la notification** : *Contenu de l'URL*.

Dans Instagram : **Partager** (l'avion en papier) › fais défiler la rangée du bas › **Partager vers…** (ou **Plus**) › **Reel → Cockpit**. Le Reel est lu tout de suite par ta boîte aux lettres, et la notification dit ce qui a été compris : « Envoyé au Cockpit ✓ (Reel lu, audio écouté) » et le début de la légende.

Le raccourci « Vers Cockpit » du §1 marche aussi : laisse la question vide.

### Capture d'écran d'un Reel (V0.48)

Le lien seul donne la légende et l'audio, mais pas ce qui s'affiche à l'écran à un instant précis (le nom d'un resto en surimpression, une liste, un prix). La capture le donne. Les deux ensemble, c'est le Reel compris en entier.

**Le geste** : dans le Reel, au bon moment, **Partager** (l'avion en papier) › **Copier le lien**, puis touche deux fois le dos de l'iPhone (**Écran → Cockpit**, §3). Le menu de consignes s'affiche : 📍 Bonne adresse, 💡 Astuces et avis, ou 🤖.

La notification dit : « Envoyé au Cockpit ✓ (Reel lu, audio écouté + 1 image lue) ». Sans lien copié, la capture part seule et elle est lue quand même (le @compte et le texte visibles à l'écran).

**Ajouter le lien copié au raccourci Écran → Cockpit** (2 min) :

1. Juste après **Prendre une capture d'écran**, ajoute **Obtenir le presse-papiers**.
2. **Si** *Presse-papiers* **contient** `instagram.com` : action **Texte** = *Presse-papiers*. **Sinon** : rien. **Fin si**.
3. Dans **Obtenir le contenu de l'URL**, le champ `texte` prend *Si le résultat*.
4. À la fin : **Si** *Presse-papiers* **contient** `instagram.com` › **Copier dans le presse-papiers** un **Texte** vide (pour ne pas renvoyer ce lien avec la capture suivante). **Fin si**.

Il faut aussi redéployer le Worker de la boîte aux lettres (`worker/mailbox.js` de la V0.48) : avant, un lien envoyé avec une image n'était pas lu.

### Ce qui est lu

- La **légende complète**, avec ses retours à la ligne (les hashtags sont gardés, 8 au plus), et l'auteur.
- L'**audio** (voix off, explications), transcrit par Whisper, **quand Instagram fournit la vidéo**. Il ne la fournit pas pour un Reel monté sur une musique du catalogue : le Cockpit le sait et le dit à l'IA, qui n'invente rien.
- L'**image de couverture**, décrite par Claude Haiku (environ 0,2 centime) dès que l'audio manque ou que la légende est courte : texte affiché à l'écran, plat, lieu, produit.
- Instagram ferme la page au serveur : Claude cherche la publication sur le web (environ 2 centimes).
- **Le récap (V0.55)** : Claude Haiku en tire un titre parlant et 3 à 8 puces utiles (sujet, lieu, prix, étapes, à retenir). C'est lui qui fait la note, avec la source (@compte et lien) : plus de légende recopiée ni de hashtags. Environ 0,1 centime.
- **Format des notes (V0.57)** : titre lisible (« 3 réglages Safari d'iOS 27.3 », jamais « Reel de @compte »), « En bref » en une phrase, « À retenir », « Étapes » pour un tutoriel, « Pratique » pour un lieu. Les « abonne-toi, commente SAFARI » tiennent en une ligne « Appel de l'auteur ». La source (@compte, lien) s'affiche en fiche en haut de la note. Les anciennes notes restées brutes sont remises au propre toutes seules à l'ouverture des Notes, avec **Annuler**.

### Comment il range, sans consigne

| Le Reel parle de… | Ce que Jarvis propose |
| --- | --- |
| un resto, un bar, un spot, un hôtel, une rando | un **lieu** (adresse, horaires, prix, conseils) dans la liste de lieux de la ville ou du pays (« Lieux Lyon », « Recommandations Thaïlande »…), ouvrable dans Plans ; rattaché au projet de voyage s'il y en a un |
| une recette | une **note** (ingrédients, étapes) + l'élément dans **Recettes** |
| un film, un livre, un produit, une appli | un élément dans la **liste de recos** qui correspond (Films et séries, Livres, À acheter…), avec pourquoi c'est recommandé |
| des conseils, un tutoriel | une **note** structurée avec les points clés |
| rien de lisible (musique seule, pas de légende) | rien : il te dit ce qu'il voit et te demande pourquoi tu le gardais |

| un thème sans projet (dessin, plongée, couture, un sport) | en plus, **un projet à créer** à ton nom de thème (« Dessin »), où vont la note et la liste (V0.55). Une consigne d'un mot (« dessin ») veut dire la même chose. |

Chaque élément garde le lien du Reel et le @compte. Plusieurs actions (une liste créée et un lieu, une note et une recette) attendent ton accord dans l'**Inbox** : un geste pour tout valider, ou décoche ce qui ne va pas. Une seule action sûre est faite tout de suite, avec **Annuler**.

### Qui range quoi : l'IA ou toi ? (V0.55)

Tu n'as rien à toucher pour que ce soit rangé. À l'ouverture du Cockpit (et toutes les 5 minutes quand il est ouvert), Jarvis lit tout ce qui est arrivé :

- **Avec une consigne claire** (« note ça pour la Thaïlande », « crée les tâches ») : c'est fait tout de suite, avec **Annuler**.
- **Sans consigne, ou avec un mot** (« dessin ») : Jarvis prépare une proposition dans l'**Inbox** (« Jarvis propose » : projet, note, liste, tâche cochés d'avance). Un toucher sur **Tout faire**, ou décoche ce qui ne va pas.
- **Les boutons Tâche, Note, Liste, Suivi** en dessous servent seulement si tu veux ranger toi-même, sans l'IA. Ils gardent le récap et la source, pas l'en-tête technique.

Chaque carte de l'Inbox dit où en est Jarvis (V0.57) : **⏳ Jarvis analyse** (il rangera seul ce qui est clair), **⏸ En attente du réseau**, ou **✋ À toi** (il a fini : valide sa proposition, ou choisis toi-même).

**Le projet n'est jamais imposé (V0.60)** : quand Jarvis hésite, il montre les projets possibles en boutons (le plus probable d'abord), « Autre… » pour tous les voir et « ＋ Nouveau projet ». Dans une proposition de l'Inbox, la ligne « Projet : … · Changer » permet d'en choisir un autre avant de valider.

Une note déjà mal lue (l'écran « Voir cette publication dans l'appli », ou une note qui commence par « Jarvis --- [Reel Instagram… ») a un bouton **🔄 Relire la publication** : le lien est relu et la note devient le récap, dans le même projet. Annuler remet l'ancienne.

### Ton raccourci actuel (Rappels › Scriptable) affiche « Scriptable could not present this interaction »

La feuille de partage d'Instagram ne peut pas ouvrir l'app Scriptable. Dans l'action **Run saved script « Cockpit Sync »**, touche **›** et désactive **Run In App** (« Exécuter dans l'app ») et **Show When Run**. Ou supprime simplement cette action : le rappel ajouté à l'Inbox part au Cockpit à la prochaine synchro, et le Reel y est lu de la même façon. Le raccourci « Reel → Cockpit » ci-dessus est plus direct : il ne passe ni par Rappels ni par Scriptable.

## 6 quater. Santé : nuit et pas (V0.50)

Chaque matin, une automatisation lit l'app Santé et envoie au Cockpit une phrase comme `Jarvis santé sommeil 6h40 pas 8432`. Après une nuit de moins de 6 h, l'accueil le dit et la journée proposée est allégée (3 blocs au plus). Le journal de vie (Suivi) montre la nuit et les pas de chaque jour. Rien ne part ailleurs que dans ta boîte aux lettres.

1. **Raccourcis** › **Automatisation** › **＋** › **Heure de la journée** : 8 h 00, tous les jours, **Exécuter immédiatement**.
2. Actions :
   1. **Rechercher des échantillons de santé** : type **Analyse du sommeil**, date de début **dans les 12 dernières heures**, valeur **Endormi** (ou les 4 valeurs « Endormi… » selon ta version d'iOS) ;
   2. **Obtenir les détails des échantillons de santé** : **Durée** ;
   3. **Calculer les statistiques** : **Somme** (le résultat est en secondes : le Cockpit le sait) ;
   4. **Rechercher des échantillons de santé** : type **Nombre de pas**, date de début **hier** ;
   5. **Calculer les statistiques** : **Somme** ;
   6. **Texte** : `Jarvis santé sommeil ` *Somme (1)* ` pas d'hier ` *Somme (2)* ;
   7. **Obtenir le contenu de l'URL** : comme le raccourci « Jarvis » (§5), corps = *Texte*.
3. La première fois, autorise l'accès à Santé.

Les noms des actions peuvent varier selon ta version d'iOS. Pour tester sans automatisation, tape à Jarvis `santé sommeil 5h20` : l'accueil affiche « Nuit courte ». Le Cockpit comprend aussi `sommeil 6:40`, `sommeil 400 min`, `j'ai dormi 7 h`, `pas 10 234`.

## 7. Si ça coince

| Ce que tu vois | Que faire |
| --- | --- |
| « Clé refusée » | L'en-tête doit être `Bearer ` (avec l'espace) suivi de ta clé : recopie-le avec **Copier l'en-tête**. |
| « Clé des raccourcis : dépôt seulement » | Normal : la clé des raccourcis ne sert qu'à envoyer. Pour la synchro (Scriptable, app), garde la clé principale. |
| « image(s) non lue(s) » | Claude n'est pas branché sur le Worker : voir [Activer Claude](JARVIS.md#activer-claude-et-la-dictée-une-fois). La note est créée quand même, sans le texte des images. |
| « HEIC » dans la note | Il manque l'action **Convertir** en JPEG (§1, étape 4.3). |
| Une seule image lue sur plusieurs | Remplace l'étape 4.3 par **Répéter avec chaque** élément de *Images* (convertir, redimensionner), puis donne *Résultats de la répétition* au champ `image`. |
| « Scriptable could not present this interaction » | Lancé depuis une feuille de partage, Scriptable ne peut pas s'ouvrir : désactive **Run In App** dans l'action Scriptable du raccourci (§6 ter). |
| Publication Instagram notée « Voir cette publication dans l'appli » | Corrigé côté serveur (V0.48.3) : l'image que le raccourci tire d'un lien Instagram n'est que l'aperçu de la page web, avec le mur de connexion. Le lien est maintenant lu (légende, auteur, image de la publication) et cet aperçu est ignoré. Rien à changer dans le raccourci : redéploie le Worker. |
| Reel « lu sans l'audio (musique protégée) » | Normal pour un Reel sur une musique du catalogue : la légende et l'image de couverture sont lues. |
| Capture d'un Reel : « 1 image lue » sans « Reel lu » | Le lien n'est pas parti : copie-le juste avant (Partager › Copier le lien), vérifie l'étape « Obtenir le presse-papiers » (§6 ter), et que le Worker est à jour. |
| Rien n'arrive dans le Cockpit | Ouvre le Cockpit : il relève à l'ouverture. Réglages › Données montre la dernière synchro. |
