/** Réglages › Raccourcis et guides (V0.62) : ce qui se règle une seule fois sur l'iPhone. */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Button, Fold } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { copyAsync } from '../../lib/clipboard'
import { exportForReminders, importFromReminders } from '../../bridge/bridgeService'
import { runPendingAndAnnounce } from '../../domain/jarvis/run'
import { AI_GUIDE } from './AiSection'
import { CAL_GUIDE } from './CalendarSection'
import { DriveRow } from './HealthCard'
import { CAPTURE_GUIDE, ShareSetup, SYNC_GUIDE } from './SyncSection'

const DOCS = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs'
const GUIDES: Array<[string, string]> = [
  ['« Dis Siri, Jarvis »', `${DOCS}/JARVIS.md`],
  ['Note Cockpit, à la place de Notes', `${CAPTURE_GUIDE}#5-bis-note-cockpit--à-la-place-de-lapp-notes-v039`],
  ['Synchro et focus (Scriptable)', SYNC_GUIDE],
  ['Calendrier', CAL_GUIDE],
  ['E-mails', `${DOCS}/MAIL_ET_WIDGET.md`],
  ['Widget Claude', `${DOCS}/MAIL_ET_WIDGET.md#3-le-widget-claude`],
  ['Clés de l’IA', AI_GUIDE],
]

export function GuidesPage() {
  const configured = useLiveQuery(async () => { const r = await db.meta.bulkGet(['syncUrl', 'syncToken']); return Boolean(r[0]?.value && r[1]?.value) }, [])
  return (
    <>
      <nav className="card divide-y divide-line" aria-label="Guides">
        {GUIDES.map(([label, href]) => (
          <a key={label} className="flex min-h-[48px] items-center gap-2 px-4 text-[15px] active:opacity-60" href={href} target="_blank" rel="noreferrer"><span className="flex-1">{label}</span><span aria-hidden className="text-ink-3">↗</span></a>
        ))}
      </nav>
      <Fold title="Raccourci « Vers Cockpit »" hint="Partager une photo, un lien, un e-mail"><ShareSetup /></Fold>
      <DriveRow />
      {/* La synchro automatique remplace le copier-coller : il ne reste que pour qui ne l'a pas branchée */}
      {configured === false && <Fold title="Rappels à la main" hint="Sans synchro automatique"><ManualReminders /></Fold>}
    </>
  )
}

function ManualReminders() {
  const toast = useToast()
  const [paste, setPaste] = useState('')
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
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={() => void toReminders()}>Vers Rappels</Button>
        <Button onClick={() => void fromReminders()}>Depuis Rappels</Button>
      </div>
      <textarea className="field text-[14px]" rows={2} placeholder="Si la lecture du presse-papier est refusée, colle ici" value={paste} onChange={(e) => setPaste(e.target.value)} />
      {paste.trim() && <Button className="w-full" onClick={() => void fromReminders(paste)}>Importer ce texte</Button>}
      <a className="block text-[13px] text-accent" href={`${DOCS}/IOS_REMINDERS_BRIDGE.md`} target="_blank" rel="noreferrer">Mode d’emploi →</a>
    </>
  )
}
