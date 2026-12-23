/**
 * État du Cockpit (V0.36), en deux tailles depuis la V0.61 : une ligne en tête des Réglages, qui ne s'allonge que
 * s'il y a un problème, et le détail (budget IA, boîtes, synchro, démarrage) dans « État et coûts ».
 */
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { getSyncConfig } from '../../bridge/mailbox'
import { aiStatus, type AiMonth } from '../../domain/jarvis/ai'
import { boxHealth, driveRemove, googleConnect, mailStatus, type DriveStatus, type MailBoxStatus } from '../../domain/mail'
import { isStandalone } from '../../lib/voice'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { budgetOutlook, syncTone, type Tone } from '../../domain/health'
import { ago } from '../../lib/format'
import { useNav } from '../../app/nav'
import { readLaunches, seconds, startupStats } from '../../lib/perf'

const usd = (n: number) => `${n.toFixed(2).replace('.', ',')} $`
const DOT: Record<Tone, string> = { ok: 'bg-[#34c759]', warn: 'bg-[#ff9500]', bad: 'bg-imp' }

function Row({ tone, title, detail, onClick }: { tone: Tone; title: string; detail: string; onClick?: () => void }) {
  return (
    <button type="button" className="flex w-full items-start gap-2.5 py-2 text-left disabled:opacity-100" disabled={!onClick} onClick={onClick}>
      <span className={`mt-[7px] h-2.5 w-2.5 shrink-0 rounded-full ${DOT[tone]}`} aria-label={tone === 'ok' ? 'OK' : tone === 'warn' ? 'À surveiller' : 'Problème'} />
      <span className="min-w-0 flex-1"><span className="block text-[14.5px] font-semibold">{title}</span><span className="block text-[12.5px] text-ink-3">{detail}</span></span>
    </button>
  )
}

interface Line { key: string; tone: Tone; title: string; detail: string; short?: string; onClick?: () => void }

/** Tout ce qui doit marcher sans que tu y penses, relu à l'ouverture. */
function useHealth(): { ready: boolean; lines: Line[]; budget: ReturnType<typeof budgetOutlook> | null } {
  const { push } = useNav()
  const meta = useLiveQuery(async () => {
    const r = await db.meta.bulkGet(['syncUrl', 'syncToken', 'lastSyncAt', 'lastSyncError', 'aiPausedUntil', 'aiLastError'])
    const v = (i: number) => (r[i]?.value as string | undefined) || undefined
    return { configured: Boolean(v(0) && v(1)), lastSyncAt: v(2), lastSyncError: v(3), pausedUntil: v(4), aiError: v(5) }
  }, [], null)
  const [month, setMonth] = useState<AiMonth | null>(null)
  const [boxes, setBoxes] = useState<MailBoxStatus[]>([])
  const [driveError, setDriveError] = useState('')
  useEffect(() => {
    if (!meta?.configured) return
    let live = true
    void getSyncConfig().then((cfg) => cfg && aiStatus(cfg)).then((s) => { if (live && s?.month) setMonth(s.month) })
    void mailStatus().then((s) => { if (live) { setBoxes(s.boxes ?? []); setDriveError(s.drive?.error ?? '') } }).catch(() => {})
    return () => { live = false }
  }, [meta?.configured])
  if (!meta?.configured) return { ready: false, lines: [], budget: null }

  const lines: Line[] = []
  const budget = month ? budgetOutlook(month) : null
  if (budget) lines.push({ key: 'ai', tone: budget.tone, title: `IA : ${usd(budget.usd)} ce mois`, detail: budget.label, short: `IA ${usd(budget.usd)} ce mois` })
  if (meta.pausedUntil && meta.pausedUntil > new Date().toISOString()) lines.push({ key: 'pause', tone: 'bad', title: 'IA en pause', detail: `${meta.aiError ?? 'Refus du serveur'}. « Tester l’IA » la relance.` })
  const health = boxes.map((x) => ({ box: x, h: boxHealth(x) }))
  if (health.length) {
    const okBoxes = health.filter((x) => x.h.tone === 'ok').length
    lines.push({ key: 'mail', tone: health.some((x) => x.h.tone === 'bad') ? 'bad' : okBoxes < health.length ? 'warn' : 'ok', title: `E-mails : ${okBoxes}/${health.length} boîte${health.length > 1 ? 's' : ''} OK`, detail: health.map((x) => `${x.h.dot} ${x.box.box} ${x.h.label}`).join(' · '), onClick: () => push({ kind: 'mail' }) })
  }
  lines.push({ key: 'sync', tone: syncTone(meta.lastSyncAt, meta.lastSyncError), title: 'Synchro', detail: meta.lastSyncError ? `Erreur : ${meta.lastSyncError}` : meta.lastSyncAt ? `Dernière ${ago(meta.lastSyncAt)}` : 'Pas encore faite', short: meta.lastSyncAt ? `Synchro ${ago(meta.lastSyncAt)}` : undefined, onClick: () => push({ kind: 'settings', page: 'donnees' }) })
  if (driveError) lines.push({ key: 'drive', tone: 'bad', title: 'Google Drive (widget Claude)', detail: driveError, onClick: () => push({ kind: 'settings', page: 'guides' }) })
  const start = startupStats(readLaunches())
  if (start) lines.push({ key: 'start', tone: start.tone, title: `Démarrage : ${seconds(start.median)}`, detail: start.slower ? `La v${start.slower.version} démarre ${Math.round((start.slower.ratio - 1) * 100)} % plus lentement : dis-le à Claude` : `Sur les ${start.n} derniers lancements` })
  return { ready: true, lines, budget }
}

/** Sommaire : « Tout fonctionne », ou seulement ce qui cloche. */
export function HealthSummary() {
  const { push } = useNav()
  const { ready, lines } = useHealth()
  if (!ready) return null
  const issues = lines.filter((l) => l.tone !== 'ok')
  const open = () => push({ kind: 'settings', page: 'etat' })
  return (
    <section className="card divide-y divide-line px-4 py-1" aria-label="État du Cockpit">
      {issues.length
        ? issues.map((l) => <Row key={l.key} tone={l.tone} title={l.title} detail={l.detail} onClick={l.onClick ?? open} />)
        : <Row tone="ok" title="Tout fonctionne" detail={['sync', 'ai'].map((k) => lines.find((l) => l.key === k)?.short).filter(Boolean).join(' · ')} onClick={open} />}
    </section>
  )
}

export function HealthCard() {
  const { ready, lines, budget: b } = useHealth()
  if (!ready) return null
  return (
    <section className="card divide-y divide-line px-4 py-1" aria-label="État du Cockpit">
      {lines.map((l) => (
        <div key={l.key}>
          <Row tone={l.tone} title={l.title} detail={l.detail} onClick={l.onClick} />
          {l.key === 'ai' && b && (
            <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-bg-3" role="meter" aria-valuenow={b.usd} aria-valuemin={0} aria-valuemax={b.cap} aria-label="Dépense de l’IA ce mois">
              <div className={`h-full rounded-full ${DOT[b.tone]}`} style={{ width: `${Math.max(2, b.share * 100)}%` }} />
            </div>
          )}
        </div>
      ))}
    </section>
  )
}

/** V0.37 : Google Drive pour le widget Claude (le Cockpit y écrit son résumé, le widget le lit). */
export function DriveRow() {
  const toast = useToast()
  const configured = useLiveQuery(async () => Boolean(await getSyncConfig()), [], false)
  const [drive, setDrive] = useState<DriveStatus | null | undefined>(undefined)
  useEffect(() => {
    if (!configured) return
    let live = true
    void mailStatus().then((s) => { if (live) setDrive(s.drive ?? null) }).catch(() => {})
    return () => { live = false }
  }, [configured])
  if (drive === undefined) return null
  const connect = async () => {
    const tab = isStandalone() ? null : window.open('', '_blank')
    try {
      const { url } = await googleConnect(undefined, true)
      if (tab && !tab.closed) { tab.opener = null; tab.location.href = url } else window.location.assign(url)
    } catch (e) { tab?.close(); toast.show(e instanceof Error ? e.message : 'Connexion impossible') }
  }
  const unlink = async () => { await driveRemove(); setDrive(null); toast.show('Google Drive déconnecté') }
  return (
    <div className="card flex items-center gap-3 p-4">
      <span className="min-w-0 flex-1">
        <span className="block text-[15px]">Google Drive (widget Claude)</span>
        <span className={`block text-[12.5px] ${drive?.error ? 'text-imp' : 'text-ink-3'}`}>{!drive ? 'Le Cockpit y écrit son résumé, un seul fichier.' : drive.error ? `Erreur : ${drive.error}` : drive.wrote ? `${drive.user} · écrit ${ago(drive.wrote)}` : `${drive.user} · premier envoi à la prochaine synchro`}</span>
      </span>
      {(!drive || drive.error) && <Button onClick={() => void connect()}>{drive ? 'Reconnecter' : 'Connecter'}</Button>}
      {drive && !drive.error && <Button variant="ghost" onClick={() => toast.show('Déconnecter Google Drive ? Le widget Claude ne se mettra plus à jour.', { action: { label: 'Déconnecter', run: () => void unlink() } })}>Déconnecter</Button>}
    </div>
  )
}
