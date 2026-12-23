import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { formatDistanceToNow } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { runPendingAndAnnounce } from '../../domain/jarvis/run'
import { describe as describeSync, getSyncConfig, normalizeUrl, setMetaSync, syncNow, testSync } from '../../bridge/mailbox'

export const SYNC_GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/SYNCHRO_BOITE_AUX_LETTRES.md'

const ago = (iso?: string) => (iso ? formatDistanceToNow(new Date(iso), { addSuffix: true, locale: fr }) : 'jamais')

/** Réglages › Synchro automatique (boîte aux lettres Cloudflare). */
export function SyncSection() {
  const toast = useToast()
  const meta = useLiveQuery(async () => {
    const rows = await db.meta.bulkGet(['syncUrl', 'syncToken', 'lastSyncAt', 'lastSyncError'])
    return Object.fromEntries(rows.filter(Boolean).map((m) => [m!.key, m!.value as string])) as Record<string, string | undefined>
  }, [], {} as Record<string, string | undefined>)
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const configured = Boolean(meta.syncUrl && meta.syncToken)

  const save = async () => {
    const cfg = { url: normalizeUrl(url), token: token.trim() }
    if (!cfg.url || cfg.token.length < 16) return toast.show('Adresse et clé (16 caractères minimum) requises')
    setBusy(true)
    try {
      await testSync(cfg)
      await setMetaSync(cfg)
      setUrl(''); setToken('')
      const s = await syncNow()
      toast.show(s ? `Synchro active · ${describeSync(s)}` : 'Synchro enregistrée')
    } catch (e) {
      toast.show(e instanceof Error ? e.message : 'Échec du test')
    } finally {
      setBusy(false)
    }
  }

  const now = async () => {
    setBusy(true)
    const s = await syncNow()
    setBusy(false)
    toast.show(s ? describeSync(s) : 'Synchro impossible pour l’instant')
    if (s?.received) await runPendingAndAnnounce()
  }

  return (
    <>
      <div className="card space-y-3 p-4">
        {configured ? (
          <>
            <p className="num text-[13px] text-ink-2">
              {meta.lastSyncError ? <span className="text-imp">{meta.lastSyncError}</span> : <span className="text-ok">Active ✓</span>}
              {' · '}dernière {ago(meta.lastSyncAt)}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="primary" disabled={busy} onClick={now}>{busy ? 'Synchro…' : 'Synchroniser'}</Button>
              <Button variant="ghost" onClick={async () => { await setMetaSync(null); toast.show('Synchro désactivée') }}>Désactiver</Button>
            </div>
          </>
        ) : (
          <>
            <input className="field text-[14px]" inputMode="url" autoCapitalize="off" autoCorrect="off" placeholder="Adresse du Worker (…workers.dev)" value={url} onChange={(e) => setUrl(e.target.value)} />
            <input className="field text-[14px]" type="password" autoCapitalize="off" autoCorrect="off" placeholder="Clé secrète" value={token} onChange={(e) => setToken(e.target.value)} />
            <Button variant="primary" className="w-full" disabled={busy || !url || !token} onClick={save}>{busy ? 'Test…' : 'Tester et activer'}</Button>
          </>
        )}
        {!configured && <a className="block text-[13.5px] text-urg" href={SYNC_GUIDE} target="_blank" rel="noreferrer">Installer la boîte aux lettres →</a>}
      </div>
    </>
  )
}

export const CAPTURE_GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/CAPTURER_PARTOUT.md'

/** Clé dédiée aux raccourcis (V0.30) : elle ne sait que déposer, et se révoque sans toucher à la synchro. */
const SHORTCUT_KEY = 'shortcutToken'

function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 40)
}

/** 'ok' : le Worker connaît la clé des raccourcis ; 'absent' : secret SHORTCUT_TOKEN pas encore posé. */
async function checkShortcutKey(url: string, key: string): Promise<'ok' | 'absent' | 'erreur'> {
  try {
    // Lecture refusée (403) = clé reconnue comme clé de dépôt. Rien n'est écrit.
    const r = await fetch(`${url}/box/to-cockpit`, { headers: { Authorization: `Bearer ${key}` } })
    return r.status === 403 ? 'ok' : r.status === 401 ? 'absent' : 'erreur'
  } catch { return 'erreur' }
}

/** Feuille de partage « Vers Cockpit » (V0.10) : de quoi remplir le raccourci sans rien retaper. */
export function ShareSetup() {
  const toast = useToast()
  const shortcutKey = useLiveQuery(async () => (await db.meta.get(SHORTCUT_KEY))?.value as string | undefined, [])
  const [state, setState] = useState<'ok' | 'absent' | 'erreur' | null>(null)
  const clip = async (text: string, done: string) => {
    try { await navigator.clipboard.writeText(text); toast.show(done) } catch { toast.show(text) }
  }
  const copy = async (what: 'url' | 'header') => {
    const cfg = await getSyncConfig()
    if (!cfg) return
    const text = what === 'url' ? `${cfg.url}/capture` : `Bearer ${shortcutKey ?? cfg.token}`
    await clip(text, what === 'url' ? 'Adresse copiée' : `En-tête copié${shortcutKey ? ' (clé des raccourcis)' : ''} : garde-le secret`)
  }
  const create = async () => {
    const key = newKey()
    await db.meta.put({ key: SHORTCUT_KEY, value: key })
    setState(null)
    await clip(key, 'Clé copiée : colle-la dans Cloudflare (secret SHORTCUT_TOKEN)')
  }
  const check = async () => {
    const cfg = await getSyncConfig()
    if (!cfg || !shortcutKey) return
    const s = await checkShortcutKey(cfg.url, shortcutKey)
    setState(s)
    toast.show(s === 'ok' ? 'Clé des raccourcis active ✓' : s === 'absent' ? 'Pas encore dans Cloudflare (secret SHORTCUT_TOKEN)' : 'Test impossible pour l’instant')
  }
  return (
    <div className="space-y-3">
      <a className="block text-[14px] font-semibold text-accent" href={CAPTURE_GUIDE} target="_blank" rel="noreferrer">Mode d’emploi du raccourci →</a>
      <p className="text-[12.5px] text-ink-3">Les deux valeurs à coller dans le raccourci :</p>
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={() => copy('url')}>Copier l’adresse</Button>
        <Button onClick={() => copy('header')}>Copier l’en-tête</Button>
      </div>
      <p className="text-[12.5px] text-ink-3">
        <span className="font-semibold text-ink-2">Clé des raccourcis</span> (facultative) : elle ne sait que déposer dans le Cockpit.
        {shortcutKey ? (state === 'ok' ? <span className="text-ok"> Active ✓</span> : state === 'absent' ? <span className="text-imp"> À coller dans Cloudflare (secret SHORTCUT_TOKEN).</span> : null) : null}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={create}>{shortcutKey ? 'Changer la clé' : 'Créer la clé'}</Button>
        {shortcutKey && <Button onClick={() => void clip(shortcutKey, 'Clé copiée (pour Cloudflare)')}>Copier</Button>}
        {shortcutKey && <Button onClick={() => void check()}>Vérifier</Button>}
      </div>
    </div>
  )
}
