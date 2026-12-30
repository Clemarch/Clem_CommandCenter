import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Button } from '../../ui/primitives'
import { getSyncConfig } from '../../bridge/mailbox'
import { aiStatus, claudeCost, statCost, type AiCallStat, type AiEngine, type AiUsageDay } from '../../domain/jarvis/ai'
import { runPendingAndAnnounce, setAiEngine } from '../../domain/jarvis/run'
import { setWork } from '../../domain/jarvis/workfile'
import { Card, Choice, Toggle } from './SettingsUi'

export const AI_GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/JARVIS.md#activer-claude-et-la-dict%C3%A9e-une-fois'

/** Réglages › Jarvis : ce qu'il a le droit de faire, et avec quel modèle. L'usage et les essais sont dans « État et coûts ». */
export function AiSection() {
  const conf = useLiveQuery(async () => {
    const r = await db.meta.bulkGet(['aiEnabled', 'aiEngine', 'jarvisAutonomy', 'aiReadNotes', 'autoFile', 'lifeForAi', 'syncUrl', 'syncToken', 'workOff'])
    return {
      enabled: r[0]?.value !== false, engine: (r[1]?.value === 'sonnet' ? 'sonnet' : 'auto') as AiEngine, autonomy: (r[2]?.value as string | undefined) ?? 'balanced',
      readNotes: r[3]?.value !== false, autoFile: r[4]?.value !== false, life: r[5]?.value !== false, configured: Boolean(r[6]?.value && r[7]?.value), closed: r[8]?.value !== true,
    }
  }, [])
  const [said, setSaid] = useState('')
  if (!conf) return null
  const put = (key: string) => (value: unknown) => void db.meta.put({ key, value })
  return (
    <>
      <Card>
        <Choice label="Autonomie" value={conf.autonomy} onChange={put('jarvisAutonomy')} options={[['suggest', 'Propose'], ['balanced', 'Équilibré'], ['auto', 'Autonome']]}
          hint={conf.autonomy === 'suggest' ? 'L’IA propose, tu valides. Tes ordres clairs restent immédiats.' : conf.autonomy === 'auto' ? 'L’IA agit sans demander, même pour supprimer. Tout reste annulable.' : 'L’IA agit quand elle est sûre, sinon elle demande. Plusieurs suppressions sont confirmées.'} />
        <Toggle label="Ranger seul les captures claires" checked={conf.autoFile} onChange={put('autoFile')} />
      </Card>
      {conf.configured && (
        <Card>
          <Toggle label="Travailler app fermée" checked={conf.closed} onChange={(on) => void getSyncConfig().then((cfg) => setWork(on, cfg)).then((r) => setSaid(r.message))}
            hint="Ton serveur garde tes tâches en cours, 14 jours d’agenda, tes projets actifs et le nom de tes listes. Ni santé, ni banque, ni document verrouillé. Tout s’efface après 7 jours sans ouvrir l’app, ou dès que tu coupes ici." />
          {said && <p role="status" className="text-[13.5px] text-ink-2">{said}</p>}
        </Card>
      )}
      <Card>
        <Toggle label="Utiliser l’IA" hint="Coupée, Jarvis ne garde que ses règles locales." checked={conf.enabled} onChange={put('aiEnabled')} />
        {conf.enabled && (
          <>
            {!conf.configured && <p className="text-[13px] text-imp">Il faut d’abord brancher la boîte aux lettres (Réglages › Données).</p>}
            <Choice label="Modèle" value={conf.engine} onChange={(k) => void setAiEngine(k)} options={[['auto', 'Auto (recommandé)'], ['sonnet', 'Sonnet toujours']]}
              hint={conf.engine === 'sonnet' ? 'Le plus fiable, environ 1,5 centime par demande.' : 'Haiku pour presque tout, Sonnet pour les demandes difficiles.'} />
            <Toggle label="L’IA peut lire mes notes" checked={conf.readNotes} onChange={put('aiReadNotes')} />
            <Toggle label="L’IA peut lire ma fiche « Mon contexte »" checked={conf.life} onChange={put('lifeForAi')} />
          </>
        )}
      </Card>
    </>
  )
}

type Usage = { today: Record<string, number>; days: AiUsageDay[]; claude?: boolean; calls?: AiCallStat[] }

/** Réglages › État et coûts : ce que l'IA a coûté, et le test de la connexion. */
export function AiUsageSection() {
  const configured = useLiveQuery(async () => Boolean(await getSyncConfig()), [], false)
  const [usage, setUsage] = useState<Usage | null>(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  // Compteur d'usage de l'IA (V0.17) : relu à chaque ouverture
  useEffect(() => {
    if (!configured) return
    let live = true
    void getSyncConfig().then((cfg) => cfg && aiStatus(cfg)).then((s) => { if (live && s?.ok) setUsage({ today: s.today ?? {}, days: s.days ?? [], claude: s.claude, calls: s.calls }) })
    return () => { live = false }
  }, [configured])
  const test = async () => {
    setBusy(true)
    try {
      const cfg = await getSyncConfig()
      if (!cfg) return
      const s = await aiStatus(cfg)
      if (s.ok) {
        await db.meta.put({ key: 'aiPausedUntil', value: '' })
        await db.meta.put({ key: 'aiLastError', value: '' })
        // Les mémos vocaux en attente peuvent maintenant être transcrits puis rangés
        await db.inbox.filter((i) => i.status === 'new' && i.kind === 'audio' && !i.text).modify({ autoTried: false, transcribeTried: false })
        void runPendingAndAnnounce()
        setUsage({ today: s.today ?? {}, days: s.days ?? [], claude: s.claude, calls: s.calls })
      }
      setStatus(s.message)
    } finally { setBusy(false) }
  }
  if (!configured) return null
  return (
    <Card>
      {usage && <UsageCard usage={usage} />}
      {usage && !usage.claude && <p className="text-[13px] text-imp">Clé Claude absente du Worker : ajoute le secret ANTHROPIC_KEY. <a className="font-semibold text-accent" href={AI_GUIDE} target="_blank" rel="noreferrer">Guide →</a></p>}
      <Button className="w-full" disabled={busy} onClick={test}>{busy ? 'Test…' : 'Tester l’IA'}</Button>
      {status && <p className="text-[13.5px] text-ink-2">{status}</p>}
    </Card>
  )
}

const KINDS: Array<[string, string]> = [['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['escalade', 'passages à Sonnet'], ['search', 'recherches web'], ['transcribe', 'mémos'], ['vision', 'photos']]
const isTokens = (k: string) => /^(in|out|cache):/.test(k) || k === 'web_search'
const FEATURE: Record<string, string> = { commande: 'Commandes', lieux: 'Lieux vérifiés sur le web', question: 'Questions', briefing: 'Briefings', notes: 'Mise en forme', synthese: 'Synthèses de notes', coherence: 'Contrôle des notes', 'recherche-notes': 'Recherche dans les notes', liens: 'Liens entre notes', site: 'Recherche web', 'taches-note': 'Tâches tirées d’une note', photo: 'Photos partagées', banc: 'Banc d’essai', 'reponse-mail': 'Réponses aux e-mails', 'mail-jarvis': 'E-mails envoyés à Jarvis', partage: 'Partages et liens', 'app-fermee': 'Travail app fermée', 'titre-note': 'Titres des notes', doublons: 'Tâches en double', hygiene: 'Hygiène des données', carnet: 'Carnets mis au propre', autre: 'Autres' }
const usd = (n: number) => (n < 0.01 ? '< 0,01 $' : `${n.toFixed(2).replace('.', ',')} $`)

/** Usage de Claude compté par la boîte aux lettres : aujourd'hui, 14 jours, et le détail par fonction (30 jours). */
function UsageCard({ usage }: { usage: Usage }) {
  const counted = (k: string) => !isTokens(k) && k !== 'claude-erreur' && k !== 'escalade'
  const byDay = new Map<string, number>()
  for (const d of usage.days) if (counted(d.kind)) byDay.set(d.day, (byDay.get(d.day) ?? 0) + d.n)
  const days = Array.from({ length: 14 }, (_, i) => new Date(Date.now() - (13 - i) * 864e5).toISOString().slice(0, 10))
  const max = Math.max(10, ...days.map((d) => byDay.get(d) ?? 0))
  const month = usage.days.filter((d) => counted(d.kind)).reduce((a, d) => a + d.n, 0)
  const today = KINDS.map(([k, l]) => [usage.today[k] ?? 0, l] as const).filter(([n]) => n > 0)
  const d0 = new Date().toISOString().slice(0, 10)
  const fmt = (n: number) => (n < 0.01 ? 'moins d’un centime' : `${n.toFixed(2).replace('.', ',')} $`)
  // Annulations : part des actions de l'IA défaites ensuite (« Annuler », « Pas ça »)
  const undo = useLiveQuery(async () => {
    const j = ((await db.meta.get('jarvisJournal'))?.value as Array<{ ai?: boolean; kind: string; ok: boolean; undoneAt?: string }> | undefined) ?? []
    const done = j.filter((e) => e.ai && e.kind === 'command' && e.ok)
    return done.length ? { n: done.length, undone: done.filter((e) => e.undoneAt).length } : null
  }, [], null)
  // Une ligne par fonction : appels, part de Sonnet, passages à Sonnet, temps moyen, coût
  const rows = new Map<string, { n: number; sonnet: number; esc: number; err: number; ms: number; cost: number }>()
  for (const c of usage.calls ?? []) {
    const r = rows.get(c.feature) ?? { n: 0, sonnet: 0, esc: 0, err: 0, ms: 0, cost: 0 }
    r.ms = (r.ms * r.n + c.ms * c.n) / Math.max(1, r.n + c.n)
    r.n += c.n; r.esc += c.esc; r.err += c.err; r.cost += statCost(c)
    if (c.model.includes('sonnet')) r.sonnet += c.n
    rows.set(c.feature, r)
  }
  const list = [...rows.entries()].sort((a, b) => b[1].cost - a[1].cost)
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="text-[14px] font-semibold">Usage de l’IA</span>
        <span className="num text-[12.5px] text-ink-3">{usage.calls?.length ? list.reduce((a, [, r]) => a + r.n, 0) : month} appels sur 30 jours</span>
      </div>
      <p className="num mt-0.5 text-[13px] text-ink-2">Aujourd’hui : {today.length ? today.map(([n, l]) => `${n} ${l}`).join(' · ') : 'rien encore'}</p>
      {usage.claude && <p className="num mt-0.5 text-[13px] text-ink-2">Coût Claude estimé : {fmt(claudeCost(usage.days, d0))} aujourd’hui · {fmt(usage.calls?.length ? list.reduce((a, [, r]) => a + r.cost, 0) : claudeCost(usage.days))} sur 30 jours</p>}
      <div className="mt-2 flex h-10 items-end gap-[3px]" aria-label="Appels à l’IA, 14 derniers jours">
        {days.map((d, i) => { const n = byDay.get(d) ?? 0; return <div key={d} title={`${d} : ${n}`} className={`flex-1 rounded-sm ${i === 13 ? 'bg-accent' : 'bg-accent/45'}`} style={{ height: `${n ? Math.max(8, (n / max) * 100) : 4}%`, opacity: n ? 1 : 0.35 }} /> })}
      </div>
      {(list.length > 0 || undo) && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[14px] text-accent">Détail par fonction</summary>
          {undo && <p className="num mt-0.5 text-[13px] text-ink-2">Actions de l’IA annulées ensuite : {undo.undone} sur {undo.n} ({Math.round((100 * undo.undone) / undo.n)} %)</p>}
          {list.length > 0 && (
            <table className="num mt-3 w-full text-left text-[12.5px]">
              <thead className="text-ink-3"><tr><th className="font-normal">Par fonction (30 j)</th><th className="whitespace-nowrap pl-2 font-normal text-right">Appels</th><th className="whitespace-nowrap pl-2 font-normal text-right">Sonnet</th><th className="whitespace-nowrap pl-2 font-normal text-right">Temps</th><th className="whitespace-nowrap pl-2 font-normal text-right">Coût</th></tr></thead>
              <tbody>
                {list.map(([f, r]) => (
                  <tr key={f} className="border-t border-line">
                    <td className="py-1.5 pr-2">{FEATURE[f] ?? f}{r.err ? <span className="text-ink-3"> · {r.err} échec{r.err > 1 ? 's' : ''}</span> : null}</td>
                    <td className="pl-2 text-right">{r.n}</td>
                    <td className="whitespace-nowrap pl-2 text-right" title={`${r.esc} passage(s) de Haiku à Sonnet`}>{Math.round((100 * r.sonnet) / Math.max(1, r.n))} %{r.esc ? ` ${r.esc}↑` : ''}</td>
                    <td className="whitespace-nowrap pl-2 text-right">{(r.ms / 1000).toFixed(1).replace('.', ',')} s</td>
                    <td className="whitespace-nowrap pl-2 text-right">{usd(r.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-1.5 text-[12px] text-ink-3">« ↑ » : Haiku a hésité, Sonnet a repris. Coûts estimés, la facture Anthropic fait foi.</p>
        </details>
      )}
    </div>
  )
}
