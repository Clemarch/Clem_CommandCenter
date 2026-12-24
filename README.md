# Cockpit · Clem_CommandCenter

Dashboard personnel en PWA pour iPhone, **hors ligne d'abord** et **à 0 €** : tâches avec importance et urgence sur 4 niveaux, fils continus, projets et tags, reports assumés, récurrences, listes (Courses, Cadeaux Inoushka), notes reliées automatiquement, compteurs de résolutions, pont vers l'app Rappels.

- **App** : https://clemarch.github.io/Clem_CommandCenter/
- **Spécification** : [`SPEC_DASHBOARD_PWA.md`](SPEC_DASHBOARD_PWA.md)
- **Tester sur iPhone** : [`docs/TESTER_SUR_IPHONE.md`](docs/TESTER_SUR_IPHONE.md)
- **Pont Rappels & Raccourcis** : [`docs/IOS_REMINDERS_BRIDGE.md`](docs/IOS_REMINDERS_BRIDGE.md)
- **Relances urgentes par Bark** : [`docs/BARK.md`](docs/BARK.md)

## Stack
React 19 · Vite · TypeScript · Dexie (IndexedDB) · Tailwind CSS 4 · vite-plugin-pwa · date-fns · Vitest.

## Architecture
```
src/
  app/        coque : navigation, barre basse, mise à jour PWA, démarrage
  features/   écrans : cockpit, inbox, lists, notes, resolutions, settings
  domain/
    actions/  seule porte d'écriture (journalisée, annulable) → future API de Jarvis
    rules/    règles pures et testées : matrice, reports, récurrences, suggestions, liaisons
  db/         schéma Dexie versionné + données initiales
  bridge/     pont Rappels (format d'échange, anti-doublons)
  lib/        image, audio, texte FR, sauvegarde, presse-papier, version
```

```bash
npm install && npm run dev
npm test
```
