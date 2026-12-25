/** Réglages › Notifications › Relances urgentes (V0.66) : les relances des tâches et des fils passent par l'app Bark. */
import { useCallback, useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { getSyncConfig, syncNow } from '../../bridge/mailbox'
import { schedulePushes } from '../../domain/push'
import { BARK_DEFAULT, BARK_LABELS, barkStatus, newBarkSecret, setBarkPrefs, testBark, type BarkKind, type BarkPrefs, type BarkState } from '../../domain/bark'

const when = (iso: string) => new Date(iso).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
/** Où en sont les vraies relances, d'après le serveur : c'est ici qu'on voit laquelle des étapes bloque. */
function stateLines(s: BarkState): string[] {
  const mins = s.cronAt ? Math.round((Date.now() - new Date(s.cronAt).getTime()) / 60_000) : null
  return [
    s.next ? `Prochaine relance : ${when(s.next)} · ${s.waiting} prévue${(s.waiting ?? 0) > 1 ? 's' : ''}` : 'Aucune relance prévue sur le serveur',
    s.last ? `Dernier envoi : ${when(s.last.at)}, ${s.last.ok ? 'accepté par Bark' : 'refusé par Bark'}` : 'Aucune relance envoyée pour l’instant',
    mins === null ? 'Le serveur n’a pas encore vérifié l’heure : attends une minute' : mins > 5 ? `Le serveur ne vérifie plus l’heure depuis ${mins} min` : 'Le serveur vérifie l’heure chaque minute',
  ]
}

const GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/BARK.md'

export function BarkCard() {
  const toast = useToast()
  const prefs = useLiveQuery(async () => ({ ...BARK_DEFAULT, ...(((await db.meta.get('barkPrefs'))?.value as Partial<BarkPrefs> | undefined) ?? {}) }), [], BARK_DEFAULT)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [state, setState] = useState<BarkState | null>(null)
  const refresh = useCallback(async () => {
    const cfg = await getSyncConfig()
    setState(cfg ? await barkStatus(cfg).catch(() => null) : null)
  }, [])
  useEffect(() => {
    if (!prefs.on) return
    void refresh()
    const iv = window.setInterval(() => void refresh(), 20_000)
    return () => window.clearInterval(iv)
  }, [prefs.on, refresh])

  const run = async (f: (cfg: { url: string; token: string }) => Promise<string>) => {
    setBusy(true); setMsg('')
    try {
      const cfg = await getSyncConfig()
      setMsg(cfg ? await f(cfg) : 'Branche d’abord la boîte aux lettres (Réglages › Données).')
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Échec') } finally { setBusy(false); void refresh() }
  }
  const toggle = () => run(async (cfg) => {
    if (prefs.on) {
      await setBarkPrefs({ on: false })
      // On vide ce qui attend sur le serveur ; la synchro y remet les notifications du Cockpit, si elles sont actives
      await fetch(`${cfg.url}/push/schedule`, { method: 'POST', headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [] }) })
      await db.meta.put({ key: 'pushHash', value: '' })
      void syncNow()
      return 'Bark coupé : Rappels sonne de nouveau à la prochaine synchro.'
    }
    const s = await barkStatus(cfg)
    if (!s) return 'Le serveur n’est pas encore à jour : réessaie dans quelques minutes.'
    if (!s.ready) return 'Clé absente : ajoute le secret BARK_KEY dans Cloudflare.'
    if (s.cipher === 'invalide') return 'BARK_SECRET doit faire exactement 32 caractères.'
    await setBarkPrefs({ on: true })
    const n = await schedulePushes(cfg)
    if (n === null) { await setBarkPrefs({ on: false }); return 'Le serveur n’a pas gardé les relances : réessaie.' }
    void syncNow()
    return s.cipher === 'ok' ? 'Relances confiées à Bark, chiffrées.' : 'Relances confiées à Bark, sans leur titre : ajoute BARK_SECRET pour les lire.'
  })
  const essay = (kind: BarkKind) => run(async (cfg) => ((await testBark(cfg, kind, false, prefs.crit)) ? `Essai « ${BARK_LABELS[kind].label} » envoyé` : 'Bark a refusé l’essai : vérifie BARK_KEY dans Cloudflare.'))
  const later = () => run(async (cfg) => ((await testBark(cfg, 'urgente', true)) ? 'Verrouille l’iPhone : la relance arrive dans 1 à 2 minutes.' : 'Essai refusé : vérifie BARK_KEY dans Cloudflare.'))
  const secret = async () => {
    const key = newBarkSecret()
    try { await navigator.clipboard.writeText(key); toast.show('Clé copiée : colle-la dans Cloudflare et dans Bark') } catch { toast.show(key) }
  }

  return (
    <div className="space-y-3">
      <p className="text-[13px] text-ink-2">L’app gratuite Bark fait sonner tes tâches, même en silencieux si elles sont critiques. <a className="font-semibold text-accent" href={GUIDE} target="_blank" rel="noreferrer">Mode d’emploi →</a></p>
      <Button className="w-full" variant={prefs.on ? 'soft' : 'tinted'} disabled={busy} onClick={() => void toggle()}>
        {busy ? 'Un instant…' : prefs.on ? 'Couper les relances par Bark' : 'Activer les relances par Bark'}
      </Button>
      {msg && <p role="status" className="text-[13px] text-ink-2">{msg}</p>}
      {prefs.on && state?.waiting !== undefined && (
        <ul className="space-y-0.5 text-[12.5px] text-ink-3" aria-label="État des relances">{stateLines(state).map((l) => <li key={l}>{l}</li>)}</ul>
      )}
      {prefs.on && <Button className="w-full" disabled={busy} onClick={() => void later()}>Essayer une vraie relance (1 min)</Button>}
      {prefs.on && (
        <label className="flex min-h-[48px] items-center gap-3">
          <span className="flex-1"><span className="text-[14.5px]">Rappels ne sonne plus en double</span><span className="block text-[12.5px] text-ink-3">Rappels garde la liste. Seules les alarmes sonnent aux deux endroits.</span></span>
          <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={prefs.mute} onChange={() => void setBarkPrefs({ mute: !prefs.mute }).then(() => syncNow())} />
        </label>
      )}
      {prefs.on && (
        <div role="radiogroup" aria-label="Son des critiques" className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 text-[14.5px]">Son des critiques</span>
          {([['fort', 'Fort'], ['doux', 'Doux'], ['coupe', 'Coupé']] as const).map(([k, l]) => (
            <Button key={k} role="radio" aria-checked={prefs.crit === k} variant={prefs.crit === k ? 'tinted' : 'soft'} onClick={() => void setBarkPrefs({ crit: k }).then(() => syncNow())}>{l}</Button>
          ))}
        </div>
      )}
      <ul className="divide-y divide-line" aria-label="Essayer chaque relance">
        {(Object.keys(BARK_LABELS) as BarkKind[]).map((k) => (
          <li key={k} className="flex min-h-[52px] items-center gap-3 py-1.5">
            <img src={`${import.meta.env.BASE_URL}notif/${k}.png`} alt="" width={32} height={32} className="rounded-full" />
            <span className="min-w-0 flex-1"><span className="text-[14.5px]">{BARK_LABELS[k].label}</span><span className="block text-[12.5px] text-ink-3">{k === 'critique' && prefs.crit === 'coupe' ? 's’affiche partout, sans son' : BARK_LABELS[k].hint}</span></span>
            <Button variant="ghost" disabled={busy} aria-label={`Essayer : ${BARK_LABELS[k].label}`} onClick={() => void essay(k)}>Essayer</Button>
          </li>
        ))}
      </ul>
      <Button className="w-full" onClick={() => void secret()}>Créer une clé de chiffrement</Button>
    </div>
  )
}
