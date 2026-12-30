# Tes tâches urgentes sur l'écran verrouillé (V0.96)

Les **5 tâches et fils les plus urgents** restent en cartes Rappels sur l'écran verrouillé, retards en haut, sans bruit. Rien d'autre à installer : ni widget, ni fond d'écran.

## Régler (5 minutes)

**Dans l'iPhone, Settings › Notifications**

1. Tout en haut, **Display As** : **List**. En **Stack** ou **Count**, iOS empile ou compte les cartes au lieu de les montrer.
2. **Reminders** : active **Allow Notifications** et **Time Sensitive Notifications**. C'est ce second réglage qui garde les cartes en haut de l'écran verrouillé.
3. Toujours dans **Reminders** : coche **Lock Screen**, coupe **Sounds**, mets **Notification Grouping** sur **Off** et **Show Previews** sur **Always**.
4. Si tu utilises un mode **Focus** : **Settings › Focus**, ouvre-le, puis autorise **Reminders** ou **Time Sensitive Notifications**.

**Dans Scriptable et le Cockpit**

1. Ouvre [Cockpit Sync](https://raw.githubusercontent.com/Clemarch/Clem_CommandCenter/main/scriptable/Cockpit%20Sync.js), copie tout, et remplace l'ancien texte dans Scriptable. La ligne 4 doit dire **V0.96**.
2. Cockpit : **Réglages › Notifications › Qui fait sonner tes tâches › Cartes**, puis **Lancer Cockpit Sync**. Les cartes arrivent une à une, 2 à 6 minutes après.

Si tu as installé le widget de l'écran verrouillé, retire-le : les cartes ont plus de place.

Chaque titre commence par le type, comme sur le widget « Cockpit du jour » : ⚪️ tâche, 🔁 fil continu, ⏳ en attente de quelqu'un.

## Les garder toute la journée

**Les 3 passages de Cockpit Sync (7:00, 13:00 et 19:00) suffisent.** À chaque passage, une carte de plus de 4 heures revient, et une nouvelle tâche urgente prend une place libre. Inutile d'en ajouter un par heure.

Pourquoi une carte tient longtemps :

- **Constaté** : un rappel peut rester affiché plusieurs heures. Des utilisateurs le signalent, surtout quand le rappel a une heure précise ; certains disent que tout s'efface à minuit.
- **Écrit pour iOS** : une notification « Time Sensitive » reste une heure. C'est un minimum annoncé, pas une limite observée.
- **Dans le code d'iOS** : chaque notification porte un réglage de persistance sur l'écran verrouillé, et un autre qui l'empêche de partir quand on l'ouvre. Seul Apple peut s'en servir.
- **Supposé** : Rappels les utilise, ce qui expliquerait pourquoi ses cartes restent alors que celles de Bark ou de Scriptable partent au déverrouillage. Apple ne le documente pas.

Une carte part quand tu coches la tâche, quand tu la balaies, ou quand Cockpit Sync lui donne une autre heure.

**Vérifier** : lance Cockpit Sync à la main. La fenêtre « Synchro faite » dit combien de cartes sont posées et à quelle heure.

## Au quotidien

- **Cocher** : glisse la carte vers la gauche › **View** › **Mark as Completed**. La suivante prend sa place au passage suivant de Cockpit Sync.
- **Une carte balayée revient** au passage de Cockpit Sync suivant, dès qu'elle a 4 heures, tant que la tâche n'est pas faite. Aucune ne revient entre 22 h et 7 h : un passage de nuit la prépare pour 7 h.
- **Reporter dans Rappels** : l'heure que tu donnes est respectée, une autre tâche prend la place en attendant.
- **Une tâche prévue à une heure précise** a sa carte à cette heure-là.
- **Une alarme** sonne toujours, par Scriptable.

## Ce qu'iOS impose

- Une carte n'a qu'une ligne : au-delà de 34 caractères, le titre perd ses petits mots. Un titre très long peut encore être coupé.
- Aucun réglage d'iOS ne garantit qu'une carte reste jusqu'à ce qu'elle soit cochée. Les retours de Cockpit Sync sont là pour ça.
