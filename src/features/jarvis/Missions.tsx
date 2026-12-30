import { useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { getSyncConfig, type SyncConfig } from '../../bridge/mailbox'
import { db } from '../../db/schema'
import { actMission, deleteMission, isTaken, MISSION_EXAMPLES, newMission, pullMissions, takeMissionAction, type Mission, type MissionAction, type MissionList } from '../../domain/jarvis/mission'
import { Button, SectionTitle } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'

const money = (usd: number) => `${usd.toFixed(2).replace('.', ',')} $`
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return u } }
const web = (u?: string) => (u && /^https?:\/\//.test(u) ? u : undefined)
const at = (iso: string) => format(new Date(iso), "EEE d MMM 'à' HH'h'mm", { locale: fr })
const actionText = (a: MissionAction) => (a.type === 'task' ? `Tâche : ${a.title}${a.at ? `, ${at(a.at)}` : ''}` : a.type === 'event' ? `Agenda : ${a.title}, ${at(a.start)}` : `Adresse : ${a.name}, dans « ${a.list} »`)
const EVERY = 5000

/** V0.80 : confier une mission, corriger ou lancer son plan, la suivre, et reprendre ce qu'elle a trouvé. */
export function Missions({ focus }: { focus?: boolean }) {
  const toast = useToast()
  const [ask, setAsk] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const top = useRef<HTMLDivElement>(null)
  const data = useLiveQuery(async () => {
    const r = await db.meta.bulkGet(['missions', 'missionTaken', 'syncUrl', 'aiEnabled'])
    return { list: r[0]?.value as MissionList | undefined, taken: r[1]?.value as string[] | undefined, on: Boolean(r[2]?.value) && r[3]?.value !== false }
  }, [])
  const on = data?.on === true
  const running = data?.list?.missions.some((m) => m.state === 'running') ?? false

  // Une relève à l'ouverture, puis toutes les cinq secondes tant qu'une mission avance et que la page est visible
  useEffect(() => {
    if (!on) return
    const pull = () => { if (document.visibilityState === 'visible') void getSyncConfig().then((c) => c && pullMissions(c)).catch(() => null) }
    pull()
    document.addEventListener('visibilitychange', pull)
    const iv = running ? window.setInterval(pull, EVERY) : undefined
    return () => { document.removeEventListener('visibilitychange', pull); window.clearInterval(iv) }
  }, [on, running])
  useEffect(() => { if (focus && on) top.current?.scrollIntoView({ block: 'start' }) }, [focus, on])
  if (!on) return null

  const run = async (key: string, fn: (cfg: SyncConfig) => Promise<unknown>): Promise<boolean> => {
    if (busy) return false
    setBusy(key)
    try {
      const cfg = await getSyncConfig()
      if (!cfg) throw new Error('Il faut la synchro : Réglages › Synchro')
      await fn(cfg)
      return true
    } catch (e) { toast.show(e instanceof Error ? e.message : String(e)); return false } finally { setBusy(null) }
  }
  const month = data?.list?.month
  const near = month && (month.usd >= month.cap * 0.8 || (month.allCap > 0 && month.all >= month.allCap * 0.8))
  return (
    <div ref={top} className="scroll-mt-20">
      <SectionTitle>Missions</SectionTitle>
      <form className="card p-4" onSubmit={(e) => { e.preventDefault(); if (ask.trim().length >= 8) void run('new', (cfg) => newMission(ask.trim(), cfg)).then((ok) => { if (ok) setAsk('') }) }}>
        <textarea className="field w-full" rows={2} maxLength={1000} aria-label="Ta mission" placeholder="Une recherche ou une préparation à mener pour toi" value={ask} onChange={(e) => setAsk(e.target.value)} />
        {!ask && !data?.list?.missions.length && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {MISSION_EXAMPLES.map((x) => <button key={x} type="button" onClick={() => setAsk(x)} className="min-h-[36px] rounded-2xl bg-accent/15 px-3 py-1 text-left text-[13.5px] font-medium text-accent">{x}</button>)}
          </div>
        )}
        <Button type="submit" variant="primary" className="mt-3 w-full" disabled={busy !== null || ask.trim().length < 8}>{busy === 'new' ? 'Je prépare le plan…' : 'Préparer le plan'}</Button>
        <p className="mt-2 text-[12.5px] text-ink-3">Il cherche et compare, sans jamais réserver, payer ni écrire. Ton voyage, ton agenda et tes projets l’aident à préparer ; santé, banque et papiers restent ici.</p>
      </form>
      <div className="mt-3 space-y-3">
        {(data?.list?.missions ?? []).map((m, i) => <Card key={m.id} m={m} first={i === 0} busy={busy} taken={data?.taken} run={run} />)}
      </div>
      {month && month.usd > 0 && <p className={`mt-2 px-1 text-[12.5px] ${near ? 'font-semibold text-[color:var(--c-lv2)]' : 'text-ink-3'}`}>Missions ce mois-ci : {money(month.usd)} sur {money(month.cap)}{near ? `. Tout Jarvis : ${money(month.all)} sur ${money(month.allCap)}. À la limite, les missions s’arrêtent en premier` : ''}.</p>}
    </div>
  )
}

type Run = (key: string, fn: (cfg: SyncConfig) => Promise<unknown>) => Promise<boolean>
const STATE: Record<Mission['state'], string> = { plan: 'Plan à valider', running: 'En cours, tu peux fermer l’app', stopped: 'Arrêtée', done: 'Terminée', failed: 'Je ne peux pas' }
const MARK = { todo: '○', doing: '…', done: '✓', failed: '–' } as const
const MARK_NAME = { todo: 'à faire', doing: 'en cours', done: 'faite', failed: 'sans résultat' } as const

function Card({ m, first, busy, taken, run }: { m: Mission; first: boolean; busy: string | null; taken?: string[]; run: Run }) {
  const toast = useToast()
  const [open, setOpen] = useState(first || m.state !== 'done')
  const [fix, setFix] = useState(false)
  const r = m.result
  const off = busy !== null
  const remove = () => void run('delete', (cfg) => deleteMission(cfg, m.id))
  return (
    <article className="card p-4" aria-label={`Mission : ${m.title}`}>
      <button className="flex w-full items-start gap-3 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="min-w-0 flex-1">
          <span className="block text-[16px] leading-snug font-semibold [overflow-wrap:anywhere]">{m.title}</span>
          <span className="mt-0.5 block text-[13px] text-ink-3">{STATE[m.state]}{m.state === 'done' ? `, ${money(m.usd)}` : ''}</span>
        </span>
        <span className={`text-ink-3 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden>›</span>
      </button>
      {open && (
        <>
          {m.state !== 'done' && <p className="mt-2 text-[13.5px] text-ink-2 [overflow-wrap:anywhere]">« {m.ask} »</p>}
          {m.reason && <p className="mt-2 text-[15px]">{m.reason}</p>}
          {r && <Result m={m} />}
          {m.state !== 'done' && m.steps.length > 0 && (
            <ol className="mt-3 space-y-1.5 text-[14.5px]">
              {m.steps.map((s, i) => (
                <li key={i} className="flex gap-2.5"><span className={`w-4 shrink-0 text-center ${s.state === 'done' ? 'text-accent' : 'text-ink-3'}`} role="img" aria-label={MARK_NAME[s.state]}>{m.state === 'plan' ? i + 1 : MARK[s.state]}</span>
                  <span className={`min-w-0 [overflow-wrap:anywhere] ${s.state === 'doing' ? 'font-semibold' : ''}`}>{s.text}{s.note && <span className="text-ink-3"> · {s.note}</span>}</span></li>
              ))}
            </ol>
          )}
          {m.question && !m.answer && m.state !== 'failed' && <Line key="q" label={m.question} placeholder="Ta réponse" button={m.state === 'done' ? 'Répondre et refaire la conclusion' : 'Répondre'} off={off} onSend={(answer) => run('answer', (cfg) => actMission(cfg, 'answer', m.id, { answer }))} />}
          {m.answer && m.state !== 'done' && <p className="mt-2 text-[13.5px] text-ink-3 [overflow-wrap:anywhere]">{m.question} {m.answer}</p>}
          {m.state === 'plan' && (
            <>
              <p className="mt-3 text-[13px] text-ink-3">Environ {money(m.estimate ?? 0.1)}. Jamais plus de 0,50 $, 10 recherches ou 15 minutes : à la limite, il rend ce qu’il a.</p>
              {fix && <Line key="fix" label="Que faut-il changer ?" placeholder="Plutôt au centre, et moins de 30 €" button="Corriger le plan" off={off} onSend={async (change) => { const ok = await run('revise', (cfg) => actMission(cfg, 'revise', m.id, { change })); if (ok) setFix(false); return ok }} />}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="primary" className="flex-1" disabled={off} onClick={() => void run('start', (cfg) => actMission(cfg, 'start', m.id))}>Lancer</Button>
                {!fix && <Button disabled={off} onClick={() => setFix(true)}>Corriger</Button>}
                <Button variant="ghost" disabled={off} onClick={remove}>Abandonner</Button>
              </div>
            </>
          )}
          {m.state === 'running' && <Button className="mt-3 w-full" disabled={off} onClick={() => void run('stop', (cfg) => actMission(cfg, 'stop', m.id))}>Arrêter</Button>}
          {m.state === 'stopped' && (
            <div className="mt-3 flex gap-2">
              <Button variant="primary" className="flex-1" disabled={off} onClick={() => void run('start', (cfg) => actMission(cfg, 'start', m.id))}>Reprendre</Button>
              <Button variant="ghost" disabled={off} onClick={remove}>Supprimer</Button>
            </div>
          )}
          {r && r.actions.length > 0 && (
            <div className="mt-4">
              <h3 className="text-[14px] font-semibold">Pour la suite</h3>
              <ul className="mt-1 divide-y divide-line">
                {r.actions.map((a, i) => {
                  const did = isTaken(taken, m, i)
                  return (
                    <li key={i} className="flex items-center gap-3 py-2 text-[14.5px]"><span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{actionText(a)}</span>
                      <button disabled={did} aria-label={`Ajouter : ${actionText(a)}`} className={`min-h-[44px] shrink-0 px-1 font-semibold ${did ? 'text-ink-3' : 'text-accent'}`} onClick={() => void takeMissionAction(m, i).then((x) => toast.show(x.message.replace(/^Jarvis IA · /, ''), x.undo ? { undo: x.undo } : undefined))}>{did ? 'Ajouté' : 'Ajouter'}</button></li>
                  )
                })}
              </ul>
            </div>
          )}
          {(m.state === 'done' || m.state === 'failed') && <button className="mt-2 min-h-[44px] text-[13.5px] text-ink-3" disabled={off} onClick={remove}>Supprimer</button>}
        </>
      )}
    </article>
  )
}

function Result({ m }: { m: Mission }) {
  const r = m.result!
  const link = 'text-accent underline underline-offset-2'
  const sources = (m.sources ?? []).filter(web)
  return (
    <div className="mt-3 text-[15px] leading-snug">
      <p className="font-medium [overflow-wrap:anywhere]">{r.pick}</p>
      {r.why && <p className="mt-1 text-ink-2 [overflow-wrap:anywhere]">{r.why}</p>}
      {m.short && <p className="mt-2 text-[13.5px] text-[color:var(--c-lv2)]">Arrêtée plus tôt : {m.short}.</p>}
      {r.table && (
        <div className="-mx-4 mt-3 overflow-x-auto px-4" tabIndex={0} role="region" aria-label="Comparaison">
          <table className="w-full min-w-max text-left text-[13.5px]">
            <thead><tr className="border-b border-line text-ink-3"><th className="py-1.5 pr-4 font-medium">Nom</th>{r.table.cols.map((c, i) => <th key={i} className="py-1.5 pr-4 font-medium">{c}</th>)}</tr></thead>
            <tbody>{r.table.rows.map((row, i) => (
              <tr key={i} className="border-b border-line align-top last:border-0">
                <th scope="row" className="max-w-[150px] py-2 pr-4 font-semibold">{web(row.url) ? <a className={link} href={row.url} target="_blank" rel="noopener noreferrer">{row.name}</a> : row.name}</th>
                {row.cells.map((c, j) => <td key={j} className="max-w-[170px] py-2 pr-4">{c}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {r.plan.length > 0 && <ol className="mt-3 list-decimal space-y-1 pl-5 text-[14.5px]">{r.plan.map((p, i) => <li key={i} className="[overflow-wrap:anywhere]">{p}</li>)}</ol>}
      {r.unverified.length > 0 && <div className="mt-3 text-[13.5px] text-ink-2"><h3 className="font-semibold">Pas vérifié</h3><ul className="mt-0.5 list-disc space-y-0.5 pl-5">{r.unverified.map((u, i) => <li key={i}>{u}</li>)}</ul></div>}
      {sources.length > 0 && (
        <details className="mt-3 text-[13.5px]"><summary className="min-h-[36px] cursor-pointer font-semibold text-ink-2">{sources.length > 1 ? `${sources.length} sources` : '1 source'}</summary>
          <ul className="space-y-1.5">{sources.map((u) => <li key={u} className="wrap-anywhere"><a className={link} href={u} target="_blank" rel="noopener noreferrer">{host(u)}{new URL(u).pathname.replace(/\/$/, '')}</a></li>)}</ul></details>
      )}
    </div>
  )
}

function Line({ label, placeholder, button, off, onSend }: { label: string; placeholder: string; button: string; off: boolean; onSend: (v: string) => Promise<boolean> }) {
  const [v, setV] = useState('')
  return (
    <form className="mt-3" onSubmit={(e) => { e.preventDefault(); if (v.trim()) void onSend(v.trim()).then((ok) => { if (ok) setV('') }) }}>
      <label className="block text-[14.5px] font-medium">{label}<input className="field mt-1.5 w-full font-normal" maxLength={500} placeholder={placeholder} value={v} onChange={(e) => setV(e.target.value)} /></label>
      <Button type="submit" className="mt-2 w-full" disabled={off || !v.trim()}>{button}</Button>
    </form>
  )
}
