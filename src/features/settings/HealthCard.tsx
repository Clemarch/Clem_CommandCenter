/**
 * V0.36 : « État du Cockpit » en tête des Réglages : budget de l'IA (dépense, projection, plafond),
 * boîtes e-mail, synchro et notifications. V0.40 : temps de démarrage réel de l'app sur cet iPhone. Un voyant par ligne ; touche une ligne pour la section qui la règle.
 */
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { getSyncConfig } from '../../bridge/mailbox'
import { aiStatus, type AiMonth } from '../../domain/jarvis/ai'
import { boxHealth, driveRemove, googleConnect, mailStatus, type DriveStatus, type MailBoxStatus } from '../../domain/mail'
import { isStandalone } from '../../lib/voice'
import { useToast } from '../../ui/Toast'
import { budgetOutlook, syncTone, type Tone } from '../../domain/health'
import { ago } from '../../lib/format'
import { useNav } from '../../app/nav'
import { readLaunches, seconds, startupStats } from '../../lib/perf'

const DOT: Record<Tone, string> = { ok: 'bg-[#34c759]', warn: 'bg-[#ff9500]', bad: 'bg-imp' }

function Row({ tone, title, detail, onClick }: { tone: Tone; title: string; detail: string; onClick?: () => void }) {
  return (
    <button type="button" className="flex w-full items-start gap-2.5 py-2 text-left disabled:opacity-100" disabled={!onClick} onClick={onClick}>
      <span className={`mt-[7px] h-2.5 w-2.5 shrink-0 rounded-full ${DOT[tone]}`} aria-label={tone === 'ok' ? 'OK' : tone === 'warn' ? 'À surveiller' : 'Problème'} />
      <span className="min-w-0 flex-1"><span className="block text-[14.5px] font-semibold">{title}</span><span className="block text-[12.5px] text-ink-3">{detail}</span></span>
    </button>
  )
}

export function HealthCard() {
  const { push } = useNav()
  const meta = useLiveQuery(async () => {
    const r = await db.meta.bulkGet(['syncUrl', 'syncToken', 'lastSyncAt', 'lastSyncError', 'pushPrefs'])
    return { configured: Boolean(r[0]?.value && r[1]?.value), lastSyncAt: r[2]?.value as string | undefined, lastSyncError: (r[3]?.value as string | undefined) || undefined, push: Boolean((r[4]?.value as { on?: boolean } | undefined)?.on) }
  }, [], null)
  const [month, setMonth] = useState<AiMonth | null>(null)
  const [boxes, setBoxes] = useState<MailBoxStatus[] | null>(null)
  const [drive, setDrive] = useState<DriveStatus | null | undefined>(undefined)
  const toast = useToast()
  useEffect(() => {
    if (!meta?.configured) return
    let live = true
    void getSyncConfig().then((cfg) => cfg && aiStatus(cfg)).then((s) => { if (live && s?.month) setMonth(s.month) })
    void mailStatus().then((s) => { if (live) { setBoxes(s.boxes ?? []); setDrive(s.drive ?? null) } }).catch(() => {})
    return () => { live = false }
  }, [meta?.configured])
  if (!meta?.configured) return null

  // V0.37 : Google Drive pour le widget Claude (le Cockpit y écrit son résumé, le widget le lit)
  const connectDrive = async () => {
    const tab = isStandalone() ? null : window.open('', '_blank')
    try {
      const { url } = await googleConnect(undefined, true)
      if (tab && !tab.closed) { tab.opener = null; tab.location.href = url } else window.location.assign(url)
    } catch (e) { tab?.close(); toast.show(e instanceof Error ? e.message : 'Connexion impossible') }
  }
  const unlinkDrive = async () => { await driveRemove(); setDrive(null); toast.show('Google Drive déconnecté') }

  const b = month ? budgetOutlook(month) : null
  const start = startupStats(readLaunches())
  const usd = (n: number) => `${n.toFixed(2).replace('.', ',')} $`
  const health = (boxes ?? []).map((x) => ({ box: x, h: boxHealth(x) }))
  const mailTone: Tone = health.some((x) => x.h.tone === 'bad') ? 'bad' : health.some((x) => x.h.tone === 'warn') ? 'warn' : 'ok'
  return (
    <section className="card px-4 py-2" aria-label="État du Cockpit">
      <div className="pt-1.5 text-[12px] font-semibold tracking-wide text-ink-3 uppercase">État du Cockpit</div>
      <div className="divide-y divide-line">
        {b && (
          <div>
            <Row tone={b.tone} title={`IA : ${usd(b.usd)} ce mois`} detail={b.label} />
            <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-bg-3" role="meter" aria-valuenow={b.usd} aria-valuemin={0} aria-valuemax={b.cap} aria-label="Dépense de l’IA ce mois">
              <div className={`h-full rounded-full ${DOT[b.tone]}`} style={{ width: `${Math.max(2, b.share * 100)}%` }} />
            </div>
          </div>
        )}
        {boxes && boxes.length > 0 && (
          <Row tone={mailTone} title={`E-mails : ${health.filter((x) => x.h.tone === 'ok').length}/${health.length} boîte${health.length > 1 ? 's' : ''} OK`}
            detail={health.map((x) => `${x.h.dot} ${x.box.box} ${x.h.label}`).join(' · ')} onClick={() => push({ kind: 'mail' })} />
        )}
        <Row tone={syncTone(meta.lastSyncAt, meta.lastSyncError)} title="Synchro" detail={meta.lastSyncError ? `Erreur : ${meta.lastSyncError}` : meta.lastSyncAt ? `Dernière ${ago(meta.lastSyncAt)}` : 'Pas encore faite'} />
        {drive !== undefined && (drive
          ? <Row tone={drive.error ? 'bad' : drive.wrote ? 'ok' : 'warn'} title="Widget Claude : Google Drive" detail={drive.error ? `Erreur : ${drive.error}` : drive.wrote ? `${drive.user} · écrit ${ago(drive.wrote)} · touche pour déconnecter` : `${drive.user} · premier envoi à la prochaine synchro`} onClick={() => toast.show('Déconnecter Google Drive ? Le widget Claude ne se mettra plus à jour.', { action: { label: 'Déconnecter', run: () => void unlinkDrive() } })} />
          : <Row tone="warn" title="Widget Claude : connecter Google Drive" detail="Le Cockpit y écrit son résumé (un seul fichier) pour le widget de l’iPhone. Même compte que ton Drive dans Claude." onClick={() => void connectDrive()} />)}
        {start && (
          <Row tone={start.tone} title={`Démarrage : ${seconds(start.median)}`}
            detail={start.slower ? `La v${start.slower.version} démarre ${Math.round((start.slower.ratio - 1) * 100)} % plus lentement que les précédentes : dis-le à Claude` : `Médiane des ${start.n} derniers lancements · dernier ${seconds(start.last)}`} />
        )}
        <Row tone={meta.push ? 'ok' : 'warn'} title={meta.push ? 'Notifications actives' : 'Notifications coupées'} detail={meta.push ? 'Digest, briefings, fins de projet' : 'Active-les dans Jarvis ci-dessous'} />
      </div>
    </section>
  )
}
