import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { formatDistanceToNow } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import { Button, SectionTitle } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { runPendingAndAnnounce } from '../../domain/jarvis/run'
import { describe as describeSync, getSyncConfig, normalizeUrl, setMetaSync, syncNow, testSync } from '../../bridge/mailbox'

const GUIDE_URL = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/SYNCHRO_BOITE_AUX_LETTRES.md'

const ago = (iso?: string) => (iso ? formatDistanceToNow(new Date(iso), { addSuffix: true, locale: fr }) : 'jamais')

/** Réglages › Synchro automatique (boîte aux lettres Cloudflare). */
export function SyncSection() {
  const toast = useToast()
  const meta = useLiveQuery(async () => {
    const rows = await db.meta.bulkGet(['syncUrl', 'syncToken', 'lastSyncAt', 'lastSyncError', 'lastSyncSummary'])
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
      <SectionTitle>Synchro automatique</SectionTitle>
      <p className="px-1 pb-2 text-[13.5px] leading-snug text-ink-3">Plus de copier-coller : via ta boîte aux lettres Cloudflare (gratuite), le Cockpit et l’app Rappels s’échangent tout seuls captures, cochages et relances, à chaque ouverture du Cockpit et aux heures de tes automatisations.</p>
      <div className="card space-y-3 p-4">
        {configured ? (
          <>
            <p className="num text-[13px] text-ink-2">
              {meta.lastSyncError ? <span className="text-imp">{meta.lastSyncError}</span> : <span className="text-ok">Active ✓</span>}
              {' · '}dernière synchro {ago(meta.lastSyncAt)}
            </p>
            {meta.lastSyncSummary && <p className="text-[12.5px] text-ink-3">Dernier échange : {meta.lastSyncSummary}</p>}
            <div className="grid grid-cols-2 gap-2">
              <Button variant="primary" disabled={busy} onClick={now}>{busy ? 'Synchro…' : 'Synchroniser'}</Button>
              <Button variant="ghost" onClick={async () => { await setMetaSync(null); toast.show('Synchro désactivée') }}>Désactiver</Button>
            </div>
            <ShareSetup />
          </>
        ) : (
          <>
            <input className="field text-[14px]" inputMode="url" autoCapitalize="off" autoCorrect="off" placeholder="Adresse du Worker (…workers.dev)" value={url} onChange={(e) => setUrl(e.target.value)} />
            <input className="field text-[14px]" type="password" autoCapitalize="off" autoCorrect="off" placeholder="Clé secrète" value={token} onChange={(e) => setToken(e.target.value)} />
            <Button variant="primary" className="w-full" disabled={busy || !url || !token} onClick={save}>{busy ? 'Test…' : 'Tester et activer'}</Button>
          </>
        )}
        <a className="block text-[13.5px] text-urg" href={GUIDE_URL} target="_blank" rel="noreferrer">Installer la boîte aux lettres →</a>
      </div>
    </>
  )
}

const CAPTURE_GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/CAPTURER_PARTOUT.md'

/** Feuille de partage « Vers Cockpit » (V0.10) : de quoi remplir le raccourci sans rien retaper. */
function ShareSetup() {
  const toast = useToast()
  const copy = async (what: 'url' | 'header') => {
    const cfg = await getSyncConfig()
    if (!cfg) return
    const text = what === 'url' ? `${cfg.url}/capture` : `Bearer ${cfg.token}`
    try { await navigator.clipboard.writeText(text); toast.show(what === 'url' ? 'Adresse copiée' : 'En-tête copié (garde-le secret)') } catch { toast.show(text) }
  }
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <p className="text-[14px] font-semibold">Partager vers le Cockpit</p>
      <p className="text-[12.5px] text-ink-3">Photos, captures d’écran, e-mails, liens : Partager › Vers Cockpit, puis dis quoi en faire (« note ça pour la Thaïlande », « crée les tâches »). Les images sont lues par l’IA.</p>
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={() => copy('url')}>Copier l’adresse</Button>
        <Button onClick={() => copy('header')}>Copier l’en-tête</Button>
      </div>
      <a className="block text-[13.5px] text-urg" href={CAPTURE_GUIDE} target="_blank" rel="noreferrer">Créer le raccourci « Vers Cockpit » →</a>
    </div>
  )
}
