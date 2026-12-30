import { useCallback, useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Sheet } from '../../ui/Sheet'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { allowFor, allowInSession, changeAllow, DEFAULT_ALLOW, revokeInSession, deleteProfile, extendFocus, focusPhase, focusWeek, getProfiles, saveProfile, splitApps, startFocus, stopFocus, totalMinutes, type FocusProfile, type FocusSession } from '../../domain/focus'

const DURATIONS = [15, 25, 30, 45, 60, 90]
const SHORTCUT = 'Focus Cockpit'

/** Lance (ou coupe, avec 0) le mode de concentration iOS par le raccourci « Focus Cockpit », si l'utilisateur l'a activé. */
async function iosFocus(minutes: number) {
  const on = (await db.meta.get('focusIos'))?.value === true
  if (on) window.location.href = `shortcuts://run-shortcut?name=${encodeURIComponent(SHORTCUT)}&input=text&text=${minutes}`
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
}

const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
const hmin = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}` : `${m} min`)

/** Libellé d'un réglage : « 25 min » ou « 4 × 25 min, pauses 5 min ». */
export const planLabel = (minutes: number, rounds?: number, rest?: number) => (rounds && rounds > 1 ? `${rounds} × ${minutes} min, pauses ${rest ?? 5} min` : `${minutes} min`)

const stopToast = (r: { actualMin: number; completed: boolean; session: FocusSession } | null, show: (m: string) => void) => {
  if (r) show(`${r.completed ? 'Focus terminé' : 'Focus arrêté'} : ${hmin(r.actualMin)} de travail${r.session.title !== 'Focus' ? ` sur ${r.session.title}` : ''}`)
}

/** Bandeau du focus en cours (séance ou pause, minuteur, +5, Arrêter) : se termine à l'heure, même après une fermeture de l'app. */
export function FocusBanner() {
  const toast = useToast()
  const session = useLiveQuery(async () => ((await db.meta.get('focus'))?.value as FocusSession | null | undefined) ?? null, [], null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!session) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [session])
  // Le Cockpit lance ou coupe le mode iOS quand une session démarre ou s'arrête (Jarvis compris)
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ kind: string; session: FocusSession | null; origin?: string }>).detail
      // Lancé ou coupé depuis l'écran verrouillé : le raccourci s'est déjà occupé du mode iOS
      if (d.origin === 'iphone') return
      if (d.kind === 'start' && d.session) void iosFocus(totalMinutes(d.session.minutes, d.session.cycle))
      if (d.kind === 'stop') void iosFocus(0)
    }
    window.addEventListener('cockpit:focus', on)
    return () => window.removeEventListener('cockpit:focus', on)
  }, [])
  const phase = session ? focusPhase(session, new Date(now)) : null
  // Passage séance → pause → séance : un mot, sans bruit
  const [lastPhase, setLastPhase] = useState('')
  const tag = phase ? `${session?.id}:${phase.phase}:${phase.round}` : ''
  useEffect(() => {
    if (!phase || phase.phase === 'done' || tag === lastPhase) return
    if (lastPhase.startsWith(`${session?.id}:`)) toast.show(phase.phase === 'rest' ? `Pause jusqu’à ${hm(phase.phaseEnd)} : tout est permis` : `Séance ${phase.round}/${phase.rounds}, on s’y remet`)
    setLastPhase(tag)
  }, [tag, lastPhase, phase, session?.id, toast])
  useEffect(() => {
    if (!session || phase?.phase !== 'done') return
    void stopFocus().then((r) => stopToast(r, toast.show))
  }, [session, phase?.phase, toast])
  if (!session || !phase || phase.phase === 'done') return null
  const left = phase.phaseEnd.getTime() - now
  const span = phase.phase === 'rest' ? (session.cycle?.rest ?? 5) * 60_000 : session.minutes * 60_000
  const pct = Math.max(0, Math.min(100, 100 - (left / span) * 100))
  const rest = phase.phase === 'rest'
  const label = rest ? 'Pause' : phase.rounds > 1 ? `Séance ${phase.round}/${phase.rounds}` : 'Focus'
  return (
    <div className="fixed inset-x-3 z-30 anim-fade" style={{ top: 'calc(var(--sat) + 6px)' }}>
      <div className={`relative mx-auto flex max-w-[720px] items-center gap-2 overflow-hidden rounded-xl border px-3 py-2 ${rest ? 'border-green-500/40' : 'border-accent/40'}`} style={{ background: 'var(--c-bg-0)', boxShadow: '0 4px 18px rgba(0,0,0,0.12)' }} role="timer" aria-label={rest ? 'Pause' : 'Focus en cours'}>
        <div className={`absolute inset-y-0 left-0 ${rest ? 'bg-green-500/10' : 'bg-accent/10'}`} style={{ width: `${pct}%` }} />
        <span className={`relative num text-[15px] font-semibold ${rest ? 'text-green-600' : 'text-accent'}`}>{mmss(left)}</span>
        <button className="relative min-w-0 flex-1 wrap-anywhere text-left text-[14px]" onClick={() => openFocus()}>{label}{session.title !== 'Focus' && !rest ? ` · ${session.title}` : rest ? ` · reprise à ${hm(phase.phaseEnd)}` : ''}</button>
        {!rest && <button className="tap relative -my-2 px-1.5 text-[14px] font-semibold text-accent num" aria-label="Prolonger de 5 minutes" onClick={() => void extendFocus(5).then((x) => x && toast.show(`+5 min · fin à ${hm(new Date(x.end))}`))}>+5</button>}
        <button className="tap relative -my-2 px-1.5 text-[14px] font-semibold text-accent" onClick={() => void stopFocus().then((r) => stopToast(r, toast.show))}>Arrêter</button>
      </div>
    </div>
  )
}

/** Sept petites barres : les minutes de focus de chaque jour de la semaine. */
function WeekBars({ days }: { days: number[] }) {
  const max = Math.max(30, ...days)
  return (
    <div className="flex h-7 items-end gap-[3px]" aria-hidden>
      {days.map((m, i) => <div key={i} className={`w-[7px] rounded-sm ${i === 6 ? 'bg-accent' : 'bg-accent/45'}`} style={{ height: `${m ? Math.max(12, (m / max) * 100) : 6}%`, opacity: m ? 1 : 0.35 }} />)}
    </div>
  )
}

/** Feuille du focus : en cours (prolonger, arrêter), profils en un geste, sur mesure (durée, pomodoros, apps), bilan de la semaine. */
export function FocusSheet({ open, onClose, taskId, title }: { open: boolean; onClose: () => void; taskId?: string; title?: string }) {
  const toast = useToast()
  const [minutes, setMinutes] = useState<number | null>(null)
  const [rounds, setRounds] = useState(1)
  const [rest, setRest] = useState(5)
  const [allow, setAllow] = useState<string[] | null>(null)
  const [add, setAdd] = useState('')
  const [pass, setPass] = useState('')
  const [profileName, setProfileName] = useState('')
  const [editing, setEditing] = useState(false)
  const meta = useLiveQuery(async () => ({
    allow: ((await db.meta.get('focusAllow'))?.value as string[] | undefined) ?? DEFAULT_ALLOW,
    ios: (await db.meta.get('focusIos'))?.value === true,
    profiles: await getProfiles(),
    last: ((await db.meta.get('focusLastMinutes'))?.value as number | undefined) ?? 25,
    session: ((await db.meta.get('focus'))?.value as FocusSession | null | undefined) ?? null,
    week: await focusWeek(),
  }), [open], null)
  // Chaque ouverture repart du dernier réglage
  useEffect(() => { if (open) { setMinutes(null); setAllow(null); setRounds(1); setEditing(false) } }, [open])
  const mins = minutes ?? meta?.last ?? 25
  const apps = allow ?? meta?.allow ?? DEFAULT_ALLOW
  const startProfile = useCallback(async (p: FocusProfile) => {
    const s = await startFocus({ profile: p.name, taskId, title })
    toast.show(`Focus ${p.name} · ${planLabel(s.minutes, s.cycle?.rounds, s.cycle?.rest)} · fin à ${hm(new Date(s.end))}`)
    onClose()
  }, [taskId, title, toast, onClose])
  const start = async () => {
    // Les apps choisies ici deviennent la liste par défaut
    if (allow) await changeAllow({ add: allow, only: true })
    const s = await startFocus({ minutes: mins, taskId, title, rounds, rest, allow: apps })
    toast.show(`Focus ${planLabel(s.minutes, s.cycle?.rounds, s.cycle?.rest)}${taskId || title ? ` : ${s.title}` : ''} · fin à ${hm(new Date(s.end))}`)
    onClose()
  }
  const load = (p: FocusProfile) => { setMinutes(p.minutes); setAllow(p.allow); setRounds(p.rounds ?? 1); setRest(p.rest ?? 5); setProfileName(p.name); setEditing(false) }
  if (!meta) return <Sheet open={open} onClose={onClose} title="Focus"><div className="h-40" /></Sheet>
  const running = meta.session && new Date(meta.session.end) > new Date() ? meta.session : null
  const ph = running ? focusPhase(running) : null
  return (
    <Sheet open={open} onClose={onClose} title={title ? `Focus : ${title}` : 'Focus'}>
      <div className="space-y-4 pb-2">
        {running && ph && (
          <div className="rounded-xl bg-accent/10 p-3">
            <p className="text-[15px] font-semibold">{ph.phase === 'rest' ? 'En pause' : 'En cours'} · {running.title}</p>
            <p className="text-[13px] text-ink-2">{ph.rounds > 1 ? `Séance ${ph.round}/${ph.rounds} · ` : ''}{ph.phase === 'rest' ? 'reprise' : 'fin'} à {hm(ph.phaseEnd)}{ph.rounds > 1 ? ` · tout fini à ${hm(new Date(running.end))}` : ''}</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <Button onClick={() => void extendFocus(5).then((x) => x && toast.show(`+5 min · fin à ${hm(new Date(x.end))}`))}>+5 min</Button>
              <Button variant="primary" onClick={() => void stopFocus().then((r) => { stopToast(r, toast.show); onClose() })}>Arrêter</Button>
            </div>
            <div className="mt-3 border-t border-accent/20 pt-2.5">
              <p className="text-[13px] font-semibold">Permises pendant ce focus</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {running.allow.map((x) => <button key={x} className="tap rounded-full bg-bg-0 px-2.5 py-1 text-[13px]" aria-label={`Bloquer ${x}`} onClick={() => void revokeInSession(x)}>{x} ✕</button>)}
                {(running.passes ?? []).filter((p) => new Date(p.until) > new Date()).map((p) => (
                  <button key={`p-${p.app}`} className="tap rounded-full border border-accent/40 bg-bg-0 px-2.5 py-1 text-[13px]" aria-label={`Bloquer ${p.app}`} onClick={() => void revokeInSession(p.app)}>{p.app} · jusqu’à {hm(new Date(p.until))} ✕</button>
                ))}
                {!running.allow.length && !(running.passes ?? []).some((p) => new Date(p.until) > new Date()) && <span className="text-[12.5px] text-ink-3">Aucune (Téléphone, Horloge et Réglages restent ouverts).</span>}
              </div>
              <input className="field mt-2" placeholder="Débloquer une app (ex. Instagram)" value={pass} onChange={(e) => setPass(e.target.value)} enterKeyHint="done" aria-label="App à débloquer" />
              <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                {([[2, '2 min'], [10, '10 min'], [0, 'Jusqu’à la fin']] as const).map(([m, l]) => (
                  <button key={l} disabled={!pass.trim()} className="tap rounded-lg bg-bg-0 py-2 text-[13.5px] font-semibold text-accent disabled:opacity-40" onClick={() => {
                    const apps = splitApps(pass)
                    if (!apps.length) return
                    setPass('')
                    void (m ? allowFor(apps, m) : allowInSession(apps)).then((x) => x && toast.show(`${apps.join(', ')} : ${m ? `ouvert ${m} min` : 'ouvert jusqu’à la fin du focus'}. Ça compte tout de suite (script Cockpit Focus V0.14).`))
                  }}>{l}</button>
                ))}
              </div>
            </div>
          </div>
        )}
        <div className="flex items-center gap-3">
          <WeekBars days={meta.week.days} />
          <p className="text-[13px] text-ink-2">
            {meta.week.total ? <>Cette semaine : <span className="num font-semibold">{hmin(meta.week.total)}</span> en {meta.week.sessions} focus{meta.week.streak > 1 ? ` · ${meta.week.streak} jours d’affilée` : ''}{meta.week.top[0] && meta.week.top[0].title !== 'Focus' ? ` · surtout ${meta.week.top[0].title}` : ''}</> : 'Pas encore de focus cette semaine.'}
          </p>
        </div>
        {meta.profiles.length > 0 && (
          <div>
            <div className="flex items-center justify-between">
              <p className="text-[14px] font-semibold">En un geste</p>
              <button className="tap -my-2 px-1 text-[14px] text-accent" onClick={() => setEditing((e) => !e)}>{editing ? 'OK' : 'Modifier'}</button>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              {meta.profiles.map((p) => (
                <div key={p.name} className="relative">
                  <button className={`tap w-full rounded-xl px-3 py-2.5 text-left ${editing ? 'bg-accent/10' : 'bg-bg-3'}`} onClick={() => (editing ? load(p) : void startProfile(p))}>
                    <span className="block text-[15px] font-semibold">{p.name}</span>
                    <span className="block wrap-anywhere text-[12.5px] text-ink-3"><span className="num">{planLabel(p.minutes, p.rounds, p.rest)}</span> · {p.allow.join(', ') || 'aucune app'}</span>
                  </button>
                  {editing && <button className="absolute -top-1.5 -right-1.5 h-6 w-6 rounded-full bg-ink-1 text-[13px] text-bg-0" aria-label={`Supprimer ${p.name}`} onClick={() => void deleteProfile(p.name).then(() => toast.show(`Profil supprimé : ${p.name}`))}>✕</button>}
                </div>
              ))}
            </div>
            <p className="mt-1.5 text-[12.5px] text-ink-3">{editing ? 'Touche un profil pour le reprendre ci-dessous, change ce que tu veux, puis « Garder » avec le même nom.' : 'À la voix : « focus lecture », « pomodoro », « focus 45 min sur le rapport », « +10 min », « arrête le focus ».'}</p>
          </div>
        )}
        <p className="text-[14px] font-semibold">Ou sur mesure</p>
        <div className="grid grid-cols-6 gap-1.5">
          {DURATIONS.map((d) => (
            <button key={d} aria-pressed={mins === d} onClick={() => setMinutes(d)}
              className={`tap rounded-xl py-2.5 text-[15px] num ${mins === d ? 'bg-accent text-accent-ink font-semibold' : 'bg-bg-3'}`}>{d}</button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[14px] text-ink-2">Enchaîner</span>
          <div className="flex flex-1 gap-1">
            {[1, 2, 3, 4].map((r) => (
              <button key={r} aria-pressed={rounds === r} onClick={() => setRounds(r)} className={`tap flex-1 rounded-lg py-1.5 text-[14px] num ${rounds === r ? 'bg-accent text-accent-ink font-semibold' : 'bg-bg-3'}`}>{r === 1 ? '1 fois' : `${r} ×`}</button>
            ))}
          </div>
          {rounds > 1 && (
            <button className="tap rounded-lg bg-bg-3 px-2 py-1.5 text-[13px] num" onClick={() => setRest((x) => (x === 5 ? 10 : x === 10 ? 15 : 5))} aria-label="Durée des pauses">pause {rest}′</button>
          )}
        </div>
        <div>
          <p className="text-[14px] font-semibold">{running ? 'Apps autorisées au prochain focus' : 'Apps autorisées'}</p>
          <p className="text-[12.5px] text-ink-3">{running ? 'Pour le focus en cours, utilise « Permises pendant ce focus » plus haut. ' : ''}Les autres te renvoient à l’écran d’accueil (montage Raccourcis à faire une fois, voir le guide). En pause, tout est permis.</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {apps.map((a) => (
              <button key={a} className="tap rounded-full bg-bg-3 px-3 py-1.5 text-[14px]" onClick={() => setAllow(apps.filter((x) => x !== a))} aria-label={`Retirer ${a}`}>{a} ✕</button>
            ))}
            {!apps.length && <span className="text-[13px] text-ink-3">Aucune : seuls Téléphone, Horloge et Réglages restent ouverts.</span>}
          </div>
          <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (add.trim()) setAllow([...apps, ...splitApps(add).filter((x) => !apps.includes(x))]); setAdd('') }}>
            <input className="field flex-1" placeholder="Ajouter une app (ex. Spotify)" value={add} onChange={(e) => setAdd(e.target.value)} />
            <Button type="submit" variant="tinted">Ajouter</Button>
          </form>
        </div>
        <Button variant="primary" className="w-full py-3" onClick={() => void start()}>Lancer {planLabel(mins, rounds, rest)}</Button>
        <form className="flex gap-2" onSubmit={(e) => {
          e.preventDefault()
          const name = profileName.trim()
          if (!name) return
          void saveProfile({ name, minutes: mins, allow: apps, rounds, rest }).then(() => toast.show(`Profil enregistré : ${name}`))
          setProfileName('')
        }}>
          <input className="field flex-1" placeholder="Garder ce réglage comme profil…" value={profileName} onChange={(e) => setProfileName(e.target.value)} />
          <Button type="submit" variant="tinted">Garder</Button>
        </form>
        <label className="flex items-center justify-between gap-3">
          <span className="text-[14px] text-ink-2">Activer aussi le mode de concentration iOS (raccourci « {SHORTCUT} »)</span>
          <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={meta.ios} onChange={(e) => db.meta.put({ key: 'focusIos', value: e.target.checked })} />
        </label>
      </div>
    </Sheet>
  )
}

/** Ouvre la feuille de focus depuis n'importe où : window.dispatchEvent(new CustomEvent('cockpit:focus-sheet', { detail: { taskId, title } })). */
export function FocusHost() {
  const [state, setState] = useState<{ taskId?: string; title?: string } | null>(null)
  useEffect(() => {
    const on = (e: Event) => setState((e as CustomEvent<{ taskId?: string; title?: string }>).detail ?? {})
    window.addEventListener('cockpit:focus-sheet', on)
    return () => window.removeEventListener('cockpit:focus-sheet', on)
  }, [])
  return (
    <>
      <FocusBanner />
      <FocusSheet open={!!state} onClose={() => setState(null)} taskId={state?.taskId} title={state?.title} />
    </>
  )
}

export function openFocus(detail: { taskId?: string; title?: string } = {}) {
  window.dispatchEvent(new CustomEvent('cockpit:focus-sheet', { detail }))
}
