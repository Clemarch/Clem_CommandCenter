/** Réglages › Jarvis › Notifications iPhone (V0.23) : briefing, digest, imprévus, même app fermée. */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Button } from '../../ui/primitives'
import { getSyncConfig } from '../../bridge/mailbox'
import { disablePush, enablePush, isInstalled, pushSupported, setPushPrefs, PUSH_DEFAULT, type PushPrefs } from '../../domain/push'

const ROWS: Array<{ k: keyof Omit<PushPrefs, 'on'>; label: string; hint: string }> = [
  { k: 'briefing', label: 'Briefing', hint: '1 h avant chaque rendez-vous' },
  { k: 'digest', label: 'Digest', hint: 'le matin à 7h30, le bilan à 19h' },
  { k: 'conflicts', label: 'Imprévus', hint: 'une tâche calée tombe sur un rendez-vous' },
  { k: 'projects', label: 'Fins de projet', hint: '3 jours avant la fin, puis le bilan le lendemain' },
  { k: 'debrief', label: 'Comptes rendus', hint: '5 min après une réunion : dicter ce qui s’est dit' },
]

export function NotifCard() {
  const prefs = useLiveQuery(async () => ({ ...PUSH_DEFAULT, ...(((await db.meta.get('pushPrefs'))?.value as Partial<PushPrefs> | undefined) ?? {}) }), [], PUSH_DEFAULT)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const toggle = async () => {
    setBusy(true); setMsg('')
    try {
      const cfg = await getSyncConfig()
      if (prefs.on) { await disablePush(cfg); setMsg('Notifications coupées') }
      else if (!cfg) setMsg('Configure d’abord la synchro (boîte aux lettres) plus haut.')
      else setMsg((await enablePush(cfg)).message)
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Échec') } finally { setBusy(false) }
  }
  const supported = pushSupported()
  return (
    <div>
      <div className="text-[14px] font-semibold">Notifications iPhone</div>
      <p className="mt-0.5 text-[12.5px] text-ink-3">
        Jarvis te prévient même app fermée. {!isInstalled() ? 'Il faut ouvrir le Cockpit depuis l’écran d’accueil (Partager › Sur l’écran d’accueil).' : ''}
      </p>
      <Button className="mt-2 w-full" variant={prefs.on ? 'soft' : 'tinted'} disabled={busy || (!supported && !prefs.on)} onClick={() => void toggle()}>
        {busy ? 'Un instant…' : prefs.on ? 'Couper les notifications' : 'Activer les notifications'}
      </Button>
      {prefs.on && (
        <ul className="mt-2 divide-y divide-line">
          {ROWS.map((r) => (
            <li key={r.k}>
              <label className="flex min-h-[48px] items-center gap-3 py-1.5">
                <span className="flex-1"><span className="text-[14.5px]">{r.label}</span><span className="block text-[12.5px] text-ink-3">{r.hint}</span></span>
                <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={prefs[r.k]} onChange={() => void setPushPrefs({ [r.k]: !prefs[r.k] })} />
              </label>
            </li>
          ))}
        </ul>
      )}
      {msg && <p className="mt-2 text-[13px] text-ink-2">{msg}</p>}
      {!supported && <p className="mt-2 text-[12.5px] text-ink-3">Ce navigateur ne gère pas les notifications web (iOS 16.4 ou plus, depuis l’écran d’accueil).</p>}
    </div>
  )
}
