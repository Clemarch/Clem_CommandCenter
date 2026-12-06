# Jarvis : l'assistant du Cockpit (V0.3, local)

Jarvis comprend des phrases en français et les exécute dans le Cockpit, **sans réseau et à 0 €**. Chaque action affiche un bandeau avec **Annuler**. Ce qu'il ne comprend pas n'est jamais perdu : la phrase devient une tâche (barre du Cockpit) ou part dans l'Inbox (Siri, capture).

## 1. Dans l'app

- **Barre du Cockpit** (« Tâche ou commande pour Jarvis… ») : tape une phrase, ou touche le **micro**. Le micro utilise la reconnaissance vocale de Safari. Si iOS la refuse dans l'app installée, le champ s'ouvre : touche alors 🎙 sur le clavier pour dicter.
- **Capture (＋)** : une phrase qui commence par « Jarvis » est exécutée tout de suite au lieu d'aller dans l'Inbox.
- Le **?** de la barre montre des exemples ; touche-en un pour l'essayer.

## 1 bis. Rangement automatique des captures

Les captures claires sont rangées toutes seules, avec **Annuler** qui les remet dans l'Inbox. Ça vaut pour celles faites dans l'app (＋) et pour celles venues de Rappels.

- Exemple : « rappelle-moi de mettre mes lentilles demain matin 8h30 » devient la tâche « Mettre mes lentilles » pour demain à 08:30.
- Si la synchro ajoute l'échéance du rappel, « (le 07/12 à 08:30) », c'est elle qui compte.
- Les autres captures attendent dans l'**Inbox** : icône en haut du Cockpit, avec le nombre à trier.
- Dans l'Inbox, « Tâche » lit aussi la date dans la phrase.
- Réglage : **Réglages › Jarvis › Ranger tout seul les captures claires**.

**Relance et sonnerie :**
- « avec relance 5 min après » ajoute une relance.
- « avec alarme » ou « sonnerie » demande une vraie sonnerie de réveil.
- Ces deux options se règlent aussi dans la fiche de la tâche, rubrique Temps.
- Elles passent dans Rappels et Horloge par la synchro : le Cockpit, comme toute app web sur iPhone, ne peut pas sonner lui-même.

## 2. Ce que Jarvis comprend

| Pour… | Exemples |
| --- | --- |
| Ajouter à une liste | « ajoute du lait et des œufs aux courses », « courses : pain, beurre », « mets un livre de cuisine dans cadeaux inoushka » |
| Cocher un élément | « j'ai acheté le lait », « coche pain complet dans les courses » |
| Créer une tâche | « appeler le plombier demain 18h », « rappelle-moi de payer les impôts avant le 15, c'est important », « réserver l'hôtel pour le projet roadtrip asie #voyage » |
| Cocher une tâche | « plombier c'est fait », « j'ai fini de déclarer les impôts » |
| Reporter | « reporte les impôts à lundi », « repousse le dentiste à plus tard », « décale le plombier d'une heure » |
| Suivis | « +1 sport », « +1 escalade en salle », « +2 lecture », « j'ai fait de l'escalade », « un point en culture » |
| Fils continus | « nouveau fil : apprendre le thaï », « séance photos : album 2019 », « j'ai avancé sur le tri des photos » |
| Notes | « note : le code du portail est 1234 » |
| Projets | « nouveau projet déménagement » |

Dates comprises : aujourd'hui, ce soir, demain (matin, soir), après-demain, lundi… dimanche, ce week-end, la semaine prochaine, dans 3 jours / 2 heures, le 15, le 20 décembre, 12/01, à 18h, 14h30, midi. « Avant le… » ou « d'ici… » posent une **deadline** (l'importance monte à « Importante »). « Important », « critique », « urgent » règlent les niveaux ; `#tag` ajoute un tag ; « pour le projet X » range la tâche dans le projet.

## 3. « Dis Siri, Jarvis » (hors de l'app)

Une PWA ne peut pas être ouverte ni écrite par Siri. Jarvis passe donc par l'app Rappels : Siri dépose ta phrase dans la liste `Cockpit · Inbox`, et le Cockpit l'exécute **à sa prochaine ouverture** (un bandeau « Siri · … » le confirme, avec Annuler).

### Créer le Raccourci « Jarvis » (2 minutes)

1. App **Raccourcis** › **＋**. Nomme-le **Jarvis** (c'est la phrase que Siri reconnaîtra).
2. Action **Dicter le texte** : langue *Français*, *Arrêter l'écoute* : *Après une pause*.
3. Action **Ajouter un nouveau rappel** : titre = `Jarvis ` puis la variable *Texte dicté* (garde l'espace après Jarvis) ; liste = `Cockpit · Inbox`.
4. Action **Énoncer le texte** (facultatif) : « C'est noté ».
5. Si tu as installé la [synchro automatique](SYNCHRO_BOITE_AUX_LETTRES.md) : ajoute à la fin **Exécuter le raccourci** › « Rappels → Cockpit », pour que la commande parte tout de suite vers la boîte aux lettres.

Utilisation : « Dis Siri, Jarvis », puis ta phrase (« ajoute du pain aux courses »). Ça marche aussi écran verrouillé, avec AirPods ou CarPlay.

Accès rapides sur iPhone 14 : **Réglages › Accessibilité › Toucher › Toucher le dos › Toucher deux fois › Jarvis**, ou un widget Raccourcis sur l'écran d'accueil.

### Sans la synchro automatique

La phrase attend dans Rappels jusqu'au prochain passage du Raccourci « Rappels → Cockpit » (copier-coller, voir [le pont Rappels](IOS_REMINDERS_BRIDGE.md)). Elle est exécutée dès qu'elle arrive dans le Cockpit.

## 4. Limites (local)

- Une commande par phrase. « Pour samedi : pain, appeler maman et l'escalade » mélange trois actions : ce sera pour Jarvis IA (V0.4).
- Les tâches sont retrouvées par leurs mots (« plombier » trouve « Appeler le plombier »). Si deux tâches se ressemblent, la plus proche gagne : vérifie le bandeau, et Annuler si besoin.
- Pas de suppression par la voix : supprimer reste un geste dans l'app.
- Chaque commande est journalisée localement (comprise ou non) : c'est ce qui servira à mesurer l'usage avant de choisir une IA en V0.4.
