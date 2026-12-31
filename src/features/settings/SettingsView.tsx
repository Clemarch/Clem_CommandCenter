/**
 * Réglages (V0.62) : un sommaire qui tient sur un écran. Chaque ligne dit son état actuel et ouvre une page courte ;
 * en tête, « Tout fonctionne », ou seulement ce qui cloche.
 */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { Header, Button, Fold } from '../../ui/primitives'
import { useNav, type SettingsPage } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { usePwa } from '../../app/pwa'
import { APP_VERSION, versionLabel, hardReload, isStandalone } from '../../lib/version'
import { backupStatus } from '../../bridge/mediaBackup'
import { badgeSupported, enableBadge } from '../../lib/badge'
import { getThemePref, setThemePref, type ThemePref } from '../../lib/theme'
import { AiSection, AiUsageSection } from './AiSection'
import { AutopilotCard } from './AutopilotCard'
import { BenchCard } from './BenchCard'
import { CalendarSection } from './CalendarSection'
import { DataPage } from './DataPage'
import { DeepWorkCard } from './DeepWorkCard'
import { GuidesPage } from './GuidesPage'
import { HealthCard, HealthSummary } from './HealthCard'
import { JarvisRules } from './JarvisRules'
import { LifeCard } from './LifeCard'
import { MemoryCard } from './MemoryCard'
import { NotifCard } from './NotifCard'
import { BarkCard } from './BarkCard'
import { Card, LinkRow, SettingsPageFrame } from './SettingsUi'
import { WordRulesCard } from './WordRulesCard'
import { ChoiceRulesCard } from './ChoiceRulesCard'
import { RereadPage } from './RereadPage'

export function SettingsView({ page }: { page?: SettingsPage }) {
  switch (page) {
    case 'jarvis': return <SettingsPageFrame title="Jarvis"><AiSection /><InstagramRow /></SettingsPageFrame>
    case 'instagram': return <SettingsPageFrame title="Liens Instagram"><RereadPage /></SettingsPageFrame>
    case 'memoire': return <SettingsPageFrame title="Ce que Jarvis sait de toi"><KnowledgePage /></SettingsPageFrame>
    case 'journee': return <SettingsPageFrame title="Journée et tâches"><DayPage /></SettingsPageFrame>
    case 'calendrier': return <SettingsPageFrame title="Calendrier"><CalendarSection /></SettingsPageFrame>
    case 'notifications': return <SettingsPageFrame title="Notifications"><Card><NotifCard /></Card><Fold title="Qui fait sonner tes tâches" hint="Cartes sur l’écran verrouillé, Rappels ou Bark"><BarkCard /></Fold><BadgeCard /></SettingsPageFrame>
    case 'donnees': return <SettingsPageFrame title="Données"><DataPage /></SettingsPageFrame>
    case 'guides': return <SettingsPageFrame title="Raccourcis et guides"><GuidesPage /></SettingsPageFrame>
    case 'etat': return <SettingsPageFrame title="État et coûts"><HealthCard /><AiUsageSection /><Fold title="Banc d’essai" hint="Vérifier que Jarvis comprend bien"><BenchCard /></Fold></SettingsPageFrame>
    default: return <SettingsHome />
  }
}

/** V0.99 : la relecture des liens Instagram a sa page, sous Jarvis. */
function InstagramRow() {
  const { push } = useNav()
  return <nav className="card"><LinkRow label="Relire mes liens Instagram" onClick={() => push({ kind: 'settings', page: 'instagram' })} /></nav>
}

const AUTONOMY: Record<string, string> = { suggest: 'Propose', balanced: 'Équilibré', auto: 'Autonome' }

function SettingsHome() {
  const { pop, push } = useNav()
  const s = useLiveQuery(async () => {
    const r = await db.meta.bulkGet(['aiEnabled', 'jarvisAutonomy', 'autoplan', 'pushPrefs', 'syncUrl', 'barkPrefs'])
    return {
      jarvis: r[0]?.value === false ? 'IA coupée' : AUTONOMY[(r[1]?.value as string | undefined) ?? 'balanced'],
      day: r[2]?.value === false ? '' : 'Plan chaque matin',
      push: [r[3], r[5]].some((x) => (x?.value as { on?: boolean } | undefined)?.on),
      synced: Boolean(r[4]?.value),
    }
  }, [])
  const copy = useLiveQuery(() => backupStatus(), [])
  const go = (page: SettingsPage) => () => push({ kind: 'settings', page })
  const data = !s || !copy ? '' : !s.synced ? 'Synchro à brancher' : copy.late ? 'Copie en panne' : copy.missing ? `${copy.missing} fichier${copy.missing > 1 ? 's' : ''} à copier` : copy.safe ? 'Tout est copié' : ''
  return (
    <>
      <Header title="Réglages" onBack={pop} />
      <div className="space-y-3 px-4">
        {!isStandalone() && <p className="px-1 text-[13px] text-imp">Tu es dans Safari : ouvre le Cockpit depuis son icône, les données ne sont pas les mêmes.</p>}
        <HealthSummary />
        <nav className="card divide-y divide-line" aria-label="Pages des réglages">
          <LinkRow label="Jarvis" value={s?.jarvis} onClick={go('jarvis')} />
          <LinkRow label="Ce que Jarvis sait de toi" onClick={go('memoire')} />
          <LinkRow label="Journée et tâches" value={s?.day} onClick={go('journee')} />
          <LinkRow label="Calendrier" onClick={go('calendrier')} />
          <LinkRow label="Notifications" value={s && (s.push ? 'Actives' : 'Coupées')} onClick={go('notifications')} />
          <LinkRow label="E-mails" onClick={() => push({ kind: 'mail' })} />
        </nav>
        <nav className="card divide-y divide-line" aria-label="Données et aide">
          <LinkRow label="Données" value={data} warn={Boolean((s && !s.synced) || copy?.late)} onClick={go('donnees')} />
          <LinkRow label="État et coûts" onClick={go('etat')} />
          <LinkRow label="Raccourcis et guides" onClick={go('guides')} />
        </nav>
        <AppCard />
      </div>
    </>
  )
}

/** Apparence et version : les deux seuls réglages qui n'ont pas besoin d'une page. */
function AppCard() {
  const toast = useToast()
  const pwa = usePwa()
  const [checking, setChecking] = useState(false)
  const [theme, setTheme] = useState<ThemePref>(getThemePref())
  const check = async () => {
    setChecking(true)
    const found = await pwa.checkForUpdate()
    setChecking(false)
    toast.show(found ? 'Nouvelle version en cours de téléchargement…' : 'Tu as la dernière version')
  }
  return (
    <div className="card space-y-2 px-4 py-3">
      <div className="segmented" role="radiogroup" aria-label="Apparence">
        {([['light', 'Clair'], ['auto', 'Auto'], ['dark', 'Sombre']] as Array<[ThemePref, string]>).map(([v, l]) => (
          <button key={v} type="button" aria-pressed={theme === v} onClick={() => { setThemePref(v); setTheme(v) }}>{l}</button>
        ))}
      </div>
      <details>
        <summary className="flex min-h-[40px] cursor-pointer list-none items-center gap-2 text-[14px] text-ink-2 [&::-webkit-details-marker]:hidden">
          <span className="num flex-1">Version {APP_VERSION}</span>
          {pwa.needRefresh ? <Button variant="primary" onClick={(e) => { e.preventDefault(); pwa.update() }}>Mettre à jour</Button> : <span className="text-ink-3" aria-hidden>···</span>}
        </summary>
        <div className="space-y-2 pb-1">
          <p className="num text-[12.5px] text-ink-3">{versionLabel()}{pwa.offlineReady && ' · hors ligne ✓'}</p>
          <div className="grid grid-cols-2 gap-2">
            <Button disabled={checking} onClick={() => void check()}>{checking ? '…' : 'Vérifier'}</Button>
            <Button onClick={hardReload} aria-label="Recharger à neuf (vide le cache, garde tes données)">Recharger à neuf</Button>
          </div>
        </div>
      </details>
    </div>
  )
}

function KnowledgePage() {
  return (
    <>
      <Fold title="Mon contexte" hint="Proches, anniversaires, papiers, santé"><LifeCard /></Fold>
      <Fold title="Ce qu’il a retenu" hint="Tes préférences et tes habitudes"><MemoryCard /></Fold>
      <Fold title="Ton vocabulaire" hint="Ce que tes mots veulent dire, et ses erreurs corrigées"><JarvisRules /></Fold>
      <Fold title="Mots-règles" hint="« hyper important », « vite fait »…"><WordRulesCard /></Fold>
      <Fold title="Règles de rangement" hint="Tirées de tes choix : un lieu, une recette…"><ChoiceRulesCard /></Fold>
    </>
  )
}

function DayPage() {
  const { push } = useNav()
  const meta = useLiveQuery(async () => {
    const r = await db.meta.bulkGet(['laterDays', 'driftAfter'])
    return { later: Number(r[0]?.value ?? 3), drift: Number(r[1]?.value ?? 3) }
  }, [], { later: 3, drift: 3 })
  const select = (label: string, key: string, value: number, options: number[], unit: string) => (
    <label className="flex items-center justify-between gap-3">
      <span className="text-[15px]">{label}</span>
      <select className="field !w-auto !py-2" value={String(value)} onChange={(e) => void db.meta.put({ key, value: Number(e.target.value) })}>
        {options.map((d) => <option key={d} value={d}>{d} {unit}</option>)}
      </select>
    </label>
  )
  return (
    <>
      <Card><AutopilotCard /></Card>
      <Card><DeepWorkCard /></Card>
      <Card>
        {select('« Plus tard » repousse de', 'laterDays', meta.later, [2, 3, 5, 7, 14], 'jours')}
        {select('À la dérive après', 'driftAfter', meta.drift, [2, 3, 4, 5, 6, 8], 'reports')}
        <p className="text-[12.5px] text-ink-3">À la dérive : repliées en bas de la liste. Jamais les tâches importantes ou urgentes.</p>
      </Card>
      <nav className="card"><LinkRow label="Gérer les tags" onClick={() => push({ kind: 'tags' })} /></nav>
    </>
  )
}

/** Badge de l'icône : proposé seulement tant qu'il n'est pas actif. */
function BadgeCard() {
  const toast = useToast()
  const [granted, setGranted] = useState(typeof Notification !== 'undefined' && Notification.permission === 'granted')
  if (granted || !badgeSupported() || !isStandalone()) return null
  return <Button className="w-full" onClick={async () => { const ok = await enableBadge(); setGranted(ok); toast.show(ok ? 'Badge activé' : 'Autorisation refusée (Réglages iOS › Notifications › Cockpit)') }}>Activer le badge sur l’icône</Button>
}
