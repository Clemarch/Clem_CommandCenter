import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { InboxItem } from '../../db/types'
import { Header, Button, Empty } from '../../ui/primitives'
import { AttachmentView } from '../../ui/Attachment'
import { useNav } from '../../app/nav'
import { useToast } from '../../ui/Toast'
import { mailHead, senderName } from '../../domain/mail'
import { stripMailRef } from '../../domain/mailFiles'
import { fileByTags } from '../../domain/jarvis/tags'
import { importFromReminders } from '../../bridge/bridgeService'
import { applyInboxPlan, type JarvisResult } from '../../domain/jarvis/run'
import { commonSubject, notesOf, type Change, type ChangeRow } from '../../domain/jarvis/proposal'
import { inboxProjectChoices, planProject, retargetInboxPlan } from '../../domain/jarvis/inbox'
import type { Command } from '../../domain/jarvis/parse'
import { ProjectChoices } from '../../ui/ProjectChoices'
import { ago } from '../../lib/format'
import { domainOf } from '../../lib/text'
import { MailPeek } from '../mail/MailPeek'
import { ProposalLines } from '../jarvis/ProposalLines'
import { useLivePlan } from '../jarvis/useLivePlan'
import { suggestTriage } from '../../domain/rules/inboxRules'
import { onlyPhotoName } from '../../domain/jarvis/capture'
import { INBOX_STATE, inboxState } from '../../domain/jarvis/inboxState'
import { busyStore } from '../../lib/busy'
import { chooseNext } from '../../domain/jarvis/fiche'
import { FicheCard } from './FicheCard'
import { FicheReply } from './FicheReply'
import { RuleCard } from './RuleCard'
import { TidyCard } from './TidyCard'

export function InboxView() {
  const { pop, push } = useNav()
  const toast = useToast()
  const items = useLiveQuery(() => db.inbox.where('status').equals('new').reverse().sortBy('createdAt'), [], [] as InboxItem[])
  const lists = useLiveQuery(() => db.lists.orderBy('order').filter((l) => !l.deletedAt).toArray(), [], [])
  const resolutions = useLiveQuery(() => db.resolutions.orderBy('order').filter((r) => !r.autoTrack).toArray(), [], [])
  const refs = useMemo(() => ({ lists: lists.map((l) => ({ id: l.id, slug: l.slug, name: l.name })), resolutions: resolutions.map((r) => ({ id: r.id, slug: r.slug, name: r.name })) }), [lists, resolutions])
  // V0.57 : Jarvis est-il en train de ranger l'Inbox ? (repère sur chaque carte)
  const jobs = useSyncExternalStore(busyStore.subscribe, busyStore.get)
  const filing = jobs.some((j) => /range tes entrées/i.test(j.label))
  const online = typeof navigator === 'undefined' || navigator.onLine !== false
  const done = (r: JarvisResult) => toast.show(r.message, { undo: r.undo, action: r.screen ? { label: 'Ouvrir', run: () => push(r.screen!) } : undefined })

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
        <RuleCard />
        <TidyCard />
        {items.length === 0 && <Empty>Tout est trié. Rien ne traîne.</Empty>}
        {items.map((it) => { const nameOnly = onlyPhotoName(it); const mail = mailHead(it.text ?? ''); return (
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
                {mail ? <MailText head={mail} text={it.text!} /> : it.text && it.text !== it.url && <p className={`text-[16px] leading-snug whitespace-pre-wrap break-words ${it.kind === 'photo' || it.text.startsWith('Jarvis ') ? 'line-clamp-6' : ''}`}>{it.text.replace('\n— lu sur l’image —\n', '\n').replace(/^Jarvis [^\n]*\n---\n/, '')}</p>}
                {it.url && <a href={it.url} target="_blank" rel="noreferrer" className="mt-1 block wrap-anywhere text-[14px] text-urg">{domainOf(it.url)}</a>}
                {!it.text && !it.url && <p className="text-ink-2">{it.kind === 'photo' ? 'Photo' : 'Mémo vocal'}</p>}
                {it.kind === 'audio' && it.text && <p className="mt-0.5 text-[12px] text-ink-3">Transcription du mémo</p>}
              </div>
              {it.kind !== 'audio' && it.attachmentId && <AttachmentView id={it.attachmentId} compact />}
            </div>
            {it.kind === 'audio' && it.attachmentId && <div className="mt-2"><AttachmentView id={it.attachmentId} /></div>}
            <div className="mt-1 text-[12px] text-ink-3">{ago(it.createdAt)}{it.source !== 'app' && ' · via Rappels'}</div>
            {!nameOnly && it.aiPlan && <ToKnow notes={notesOf(it.aiPlan)} />}
            {!nameOnly && it.aiPlan && <Proposal item={it} onDone={done} />}
            {nameOnly && (
              <p className="mt-2 text-[12px] text-ink-3">Seul le nom de la photo est arrivé, pas la photo : Jarvis ne peut pas la lire. Dans le raccourci « Vers Cockpit », le champ Fichier « image » doit valoir l'image convertie en JPEG. Sinon, joins-la dans Jarvis (📎).</p>
            )}
            {/* V0.47.2 : la suggestion se recalcule ici (les anciennes, gardées à la capture, proposaient une liste de cadeaux à tort) */}
            {!it.aiPlan?.commands.length && !nameOnly && !mailHead(it.text ?? '') && (() => {
              const sug = suggestTriage({ kind: it.kind, text: it.text, url: it.url }, refs)
              return sug && (
                <Button variant="primary" className="mt-3 w-full" onClick={() => void fileByTags(it, [{ target: sug.target, refId: sug.refId }]).then(done)}>
                  {sug.label}<span className="text-[12px] font-normal opacity-70">· {sug.reason}</span>
                </Button>
              )
            })()}
            {/* V0.95 : une phrase à Jarvis, des tags pour guider (sans phrase : rangé tel quel, sans l'IA) */}
            {(nameOnly || !it.aiPlan) && <FicheReply item={it} onDone={done} reading={filing && !it.autoTried} />}
          </article>
        ) })}
      </div>
    </>
  )
}

/** V0.95 : un e-mail se reconnaît d'un coup d'œil : qui, quoi, puis le début du message (un appui montre la suite). */
function MailText({ head, text }: { head: { from: string; subject: string; box?: string }; text: string }) {
  const [open, setOpen] = useState(false)
  const body = stripMailRef(text).split(/\n\n/).slice(1).join('\n\n').trim()
  return (
    <button type="button" className="block w-full text-left" aria-expanded={open} onClick={() => setOpen((x) => !x)}>
      <span className="block text-[13px] text-ink-3 wrap-anywhere">✉️ {senderName(head.from)}{head.box && ` · ${head.box}`}</span>
      <span className="block text-[16px] leading-snug font-semibold wrap-anywhere">{head.subject || '(sans objet)'}</span>
      {body && <span className={`mt-0.5 text-[14px] leading-snug whitespace-pre-line text-ink-2 wrap-anywhere ${open ? 'block' : 'line-clamp-3'}`}>{body}</span>}
    </button>
  )
}

/** V0.28 : ce que Jarvis a compris + plusieurs actions cochées d'avance, à décocher au besoin. */
export function Proposal({ item, onDone, onLater, onLeave, children }: { item: InboxItem; onDone: (r: JarvisResult) => void; /** V0.63 : la fiche ajoute « Plus tard » et ses remarques avant les boutons. */ onLater?: () => void; onLeave?: () => void; children?: ReactNode }) {
  const plan = item.aiPlan!
  const toast = useToast()
  // V0.63 : chaque action en clair : quoi, sur quoi, avant → après
  // V0.95 : rien à faire proposé : pas de ligne vide ni de bouton « Appliquer »
  // V1.01 : ce qui existe déjà, ou qu'une autre proposition crée, n'est plus proposé
  const { commands, changes, shown, notes } = useLivePlan(item)
  const subject = commonSubject(shown.map((i) => changes[i]))
  const [off, setOff] = useState<number[]>([])
  // Une correction peut retirer une action devenue inutile : les cases repartent cochées
  useEffect(() => setOff([]), [changes.length])
  const pick = shown.filter((i) => !off.includes(i))
  const apply = async () => onDone(await applyInboxPlan(item.id, pick))
  // V0.60 : le projet choisi par Jarvis se change avant de valider : les autres projets possibles, ou un nouveau
  const dest = planProject(commands)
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
      {plan.fiche && <FicheCard fiche={plan.fiche} onLeave={onLater && onLeave} />}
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
      {plan.choices && (
        <fieldset className="mb-2">
          <legend className="mb-1.5 text-[13px] text-ink-3">Plusieurs suites possibles, laquelle ?</legend>
          <div className="flex flex-wrap gap-2">
            {plan.choices.map((c, i) => { const mine = i === (plan.choice ?? 0); return <button key={i} type="button" aria-pressed={mine} className={`tap rounded-full px-4 py-2 text-[14.5px] font-semibold ${mine ? 'bg-accent text-accent-ink' : 'bg-bg-3 text-ink-1'}`} onClick={() => { setOff([]); void chooseNext(item.id, i) }}>{c.label}</button> })}
          </div>
        </fieldset>
      )}
      <ul className="space-y-2" aria-label="Jarvis propose">
        <ProposalLines commands={changes.length === commands.length ? commands : changes.map(() => ({ kind: 'tidy' as const }))} at={{ inboxId: item.id }} lines={changes.map((c) => c.action)} bare={() => true} row={(i, content, editable) => changes[i] && shown.includes(i) && (
          <li>
            <label className="flex items-start gap-3 rounded-2xl bg-bg-3 px-3.5 py-3">
              {shown.length > 1 && <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--c-accent)]" checked={!off.includes(i)} onChange={() => setOff((o) => (o.includes(i) ? o.filter((x) => x !== i) : [...o, i]))} />}
              {editable ? <EditableText c={changes[i]} content={content} /> : <ChangeText c={changes[i]} withSubject={!onLater || !subject} />}
            </label>
          </li>
        )} />
      </ul>
      {notes.map((n) => <p key={n} className="mt-2 px-1 text-[13.5px] leading-snug text-ink-2">{n}</p>)}
      {children}
      <FicheReply item={item} onDone={onDone} />
      {changes.length > 0 && <button className="tap mt-2 px-1 text-[13px] text-ink-3" onClick={() => void import('../../domain/jarvis/bench').then((b) => b.keepInbox(item)).then((r) => toast.show(r.message))}>Garder comme exemple</button>}
      <div className="mt-2 flex gap-2">
        {onLater && <Button className="flex-1" onClick={onLater}>Plus tard</Button>}
        {changes.length > 0 && <Button variant="primary" className="flex-[2]" disabled={!pick.length} onClick={apply}>
          {shown.length === 1 ? 'Appliquer' : pick.length === shown.length ? `Appliquer les ${shown.length}` : `Appliquer ${pick.length} sur ${shown.length}`}
        </Button>}
      </div>
    </div>
  )
}

/** V0.75 : une action dont les objets se touchent : le geste en titre, puis la phrase. Sans titre à part, la phrase suffit. */
function EditableText({ c, content }: { c: Change; content: ReactNode }) {
  return (
    <span className="min-w-0 flex-1 text-[14.5px] leading-snug [overflow-wrap:anywhere]">
      {c.subject && <b className="mb-0.5 block font-semibold">{c.action}</b>}
      <span className="block">{content}</span>
    </span>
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
