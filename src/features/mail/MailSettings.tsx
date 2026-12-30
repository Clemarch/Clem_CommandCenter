/** Réglages des e-mails (V0.31) : analyse automatique, comptes Google, règles de tri ; V0.31.2 : règles suggérées, consignes à Jarvis. */
import { useEffect, useState } from 'react'
import { isStandalone } from '../../lib/voice'
import { Button } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { useToast } from '../../ui/Toast'
import {
  getMailGuide, getRules, googleConnect, googleRemove, ruleSuggestions, saveMailGuide, saveRules, setAutoAnalyse,
  type MailGuide, type MailRules, type MailStatus, type RuleKind, type RuleSuggestion,
} from '../../domain/mail'
import { RULE_LABEL } from './MailSheet'

const RULE_HINT: Record<RuleKind, string> = {
  important: 'Toujours dans « À traiter » et analysés par Jarvis, même s’ils ressemblent à une newsletter (ta banque, ton assurance, ton transporteur…).',
  aside: 'Toujours dans « À lire », sans IA : tu les parcours quand tu veux.',
  ignore: 'Jamais montrés dans le Cockpit.',
}
const LESSON_LABEL: Record<MailGuide['lessons'][number]['verdict'], string> = { toRead: 'à lire', toInbox: 'à traiter', spam: 'indésirable', nothing: 'rien à faire' }

export const MAIL_GUIDE = 'https://claude.ai/artifact/WhYeMyxkv2qqtGxDoufB8c'

export function MailSettings({ open, status, onClose, onChanged, onFolders }: { open: boolean; status: MailStatus | null; onClose: () => void; onChanged: () => void; /** V0.37.1 : ouvrir « Dossiers de la boîte » */ onFolders?: (acc: string) => void }) {
  const toast = useToast()
  const [rules, setRules] = useState<MailRules | null>(null)
  const [newRule, setNewRule] = useState<{ kind: RuleKind; text: string } | null>(null)
  const [hint, setHint] = useState('')
  // V0.31.2 : ce que tu apprends à Jarvis (consignes écrites, dernières corrections) et règles suggérées
  const [guide, setGuide] = useState<MailGuide | null>(null)
  const [guideText, setGuideText] = useState('')
  const [suggested, setSuggested] = useState<RuleSuggestion[]>([])
  useEffect(() => {
    if (!open) return
    void getRules().then(setRules).catch(() => setRules(null))
    void getMailGuide().then((g) => { setGuide(g); setGuideText(g.text) }).catch(() => setGuide(null))
    void ruleSuggestions().then(setSuggested).catch(() => setSuggested([]))
  }, [open])
  const saveGuide = async (forget = false) => {
    try { const g = await saveMailGuide(guideText, forget); setGuide(g); toast.show(forget ? 'Corrections oubliées' : 'Consignes enregistrées : elles partent avec chaque e-mail analysé') } catch (e) { toast.show(e instanceof Error ? e.message : 'Non enregistré') }
  }
  const acceptRule = async (r: RuleSuggestion) => {
    await addPattern(r.kind, r.sender)
    setSuggested((l) => l.filter((x) => x.sender !== r.sender))
    toast.show(`${RULE_LABEL[r.kind]} : ${r.sender}`)
  }

  const save = async (next: MailRules) => {
    try { setRules(await saveRules(next)) } catch (e) { toast.show(e instanceof Error ? e.message : 'Règle non enregistrée') }
  }
  const addPattern = async (kind: RuleKind, p: string) => {
    if (!rules) return
    const clean = (l: string[]) => l.filter((x) => x !== p)
    await save({ important: clean(rules.important), aside: clean(rules.aside), ignore: clean(rules.ignore), [kind]: [...clean(rules[kind]), p] } as MailRules)
  }
  const auto = async (on: boolean) => {
    try { await setAutoAnalyse(on); onChanged(); toast.show(on ? 'Les importants partent seuls vers Jarvis' : 'Rien ne part vers Jarvis sans ton geste') } catch (e) { toast.show(e instanceof Error ? e.message : 'Échec') }
  }
  const [linking, setLinking] = useState(false)
  /**
   * V0.31.1 : Safari (et l'app installée) bloque sans rien dire une fenêtre ouverte après une attente réseau.
   * On ouvre donc l'onglet tout de suite, au toucher, puis on y charge la page Google une fois l'adresse reçue ;
   * si Safari refuse quand même l'onglet, la page Google s'ouvre à la place du Cockpit (retour par la flèche).
   */
  const [googleUrl, setGoogleUrl] = useState('')
  const connect = async () => {
    // App de l'écran d'accueil : la page Google s'ouvre par-dessus le Cockpit (bouton OK pour revenir)
    const tab = isStandalone() ? null : window.open('', '_blank')
    setLinking(true)
    setGoogleUrl('')
    try {
      const { url } = await googleConnect(hint.trim() || undefined)
      setGoogleUrl(url)
      if (tab && !tab.closed) { tab.opener = null; tab.location.href = url } else window.location.assign(url)
    } catch (e) {
      tab?.close()
      toast.show(e instanceof Error ? e.message : 'Connexion impossible')
    } finally { setLinking(false) }
  }
  const google = (status?.boxes ?? []).filter((b) => b.google)

  return (
    <>
      <Sheet open={open} onClose={onClose} title="Réglages des e-mails">
        <div className="space-y-4 pb-3">
          {status?.configured && (
            <label className="flex items-center gap-3 px-1">
              <span className="min-w-0 flex-1">
                <span className="block text-[15px]">Analyser seul les billets, factures et livraisons</span>
                <span className="block text-[12.5px] text-ink-3">Seulement les envois automatiques de services connus (environ 0,1 centime par message). Les e-mails de personnes, incertains ou privés (santé, banque, impôts) attendent que tu touches Analyser.</span>
              </span>
              <input type="checkbox" className="h-6 w-6 accent-[var(--color-accent)]" checked={status.auto !== false} onChange={(e) => void auto(e.target.checked)} />
            </label>
          )}

          {onFolders && (status?.boxes?.length ?? 0) > 0 && (
            <div className="space-y-2 px-1">
              <p className="text-[15px] font-semibold">Dossiers de chaque boîte</p>
              <p className="text-[12.5px] text-ink-3">Où vont Spam, Corbeille et Archiver dans ta boîte.</p>
              {status!.boxes!.map((b) => (
                <button key={b.key} className="flex w-full items-center justify-between rounded-xl bg-bg-2 px-3 py-2.5 text-left text-[14px]" onClick={() => onFolders(b.key)}>
                  <span className="wrap-anywhere">{b.box}</span><span className={`shrink-0 text-[13px] ${b.mapped ? 'text-ink-3' : 'font-semibold text-urg'}`}>{b.mapped ? 'Choisis ›' : 'À choisir ›'}</span>
                </button>
              ))}
            </div>
          )}

          <div className="space-y-2 px-1">
            <p className="text-[15px] font-semibold">Compte Google avec portail d’entreprise</p>
            <p className="text-[12.5px] text-ink-3">Pour une boîte Gmail qui se connecte par le portail d’une organisation : pas de mot de passe à donner, Google te demande l’accord. Il faut d’abord les secrets GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET (guide e-mails, 10 minutes, une seule fois).</p>
            {google.map((b) => (
              <div key={b.key} className="flex items-center justify-between rounded-xl bg-bg-2 px-3 py-2 text-[14px]">
                <span className="wrap-anywhere">{b.error ? '⚠️ ' : '✓ '}{b.user}</span>
                <button className="text-[13px] text-imp" onClick={async () => { await googleRemove(b.user ?? ''); onChanged(); toast.show('Compte retiré') }}>Retirer</button>
              </div>
            ))}
            {status?.google ? (
              <>
                <input className="field text-[14px]" inputMode="email" autoCapitalize="off" autoCorrect="off" placeholder="Adresse (facultatif), ex. prenom@exemple.fr" value={hint} onChange={(e) => setHint(e.target.value)} />
                <Button variant="primary" className="w-full" disabled={linking} onClick={connect}>{linking ? 'Ouverture de Google…' : 'Connecter un compte Google'}</Button>
                {googleUrl && <a className="block text-center text-[14px] font-semibold text-accent" href={googleUrl} target="_blank" rel="noreferrer">La page ne s’est pas ouverte ? Touche ici</a>}
                <p className="text-[12px] text-ink-3">Une page Google s’ouvre : connecte-toi, accepte, puis reviens ici et touche Relever.</p>
              </>
            ) : <a className="block text-[13.5px] text-urg" href={MAIL_GUIDE} target="_blank" rel="noreferrer">Préparer la connexion Google (guide) ›</a>}
          </div>

          {suggested.length > 0 && (
            <div className="space-y-2">
              <p className="px-1 text-[15px] font-semibold">Règles suggérées</p>
              <p className="px-1 text-[12.5px] text-ink-3">D’après tes gestes (messages reclassés, archivés ou supprimés sans rien en faire). Rien n’est appliqué sans toi.</p>
              {suggested.map((r) => (
                <div key={r.sender} className="flex items-center gap-2 rounded-xl bg-bg-2 p-2.5">
                  <span className="min-w-0 flex-1 text-[13.5px]"><span className="font-medium">{r.sender}</span> <span className="text-ink-3">→ {RULE_LABEL[r.kind]} ({r.n} fois)</span></span>
                  <Button className="!px-2.5 text-[13px]" onClick={() => acceptRule(r)}>Créer</Button>
                  <button className="tap text-[12.5px] text-ink-3" onClick={() => setSuggested((l) => l.filter((x) => x.sender !== r.sender))}>Non</button>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <p className="px-1 text-[15px] font-semibold">Apprendre à Jarvis</p>
            <p className="px-1 text-[12.5px] text-ink-3">Écris comment analyser tes e-mails : ces consignes, et tes 12 dernières corrections (« Pas important · À lire »…), partent avec chaque message analysé.</p>
            <textarea className="field min-h-[92px] text-[14.5px]" value={guideText} onChange={(e) => setGuideText(e.target.value)} placeholder="Ex. : les promos Ventes et Magasin ne sont jamais importantes. Un e-mail de l’agence devient une tâche dans le projet Maison. Une réservation de transport : un événement avec le billet, et une tâche « partir » 30 min avant." />
            <div className="flex gap-2">
              <Button variant="primary" className="flex-1" disabled={guideText === (guide?.text ?? '')} onClick={() => saveGuide()}>Enregistrer les consignes</Button>
              {(guide?.lessons.length ?? 0) > 0 && <Button onClick={() => saveGuide(true)}>Oublier les {guide!.lessons.length} corrections</Button>}
            </div>
            {(guide?.lessons.length ?? 0) > 0 && (
              <ul className="space-y-0.5 px-1 text-[12px] text-ink-3">
                {guide!.lessons.slice(-5).reverse().map((l, i) => <li key={i} className="wrap-anywhere">« {l.subject} » ({l.sender}) → {LESSON_LABEL[l.verdict]}</li>)}
              </ul>
            )}
          </div>

          <div className="space-y-2">
            <p className="px-1 text-[15px] font-semibold">Règles de tri</p>
            {!rules && <p className="px-1 text-[13px] text-ink-3">Règles indisponibles (boîte aux lettres injoignable ou pas encore à jour).</p>}
            {rules && (['important', 'aside', 'ignore'] as const).map((k) => (
              <div key={k} className="rounded-xl bg-bg-2 p-3">
                <div className="flex items-center justify-between"><span className="text-[14px] font-semibold">{RULE_LABEL[k]}</span><button className="text-[13px] text-accent" onClick={() => setNewRule({ kind: k, text: '' })}>＋ Ajouter</button></div>
                <p className="text-[12px] text-ink-3">{RULE_HINT[k]}</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {rules[k].length === 0 && <span className="text-[12.5px] text-ink-3">Aucune</span>}
                  {rules[k].map((p) => <button key={p} className="rounded-full bg-bg-3 px-2.5 py-1 text-[12.5px]" onClick={() => void save({ ...rules, [k]: rules[k].filter((x) => x !== p) })}>{p} ✕</button>)}
                </div>
              </div>
            ))}
          </div>
          <a className="block px-1 text-[13.5px] text-urg" href={MAIL_GUIDE} target="_blank" rel="noreferrer">Guide e-mails (La Poste, iCloud, Google) ›</a>
        </div>
      </Sheet>
      <Sheet open={!!newRule} onClose={() => setNewRule(null)} title={newRule ? RULE_LABEL[newRule.kind] : ''}>
        {newRule && (
          <form className="space-y-2 pb-2" onSubmit={(e) => { e.preventDefault(); const t = newRule.text.trim(); if (t.length >= 2) { setNewRule(null); void addPattern(newRule.kind, t) } }}>
            <input autoFocus className="field" placeholder="Adresse, domaine (amazon.fr) ou mot de l’objet" value={newRule.text} onChange={(e) => setNewRule({ ...newRule, text: e.target.value })} />
            <Button variant="primary" type="submit" className="w-full" disabled={newRule.text.trim().length < 2}>Ajouter</Button>
          </form>
        )}
      </Sheet>
    </>
  )
}
