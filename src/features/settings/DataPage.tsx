/** Réglages › Données (V0.62) : la synchro, la copie automatique, et de quoi sauvegarder ou restaurer. */
import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import { Button } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { useToast } from '../../ui/Toast'
import { exportBackup, importBackup, markManualBackup, parseBackup, summarizeBackup, type BackupFile } from '../../lib/backup'
import { shareOrDownload } from '../../lib/clipboard'
import { bytes } from '../../lib/format'
import { folderStatus } from '../../bridge/folder'
import { backupStatus, restoreMedia, sendMedia } from '../../bridge/mediaBackup'
import { SyncSection } from './SyncSection'
import { Card } from './SettingsUi'

const when = (iso?: string) => (iso ? format(new Date(iso), "d MMM 'à' HH:mm", { locale: fr }) : 'jamais')

export function DataPage() {
  const toast = useToast()
  const meta = useLiveQuery(async () => {
    const r = await db.meta.bulkGet(['syncUrl', 'lastBackupAt', 'cloudBackupAt'])
    return { syncUrl: r[0]?.value as string | undefined, lastBackupAt: r[1]?.value as string | undefined, cloudBackupAt: r[2]?.value as string | undefined }
  }, [], {} as { syncUrl?: string; lastBackupAt?: string; cloudBackupAt?: string })
  const [storage, setStorage] = useState<{ usage?: number }>({})
  const [pending, setPending] = useState<BackupFile | null>(null)
  /** La sauvegarde à restaurer vient de la boîte aux lettres : ses photos et PDF aussi. */
  const [fromCloud, setFromCloud] = useState(false)
  const [mediaBusy, setMediaBusy] = useState(false)
  const media = useLiveQuery(() => backupStatus(), [])
  const folder = useLiveQuery(() => folderStatus(), [])
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    ;(async () => {
      const est = await navigator.storage?.estimate?.()
      setStorage({ usage: est?.usage })
    })()
  }, [])

  const doBackup = async () => {
    const blob = await exportBackup(true)
    const r = await shareOrDownload(blob, `cockpit-sauvegarde-${format(new Date(), 'yyyy-MM-dd')}.json`)
    if (r === 'cancelled') return
    await markManualBackup(true)
    toast.show(`Sauvegarde prête (${bytes(blob.size)})`)
  }

  const onFile = async (f?: File) => {
    if (!f) return
    try { setPending(parseBackup(await f.text())); setFromCloud(false) } catch (e) { toast.show(e instanceof Error ? e.message : 'Fichier illisible') }
    if (fileRef.current) fileRef.current.value = ''
  }

  const sendAll = async () => {
    setMediaBusy(true)
    try { const n = await sendMedia({ all: true }); toast.show(`${n} photo${n > 1 ? 's' : ''} ou fichier${n > 1 ? 's' : ''} copié${n > 1 ? 's' : ''}`) }
    catch (e) { toast.show(e instanceof Error ? e.message : 'Copie interrompue') } finally { setMediaBusy(false) }
  }
  const fromBox = async () => {
    try { const { fetchCloudBackup } = await import('../../bridge/backup'); setPending(await fetchCloudBackup()); setFromCloud(true) }
    catch (e) { toast.show(e instanceof Error ? e.message : 'Copie illisible') }
  }

  return (
    <>
      <SyncSection />
      {meta.syncUrl && (
        <Card>
          <div>
            <p className="text-[15px] font-semibold">Copie automatique</p>
            <p className="num mt-0.5 text-[13px] text-ink-3">Chaque semaine. {meta.cloudBackupAt ? `Dernière : ${when(meta.cloudBackupAt)}.` : 'La première part bientôt.'}</p>
            {media?.auto && media.total > 0 && <p className="num text-[13px] text-ink-3">{media.missing ? `Photos et PDF : ${media.total - media.missing} copiés sur ${media.total}, le reste part peu à peu (40 Mo par jour).` : `Photos et PDF : tous copiés (${media.total}).`}</p>}
            {media?.error && <p className="text-[13px] text-imp">{media.error}</p>}
          </div>
          {media?.auto && media.missing > 0 && <Button variant="primary" className="w-full" disabled={mediaBusy} onClick={() => void sendAll()}>{mediaBusy ? `Copie… encore ${media.missing}` : media.missing > 1 ? `Copier les ${media.missing} photos et fichiers maintenant` : 'Copier le dernier fichier maintenant'}</Button>}
          <Button className="w-full" onClick={() => void fromBox()}>Restaurer la copie automatique…</Button>
        </Card>
      )}
      {meta.syncUrl && folder && folder.count > 0 && (
        <Card>
          <div>
            <p className="text-[15px] font-semibold">Dossier dans Fichiers</p>
            <p className="num mt-0.5 text-[13px] text-ink-3">{folder.on ? `${folder.count} document${folder.count > 1 ? 's' : ''} dans iCloud Drive › Scriptable › Cockpit, lisibles sans réseau. Un fichier déposé dans « À ranger » arrive ici.` : 'Installe Cockpit Sync V0.25 dans Scriptable : tes documents seront aussi dans l’app Fichiers, lisibles sans réseau.'}</p>
          </div>
        </Card>
      )}
      <Card>
        <div>
          <p className="text-[15px] font-semibold">Sauvegarde dans un fichier</p>
          <p className="num mt-0.5 text-[13px] text-ink-3">Dernière : {when(meta.lastBackupAt)}. À ranger dans Fichiers › iCloud Drive.</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button variant={meta.syncUrl ? 'soft' : 'primary'} onClick={() => void doBackup()}>Sauvegarder</Button>
          <Button onClick={() => fileRef.current?.click()}>Restaurer…</Button>
        </div>
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={(e) => onFile(e.target.files?.[0])} />
      </Card>
      {storage.usage !== undefined && <p className="num px-1 text-[12.5px] text-ink-3">{bytes(storage.usage)} utilisés sur l’iPhone</p>}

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
