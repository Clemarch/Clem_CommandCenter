import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import { Header, Button, Fold, GroupTitle } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { usePwa } from '../../app/pwa'
import { versionLabel, hardReload, isStandalone } from '../../lib/version'
import { exportBackup, importBackup, markManualBackup, parseBackup, summarizeBackup, type BackupFile } from '../../lib/backup'
import { copyAsync, shareOrDownload } from '../../lib/clipboard'
import { backupStatus, restoreMedia, sendMedia } from '../../bridge/mediaBackup'
import { bytes } from '../../lib/format'
import { exportForReminders, importFromReminders } from '../../bridge/bridgeService'
import { badgeSupported, enableBadge } from '../../lib/badge'
import { getThemePref, setThemePref, type ThemePref } from '../../lib/theme'
import { CAPTURE_GUIDE, ShareSetup, SYNC_GUIDE, SyncSection } from './SyncSection'
import { CAL_GUIDE, CalendarSection } from './CalendarSection'
import { runPendingAndAnnounce } from '../../domain/jarvis/run'
import { AI_GUIDE, AiSection } from './AiSection'
import { HealthCard } from './HealthCard'
import { LifeCard } from './LifeCard'
import { JarvisRules } from './JarvisRules'

const JARVIS_DOC = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/JARVIS.md'
const MAIL_WIDGET_GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/MAIL_ET_WIDGET.md'
const DOC_URL = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/IOS_REMINDERS_BRIDGE.md'

function Block({ children }: { children: ReactNode }) {
  return <div className="card space-y-3 p-4">{children}</div>
}

const when = (iso?: string) => (iso ? format(new Date(iso), "d MMM yyyy 'à' HH:mm", { locale: fr }) : 'jamais')

export function SettingsView() {
  const { pop, push } = useNav()
  const toast = useToast()
  const pwa = usePwa()
  const meta = useLiveQuery(async () => Object.fromEntries((await db.meta.toArray()).map((m) => [m.key, m.value])) as Record<string, string | number | boolean | undefined>, [], {} as Record<string, string | number | boolean | undefined>)
  const jarvisStats = useLiveQuery(async () => ({
    ok: await db.events.where('type').equals('jarvis.done').count(),
    missed: await db.events.where('type').equals('jarvis.missed').count(),
  }), [], { ok: 0, missed: 0 })
  const [storage, setStorage] = useState<{ usage?: number; quota?: number; persisted?: boolean }>({})
  const [pending, setPending] = useState<BackupFile | null>(null)
  /** La sauvegarde à restaurer vient de la boîte aux lettres : ses photos et PDF aussi. */
  const [fromCloud, setFromCloud] = useState(false)
  const [mediaBusy, setMediaBusy] = useState(false)
  const media = useLiveQuery(() => backupStatus(), [])
  const [paste, setPaste] = useState('')
  const [checking, setChecking] = useState(false)
  const [theme, setTheme] = useState<ThemePref>(getThemePref())
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    ;(async () => {
      const est = await navigator.storage?.estimate?.()
      const persisted = await navigator.storage?.persisted?.()
      setStorage({ usage: est?.usage, quota: est?.quota, persisted })
    })()
  }, [])

  const doBackup = async (withAttachments: boolean) => {
    const blob = await exportBackup(withAttachments)
    const r = await shareOrDownload(blob, `cockpit-sauvegarde-${format(new Date(), 'yyyy-MM-dd')}.json`)
    if (r === 'cancelled') return
    await markManualBackup(withAttachments)
    toast.show(`Sauvegarde prête (${bytes(blob.size)})`)
  }

  const onFile = async (f?: File) => {
    if (!f) return
    try { setPending(parseBackup(await f.text())); setFromCloud(false) } catch (e) { toast.show(e instanceof Error ? e.message : 'Fichier illisible') }
    if (fileRef.current) fileRef.current.value = ''
  }

  const toReminders = async () => {
    try {
      let count = 0
      await copyAsync(exportForReminders().then((r) => { count = r.count; return r.text }))
      toast.show(`${count} éléments copiés · lance le Raccourci « Cockpit → Rappels »`)
    } catch {
      toast.show('Copie impossible')
    }
  }

  const fromReminders = async (text?: string) => {
    try {
      const t = text ?? (await navigator.clipboard.readText())
      if (!t.trim()) return toast.show('Presse-papier vide')
      const r = await importFromReminders(t)
      await runPendingAndAnnounce()
      setPaste('')
      toast.show(`Importé : ${r.captured} captures, ${r.added} éléments, ${r.completeTasks.length + r.sessions.length + r.checkItems.length} cochés · ${r.skipped} déjà connus`)
    } catch {
      toast.show('Lecture refusée : colle le texte ci-dessous')
    }
  }

  return (
    <>
      <Header title="Réglages" onBack={pop} />
      <div className="space-y-2 px-4">
        <HealthCard />
        <div className="card space-y-3 p-4">
          <div className="segmented">
            {([['light', 'Clair'], ['auto', 'Auto'], ['dark', 'Sombre']] as Array<[ThemePref, string]>).map(([v, l]) => (
              <button key={v} type="button" aria-pressed={theme === v} onClick={() => { setThemePref(v); setTheme(v) }}>{l}</button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <span className="num min-w-0 flex-1 text-[14px] text-ink-2">{versionLabel()}{pwa.offlineReady && ' · hors ligne ✓'}</span>
            {pwa.needRefresh
              ? <Button variant="primary" onClick={pwa.update}>Mettre à jour</Button>
              : <Button disabled={checking} onClick={async () => { setChecking(true); const found = await pwa.checkForUpdate(); setChecking(false); toast.show(found ? 'Nouvelle version en cours de téléchargement…' : 'Tu as la dernière version') }}>{checking ? '…' : 'Vérifier'}</Button>}
            <Button variant="ghost" onClick={hardReload} aria-label="Recharger à neuf (vide le cache, garde tes données)">Recharger</Button>
          </div>
          {!isStandalone() && <p className="text-[12.5px] text-imp">Ouvert dans Safari : installe-le (Partager › Sur l’écran d’accueil) et utilise toujours l’icône, les données ne sont pas les mêmes.</p>}
        </div>

        <GroupTitle>Jarvis</GroupTitle>
        <AiSection />
        <Block>
          <label className="flex items-center justify-between gap-3">
            <span className="text-[14px] text-ink-2">Ranger tout seul les captures claires</span>
            <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={meta.autoFile !== false} onChange={(e) => db.meta.put({ key: 'autoFile', value: e.target.checked })} />
          </label>
          <p className="text-[12.5px] text-ink-3">Comprises : <span className="num">{jarvisStats.ok}</span> · pas comprises : <span className="num">{jarvisStats.missed}</span> (gardées dans l’Inbox).</p>
          <details>
            <summary className="cursor-pointer text-[14px] text-ink-2">Ce que Jarvis a appris de ton langage</summary>
            <div className="mt-2"><JarvisRules /></div>
          </details>
        </Block>

        <GroupTitle>Mon contexte</GroupTitle>
        <LifeCard />

        <GroupTitle>Calendrier</GroupTitle>
        <CalendarSection />

        <GroupTitle>Tâches</GroupTitle>
        <Block>
          <label className="flex items-center justify-between gap-3">
            <span className="text-[14px] text-ink-2">« Plus tard » repousse de</span>
            <select className="field !w-auto !py-2" value={String(meta.laterDays ?? 3)} onChange={(e) => db.meta.put({ key: 'laterDays', value: Number(e.target.value) })}>
              {[2, 3, 5, 7, 14].map((d) => <option key={d} value={d}>{d} jours</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-3">
            <span className="text-[14px] text-ink-2">À la dérive après</span>
            <select className="field !w-auto !py-2" value={String(meta.driftAfter ?? 3)} onChange={(e) => db.meta.put({ key: 'driftAfter', value: Number(e.target.value) })}>
              {[2, 3, 4, 5, 6, 8].map((d) => <option key={d} value={d}>{d} reports</option>)}
            </select>
          </label>
          <p className="text-[12px] text-ink-3">Seules les tâches ni importantes ni urgentes partent à la dérive (section repliée, rien n’est perdu).</p>
          <Button className="w-full" onClick={() => push({ kind: 'tags' })}>Gérer les tags</Button>
        </Block>

        <GroupTitle>Données</GroupTitle>
        <SyncSection />
        <Block>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="primary" onClick={() => doBackup(true)}>Sauvegarder</Button>
            <Button onClick={() => doBackup(false)}>Sans médias</Button>
          </div>
          <Button variant="ghost" className="w-full" onClick={() => fileRef.current?.click()}>Restaurer une sauvegarde…</Button>
          {meta.syncUrl ? <Button variant="ghost" className="w-full" onClick={async () => { try { const { fetchCloudBackup } = await import('../../bridge/backup'); setPending(await fetchCloudBackup()); setFromCloud(true) } catch (e) { toast.show(e instanceof Error ? e.message : 'Copie illisible') } }}>Restaurer la copie automatique…</Button> : null}
          {media?.auto && media.missing > 0 && (
            <Button className="w-full" disabled={mediaBusy} onClick={async () => {
              setMediaBusy(true)
              try { const n = await sendMedia({ all: true }); toast.show(`${n} photo${n > 1 ? 's' : ''} ou fichier${n > 1 ? 's' : ''} copié${n > 1 ? 's' : ''}`) }
              catch (e) { toast.show(e instanceof Error ? e.message : 'Copie interrompue') } finally { setMediaBusy(false) }
            }}>{mediaBusy ? `Copie… encore ${media.missing}` : `Copier les ${media.missing} photos et fichiers maintenant`}</Button>
          )}
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => onFile(e.target.files?.[0])} />
          <p className="num text-[12px] text-ink-3">
            Dernière sauvegarde : {when(meta.lastBackupAt as string)} · à ranger dans Fichiers › iCloud Drive.{' '}
            {meta.cloudBackupAt ? `Copie automatique chaque semaine dans ta boîte aux lettres : ${when(meta.cloudBackupAt as string)}. ` : meta.syncUrl ? 'Copie automatique chaque semaine dans ta boîte aux lettres. ' : ''}
            {media?.auto && media.total ? (media.missing ? `Photos et PDF : ${media.total - media.missing} copiés sur ${media.total}, 40 Mo par jour au plus${media.error ? ` (${media.error})` : ''}. ` : `Photos et PDF : tous copiés (${media.total}). `) : ''}
            {storage.usage !== undefined ? `${bytes(storage.usage)} utilisés` : ''}{storage.persisted ? ', stockage persistant ✓' : ''}
          </p>
        </Block>

        <GroupTitle>Raccourcis iPhone et guides</GroupTitle>
        <Fold title="Raccourcis, scripts et automatisations" hint="Siri, note rapide, partage, Scriptable, focus, Rappels, e-mails, widget Claude : tout ce qui se règle une fois">
          <a className="block text-[14px] font-semibold text-accent" href={JARVIS_DOC} target="_blank" rel="noreferrer">« Dis Siri, Jarvis » : créer le raccourci →</a>
          <a className="block text-[14px] font-semibold text-accent" href={`${CAPTURE_GUIDE}#5-bis-note-cockpit--à-la-place-de-lapp-notes-v039`} target="_blank" rel="noreferrer">Note Cockpit : à la place de l’app Notes →</a>
          <ShareSetup />
          <a className="block text-[14px] font-semibold text-accent" href={SYNC_GUIDE} target="_blank" rel="noreferrer">Scripts Cockpit Sync et Cockpit Focus, automatisations →</a>
          <a className="block text-[14px] font-semibold text-accent" href={CAL_GUIDE} target="_blank" rel="noreferrer">Calendrier : mode d’emploi →</a>
          <a className="block text-[14px] font-semibold text-accent" href={AI_GUIDE} target="_blank" rel="noreferrer">Activer l’IA : le guide des clés →</a>
          <a className="block text-[14px] font-semibold text-accent" href={MAIL_WIDGET_GUIDE} target="_blank" rel="noreferrer">E-mails : ce qui change dans tes boîtes, dossiers →</a>
          <a className="block text-[14px] font-semibold text-accent" href={`${MAIL_WIDGET_GUIDE}#3-le-widget-claude`} target="_blank" rel="noreferrer">Widget Claude (Google Drive) : l’installer →</a>
          {badgeSupported() && isStandalone() && (
            typeof Notification !== 'undefined' && Notification.permission === 'granted'
              ? <p className="text-[13.5px] text-ok">Badge sur l’icône actif ✓</p>
              : <Button className="w-full" onClick={async () => toast.show((await enableBadge()) ? 'Badge activé' : 'Autorisation refusée (Réglages iOS › Notifications › Cockpit)')}>Activer le badge sur l’icône</Button>
          )}
          <details>
            <summary className="cursor-pointer text-[14px] text-ink-2">Pont Rappels à la main (sans synchro automatique)</summary>
            <div className="mt-2 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <Button onClick={toReminders}>Vers Rappels</Button>
                <Button onClick={() => fromReminders()}>Depuis Rappels</Button>
              </div>
              <textarea className="field text-[14px]" rows={2} placeholder="Si la lecture du presse-papier est refusée, colle ici" value={paste} onChange={(e) => setPaste(e.target.value)} />
              {paste.trim() && <Button className="w-full" onClick={() => fromReminders(paste)}>Importer ce texte</Button>}
              <a className="block text-[13px] text-urg" href={DOC_URL} target="_blank" rel="noreferrer">Ancien mode d’emploi →</a>
            </div>
          </details>
        </Fold>
      </div>

      <Sheet open={!!pending} onClose={() => setPending(null)} title="Restaurer ?">
        {pending && (
          <div className="space-y-3 pb-2">
            <p className="text-[14.5px] text-ink-2">Sauvegarde du {when(pending.exportedAt)} : {summarizeBackup(pending)}.</p>
            <p className="text-[12.5px] text-ink-3">Fusion : pour chaque élément, la version la plus récente est gardée. Rien n’est supprimé.</p>
            <Button variant="primary" className="w-full" onClick={async () => {
              const n = await importBackup(pending)
              // La copie suivante partira de ces données, pas d'une app vide
              if (fromCloud) await db.meta.put({ key: 'cloudBackupAt', value: pending.exportedAt })
              setPending(null)
              toast.show(`${n} éléments restaurés${fromCloud ? ', photos et PDF en cours…' : ''}`)
              if (!fromCloud) return
              const r = await restoreMedia(pending).catch(() => null)
              toast.show(!r ? 'Photos et PDF non repris : relance la restauration avec du réseau' : r.failed ? `Photos et PDF repris : ${r.restored}, encore ${r.failed} : relance la restauration` : `Photos et PDF repris : ${r.restored}`)
            }}>Restaurer</Button>
          </div>
        )}
      </Sheet>
    </>
  )
}
