import { useCallback, useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Sheet } from '../../ui/Sheet'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { changeAllow, DEFAULT_ALLOW, DEFAULT_PROFILES, saveProfile, splitApps, startFocus, stopFocus, type FocusProfile, type FocusSession } from '../../domain/focus'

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

/** Bandeau du focus en cours (minuteur, Arrêter) : termine la session à l'heure, même après une fermeture de l'app. */
export function FocusBanner() {
  const toast = useToast()
  const session = useLiveQuery(async () => ((await db.meta.get('focus'))?.value as FocusSession | null | undefined) ?? null, [], null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!session) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [session])
  // Le Cockpit lance ou coupe le mode iOS quand une session démarre ou s'arrête (Jarvis compris)
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ kind: string; session: FocusSession | null; origin?: string }>).detail
      // Lancé ou coupé depuis l'écran verrouillé : le raccourci s'est déjà occupé du mode iOS
      if (d.origin === 'iphone') return
      if (d.kind === 'start' && d.session) void iosFocus(d.session.minutes)
      if (d.kind === 'stop') void iosFocus(0)
    }
    window.addEventListener('cockpit:focus', on)
    return () => window.removeEventListener('cockpit:focus', on)
  }, [])
  const left = session ? new Date(session.end).getTime() - now : 0
  useEffect(() => {
    if (!session || left > 0) return
    void stopFocus().then((r) => { if (r) toast.show(`Focus terminé : ${r.actualMin} min sur ${r.session.title}`) })
  }, [session, left, toast])
  if (!session || left <= 0) return null
  const pct = Math.min(100, 100 - (left / (session.minutes * 60_000)) * 100)
  return (
    <div className="fixed inset-x-3 z-30 anim-fade" style={{ top: 'calc(var(--sat) + 6px)' }}>
      <div className="relative mx-auto flex max-w-[720px] items-center gap-3 overflow-hidden rounded-xl border border-accent/40 px-4 py-2" style={{ background: 'var(--c-bg-0)', boxShadow: '0 4px 18px rgba(0,0,0,0.12)' }} role="timer" aria-label="Focus en cours">
        <div className="absolute inset-y-0 left-0 bg-accent/10" style={{ width: `${pct}%` }} />
        <span className="relative num text-[15px] font-semibold text-accent">{mmss(left)}</span>
        <span className="relative min-w-0 flex-1 truncate text-[14px]">{session.title === 'Focus' ? 'Focus' : `Focus · ${session.title}`}</span>
        <button className="tap relative -my-2 px-2 text-[14px] font-semibold text-accent" onClick={() => void stopFocus().then((r) => { if (r) toast.show(`Focus arrêté : ${r.actualMin} min sur ${r.session.title}`) })}>Arrêter</button>
      </div>
    </div>
  )
}

/** Feuille de lancement : durée, apps autorisées (modifiables), réglage du mode iOS. */
export function FocusSheet({ open, onClose, taskId, title }: { open: boolean; onClose: () => void; taskId?: string; title?: string }) {
  const toast = useToast()
  const [minutes, setMinutes] = useState(25)
  const [add, setAdd] = useState('')
  const [profileName, setProfileName] = useState('')
  const meta = useLiveQuery(async () => ({
    allow: ((await db.meta.get('focusAllow'))?.value as string[] | undefined) ?? DEFAULT_ALLOW,
    ios: (await db.meta.get('focusIos'))?.value === true,
    profiles: ((await db.meta.get('focusProfiles'))?.value as FocusProfile[] | undefined) ?? DEFAULT_PROFILES,
  }), [], { allow: DEFAULT_ALLOW, ios: false, profiles: DEFAULT_PROFILES })
  const startProfile = useCallback(async (p: FocusProfile) => {
    const s = await startFocus({ profile: p.name, taskId, title })
    toast.show(`Focus ${p.name} · ${s.minutes} min`)
    onClose()
  }, [taskId, title, toast, onClose])
  const start = useCallback(async () => {
    const s = await startFocus({ minutes, taskId, title })
    toast.show(`Focus ${s.minutes} min${taskId || title ? ` : ${s.title}` : ''}`)
    onClose()
  }, [minutes, taskId, title, toast, onClose])
  return (
    <Sheet open={open} onClose={onClose} title={title ? `Focus : ${title}` : 'Focus'}>
      <div className="space-y-4 pb-2">
        {meta.profiles.length > 0 && (
          <div>
            <p className="text-[14px] font-semibold">En un geste</p>
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              {meta.profiles.map((p) => (
                <button key={p.name} className="tap rounded-xl bg-bg-3 px-3 py-2.5 text-left" onClick={() => void startProfile(p)}>
                  <span className="block text-[15px] font-semibold">{p.name}</span>
                  <span className="block truncate text-[12.5px] text-ink-3"><span className="num">{p.minutes}</span> min · {p.allow.join(', ') || 'aucune app'}</span>
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[12.5px] text-ink-3">À la voix : « focus lecture », « crée un profil sport de 45 min avec Musique ».</p>
          </div>
        )}
        <p className="text-[14px] font-semibold">Ou sur mesure</p>
        <div className="grid grid-cols-6 gap-1.5">
          {DURATIONS.map((d) => (
            <button key={d} aria-pressed={minutes === d} onClick={() => setMinutes(d)}
              className={`tap rounded-xl py-2.5 text-[15px] num ${minutes === d ? 'bg-accent text-accent-ink font-semibold' : 'bg-bg-3'}`}>{d}</button>
          ))}
        </div>
        <div>
          <p className="text-[14px] font-semibold">Apps autorisées pendant le focus</p>
          <p className="text-[12.5px] text-ink-3">Les autres te renvoient à l’écran d’accueil (montage Raccourcis à faire une fois, voir le guide). Tu peux aussi le dire à Jarvis : « pendant le focus, autorise WhatsApp ».</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {meta.allow.map((a) => (
              <button key={a} className="tap rounded-full bg-bg-3 px-3 py-1.5 text-[14px]" onClick={() => void changeAllow({ remove: [a] })} aria-label={`Retirer ${a}`}>{a} ✕</button>
            ))}
          </div>
          <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (add.trim()) void changeAllow({ add: splitApps(add) }); setAdd('') }}>
            <input className="field flex-1" placeholder="Ajouter une app (ex. Spotify)" value={add} onChange={(e) => setAdd(e.target.value)} />
            <Button type="submit" variant="tinted">Ajouter</Button>
          </form>
        </div>
        <form className="flex gap-2" onSubmit={(e) => {
          e.preventDefault()
          const name = profileName.trim()
          if (!name) return
          void saveProfile({ name, minutes, allow: meta.allow }).then(() => toast.show(`Profil enregistré : ${name}`))
          setProfileName('')
        }}>
          <input className="field flex-1" placeholder={`Garder ${minutes} min + ces apps comme profil…`} value={profileName} onChange={(e) => setProfileName(e.target.value)} />
          <Button type="submit" variant="tinted">Garder</Button>
        </form>
        <label className="flex items-center justify-between gap-3">
          <span className="text-[14px] text-ink-2">Activer aussi le mode de concentration iOS (raccourci « {SHORTCUT} »)</span>
          <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={meta.ios} onChange={(e) => db.meta.put({ key: 'focusIos', value: e.target.checked })} />
        </label>
        <Button variant="primary" className="w-full py-3" onClick={() => void start()}>Lancer {minutes} min</Button>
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
