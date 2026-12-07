import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import { Header, Button, SectionTitle } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { usePwa } from '../../app/pwa'
import { versionLabel, hardReload, isStandalone } from '../../lib/version'
import { exportBackup, importBackup, parseBackup, summarizeBackup, type BackupFile } from '../../lib/backup'
import { copyAsync, shareOrDownload } from '../../lib/clipboard'
import { bytes } from '../../lib/format'
import { exportForReminders, importFromReminders } from '../../bridge/bridgeService'
import { badgeSupported, enableBadge } from '../../lib/badge'
import { getThemePref, setThemePref, type ThemePref } from '../../lib/theme'
import { SyncSection } from './SyncSection'
import { CalendarSection } from './CalendarSection'
import { runPendingAndAnnounce } from '../../domain/jarvis/run'
import { AiSection } from './AiSection'
import { JarvisRules } from './JarvisRules'

const JARVIS_DOC = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/JARVIS.md'
const DOC_URL = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/IOS_REMINDERS_BRIDGE.md'

function Block({ children }: { children: ReactNode }) {
  return <div className="card space-y-3 p-4">{children}</div>
}

/** Phrase d'explication en tête de chaque section : à quoi ça sert, en clair. */
function Why({ children }: { children: ReactNode }) {
  return <p className="px-1 pb-2 text-[13.5px] leading-snug text-ink-3">{children}</p>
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
    if (r !== 'cancelled') toast.show(`Sauvegarde prête (${bytes(blob.size)})`)
  }

  const onFile = async (f?: File) => {
    if (!f) return
    try { setPending(parseBackup(await f.text())) } catch (e) { toast.show(e instanceof Error ? e.message : 'Fichier illisible') }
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
      toast.show(`Importé : ${r.captured} captures, ${r.added} éléments, ${r.completeTasks.length + r.checkItems.length} cochés · ${r.skipped} déjà connus`)
    } catch {
      toast.show('Lecture refusée : colle le texte ci-dessous')
    }
  }

  return (
    <>
      <Header title="Réglages" onBack={pop} />
      <div className="space-y-2 px-4">
        <SectionTitle>Apparence</SectionTitle>
        <Why>Clair par défaut. « Auto » suit le réglage clair/sombre de l’iPhone.</Why>
        <div className="segmented">
          {([['light', 'Clair'], ['auto', 'Auto'], ['dark', 'Sombre']] as Array<[ThemePref, string]>).map(([v, l]) => (
            <button key={v} type="button" aria-pressed={theme === v} onClick={() => { setThemePref(v); setTheme(v) }}>{l}</button>
          ))}
        </div>

        <SectionTitle>Version</SectionTitle>
        <Why>Quand je publie une nouvelle version, un bandeau « Mettre à jour » apparaît. Ici tu vois laquelle tu as, et tu peux forcer la vérification.</Why>
        <Block>
          <div className="num text-[15px]">{versionLabel()}</div>
          <div className="text-[13px] text-ink-3">{isStandalone() ? 'App installée sur l’écran d’accueil' : 'Ouverte dans Safari (pas installée)'}{pwa.offlineReady && ' · prête hors ligne'}</div>
          <div className="grid grid-cols-2 gap-2">
            {pwa.needRefresh
              ? <Button variant="primary" onClick={pwa.update}>Mettre à jour</Button>
              : <Button disabled={checking} onClick={async () => { setChecking(true); const found = await pwa.checkForUpdate(); setChecking(false); toast.show(found ? 'Nouvelle version en cours de téléchargement…' : 'Tu as la dernière version') }}>{checking ? 'Vérification…' : 'Vérifier'}</Button>}
            <Button variant="ghost" onClick={hardReload}>Recharger à neuf</Button>
          </div>
          <p className="text-[12px] text-ink-3">« Recharger à neuf » vide le cache de l’app sans toucher à tes données.</p>
        </Block>

        {!isStandalone() && (
          <>
            <SectionTitle>Installer sur l’iPhone</SectionTitle>
            <Block>
              <ol className="list-decimal space-y-1 pl-5 text-[14.5px] text-ink-2">
                <li>Dans Safari, touche le bouton Partager.</li>
                <li>Choisis « Sur l’écran d’accueil ».</li>
                <li>Ouvre le Cockpit depuis la nouvelle icône.</li>
              </ol>
              <p className="text-[12.5px] text-imp">Les données de Safari et celles de l’app installée sont séparées : utilise toujours l’icône.</p>
            </Block>
          </>
        )}

        {badgeSupported() && isStandalone() && (
          <>
            <SectionTitle>Badge sur l’icône</SectionTitle>
            <Why>Le petit chiffre rouge sur l’icône du Cockpit, comme pour Messages.</Why>
            <Block>
              <p className="text-[13.5px] text-ink-2">Affiche sur l’icône le nombre de tâches « Maintenant » et d’éléments à trier. iOS demande d’autoriser les notifications pour cela (l’app n’en envoie aucune).</p>
              {typeof Notification !== 'undefined' && Notification.permission === 'granted'
                ? <p className="text-[13.5px] text-ok">Badge actif ✓</p>
                : <Button className="w-full" onClick={async () => toast.show((await enableBadge()) ? 'Badge activé' : 'Autorisation refusée (Réglages iOS › Notifications › Cockpit)')}>Activer le badge</Button>}
            </Block>
          </>
        )}

        <SectionTitle>Reports</SectionTitle>
        <Why>Quand tu reportes une tâche (glisser vers la gauche ou l’horloge), ces réglages décident quand elle revient, et quand une tâche peu importante passe « À la dérive » au lieu de revenir sans cesse.</Why>
        <Block>
          <label className="flex items-center justify-between gap-3">
            <span className="text-[14px] text-ink-2">« Plus tard » repousse de</span>
            <select className="field !w-auto" value={String(meta.laterDays ?? 3)} onChange={(e) => db.meta.put({ key: 'laterDays', value: Number(e.target.value) })}>
              {[2, 3, 5, 7, 14].map((d) => <option key={d} value={d}>{d} jours</option>)}
            </select>
          </label>
          <label className="flex items-center justify-between gap-3">
            <span className="text-[14px] text-ink-2">À la dérive après</span>
            <select className="field !w-auto" value={String(meta.driftAfter ?? 3)} onChange={(e) => db.meta.put({ key: 'driftAfter', value: Number(e.target.value) })}>
              {[2, 3, 4, 5, 6, 8].map((d) => <option key={d} value={d}>{d} reports</option>)}
            </select>
          </label>
          <p className="text-[12.5px] text-ink-3">« À la dérive » ne concerne que les tâches ni importantes ni urgentes. Elles restent dans une section repliée du Cockpit, rien n’est perdu.</p>
        </Block>

        <SectionTitle>Jarvis</SectionTitle>
        <Why>Jarvis exécute des phrases en français depuis la barre du Cockpit (tape ou micro), sans réseau. Hors de l’app, « Dis Siri, Jarvis » dépose la phrase dans Rappels, et le Cockpit l’exécute à sa prochaine ouverture.</Why>
        <Block>
          <label className="flex items-center justify-between gap-3">
            <span className="text-[14px] text-ink-2">Ranger tout seul les captures claires</span>
            <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={meta.autoFile !== false} onChange={(e) => db.meta.put({ key: 'autoFile', value: e.target.checked })} />
          </label>
          <p className="text-[12.5px] text-ink-3">Une capture comme « mettre mes lentilles demain 8h30 » ou « courses : lait » devient directement une tâche datée ou un élément de liste, avec Annuler. Les autres attendent dans l’Inbox.</p>
          <p className="text-[13.5px] text-ink-2">Commandes comprises : <span className="num">{jarvisStats.ok}</span> · non comprises : <span className="num">{jarvisStats.missed}</span> (ces dernières sont gardées dans l’Inbox).</p>
          <a className="block text-[14px] font-semibold text-accent" href={JARVIS_DOC} target="_blank" rel="noreferrer">Créer le Raccourci « Jarvis » pour Siri</a>
        </Block>
        <Block>
          <JarvisRules />
        </Block>

        <AiSection />

        <SectionTitle>Tags</SectionTitle>
        <Why>Les tags regroupent des tâches et notes de projets différents (#santé, #admin). Ici tu fusionnes les doublons et tu ajoutes des synonymes.</Why>
        <Block>
          <Button className="w-full" onClick={() => push({ kind: 'tags' })}>Gérer les tags</Button>
        </Block>

        <SectionTitle>Sauvegarde</SectionTitle>
        <Why>Tes données vivent uniquement sur cet iPhone, pas dans un cloud. « Sauvegarder » crée un fichier à ranger dans Fichiers › iCloud Drive. Si tu changes d’iPhone ou supprimes l’icône, « Restaurer » remet tout en place.</Why>
        <Block>
          <p className="text-[13.5px] text-ink-2">Dernière sauvegarde : <span className="num">{when(meta.lastBackupAt as string)}</span>. « Sans médias » fait un fichier léger, sans photos ni mémos vocaux.</p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="primary" onClick={() => doBackup(true)}>Sauvegarder</Button>
            <Button onClick={() => doBackup(false)}>Sans médias</Button>
          </div>
          <Button variant="ghost" className="w-full" onClick={() => fileRef.current?.click()}>Restaurer une sauvegarde…</Button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => onFile(e.target.files?.[0])} />
        </Block>

        <SyncSection />

        <CalendarSection />

        <SectionTitle>Pont app Rappels</SectionTitle>
        <Why>Le Cockpit ne peut pas faire sonner l’iPhone tout seul : l’app Rappels s’en charge. « Vers Rappels » copie tes tâches importantes ou datées ; le Raccourci « Cockpit → Rappels » les crée avec leurs alarmes. Dans l’autre sens, ce que tu as capturé ou coché dans Rappels revient ici avec « Depuis Rappels ».</Why>
        <Block>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="primary" onClick={toReminders}>Vers Rappels</Button>
            <Button onClick={() => fromReminders()}>Depuis Rappels</Button>
          </div>
          <textarea className="field text-[14px]" rows={2} placeholder="Si la lecture du presse-papier est refusée, colle ici" value={paste} onChange={(e) => setPaste(e.target.value)} />
          {paste.trim() && <Button className="w-full" onClick={() => fromReminders(paste)}>Importer ce texte</Button>}
          <p className="num text-[12px] text-ink-3">Dernier envoi : {when(meta.lastRemindersExportAt as string)}</p>
          <a className="block text-[13.5px] text-urg" href={DOC_URL} target="_blank" rel="noreferrer">Mode d’emploi des Raccourcis →</a>
        </Block>

        <SectionTitle>Stockage</SectionTitle>
        <Why>Place utilisée par tes données sur l’iPhone. « Persistant » veut dire qu’iOS ne les effacera pas pour libérer de la place.</Why>
        <Block>
          <p className="num text-[13.5px] text-ink-2">
            {storage.usage !== undefined ? `${bytes(storage.usage)} utilisés` : 'Utilisation inconnue'}
            {storage.quota ? ` sur ${bytes(storage.quota)}` : ''} · {storage.persisted ? 'stockage persistant ✓' : 'persistance non garantie'}
          </p>
        </Block>
      </div>

      <Sheet open={!!pending} onClose={() => setPending(null)} title="Restaurer ?">
        {pending && (
          <div className="space-y-3 pb-2">
            <p className="text-[14.5px] text-ink-2">Sauvegarde du {when(pending.exportedAt)} : {summarizeBackup(pending)}.</p>
            <p className="text-[12.5px] text-ink-3">Fusion : pour chaque élément, la version la plus récente est gardée. Rien n’est supprimé.</p>
            <Button variant="primary" className="w-full" onClick={async () => { const n = await importBackup(pending); setPending(null); toast.show(`${n} éléments restaurés`) }}>Restaurer</Button>
          </div>
        )}
      </Sheet>
    </>
  )
}
