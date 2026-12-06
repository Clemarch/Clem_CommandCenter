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
import { SyncSection } from './SyncSection'

const DOC_URL = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/IOS_REMINDERS_BRIDGE.md'

function Block({ children }: { children: ReactNode }) {
  return <div className="card space-y-3 p-4">{children}</div>
}

const when = (iso?: string) => (iso ? format(new Date(iso), "d MMM yyyy 'à' HH:mm", { locale: fr }) : 'jamais')

export function SettingsView() {
  const { pop } = useNav()
  const toast = useToast()
  const pwa = usePwa()
  const meta = useLiveQuery(async () => Object.fromEntries((await db.meta.toArray()).map((m) => [m.key, m.value])) as Record<string, string | number | boolean | undefined>, [], {} as Record<string, string | number | boolean | undefined>)
  const [storage, setStorage] = useState<{ usage?: number; quota?: number; persisted?: boolean }>({})
  const [pending, setPending] = useState<BackupFile | null>(null)
  const [paste, setPaste] = useState('')
  const [checking, setChecking] = useState(false)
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
        <SectionTitle>Version</SectionTitle>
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
            <Block>
              <p className="text-[13.5px] text-ink-2">Affiche sur l’icône le nombre de tâches « Maintenant » et d’éléments à trier. iOS demande d’autoriser les notifications pour cela (l’app n’en envoie aucune).</p>
              {typeof Notification !== 'undefined' && Notification.permission === 'granted'
                ? <p className="text-[13.5px] text-ok">Badge actif ✓</p>
                : <Button className="w-full" onClick={async () => toast.show((await enableBadge()) ? 'Badge activé' : 'Autorisation refusée (Réglages iOS › Notifications › Cockpit)')}>Activer le badge</Button>}
            </Block>
          </>
        )}

        <SectionTitle>Reports</SectionTitle>
        <Block>
          <label className="flex items-center justify-between gap-3">
            <span className="text-[14px] text-ink-2">« Plus tard » repousse de</span>
            <select className="field !w-auto" value={String(meta.laterDays ?? 3)} onChange={(e) => db.meta.put({ key: 'laterDays', value: Number(e.target.value) })}>
              {[2, 3, 5, 7, 14].map((d) => <option key={d} value={d}>{d} jours</option>)}
            </select>
          </label>
        </Block>

        <SectionTitle>Sauvegarde</SectionTitle>
        <Block>
          <p className="text-[13.5px] text-ink-2">Dernière sauvegarde : <span className="num">{when(meta.lastBackupAt as string)}</span>. Supprimer l’icône de l’app efface tout : garde une copie dans Fichiers ou iCloud Drive.</p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="primary" onClick={() => doBackup(true)}>Sauvegarder</Button>
            <Button onClick={() => doBackup(false)}>Sans médias</Button>
          </div>
          <Button variant="ghost" className="w-full" onClick={() => fileRef.current?.click()}>Restaurer une sauvegarde…</Button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => onFile(e.target.files?.[0])} />
        </Block>

        <SyncSection />

        <SectionTitle>Pont app Rappels</SectionTitle>
        <Block>
          <p className="text-[13.5px] text-ink-2">Les relances qui sonnent (écran verrouillé, Watch) passent par l’app Rappels. Le transfert se fait par le presse-papier avec deux Raccourcis.</p>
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
