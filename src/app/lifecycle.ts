import { useEffect, useState } from 'react'
import { db } from '../db/schema'
import { seed } from '../db/seed'
import { setMeta, sweepTasks, trackAppUsage, getMeta, purgeTrash, recomputeAllNoteLinks, shortenTitles, cleanupJarvisMistakes, repairTaskLabels } from '../domain/actions'
import { refreshBadge } from '../lib/badge'
import { nowIso, uid } from '../lib/ids'
import { addJournal } from '../domain/jarvis/journal'
import { announce, flushJarvisQueue, runDataCheck, runDigest, runPendingAndAnnounce, watchConflicts, watchDayPlan, watchMeetings } from '../domain/jarvis/run'
import { flushOnHide, syncNow } from '../bridge/mailbox'

/** Démarrage : seed, persistance du stockage, Fil du Cockpit, passe de règles ; puis à chaque retour au premier plan. */
export function useBoot(): { ready: boolean; error?: string } {
  const [state, setState] = useState<{ ready: boolean; error?: string }>({ ready: false })
  useEffect(() => {
    let alive = true
    // V0.41 : actions sur les e-mails faites hors réseau, envoyées au retour du réseau
    const flushMail = () => void import('../domain/mail').then((m) => m.flushMailQueue()).then((r) => { if (r.sent) announce([{ ok: !r.failed, message: `${r.sent} action${r.sent > 1 ? 's' : ''} sur tes e-mails faite${r.sent > 1 ? 's' : ''} au retour du réseau${r.failed ? ` · ${r.failed} en échec` : ''}` }]) }).catch(() => {})
    // V0.75 : une demande gardée après une coupure repart vite (20 s, 1 min, 3 min), puis au rythme habituel
    let again = 0
    let againTimer = 0
    const flushAsks = () => flushJarvisQueue().then((r) => { const done = r.filter((x) => !x.queued); if (done.length) { again = 0; announce(done) } }).catch(() => {})
    const onQueued = () => { if (again >= 3) return; window.clearTimeout(againTimer); againTimer = window.setTimeout(() => void flushAsks(), 20_000 * 3 ** again++) }
    window.addEventListener('cockpit:queued', onQueued)
    const readTitles = () => void import('../domain/jarvis/clearTitles').then((m) => m.clearTitles()).then((r) => { if (r) announce([r]) }).catch(() => {})
    const tick = async () => {
      await trackAppUsage()
      await sweepTasks()
      // V0.19 : demandes faites hors ligne, rejouées dès que le réseau est là
      void flushAsks()
      flushMail()
      // Commandes « Dis Siri, Jarvis… » arrivées par Rappels
      void runPendingAndAnnounce().catch(() => {}).then(() => refreshBadge())
      await refreshBadge()
      // Boîte aux lettres Rappels (sans effet si elle n'est pas configurée)
      // puis exécution des commandes Jarvis qu'elle a apportées
      void syncNow().then(async (s) => {
        if (s?.movedFromCalendar?.length) {
          // V0.21 : déplacé dans l'app Calendrier → la tâche a suivi ; noté dans la conversation de Jarvis
          const msg = `Calendrier : ${s.movedFromCalendar.map((t) => `« ${t} »`).join(', ')} déplacé${s.movedFromCalendar.length > 1 ? 's' : ''} dans le Calendrier, la tâche a suivi`
          await addJournal({ id: uid(), at: nowIso(), said: 'Changement dans le Calendrier', kind: 'command', reply: msg, ok: true, source: 'calendar' })
          announce([{ ok: true, message: msg }])
        }
        if (s?.received) { await runPendingAndAnnounce().catch(() => {}); await refreshBadge() }
        // V0.71 : fichiers partagés et pièces jointes, rangés dans Documents
        void import('../domain/intake').then((m) => m.runIntake()).catch(() => {}).then(readTitles)
      })
      // Tâches de fond légères, espacées
      // V0.31 : copie hors de l'iPhone (boîte aux lettres), chaque jour depuis la V1.04, une fois l'écran affiché
      setTimeout(() => void import('../bridge/backup').then((m) => m.cloudBackupIfDue()).then(() => import('../bridge/mediaBackup')).then((m) => m.sendMedia()).catch(() => {})
        // V0.74 : ce que le dossier « Cockpit » de Fichiers doit contenir
        .then(() => import('../bridge/folder')).then((m) => m.sendFolder()).catch(() => {}), 2500)
      // V0.74 : une fois, les versions d'un même voyage rangées à part se fondent
      void import('../domain/tripCatchup').then((m) => m.catchUp()).catch(() => {})
      const today = new Date().toDateString()
      if ((await getMeta('lastPurgeDay')) !== today) {
        await purgeTrash()
        await setMeta('lastPurgeDay', today)
      }
      // V1.04 : une fois, ce qui a été noté pendant le voyage en cours garde son jour
      if (!(await getMeta('tripDays104'))) {
        await import('../domain/tripDays').then((m) => m.keepTripDays())
        await setMeta('tripDays104', nowIso())
      }
      // V0.17 : une fois, les titres existants vont à l'essentiel (« Réserver le bateau »), avec Annuler
      if (!(await getMeta('titlesEssential'))) {
        await setMeta('titlesEssential', nowIso())
        const r = await shortenTitles()
        if (r.count) announce([{ ok: true, message: `${r.count} titre${r.count > 1 ? 's' : ''} de tâche raccourci${r.count > 1 ? 's' : ''} (ex. « ${r.examples[0]} »)`, undo: r.undo }])
      }
      // V0.18 : une fois, la tâche née de « …, tu peux supprimer » disparaît (avec la tâche que tu voulais supprimer)
      if (!(await getMeta('jarvisCleanup18'))) {
        await setMeta('jarvisCleanup18', nowIso())
        const r = await cleanupJarvisMistakes()
        if (r.titles.length) announce([{ ok: true, message: `Jarvis a réparé son erreur : supprimé ${r.titles.map((t) => `« ${t} »`).join(' et ')}`, undo: r.undo }])
      }
      // V0.46.2 : une fois, les étapes « critiques » nées de la santé des données et les niveaux estimés trop haut sont réparés
      if (!(await getMeta('repairV046'))) {
        await setMeta('repairV046', nowIso())
        const r = await import('../domain/jarvis/hygiene').then((m) => m.repairV046()).catch(() => null)
        if (r) announce([r])
      }
      // V0.56 : une fois, les tâches tirées d'un carnet reprennent les mots du carnet (titres coupés ou réécrits)
      if (!(await getMeta('tripTitles56'))) {
        await setMeta('tripTitles56', nowIso())
        const r = await import('../domain/tripTitles').then((m) => m.repairTripTitles()).catch(() => null)
        if (r?.count) announce([{ ok: true, message: `${r.count} titre${r.count > 1 ? 's' : ''} de tâche remis dans les mots du carnet (ex. « ${r.example} »)`, undo: r.undo }])
      }
      // V0.81 : une fois, les tâches d'un carnet disent quoi faire (l'IA affine ensuite), les éléments de liste retrouvent
      // leur lien, et la santé des données oublie les projets sans tâche
      if (!(await getMeta('repair81'))) {
        await setMeta('repair81', nowIso())
        await import('../domain/tripTitles').then((m) => m.repairTripTitles()).catch(() => null)
        const r = await import('../domain/jarvis/keepLink').then((m) => m.repairLostLinks()).catch(() => null)
        if (r?.count) announce([{ ok: true, message: `${r.count} élément${r.count > 1 ? 's' : ''} de liste ${r.count > 1 ? 'ont' : 'a'} retrouvé ${r.count > 1 ? 'leur' : 'son'} lien : « ${r.example} »`, undo: r.undo }])
        await import('../domain/jarvis/checkup').then((m) => m.computeDataCheck()).catch(() => null)
      }
      // V0.98 : une fois, les listes en double sont réunies ; et les BD déjà rangées prennent leur titre et leurs auteurs
      if (!(await getMeta('repair98'))) {
        const r = await import('../domain/jarvis/sameList').then((m) => m.mergeTwinLists()).catch(() => null)
        if (r) await setMeta('repair98', nowIso())
        if (r?.names.length) announce([{ ok: true, message: `Liste${r.names.length > 1 ? 's' : ''} en double réunie${r.names.length > 1 ? 's' : ''} : ${r.names.map((n) => `« ${n} »`).join(', ')}`, undo: r.undo }])
      }
      setTimeout(() => void import('../domain/jarvis/comicsTidy').then((m) => m.tidyComics()).then((r) => { if (r) announce([r]) }).catch(() => {}), 8000)
      // V0.99 : une relecture des liens Instagram commencée reprend
      setTimeout(() => void import('../domain/reread').then((m) => m.resumeReread()).catch(() => {}), 12000)
      // V0.44 : une fois, « Tâche : appeler maman » devient « Appeler maman » dans les tâches déjà créées
      const fixed = await repairTaskLabels().catch(() => 0)
      if (fixed) announce([{ ok: true, message: `${fixed} titre${fixed > 1 ? 's' : ''} de tâche nettoyé${fixed > 1 ? 's' : ''} (plus de « Tâche : » en tête)` }])
      // V0.44 : fiche « Mon contexte » relue chaque jour (échéances de vie, anniversaires, météo des sorties)
      setTimeout(() => void import('../domain/life/daily').then((m) => m.runLifeDaily()).then((r) => { if (r) announce([r]) }).catch(() => {}), 10000)
      // V0.72 : l'index des documents, au calme après l'ouverture
      setTimeout(() => void import('../domain/docIndex').then((m) => m.refreshDocs()).catch(() => {}), 5000)
      // V0.78 : tu arrives quelque part : tes adresses ; et, une fois par semaine, l'Inbox à vider en quelques décisions
      setTimeout(() => void import('../domain/jarvis/addresses').then((m) => m.arrivalAddresses()).then((r) => { if (r) announce([r]) }).catch(() => {}), 11000)
      setTimeout(() => void import('../domain/jarvis/tidyInbox').then((m) => m.weeklyTidy()).then((r) => { if (r) announce([r]) }).catch(() => {}), 14000)
      // V0.21 : contrôle quotidien des données par Jarvis (résultat dans sa conversation et dans Suivi)
      setTimeout(() => void runDataCheck().catch(() => {}), 4000)
      // V0.22 : un rendez-vous arrivé sur une tâche calée, ou un créneau passé → replanifier (ou le proposer)
      setTimeout(() => void watchConflicts().then((r) => { if (r) announce([r]) }).catch(() => {}), 6000)
      // V0.42 : autopilote, le plan du jour préparé à la première ouverture de la matinée
      setTimeout(() => void watchDayPlan().then((r) => { if (r) announce([r]) }).catch(() => {}), 9000)
      // V0.22 : une heure avant un rendez-vous, son briefing (notes, décisions, points ouverts)
      setTimeout(() => void watchMeetings().then((r) => { if (r) announce([r]) }).catch(() => {}), 7000)
      // V0.22 : digest du matin (priorités, vigilances) et du soir (bilan, reports, demain)
      setTimeout(() => void runDigest().then((r) => { if (r) announce([r]) }).catch(() => {}), 8000)
      const linksAt = await getMeta<string>('linksComputedAt')
      if (!linksAt || Date.now() - new Date(linksAt).getTime() > 10 * 60_000) {
        setTimeout(() => void recomputeAllNoteLinks(), 1500)
      }
    }
    ;(async () => {
      try {
        await db.open()
        await seed(db)
        if (!(await getMeta('installedAt'))) await setMeta('installedAt', nowIso())
        if (navigator.storage?.persist && !(await navigator.storage.persisted?.())) {
          const granted = await navigator.storage.persist().catch(() => false)
          await setMeta('storagePersisted', granted)
        }
        await tick()
        if (alive) setState({ ready: true })
      } catch (e) {
        if (alive) setState({ ready: false, error: e instanceof Error ? e.message : String(e) })
      }
    })()
    const onVis = () => (document.visibilityState === 'visible' ? tick() : (refreshBadge(), void flushOnHide()))
    document.addEventListener('visibilitychange', onVis)
    // V0.21 : une tâche calée, déplacée, cochée ou supprimée part au Calendrier dans les secondes qui suivent
    // (le script la pose à sa prochaine exécution), plus seulement toutes les 5 minutes
    let calTimer = 0
    const calSoon = () => { window.clearTimeout(calTimer); calTimer = window.setTimeout(() => void import('../domain/calendar').then((c) => c.pushCalendarSoon()), 2500) }
    // V0.67 : les relances aussi, sans attendre la synchro de 5 minutes
    let pushTimer = 0
    const pushSoon = () => { window.clearTimeout(pushTimer); pushTimer = window.setTimeout(() => void import('../domain/push').then((p) => p.schedulePushesNow()).catch(() => {}), 1000) }
    // V0.91 : le widget de l'écran d'accueil aussi : une tâche faite n'y reste pas
    let widgetTimer = 0
    const widgetSoon = () => { window.clearTimeout(widgetTimer); widgetTimer = window.setTimeout(() => void import('../bridge/widget').then((w) => w.pushWidgetNow()).catch(() => {}), 1500) }
    const RING = ['dueAt', 'title', 'status', 'deletedAt', 'importance', 'urgency', 'urgencySource', 'alarm', 'followUpMin', 'hardDeadline', 'windowStart', 'kind', 'waitingOn', 'lastSessionAt', 'threadRun', 'projectId']
    // V0.79 : le dossier de travail suit aussi, au calme : le serveur ne propose pas ce qui vient d'être fait
    let workTimer = 0
    const workSoon = () => { window.clearTimeout(workTimer); workTimer = window.setTimeout(() => void import('../bridge/mailbox').then(async (m) => { const cfg = await m.getSyncConfig(); if (cfg && navigator.onLine) await import('../domain/jarvis/workfile').then((w) => w.sendWorkFile(cfg)) }).catch(() => {}), 10_000) }
    // V0.81 : une tâche arrivée avec un titre illisible (carnet, e-mail, partage) est relue une fois le rangement fini
    let titleTimer = 0
    const onCreate = () => { calSoon(); pushSoon(); widgetSoon(); workSoon(); window.clearTimeout(titleTimer); titleTimer = window.setTimeout(readTitles, 12_000) }
    const onUpdate = (mods: object) => { if (['dueAt', 'timed', 'durationMin', 'title', 'status', 'deletedAt', 'hardDeadline'].some((k) => k in mods)) calSoon(); if (RING.some((k) => k in mods)) { pushSoon(); widgetSoon(); workSoon() } }
    db.tasks.hook('creating', onCreate)
    db.tasks.hook('updating', onUpdate)
    const onOnline = () => { again = 0; void flushAsks(); flushMail() }
    window.addEventListener('online', onOnline)
    const iv = window.setInterval(tick, 5 * 60 * 1000)
    return () => { alive = false; window.clearTimeout(againTimer); window.removeEventListener('cockpit:queued', onQueued); db.tasks.hook('creating').unsubscribe(onCreate); db.tasks.hook('updating').unsubscribe(onUpdate); window.clearTimeout(calTimer); window.clearTimeout(pushTimer); window.clearTimeout(widgetTimer); window.clearTimeout(titleTimer); document.removeEventListener('visibilitychange', onVis); window.removeEventListener('online', onOnline); window.clearInterval(iv) }
  }, [])
  return state
}

/** Horloge partagée (rafraîchit les sections chaque minute). */
export function useNow(intervalMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const iv = window.setInterval(() => setNow(new Date()), intervalMs)
    const onVis = () => document.visibilityState === 'visible' && setNow(new Date())
    document.addEventListener('visibilitychange', onVis)
    return () => { window.clearInterval(iv); document.removeEventListener('visibilitychange', onVis) }
  }, [intervalMs])
  return now
}
