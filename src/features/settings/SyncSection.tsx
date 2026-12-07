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
            <TelegramSetup />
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

/** Bot Telegram « Jarvis » (V0.10) : branche le bot sur le Worker et affiche le code de liaison. */
function TelegramSetup() {
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try {
      const cfg = await getSyncConfig()
      if (!cfg) return
      const res = await fetch(`${cfg.url}/telegram/setup`, { cache: 'no-store', headers: { Authorization: `Bearer ${cfg.token}` } })
      const text = await res.text()
      setMsg(res.status === 503 ? 'Ajoute d’abord le secret TG_TOKEN au Worker (guide, section Telegram).' : res.status === 404 ? 'Worker trop ancien : il se met à jour au prochain déploiement.' : text)
    } catch { setMsg('Boîte aux lettres injoignable') } finally { setBusy(false) }
  }
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <p className="text-[14px] font-semibold">Jarvis sur Telegram</p>
      <p className="text-[12.5px] text-ink-3">Écris ou envoie un vocal au bot depuis le téléphone, le Mac ou le web : ça arrive dans le Cockpit. « J’ai quoi aujourd’hui ? » répond tout de suite.</p>
      <Button className="w-full" disabled={busy} onClick={run}>{busy ? 'Branchement…' : 'Brancher le bot Telegram'}</Button>
      {msg && <p className="whitespace-pre-line text-[13.5px] text-ink-2 select-all">{msg}</p>}
    </div>
  )
}
