# E-mails et widget Claude : mode d'emploi (V0.38)

Ce guide est aussi accessible depuis le Cockpit : **Réglages › Raccourcis et guides**.

---

## 1. Ce que tes actions du Cockpit changent dans ta vraie boîte

Le Cockpit fait deux choses différentes. Il **trie pour toi**, et ce tri n'existe que dans le Cockpit. Il **range dans la boîte** quand tu le lui demandes, et là le changement se voit partout (Mail sur iPhone, webmail, Outlook…).

| Ce que tu touches dans le Cockpit | Dans ta vraie boîte |
|---|---|
| **Corbeille** (ou balayer pour supprimer) | Le message part dans la Corbeille de la boîte. Rien n'est effacé pour de bon. |
| **Archiver** | Le message quitte la Réception et va dans le dossier d'archives choisi (Gmail : « Tous les messages »). |
| **Spam** | Le message part dans le dossier Indésirables / Spam, et le Cockpit retient l'expéditeur. |
| **Ranger dans…** | Le message va dans le dossier de ton choix. |
| **Lu** | Le message est marqué comme lu. |
| **Ménage rapide** (« Tout archiver », « Tout supprimer » d'un expéditeur) | Comme Archiver ou Corbeille, pour tous ses messages d'un coup. |
| Onglet **À lire** et expéditeurs **ignorés** (V0.38) | Si tu as choisi un dossier « À lire » (section 2) : ils quittent ta Réception et vont dans ce dossier, à chaque relève. Sinon, rien ne bouge. |
| **Reclasser → À traiter** un message rangé dans « À lire » | Il revient dans ta Réception. |
| Onglet **Jarvis**, **Garder**, **Plus tard**, **En attente** | **Rien.** Le message reste dans ta Réception : c'est le tri du Cockpit. |

**Ce qu'il faut retenir :**
- **Tu n'as pas besoin de réorganiser tes boîtes toi-même.** Le Cockpit lit ta Réception et fait le tri à ta place. Tes dossiers actuels peuvent rester comme ils sont.
- **Avec le dossier « À lire »**, ta Réception (dans Mail, le webmail…) ne garde que ce qui compte : newsletters et promos partent dans « À lire » toutes seules.
- Pour vider le reste, utilise **Archiver**, **Corbeille** ou **Spam**. **Garder** et **Plus tard** ne déplacent rien.
- Si une action échoue avec « Dossier … introuvable », c'est que le Cockpit ne sait pas encore quel dossier utiliser dans cette boîte : voir la section 2.

## 2. L'écran « Dossiers de la boîte » (une fois par boîte)

Chaque fournisseur nomme ses dossiers à sa façon. Tu indiques une fois où vont Spam, Corbeille, Archiver et À lire, et le Cockpit s'en souvient.

**À lire (V0.38) :** laisse « Créer « À lire » dans la boîte » (le choix proposé). En touchant Enregistrer, le Cockpit crée le dossier et y range tout de suite ce qui est déjà dans son onglet À lire (100 messages par relève au plus). Ensuite, chaque relève fait pareil pour les nouveaux. Tu préfères garder ta Réception telle quelle : choisis « Ne pas ranger ». Une boîte réglée avant la V0.38 te repropose l'écran une fois, pour ce nouveau choix.

**Quand il s'ouvre :** tout seul, la première fois que tu ouvres E-mails avec une boîte pas encore réglée, ou quand une action ne trouve pas son dossier. Il est aussi dans **Réglages › E-mails › Dossiers de chaque boîte**.

**Que choisir :**

| Boîte | Spam | Corbeille | Archiver |
|---|---|---|---|
| **La Poste** | Indésirables | Corbeille | un dossier de « Mes dossiers » (crée « Archives » sur laposte.net si tu n'en as pas) |
| **Gmail / Google (dont entreprise)** | [Gmail]/Spam | [Gmail]/Corbeille | [Gmail]/Tous les messages |
| **Outlook / Hotmail** | Courrier indésirable | Éléments supprimés | Archives |
| **iCloud** | Junk | Deleted Messages | Archive |

Ensuite, touche **Enregistrer**. Si tu n'es pas sûr, choisis « Plus tard » : l'écran reviendra à la première action qui en a besoin.

**Si l'écran affiche « Boîte aux lettres pas encore à jour (redéploie le Worker) » :** c'était un bug du Cockpit, corrigé en V0.37.2. Une fois la mise à jour en ligne, ferme et rouvre le Cockpit pour que la liste de tes dossiers s'affiche. Si le message revient quand même, va sur Cloudflare › Workers › cockpit-mailbox › Deployments et vérifie que le dernier déploiement est réussi.

## 3. Le widget Claude

Le widget est créé par Claude et lit un seul fichier, **« Cockpit widget.json »**, que le Cockpit écrit dans ton Google Drive.

```
Cockpit (iPhone) → ta boîte aux lettres (Worker) → « Cockpit widget.json » dans Mon Drive → widget Claude
```

### A. Google Cloud (une fois)

Utilise **le même projet** que pour la connexion Gmail du Cockpit.

1. **API et services › Bibliothèque** › « Google Drive API » › **Activer**. Si tu l'as déjà fait, passe à la suite.
2. **Les champs d'application : rien à faire.** Le Cockpit demande le droit `drive.file` (seulement les fichiers qu'il crée lui-même). Google le range parmi les droits **non sensibles**. Il n'a donc pas besoin d'être validé, ni même d'être ajouté à la liste « Accès aux données » : le Cockpit le demande au moment de la connexion.
3. **Le bandeau jaune « Votre application doit être validée » et « Votre branding n'est pas visible » : ignore-les.** La validation de Google sert seulement aux applis publiques, utilisées par des inconnus. Le Centre de validation l'indique lui-même : « La validation n'est pas requise ». Ton appli est pour toi seul.
4. **Audience › Utilisateurs de test :** vérifie que l'adresse Google qui recevra le fichier y figure, si l'appli est en mode « Test ».
   - En mode « Test », Google déconnecte l'appli au bout de 7 jours. Si le widget s'arrête au bout d'une semaine, reconnecte Drive dans le Cockpit.
   - Pour éviter ça, passe l'appli **En production** (Audience › Publier l'application). Elle reste privée, et Google affichera juste « Google n'a pas validé cette application » à la connexion : touche **Paramètres avancés › Accéder à … (non sécurisé)**.

### B. Le Cockpit

1. **Réglages › Raccourcis et guides › « Google Drive (widget Claude) » › Connecter.**
2. Choisis ton compte Google. Si Google affiche « Google n'a pas validé cette application », touche **Paramètres avancés**, puis **Accéder à …**. C'est ton appli, c'est normal.
3. Coche l'accès demandé, puis **Continuer**. La page « Google Drive connecté ✓ » s'affiche.
4. Reviens dans le Cockpit et fais une petite modification (coche une tâche, par exemple) : le résumé part et le fichier est créé.
5. Dans l'app Google Drive, **Mon Drive** (tout en haut) : « Cockpit widget.json » apparaît.
   - Ne le modifie pas et ne le supprime pas. Tu peux le déplacer dans un dossier si tu veux.
   - Ne crée jamais ce fichier à la main : le Cockpit ne le verrait pas et en créerait un second.

### C. Claude

1. claude.ai › **Paramètres › Connecteurs** › **Google Drive** connecté avec **le même compte Google**.
2. Sur l'iPhone, il te faut iOS 26.4 ou plus et la dernière version de l'app Claude. Ouvre l'app, puis va dans Artifacts › « Cockpit du jour ».
3. Écran d'accueil : appui long › **Modifier › Ajouter un widget › Claude** › Widgets. Ensuite, appui long sur le widget › **Modifier le widget** › choisis « Cockpit du jour ». Touche **Autoriser** pour Google Drive.
4. Écran verrouillé : appui long › **Personnaliser** › ajoute « Widgets » de Claude › choisis « Cockpit du jour ».

**Ce qu'il affiche :**
- Les compteurs : focus, en retard, mails, en attente.
- Puis le tableau de la journée : rendez-vous à venir, focus, fins de projet, tâches en attente, fils à reprendre et e-mails à traiter.

**Quand il se met à jour :** le widget relit le fichier toutes les 15 minutes au mieux (iOS décide du moment exact), ou quand tu touches ↻. Le fichier, lui, change quand tu ouvres le Cockpit, et dès qu'une tâche change (V0.91). Tu viens de cocher une tâche et le widget la montre encore : touche ↻. « Pas à jour » veut dire que le Cockpit n'a pas été ouvert aujourd'hui.

## 4. La Poste : ne plus faire bloquer le compte (V0.43)

La Poste bloque un compte (« Votre compte est temporairement bloqué pour des raisons de sécurité ») quand elle voit des connexions trop nombreuses, trop rapprochées ou venues de pays différents. Chaque nouvel essai pendant le blocage le prolonge.

**Ce que fait le Cockpit depuis la V0.43 :**

| Avant | Maintenant |
|---|---|
| Jusqu'à 3 connexions par relève (relève, message entier pour Jarvis, rangement « À lire ») | 1 seule |
| 1 connexion par geste (lire, archiver, analyser…) | 1 par lot ; les gestes qui s'enchaînent en moins de 90 s réutilisent la même |
| Relire un message = se reconnecter | Un message déjà lu ou analysé se relit sans connexion (gardé 14 jours) |
| Écran E-mails ouvert : une « vérification » toutes les 10 min | Jamais pour La Poste : l'état est celui de la dernière relève |
| Connexions depuis le centre Cloudflare le plus proche (il change selon l'endroit où tu es) | Toujours depuis le même endroit, en Europe de l'Ouest (boîte aux lettres e-mails, liaison `MAILGATE`) |
| Refus « NO Invalid login » pris pour une panne : nouvel essai tous les quarts d'heure | Reconnu comme refus : un essai seul 6 h plus tard, puis 24 h, puis plus rien (« Réessayer » ou nouveau mot de passe) |
| Panne : nouvel essai tous les quarts d'heure | Essais espacés : 15 min, 30 min, 1 h, 2 h, 3 h |
| Pas de limite | Plafond La Poste : 4 connexions par 10 min, 30 par 24 h (le Cockpit attend au-delà, sans rien tenter) |
| Ouvrir la liste lisait d'avance 3 messages (3 connexions, V0.41) | La lecture d'avance ne contacte jamais La Poste : seulement les messages déjà gardés par le serveur (V0.43.1) |
| Refus noté par une ancienne version (« NO Invalid connexion refusée ») | Reconnu comme refus dès la mise à jour : pas de nouvel essai seul avant 6 h après lui (V0.43.1) |

**V0.44.2 : quand Mail sur l'iPhone marche mais pas le Cockpit.** Depuis décembre 2026, La Poste refuse souvent les connexions IMAP qui viennent d'adresses de centres de données ou de VPN, en répondant « NO Invalid login or password » même avec le bon mot de passe. Le Cockpit se connecte depuis Cloudflare, donc depuis ce genre d'adresse ; Mail sur l'iPhone se connecte depuis ton forfait mobile. Ce n'est donc pas ton compte qui est bloqué, seulement les serveurs. Le Cockpit :
- ne réessaie plus jamais seul après un refus de La Poste (seuls un nouveau mot de passe ou « Réessayer », une fois par heure, le relancent) ;
- relève La Poste toutes les 2 h (le bouton Relever : une fois par quart d'heure au plus) ;
- plafonne à 3 connexions par 10 min et 16 par jour.

**Région :** les connexions partent d'Europe de l'Ouest. Si tu es loin de l'Europe, tu peux ajouter dans Cloudflare la variable `MAIL_REGION` (par exemple `apac` pour l'Asie) : le Cockpit se connecte alors depuis cette région, plus proche de ton iPhone.

**Si le compte est bloqué :**
1. Ne touche pas « Réessayer » tout de suite, et ferme l'app Mail de l'iPhone si la boîte y est aussi configurée (elle réessaie en boucle).
2. Connecte-toi sur laposte.net depuis Safari : La Poste demande de changer le mot de passe.
3. Mets le nouveau mot de passe dans Cloudflare › cockpit-mailbox › Settings › Variables and Secrets, secret `IMAP_PASS` (ou `IMAP_PASS_2`… selon la boîte). Le Cockpit repart seul à la relève suivante.
4. Garde une seule app qui relève La Poste en continu. Si la boîte est aussi dans Mail sur l'iPhone, règle Réglages › Mail › Comptes › Nouvelles données sur « Manuellement » pour ce compte.

### Relais depuis l'iPhone (V0.46.1)

La Poste refuse les serveurs du Cockpit, mais accepte Mail sur l'iPhone. Une automatisation Raccourcis envoie chaque e-mail La Poste reçu par Mail au Cockpit. Il y est rangé comme s'il avait été relevé (À traiter, À lire, Jarvis), sans aucune connexion à La Poste.

**Mise en place (une fois, 5 minutes) :**
1. Réglages › Apps › Mail › Comptes › Nouvelles données : mets le compte La Poste sur **Chercher**, toutes les 15 minutes. L'automatisation ne part que quand Mail reçoit le message.
2. Dans le Cockpit, E-mails › ⚙︎ : mets la boîte La Poste **en pause**. Le Cockpit ne tente plus rien depuis ses serveurs.
3. App Raccourcis › Automatisation › **＋** › **E-mail**. Choisis le **Compte** La Poste.
   - iOS exige un filtre en plus du compte. Ajoute **Objet contient** `e` : presque tous les objets contiennent un « e ». N'utilise pas une espace : le champ paraît vide et l'automatisation peut ne jamais partir.
   - Supprime la ligne vide « Expéditeur est… » si elle reste, puis coche **Exécuter immédiatement**.
4. Nouveau raccourci, sans action « Obtenir les adresses e-mail » :
   1. **Répéter avec chaque élément** de *Entrée du raccourci*. Si plusieurs e-mails arrivent d'un coup, chacun part, et le Cockpit ignore les doublons.
   2. Dans la boucle, ajoute **Obtenir le contenu de l'URL** :
      - URL : `https://cockpit-mailbox.<ton-compte>.workers.dev/mail/push` ;
      - Méthode : POST ;
      - En-tête `Authorization` : `Bearer ` + la clé des raccourcis ;
      - Corps de requête JSON avec trois champs texte. Pour chacun, insère la variable *Élément de répétition*, puis **touche-la de nouveau** et choisis la propriété : `from` = Expéditeur, `subject` = Objet, `body` = Contenu. La pastille doit afficher le nom de la propriété (« Expéditeur », « Objet », « Contenu »). Si elle affiche encore « Élément de répétition », c'est l'e-mail entier qui part dans les trois champs, et le Cockpit ne peut pas le ranger.
   3. Pas de champ `date` : Raccourcis ne la donne pas, et le Cockpit prend l'heure d'arrivée.
5. Ouvre l'automatisation (pas le raccourci) et vérifie que **Exécuter immédiatement** est coché, et que **Avertir lors de l'exécution** est décoché.
6. Envoie-toi un e-mail sur l'adresse La Poste, avec un « e » dans l'objet : il apparaît dans E-mails, avec la pastille La Poste.

**Ce qui change pour ces messages (V0.47.2) :** Archiver, Corbeille et Spam (et le balayage) marchent, mais **dans le Cockpit seulement** : le message quitte tes listes, et Mail le garde où il est (le Cockpit ne se connecte pas à La Poste). Pour ignorer aussi les prochains e-mails d'un expéditeur, utilise « Spam » dans le Ménage rapide ou sa fiche (la règle est alors ajoutée). « Désabonner » apparaît quand le texte de l'e-mail contient un lien de désabonnement ; il ouvre la page de l'expéditeur. « Ranger dans… » reste à faire dans Mail. Jarvis, Tâche…, À lire et Reporter marchent comme avant. Une boîte en pause (sans relais) se comporte pareil pour Archiver, Corbeille et Spam. Les pièces jointes ne sont pas relayées. Un même e-mail envoyé deux fois n'est gardé qu'une fois.

## 5. Si ça coince

| Ce que tu vois | Quoi faire |
|---|---|
| Widget : « Fichier introuvable » | Le fichier n'existe pas encore dans Mon Drive. Refais l'étape B, puis vérifie que Claude utilise le même compte Google (étape C1). |
| Réglages : une erreur Drive | Reconnecte Google Drive (bouton de la même ligne). En mode « Test », c'est à refaire tous les 7 jours (voir A4). |
| Google : « accès bloqué » / « app non autorisée » | Ton adresse n'est pas dans les utilisateurs de test (A4). |
| E-mails : « 4 connexions en 10 min, le Cockpit attend… » | Normal : le plafond La Poste protège le compte. L'action marchera après l'attente indiquée. |
| E-mails : une action reste dans « Échec » | Ouvre Réglages › E-mails › Dossiers de chaque boîte et vérifie les trois dossiers de cette boîte. |
