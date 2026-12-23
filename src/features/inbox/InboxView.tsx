import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { InboxItem, TriageTarget } from '../../db/types'
import { Header, Button, Empty } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { AttachmentView } from '../../ui/Attachment'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { dismissInbox, triageInboxMany } from '../../domain/actions'
import { importFromReminders } from '../../bridge/bridgeService'
import { applyInboxPlan, type JarvisResult } from '../../domain/jarvis/run'
import { changesOf, commonSubject, notesOf, type Change, type ChangeRow } from '../../domain/jarvis/proposal'
import { inboxProjectChoices, planProject, retargetInboxPlan } from '../../domain/jarvis/inbox'
import type { Command } from '../../domain/jarvis/parse'
import { ProjectChoices } from '../../ui/ProjectChoices'
import type { Screen } from '../../app/nav'
import { ago } from '../../lib/format'
import { domainOf } from '../../lib/text'
import { MailPeek } from '../mail/MailPeek'
import { suggestTriage } from '../../domain/rules/inboxRules'
import { onlyPhotoName } from '../../domain/jarvis/capture'
import { INBOX_STATE, inboxState } from '../../domain/jarvis/inboxState'
import { busyStore } from '../../lib/busy'

const LABEL: Record<TriageTarget, string> = { task: 'Tâche créée', list: 'Ajouté à la liste', note: 'Note créée', resolution: 'Suivi +1' }
const SHORT: Record<TriageTarget, string> = { task: 'Tâche', list: 'Liste', note: 'Note', resolution: 'Suivi' }
/** V0.48 : un choix de rangement ; plusieurs par élément (une note ET une liste). */
interface Pick { target: TriageTarget; refId?: string; name?: string }

export function InboxView() {
  const { pop, push } = useNav()
  const toast = useToast()
  const items = useLiveQuery(() => db.inbox.where('status').equals('new').reverse().sortBy('createdAt'), [], [] as InboxItem[])
  const lists = useLiveQuery(() => db.lists.orderBy('order').filter((l) => !l.deletedAt).toArray(), [], [])
  const resolutions = useLiveQuery(() => db.resolutions.orderBy('order').filter((r) => !r.autoTrack).toArray(), [], [])
  const refs = useMemo(() => ({ lists: lists.map((l) => ({ id: l.id, slug: l.slug, name: l.name })), resolutions: resolutions.map((r) => ({ id: r.id, slug: r.slug, name: r.name })) }), [lists, resolutions])
  const [picker, setPicker] = useState<{ item: InboxItem; kind: 'list' | 'resolution' } | null>(null)
  // V0.57 : Jarvis est-il en train de ranger l'Inbox ? (repère sur chaque carte)
  const jobs = useSyncExternalStore(busyStore.subscribe, busyStore.get)
  const filing = jobs.some((j) => /range tes entrées/i.test(j.label))
  const online = typeof navigator === 'undefined' || navigator.onLine !== false
  // V0.48 : les choix cochés de chaque élément, rangés ensemble par « Ranger »
  const [picks, setPicks] = useState<Record<string, Pick[]>>({})
  const picksOf = (id: string) => picks[id] ?? []
  const toggle = (item: InboxItem, p: Pick) => setPicks((all) => {
    const cur = all[item.id] ?? []
    const same = (x: Pick) => x.target === p.target && x.refId === p.refId
    return { ...all, [item.id]: cur.some(same) ? cur.filter((x) => !same(x)) : [...cur, p] }
  })
  const chosen = (item: InboxItem, target: TriageTarget) => picksOf(item.id).filter((x) => x.target === target)

  const triage = async (item: InboxItem, chosenPicks: Pick[]) => {
    setPicker(null)
    if (!chosenPicks.length) return
    const r = await triageInboxMany(item.id, chosenPicks.map(({ target, refId }) => ({ target, refId })))
    setPicks((all) => { const { [item.id]: _, ...rest } = all; return rest })
    const first = r.created[0]
    const screen: Screen | undefined = first.type === 'task' ? { kind: 'task', id: first.id } : first.type === 'note' ? { kind: 'note', id: first.id } : first.type === 'list' && first.refId ? { kind: 'list', id: first.refId } : undefined
    const msg = r.created.length > 1 ? `Rangé à ${r.created.length} endroits` : LABEL[first.type]
    toast.show(msg, { undo: r.undo, action: screen ? { label: 'Ouvrir', run: () => push(screen) } : undefined })
  }
  const pickFromSheet = (item: InboxItem, kind: 'list' | 'resolution', x: { id: string; name: string }) => {
    setPicker(null)
    toggle(item, { target: kind, refId: x.id, name: x.name })
  }
  const [busyId, setBusyId] = useState<string | null>(null)
  const toAgenda = async (item: InboxItem) => {
    const text = (item.text ?? '').replace('\n— lu sur l’image —\n', '\n').replace(/^Jarvis [^\n]*\n---\n/, '').trim()
    if (!text) return
    setBusyId(item.id)
    try {
      const { routeTo } = await import('../../domain/jarvis/dest')
      const r = await routeTo(text, 'event', { inboxId: item.id })
      toast.show(r.message, { undo: r.undo })
    } finally { setBusyId(null) }
  }
  const dismiss = async (item: InboxItem) => toast.show('Jeté', { undo: await dismissInbox(item.id) })

  return (
    <>
      <Header
        title="Inbox"
        kicker={`${items.length} à trier`}
        onBack={pop}
        right={<Button variant="ghost" className="text-[14px]" onClick={async () => {
          try {
            const r = await importFromReminders(await navigator.clipboard.readText())
            toast.show(`Depuis Rappels : ${r.captured} captures, ${r.added} éléments, ${r.skipped} déjà connus`)
          } catch { toast.show('Lecture du presse-papier refusée : touche « Coller » quand iOS le demande') }
        }}>Depuis Rappels</Button>}
      />
      <div className="space-y-3 px-4">
        <MailPeek />
        {items.length === 0 && <Empty>Tout est trié. Rien ne traîne.</Empty>}
        {items.map((it) => { const nameOnly = onlyPhotoName(it); return (
          <article key={it.id} className="card p-4">
            {!nameOnly && (() => {
              const st = INBOX_STATE[inboxState(it, { busy: filing, online })]
              return (
                <div className={`mb-2 flex items-start gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] ${st.mine ? 'bg-accent/10 text-accent' : 'bg-bg-2 text-ink-2'}`} role="status">
                  <span aria-hidden className={st.mine ? '' : 'animate-pulse'}>{st.icon}</span>
                  <span><b className="font-semibold">{st.label}</b> · {st.hint}</span>
                </div>
              )
            })()}
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                {it.text && it.text !== it.url && <p className={`text-[16px] leading-snug whitespace-pre-wrap break-words ${it.kind === 'photo' || it.text.startsWith('Jarvis ') ? 'line-clamp-6' : ''}`}>{it.text.replace('\n— lu sur l’image —\n', '\n').replace(/^Jarvis [^\n]*\n---\n/, '')}</p>}
                {it.url && <a href={it.url} target="_blank" rel="noreferrer" className="mt-1 block truncate text-[14px] text-urg">{domainOf(it.url)}</a>}
                {!it.text && !it.url && <p className="text-ink-2">{it.kind === 'photo' ? 'Photo' : 'Mémo vocal'}</p>}
                {it.kind === 'audio' && it.text && <p className="mt-0.5 text-[12px] text-ink-3">Transcription du mémo</p>}
              </div>
              {it.kind === 'photo' && it.attachmentId && <AttachmentView id={it.attachmentId} compact />}
            </div>
            {it.kind === 'audio' && it.attachmentId && <div className="mt-2"><AttachmentView id={it.attachmentId} /></div>}
            <div className="mt-1 text-[12px] text-ink-3">{ago(it.createdAt)}{it.source !== 'app' && ' · via Rappels'}</div>
            {!nameOnly && it.aiPlan && <ToKnow notes={notesOf(it.aiPlan)} />}
            {!nameOnly && it.aiPlan && <Proposal item={it} onDone={(r) => toast.show(r.message, { undo: r.undo, action: r.screen ? { label: 'Ouvrir', run: () => push(r.screen!) } : undefined })} />}
            {nameOnly && (
              <p className="mt-2 text-[12px] text-ink-3">Seul le nom de la photo est arrivé, pas la photo : Jarvis ne peut pas la lire. Dans le raccourci « Vers Cockpit », le champ Fichier « image » doit valoir l'image convertie en JPEG. Sinon, joins-la dans Jarvis (📎).</p>
            )}
            {/* V0.47.2 : la suggestion se recalcule ici (les anciennes, gardées à la capture, proposaient « Cadeaux Inoushka » à tort) */}
            {!it.aiPlan && !nameOnly && (() => {
              const sug = suggestTriage({ kind: it.kind, text: it.text, url: it.url }, refs)
              return sug && (
                <Button variant="primary" className="mt-3 w-full" onClick={() => triage(it, [{ target: sug.target, refId: sug.refId }])}>
                  {sug.label}<span className="text-[12px] font-normal opacity-70">· {sug.reason}</span>
                </Button>
              )
            })()}
            {/* V0.44 : tu choisis où ça va ; « Agenda » en fait un événement du Calendrier (date lue dans le texte).
                V0.48 : Tâche, Note, Liste et Suivi se cochent, plusieurs à la fois (une note ET une liste), puis « Ranger ». */}
            {/* V0.55 : Jarvis range seul ce qui est clair ; ce qui reste ici attend ton choix. Ces boutons rangent tels quels, sans IA. */}
            <p className="mt-3 text-[12px] text-ink-3">{it.aiPlan ? 'Ou range toi-même, sans l’IA :' : 'Range toi-même, sans l’IA :'}</p>
            <div className="mt-1 grid grid-cols-3 gap-1.5 text-[13px]">
              <Button className="!px-1" variant={chosen(it, 'task').length ? 'tinted' : 'soft'} aria-pressed={chosen(it, 'task').length > 0} onClick={() => toggle(it, { target: 'task' })}>{chosen(it, 'task').length ? '✓ ' : ''}Tâche</Button>
              <Button className="!px-1" disabled={!it.text?.trim() || busyId === it.id} onClick={() => toAgenda(it)}>{busyId === it.id ? '…' : 'Agenda'}</Button>
              <Button className="!px-1" variant={chosen(it, 'note').length ? 'tinted' : 'soft'} aria-pressed={chosen(it, 'note').length > 0} onClick={() => toggle(it, { target: 'note' })}>{chosen(it, 'note').length ? '✓ ' : ''}Note</Button>
              <Button className="!px-1" variant={chosen(it, 'list').length ? 'tinted' : 'soft'} aria-pressed={chosen(it, 'list').length > 0} onClick={() => setPicker({ item: it, kind: 'list' })}>{chosen(it, 'list').length ? `✓ Liste${chosen(it, 'list').length > 1 ? ` ×${chosen(it, 'list').length}` : ''}` : 'Liste'}</Button>
              <Button className="!px-1" variant={chosen(it, 'resolution').length ? 'tinted' : 'soft'} aria-pressed={chosen(it, 'resolution').length > 0} onClick={() => setPicker({ item: it, kind: 'resolution' })}>{chosen(it, 'resolution').length ? '✓ ' : ''}Suivi</Button>
              <Button className="!px-1" variant="ghost" onClick={() => dismiss(it)}>Jeter</Button>
            </div>
            {picksOf(it.id).length > 0 && (
              <Button variant="primary" className="mt-2 w-full" onClick={() => triage(it, picksOf(it.id))}>
                Ranger : {picksOf(it.id).map((p) => p.name ?? SHORT[p.target]).join(' + ')}
              </Button>
            )}
          </article>
        ) })}
      </div>
      <Sheet open={!!picker} onClose={() => setPicker(null)} title={picker?.kind === 'list' ? 'Vers quelle liste ?' : 'Quel suivi ?'}>
        <div className="grid gap-2 pb-2">
          {picker && <p className="text-[12.5px] text-ink-3">Coche aussi Note ou Tâche si besoin, puis « Ranger ».</p>}
          {(picker?.kind === 'list' ? lists : resolutions).map((x) => {
            const on = !!picker && picksOf(picker.item.id).some((p) => p.target === picker.kind && p.refId === x.id)
            return <Button key={x.id} className="justify-start" variant={on ? 'tinted' : 'soft'} onClick={() => picker && pickFromSheet(picker.item, picker.kind, x)}>{on ? '✓ ' : ''}{x.name}</Button>
          })}
        </div>
      </Sheet>
    </>
  )
}

/** V0.28 : ce que Jarvis a compris + plusieurs actions cochées d'avance, à décocher au besoin. */
export function Proposal({ item, onDone, onLater, children }: { item: InboxItem; onDone: (r: JarvisResult) => void; /** V0.63 : la fiche ajoute « Plus tard » et ses remarques avant les boutons. */ onLater?: () => void; children?: ReactNode }) {
  const plan = item.aiPlan!
  // V0.63 : chaque action en clair : quoi, sur quoi, avant → après
  const changes = changesOf(plan)
  const subject = commonSubject(changes)
  const [off, setOff] = useState<number[]>([])
  const pick = changes.map((_, i) => i).filter((i) => !off.includes(i))
  const apply = async () => onDone(await applyInboxPlan(item.id, pick))
  // V0.60 : le projet choisi par Jarvis se change avant de valider : les autres projets possibles, ou un nouveau
  const dest = planProject(plan.commands as Command[])
  const projects = useLiveQuery(() => db.projects.orderBy('order').filter((p) => !p.deletedAt && p.status !== 'done').toArray(), [], [])
  const guesses = useLiveQuery(() => inboxProjectChoices(item.text ?? ''), [item.id], [])
  const [changing, setChanging] = useState(false)
  const destName = dest?.id ? projects.find((p) => p.id === dest.id)?.name : dest?.newName ? `${dest.newName} (nouveau)` : undefined
  // V0.63 : sans rien à ranger (un horaire à changer), pas de question de projet
  const fileable = (plan.commands as Command[]).some((c) => c.kind === 'note' || c.kind === 'task' || c.kind === 'list')
  const alternatives = guesses.filter((g) => g.id !== dest?.id)
  const retarget = async (to: { id: string } | { newName: string }) => { await retargetInboxPlan(item.id, to); setChanging(false); setOff([]) }
  return (
    <div className="mt-3">
      {plan.say && <p className="mb-2 text-[14px] leading-snug text-ink-2">{plan.say}</p>}
      {(dest || (fileable && alternatives.length > 0)) && (
        <div className="mb-2 rounded-xl bg-bg-2 px-2.5 py-2 text-[13px]">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-ink-2">Projet : <b className="text-ink-1">{destName ?? 'aucun'}</b>{!dest && alternatives.length > 0 && <span className="text-ink-3"> · Jarvis hésite</span>}</span>
            <button className="tap shrink-0 font-semibold text-accent" onClick={() => setChanging((x) => !x)}>{changing ? 'Fermer' : dest ? 'Changer' : 'Choisir'}</button>
          </div>
          {changing && (
            <div className="mt-2">
              <ProjectChoices choices={alternatives} projects={projects} suggestedName={dest?.newName ?? ''} onPick={(id) => void retarget({ id })} />
            </div>
          )}
        </div>
      )}
      <ul className="space-y-2" aria-label="Jarvis propose">
        {changes.map((c, i) => (
          <li key={i}>
            <label className="flex items-start gap-3 rounded-2xl bg-bg-3 px-3.5 py-3">
              {changes.length > 1 && <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--c-accent)]" checked={!off.includes(i)} onChange={() => setOff((o) => (o.includes(i) ? o.filter((x) => x !== i) : [...o, i]))} />}
              <ChangeText c={c} withSubject={!onLater || !subject} />
            </label>
          </li>
        ))}
      </ul>
      {children}
      <div className="mt-3 flex gap-2">
        {onLater && <Button className="flex-1" onClick={onLater}>Plus tard</Button>}
        <Button variant="primary" className="flex-[2]" disabled={!pick.length} onClick={apply}>
          {changes.length === 1 ? 'Appliquer' : pick.length === changes.length ? `Appliquer les ${changes.length}` : `Appliquer ${pick.length} sur ${changes.length}`}
        </Button>
      </div>
    </div>
  )
}

/** V0.63 : une action en clair. */
function ChangeText({ c, withSubject }: { c: Change; withSubject: boolean }) {
  return (
    <span className="min-w-0 flex-1 text-[14.5px] leading-snug [overflow-wrap:anywhere]">
      <b className="block font-semibold">{c.action}</b>
      {withSubject && c.subject && <span className="block">{c.subject}</span>}
      {c.rows ? c.rows.map((r) => <span key={r.label} className="block text-ink-2"><Row r={r} /></span>) : c.detail && <span className="block text-ink-2">{c.detail}</span>}
    </span>
  )
}

/** « Départ 08h00 → 09h45 » : l'ancienne valeur barrée, la nouvelle en vert. */
export function Row({ r }: { r: ChangeRow }) {
  return <>{r.label} {r.from && <><s className="num text-ink-3"><span className="sr-only">avant </span>{r.from}</s> </>}<b className="num font-semibold text-[color:var(--c-lv1)]">{r.to}</b></>
}

/** V0.63 : ce qu'il faut savoir avant d'accepter, à part des actions. */
export function ToKnow({ notes }: { notes: string[] }) {
  if (!notes.length) return null
  return (
    <div className="mt-3 border-l-[3px] border-[color:var(--c-lv2)] py-0.5 pl-3 text-[14px] leading-snug text-ink-2">
      <b className="block font-semibold text-[color:var(--c-lv2)]">À savoir</b>
      {notes.map((n) => <p key={n} className="mt-0.5">{n}</p>)}
    </div>
  )
}
