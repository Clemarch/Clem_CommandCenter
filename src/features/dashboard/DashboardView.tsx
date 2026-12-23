import { noteLaunch } from '../../lib/perf'
import { APP_VERSION } from '../../lib/version'
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import { SwipeRow } from '../../ui/SwipeRow'
import { openFocus } from '../focus/Focus'
import { useLiveQuery } from 'dexie-react-hooks'
import { addDays, differenceInCalendarDays, format, isSameDay } from 'date-fns'
import { fr } from 'date-fns/locale'
import { db } from '../../db/schema'
import type { InboxItem, Project, Resolution, ResolutionEntry, Task } from '../../db/types'
import type { TripRecord } from '../../domain/tripImport'
import { useNow } from '../../app/lifecycle'
import { MeetingCard } from './MeetingCard'
import { DebriefCard } from './DebriefCard'
import { SleepCard } from './SleepCard'
import { DupeCard } from './DupeCard'
import { ThreadsCard } from './ThreadsCard'
import { ContextCard } from './ContextCard'
import { DayLoadCard } from './LoadCard'
import { useNav } from '../../app/nav'
import { useActivity } from '../jarvis/useActivity'
import { BackupReminder } from '../backup/BackupReminder'
import { setPane } from '../../app/pane'
import { useToast } from '../../ui/Toast'
import { IconCheck, IconChevron, IconFilter, IconGear, IconInbox, IconMail, IconSearch } from '../../ui/icons'
import { useAttachmentUrl } from '../../ui/Attachment'
import { SnoozeSheet } from '../cockpit/SnoozeSheet'
import { useTaskActions } from '../cockpit/useTaskActions'
import { incrementResolution, snoozeMany, tidyTasks, undoEntry } from '../../domain/actions'
import {
  activeProjects, agendaOfDay, dayPart, dayReview, focusOfDay, localBriefing, programLine, radar, streakCards,
  type Agenda, type CalEvent, type DayPart, type ProjectCard, type RadarItem, type StreakCard,
} from '../../domain/rules/dashboard'
import { cachedAiBriefing } from '../../domain/jarvis/run'
import { askJarvis } from '../jarvis/JarvisChat'
import { isStandalone, versionLabel } from '../../lib/version'
import { levelColor } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'
import { PdfViewer } from '../../ui/PdfViewer'
import { CalendarOutCard } from '../calendar/CalendarOutCard'
import { EventSheet } from '../calendar/EventSheet'
import { tripOn, withProgram, tripProgram } from '../../domain/program'
import { draftsAsEvents, taskEventIds, type CalDraft } from '../../domain/calendar'
import { useAgendaData } from '../calendar/useAgendaData'
import { TaskSections } from '../cockpit/CockpitView'
import { isCritical } from '../../domain/rules/matrix'
import { IconClock } from '../../ui/icons'
import { nowPick, NEUTRAL_PACE, type NowPick, type Pace } from '../../domain/rules/autopilot'
import { fmtDuration } from '../../domain/rules/plan'
import { MailOfTheDay } from '../mail/MailPeek'

type Seg = 'today' | 'calendar' | 'tasks'
const SEGS: Array<[Seg, string]> = [['today', 'Aujourd’hui'], ['calendar', 'Calendrier'], ['tasks', 'Tâches']]

// V0.40 : le calendrier (gros composant) n'est chargé que si on choisit cette vue
const CalendarView = lazy(() => import('../calendar/CalendarView').then((m) => ({ default: m.CalendarView })))

const GREETING: Record<DayPart, string> = { morning: 'Bonjour', day: 'Bon après-midi', evening: 'Bonsoir' }

/** V0.39 : mini rond en entonnoir : choisir la vue du Cockpit sans barre de filtres. */
function ViewFilter({ seg, onSeg, today }: { seg: Seg; onSeg: (s: Seg) => void; today: number }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative shrink-0">
      <button aria-label="Filtrer la vue" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        className={`flex h-9 w-9 items-center justify-center rounded-full ${seg === 'today' ? 'bg-bg-2 text-ink-2' : 'bg-accent text-accent-ink'}`}>
        <IconFilter width={18} height={18} />
      </button>
      {open && (
        <>
          <button aria-hidden tabIndex={-1} className="fixed inset-0 z-20 cursor-default" onClick={() => setOpen(false)} />
          <div role="menu" aria-label="Vue du Cockpit" className="card absolute top-11 left-0 z-30 w-48 overflow-hidden p-1 shadow-lg">
            {SEGS.map(([k, label]) => (
              <button key={k} role="menuitemradio" aria-checked={seg === k} onClick={() => { onSeg(k); setOpen(false) }}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-[15px] ${seg === k ? 'font-semibold text-accent' : ''} active:bg-bg-3`}>
                <span>{label}{k === 'today' && today ? <span className="num ml-1 text-ink-3">{today}</span> : null}</span>
                {seg === k && <IconCheck width={18} height={18} />}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
const hm = (d: Date) => format(d, "H'h'mm").replace(/h00$/, 'h')

function Block({ title, right, children, onTitle }: { title: string; right?: ReactNode; children: ReactNode; onTitle?: () => void }) {
  return (
    <section className="mt-6">
      <div className="mb-2 flex items-baseline justify-between px-1">
        <button className="kicker !text-[12px] tracking-wider" onClick={onTitle} disabled={!onTitle}>{title}{onTitle && ' ›'}</button>
        {right}
      </div>
      {children}
    </section>
  )
}

/** Accueil V0.5 : quoi faire, quoi dérape, où j'en suis, lisible en 10 secondes. */
export function DashboardView() {
  const now = useNow()
  const nav = useNav()
  const { push, setTab } = nav
  const toast = useToast()
  const a = useTaskActions()
  const data = useLiveQuery(async () => {
    const [tasks, projects, resolutions, entries, inbox, meta] = await Promise.all([
      db.tasks.filter((t) => !t.deletedAt).toArray(),
      db.projects.filter((p) => !p.deletedAt).toArray(),
      db.resolutions.filter((r) => !r.deletedAt).toArray(),
      db.resolutionEntries.toArray(),
      db.inbox.where('status').equals('new').toArray(),
      db.meta.bulkGet(['calendar', 'calOut', 'nowCard', 'trips']),
    ])
    // Les événements capturés pas encore dans le Calendrier comptent déjà dans l'agenda du jour
    const drafts = (meta[1]?.value as CalDraft[] | undefined) ?? []
    // Les créneaux des tâches (V0.15) reviennent du Calendrier : la tâche est déjà dans l'agenda
    const mine = taskEventIds(drafts)
    const events = withProgram([...((meta[0]?.value as { events?: CalEvent[] } | undefined)?.events ?? []).filter((e) => !mine.has(e.id)), ...draftsAsEvents(drafts)], Object.values((meta[3]?.value ?? {}) as Record<string, TripRecord>))
    return { tasks, projects, resolutions, entries, inbox, events, nowCard: meta[2]?.value === true }
  }, [], { tasks: [] as Task[], projects: [] as Project[], resolutions: [] as Resolution[], entries: [] as ResolutionEntry[], inbox: [] as InboxItem[], events: [] as CalEvent[], nowCard: false })

  const cal = useAgendaData()
  // V0.42 : ton rythme appris (durées réelles) corrige ce qui tient avant le prochain rendez-vous
  const [pace, setPace] = useState<Pace>(NEUTRAL_PACE)
  useEffect(() => { void import('../../domain/rhythm').then((m) => m.loadRhythm()).then((r) => setPace(r.pace)).catch(() => {}) }, [])
  const part = dayPart(now)
  const minute = Math.floor(now.getTime() / 60_000)
  const view = useMemo(() => {
    const { tasks, projects, resolutions, entries, inbox } = data
    const live = tasks.filter((t) => t.status === 'active' || t.status === 'drift')
    // Les fils ont leur carte (ThreadsCard) : la liste du jour ne garde que les tâches
    const today = focusOfDay(live.filter((t) => t.kind === 'task'), now, 60)
    const focus = today.slice(0, 3)
    const agenda = agendaOfDay(live, now, { events: data.events })
    const oldest = inbox.map((i) => i.createdAt).sort()[0]
    const r = radar({ tasks, projects, resolutions, entries, inboxOldest: oldest, now }).filter((x) => !x.key.startsWith('thr:') && !focus.some((f) => x.target.id === f.id && x.tone !== 'alert'))
    const review = dayReview(tasks, resolutions, entries, now)
    const tomorrow = live.filter((t) => t.kind === 'task' && t.dueAt && isSameDay(new Date(t.dueAt), addDays(now, 1))).length
    const pick = nowPick(live, data.events, now, pace)
    return {
      focus, today, agenda, radar: r, review, tomorrow, pick,
      projects: activeProjects(projects, tasks, now),
      streaks: streakCards(resolutions, entries, now),
      briefing: localBriefing({ part, focus, radar: r, agenda, review, now }),
      facts: briefingFacts(part, focus, agenda, r, review, tomorrow, now),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, minute, part, pace])

  // V0.40 : temps de démarrage réel, noté au premier affichage de l'accueil
  useEffect(() => { noteLaunch(APP_VERSION) }, [])
  const [seg, setSegState] = useState<Seg>(() => (localStorage.getItem('cockpit.view') as Seg | null) ?? 'today')
  const setSeg = (v: Seg) => { setSegState(v); localStorage.setItem('cockpit.view', v) }
  const [aiText, setAiText] = useState<string | null>(null)
  const [newEvent, setNewEvent] = useState(false)
  const day = format(now, 'yyyy-MM-dd')
  const hasData = data.tasks.length + data.resolutions.length > 0
  useEffect(() => {
    if (!hasData) return
    let alive = true
    // V0.21 : le texte suit les tâches (une tâche supprimée ou faite change le résumé) ; l'IA est rappelée au plus toutes les 10 min,
    // entre-temps c'est le résumé local, toujours à jour
    setAiText(null)
    const t = window.setTimeout(() => void cachedAiBriefing(view.facts, part, day).then((x) => { if (alive) setAiText(x) }), 1200)
    return () => { alive = false; window.clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [part, day, hasData, view.facts])

  const inboxCount = data.inbox.length
  // V0.59 : tout ce qui attend une décision (captures, propositions, questions, événements), sur une seule page
  const waiting = useActivity(now)?.todo.count ?? 0
  const plus = async (r: Resolution) => {
    const id = await incrementResolution(r.id, 1)
    toast.show(`${r.name} +1`, { undo: () => undoEntry(id) })
  }
  const postponeAll = async () => {
    const ids = view.review.leftToday.map((t) => t.id)
    const r = await snoozeMany(ids, 'tomorrow')
    toast.show(`${r.count} tâche${r.count > 1 ? 's' : ''} pour demain${r.drifted ? ` · ${r.drifted} à la dérive` : ''}`, { undo: r.undo })
  }
  const goRadar = (x: RadarItem) => {
    const t = x.target
    if (t.kind === 'task' && t.id) push({ kind: 'task', id: t.id })
    else if (t.kind === 'project' && t.id) push({ kind: 'project', id: t.id })
    else if (t.kind === 'resolution') setTab('suivi')
    else if (t.kind === 'inbox') push({ kind: 'inbox' })
    else if (t.kind === 'tidy') void tidyTasks().then((r) => toast.show(`Rangé : ${r.removed} doublon${r.removed > 1 ? 's' : ''} retiré${r.removed > 1 ? 's' : ''}${r.repaired ? `, ${r.repaired} titre(s) corrigé(s)` : ''}`, { undo: r.undo }))
    else push({ kind: 'tasks' })
  }

  const blocks: Record<string, ReactNode> = {
    trip: <TripCard key="trip" now={now} onNote={(id) => push({ kind: 'note', id })} onProject={(id) => push({ kind: 'project', id })} />,
    review: part === 'evening' && <ReviewCard key="review" review={view.review} tomorrow={view.tomorrow} onPostpone={postponeAll} />,
    // V0.44 : masquée par défaut (Réglages › Jarvis › Autopilote pour la remettre)
    now: data.nowCard && part === 'day' && (view.pick ?? view.focus[0]) && <NowCard key="now" task={view.pick?.task ?? view.focus[0]} pick={view.pick} next={view.agenda.free[0]} onDone={() => a.complete(view.pick?.task ?? view.focus[0])} onSnooze={() => a.setSnoozing(view.pick?.task ?? view.focus[0])} onOpen={() => a.open(view.pick?.task ?? view.focus[0])} onFocus={() => { const t = view.pick?.task ?? view.focus[0]; openFocus({ taskId: t.id, title: t.title }) }} />,
    calout: <CalendarOutCard key="calout" now={now} />,
    mail: <MailOfTheDay key="mail" />,
    meeting: <MeetingCard key="meeting" now={now} />,
    debrief: <DebriefCard key="debrief" events={data.events} now={now} />,
    sleep: part !== 'evening' && <SleepCard key="sleep" now={now} />,
    // V0.45 : deux tâches qui disent la même chose avec d'autres mots : proposer de les fusionner
    dupes: <DupeCard key="dupes" now={now} />,
    context: <ContextCard key="context" now={now} />,
    load: part !== 'evening' && <DayLoadCard key="load" tasks={data.tasks} events={data.events} now={now} />,
    agenda: <AgendaBlock key="agenda" agenda={view.agenda} now={now} onOpen={(id) => push({ kind: 'task', id })} onCalendar={() => setSeg('calendar')} />,
    focus: <TodayBlock key="focus" tasks={part === 'day' && data.nowCard ? view.today.filter((t) => t.id !== (view.pick?.task ?? view.focus[0])?.id) : view.today} title={part === 'day' ? (data.nowCard ? 'ENSUITE' : 'AUJOURD’HUI') : part === 'evening' ? 'ENCORE OUVERT' : 'AUJOURD’HUI'} projects={data.projects} now={now} onAll={() => setSeg('tasks')} onDone={a.complete} onOpen={a.open} onSnooze={a.setSnoozing} />,
    threads: <ThreadsCard key="threads" tasks={data.tasks} now={now} onDone={a.complete} onOpen={a.open} onSnooze={a.setSnoozing} />,
    radar: <RadarBlock key="radar" items={view.radar} onGo={goRadar} />,
    projects: <ProjectsBlock key="projects" cards={view.projects} onOpen={(id) => push({ kind: 'project', id })} onAll={() => { setPane('projects'); setTab('lists') }} />,
    streaks: <StreaksBlock key="streaks" cards={view.streaks} onPlus={plus} onAll={() => setTab('suivi')} />,
  }
  // Les tâches d'abord (V0.15) : le voyage, l'agenda et les événements à confirmer viennent juste après
  const order = part === 'morning' ? ['sleep', 'meeting', 'debrief', 'focus', 'threads', 'dupes', 'context', 'mail', 'load', 'trip', 'agenda', 'calout', 'radar', 'projects', 'streaks']
    : part === 'day' ? ['debrief', 'meeting', 'sleep', 'now', 'focus', 'threads', 'dupes', 'load', 'context', 'mail', 'trip', 'agenda', 'calout', 'radar', 'projects', 'streaks']
    : ['debrief', 'meeting', 'review', 'focus', 'threads', 'dupes', 'context', 'mail', 'trip', 'calout', 'streaks', 'radar', 'projects']

  return (
    <>
      {/* V0.39 : la date et le salut remontent au niveau des boutons ; les boîtes mail ont leur bouton */}
      <header className="safe-top pr-3 pl-5 pb-1">
        <div className="flex min-h-11 items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="kicker !text-[11.5px] leading-tight">{format(now, 'EEEE d MMMM', { locale: fr })}</div>
            <h1 className="truncate text-[25px] leading-tight font-bold tracking-tight">{GREETING[part]}</h1>
          </div>
          <div className="flex shrink-0 items-center">
            <button className="relative flex h-11 w-10 items-center justify-center text-ink-2" aria-label={`Inbox, ${inboxCount} à trier`} onClick={() => push({ kind: 'inbox' })}>
              <IconInbox />
              {inboxCount > 0 && <span className="num absolute top-0.5 right-0 min-w-[17px] rounded-full bg-[#ff3b30] px-1 text-center text-[11px] leading-[17px] font-semibold text-white">{inboxCount}</span>}
            </button>
            <button className="flex h-11 w-10 items-center justify-center text-ink-2" aria-label="E-mails" onClick={() => push({ kind: 'mail' })}><IconMail /></button>
            <button className="flex h-11 w-10 items-center justify-center text-ink-2" aria-label="Rechercher" onClick={() => push({ kind: 'search' })}><IconSearch /></button>
            <button className="flex h-11 w-10 items-center justify-center text-ink-2" aria-label="Réglages" onClick={() => push({ kind: 'settings' })}><IconGear /></button>
          </div>
        </div>
      </header>
      <div className="px-4">
        {!isStandalone() && (
          <button onClick={() => push({ kind: 'settings' })} className="card mb-3 w-full px-4 py-3 text-left text-[14px]">
            <span className="font-semibold text-accent">Installe le Cockpit</span>
            <span className="text-ink-2"> : Partager › Sur l’écran d’accueil, puis ouvre-le depuis l’icône. Ici, dans Safari, les données ne sont pas celles de l’app.</span>
          </button>
        )}
        {/* V0.39 : plus de barre Jarvis ici : le bouton flottant Jarvis (et le micro) reste toujours à portée */}
        <p className="mt-1 px-1 text-[16px] leading-snug" aria-live="polite">
          {aiText ?? view.briefing}
          {waiting > 0 && <button className="ml-1 text-accent" onClick={() => push({ kind: 'jarvis' })}>{waiting} à décider ›</button>}
        </p>
        {/* V0.39 : la vue (Aujourd’hui, Calendrier, Tâches) se choisit d'un rond en entonnoir, à côté des raccourcis */}
        <div className="mt-3 flex items-center gap-1.5">
          <ViewFilter seg={seg} onSeg={setSeg} today={view.today.length} />
          {seg === 'today'
            ? <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto py-0.5">
            {part !== 'evening'
              ? <button className="shrink-0 rounded-full bg-accent/15 px-3 py-1.5 text-[13.5px] font-semibold text-accent" onClick={() => void askJarvis('organise ma journée')}>Organiser ma journée</button>
              : <button className="shrink-0 rounded-full bg-accent/15 px-3 py-1.5 text-[13.5px] font-semibold text-accent" onClick={() => void askJarvis('fais-moi un plan pour demain')}>Préparer demain</button>}
            <button className="shrink-0 rounded-full bg-bg-2 px-3 py-1.5 text-[13.5px]" onClick={() => openFocus()}>Focus</button>
            <button className="shrink-0 rounded-full bg-bg-2 px-3 py-1.5 text-[13.5px]" onClick={() => void askJarvis('trouve-moi 1h')}>Trouve-moi 1 h</button>
            <button className="shrink-0 rounded-full bg-bg-2 px-3 py-1.5 text-[13.5px]" onClick={() => setNewEvent(true)}>＋ Événement</button>
            {(now.getDay() === 0 || now.getDay() === 1 || part === 'evening') && <button className="shrink-0 rounded-full bg-bg-2 px-3 py-1.5 text-[13.5px]" onClick={() => push({ kind: 'review' })}>Ma semaine</button>}
              </div>
            : <button className="rounded-full bg-bg-2 px-3 py-1.5 text-[13.5px] font-semibold" onClick={() => setSeg('today')}>{SEGS.find(([k]) => k === seg)?.[1]} ✕</button>}
        </div>
        {seg === 'today' && (
          <>
            {order.map((k) => blocks[k])}
          </>
        )}
        {seg === 'calendar' && <Suspense fallback={null}><CalendarView tasks={cal.tasks} events={cal.events} now={now} /></Suspense>}
        {seg === 'tasks' && <TaskSections now={now} />}
        <EventSheet open={newEvent} onClose={() => setNewEvent(false)} />
        <BackupReminder className="mt-6" />
        <div className="card mt-6 divide-y divide-line">
          <button onClick={() => { setSeg('tasks'); window.scrollTo(0, 0) }} className="flex w-full items-center gap-3 px-4 py-3.5 text-left active:opacity-70">
            <span className="flex-1 text-[15px]">Toutes les tâches</span>
            <span className="num text-[14px] text-ink-3">{data.tasks.filter((t) => t.status === 'active').length}</span>
            <IconChevron className="text-ink-3" />
          </button>
          <button onClick={() => push({ kind: 'jarvis' })} className="flex w-full items-center gap-3 px-4 py-3.5 text-left active:opacity-70">
            <span className="flex-1 text-[15px]">Activité de Jarvis</span>
            {waiting > 0 && <span className="num text-[14px] text-ink-3">{waiting} à décider</span>}
            <IconChevron className="text-ink-3" />
          </button>
          <button onClick={() => push({ kind: 'review' })} className="flex w-full items-center gap-3 px-4 py-3.5 text-left active:opacity-70">
            <span className="flex-1 text-[15px]">Ma semaine</span>
            <IconChevron className="text-ink-3" />
          </button>
          <button onClick={() => push({ kind: 'network' })} className="flex w-full items-center gap-3 px-4 py-3.5 text-left active:opacity-70">
            <span className="flex-1 text-[15px]">Réseau : thèmes et liens</span>
            <IconChevron className="text-ink-3" />
          </button>
        </div>
        <div className="mt-8 flex items-center justify-between px-1 text-[12px] text-ink-3">
          <button className="tap -ml-1 px-1" onClick={() => push({ kind: 'archive' })}>Archives & fantômes</button>
          <span className="num">{versionLabel()}</span>
        </div>
      </div>
      <SnoozeSheet task={a.snoozing} onClose={() => a.setSnoozing(null)} onPick={a.snooze} />
    </>
  )
}

/** Faits envoyés à l'IA pour écrire le briefing : titres et horaires seulement. */
export function briefingFacts(part: DayPart, focus: Task[], agenda: Agenda, r: RadarItem[], review: ReturnType<typeof dayReview>, tomorrow: number, now: Date): string {
  const lines = [`Moment : ${part === 'morning' ? 'matin' : part === 'day' ? 'journée' : 'soir'}, ${format(now, "EEEE d MMMM, HH'h'mm", { locale: fr })}`]
  if (focus.length) lines.push('Tâches à faire en priorité : ' + focus.map((t) => `« ${t.title} »`).join(' ; '))
  const events = agenda.items.filter((i) => !i.program)
  // V0.51 : en voyage, le moment en cours et le suivant (le programme entier est dans l'agenda)
  const trip = programLine(agenda, now)
  if (trip) lines.push(`Programme du voyage : ${trip}`)
  if (events.length) lines.push('Agenda : ' + events.map((i) => `${hm(i.start)} ${i.title}`).join(' ; '))
  if (agenda.free[0]) lines.push(`Prochain créneau libre : ${hm(agenda.free[0].start)}–${hm(agenda.free[0].end)}`)
  // V0.58 : « Réserver le bus (en retard) » devenait « le bus est en retard » : le retard est dit de la tâche, pas de son sujet
  const kind = (x: RadarItem) => (x.target.kind === 'task' ? 'la tâche' : x.target.kind === 'project' ? 'le projet' : x.target.kind === 'resolution' ? 'le suivi' : '')
  if (r.length) lines.push('À surveiller : ' + r.slice(0, 4).map((x) => (kind(x) ? `${kind(x)} « ${x.label} » n’est pas terminé${x.target.kind === 'task' ? 'e' : ''} : ${x.detail}` : `${x.label} : ${x.detail}`)).join(' ; '))
  if (part === 'evening') {
    lines.push(`Fait aujourd'hui : ${review.done.length} tâche(s)${review.done.length ? ' : ' + review.done.slice(0, 3).map((t) => t.title).join(' ; ') : ''}`)
    if (review.progressed.length) lines.push(`Suivis avancés : ${review.progressed.join(', ')}`)
    lines.push(`Reste prévu aujourd'hui : ${review.leftToday.length} ; prévu demain : ${tomorrow}`)
  }
  return lines.join('\n')
}

/** En voyage : le programme du jour tiré du carnet (où on dort, demain), le PDF à la bonne page. */
function TripCard({ now, onNote, onProject }: { now: Date; onNote: (id: string) => void; onProject: (id: string) => void }) {
  const trip = useLiveQuery(async () => {
    const trips = ((await db.meta.get('trips'))?.value ?? {}) as Record<string, TripRecord>
    const d = format(now, 'yyyy-MM-dd')
    return tripOn(Object.values(trips), d)
  }, [now.toDateString()], null)
  const [dayOpen, setDayOpen] = useState(false)
  const [pdf, setPdf] = useState<{ find?: string } | null>(null)
  if (!trip) return null
  const day = (d: Date) => format(d, 'yyyy-MM-dd')
  const today = trip.days?.find((d) => d.date === day(now))
  const tomorrow = trip.days?.find((d) => d.date === day(addDays(now, 1)))
  const left = trip.end ? differenceInCalendarDays(new Date(`${trip.end}T00:00`), now) : null
  // Note de l'étape (rangement V0.12.2) ou, pour un carnet rangé avant, la note du jour
  const stageNote = today ? trip.notes[today.noteKey ?? ''] ?? trip.notes[`day:${today.date}`] : undefined
  const header = format(now, 'EEEE d MMMM', { locale: fr }).toLocaleUpperCase('fr')
  const openDay = () => today?.body ? setDayOpen(true) : stageNote ? onNote(stageNote) : onProject(trip.projectId)
  return (
    <>
    <section className="card mt-5 p-4">
      <button className="kicker !text-[12px] tap -my-1 text-left" onClick={() => onProject(trip.projectId)}>EN VOYAGE · {trip.title.toUpperCase()}{trip.version ? ` · V${trip.version}` : ''}</button>
      {today ? (
        <>
          <button className="mt-1 block w-full text-left text-[19px] leading-tight font-semibold" onClick={openDay}>{today.title}</button>
          <div className="mt-1 text-[13.5px] text-ink-3">{today.holiday ? 'Férié · ' : ''}{today.sleep ? `On dort : ${today.sleep}` : today.label}</div>
        </>
      ) : <div className="mt-1 text-[15px] text-ink-2">Pas de programme détaillé aujourd’hui : voir l’étape dans le carnet.</div>}
      {tomorrow && <div className="mt-2 text-[13.5px] text-ink-2">Demain · {tomorrow.title}</div>}
      <div className={`mt-3 grid gap-2 ${trip.pdfId ? 'grid-cols-3' : 'grid-cols-2'}`}>
        <button className="tap rounded-xl bg-accent font-semibold text-accent-ink" onClick={openDay}>Aujourd’hui</button>
        <button className="tap rounded-xl bg-bg-3" onClick={() => trip.notes.essentiel ? onNote(trip.notes.essentiel) : onProject(trip.projectId)}>L’essentiel{left !== null && left >= 0 ? ` · J-${left}` : ''}</button>
        {trip.pdfId && <button className="tap rounded-xl bg-bg-3" onClick={() => setPdf({ find: today ? header : undefined })}>📄 PDF</button>}
      </div>
    </section>
      <Sheet open={dayOpen} onClose={() => setDayOpen(false)} title={today ? `${today.label} · ${today.place ?? ''}` : 'Aujourd’hui'}>
        {today && (
          <>
            <div className="text-[17px] font-semibold leading-snug">{today.title}</div>
            {today.holiday && <div className="mt-1 text-[13px] text-ink-3">Jour férié</div>}
            {trip.edits?.some((e) => e.date === today.date || e.to === today.date) && (
              <div className="card mt-3 p-3 text-[14.5px]">
                <div className="kicker mb-1">Avec tes retouches</div>
                {tripProgram(trip, today.date).map((p) => <div key={p.id}><span className="num text-ink-2">{Math.floor(p.start / 60)}h{p.start % 60 ? String(p.start % 60).padStart(2, '0') : ''}</span> · {p.title}</div>)}
              </div>
            )}
            <div className="mt-3 whitespace-pre-wrap text-[15px] leading-relaxed">{today.body}</div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              {trip.pdfId ? <button className="tap rounded-xl bg-bg-3" onClick={() => { setDayOpen(false); setPdf({ find: header }) }}>📄 Dans le PDF</button> : <span />}
              <button className="tap rounded-xl bg-bg-3" onClick={() => { setDayOpen(false); if (stageNote) onNote(stageNote); else onProject(trip.projectId) }}>Toute l’étape</button>
            </div>
          </>
        )}
      </Sheet>
      {pdf && trip.pdfId && <PdfViewer attachmentId={trip.pdfId} title={trip.title} find={pdf.find} onClose={() => setPdf(null)} />}
    </>
  )
}

/** V0.42 : « que faire maintenant » = la tâche la plus pressante qui tient dans le temps libre avant le prochain rendez-vous. */
function NowCard({ task, pick, next, onDone, onSnooze, onOpen, onFocus }: { task: Task; pick: NowPick | null; next?: { start: Date; end: Date }; onDone: () => void; onSnooze: () => void; onOpen: () => void; onFocus: () => void }) {
  return (
    <section className="card mt-5 p-4">
      <div className="kicker !text-[12px]">MAINTENANT</div>
      <button className="mt-1 block w-full text-left text-[20px] leading-tight font-semibold" onClick={onOpen}>{task.title}</button>
      {pick
        ? <div className="mt-1 text-[13.5px] text-ink-3"><span className="num">{fmtDuration(pick.minutes)}</span> · tu as <span className="num">{fmtDuration(pick.free)}</span>{pick.before ? ` avant « ${pick.before} »` : ' de libre'}</div>
        : next && <div className="mt-1 text-[13.5px] text-ink-3">Créneau libre {hm(next.start)}–{hm(next.end)}</div>}
      <div className="mt-3 grid grid-cols-3 gap-2">
        <button className="tap rounded-xl bg-accent font-semibold text-accent-ink" onClick={onFocus}>Focus</button>
        <button className="tap rounded-xl bg-accent/12 font-semibold text-accent" onClick={onDone}>{task.kind === 'thread' ? 'Séance faite' : 'Fait'}</button>
        <button className="tap rounded-xl bg-bg-3" onClick={onSnooze}>Reporter</button>
      </div>
    </section>
  )
}

function ReviewCard({ review, tomorrow, onPostpone }: { review: ReturnType<typeof dayReview>; tomorrow: number; onPostpone: () => void }) {
  const left = review.leftToday.length
  return (
    <section className="card mt-5 p-4">
      <div className="kicker !text-[12px]">BILAN DU JOUR</div>
      <div className="mt-2 grid grid-cols-3 gap-2 text-center">
        <Stat n={review.done.length} label="faites" />
        <Stat n={review.snoozed} label="reportées" />
        <Stat n={review.progressed.length} label="suivis avancés" />
      </div>
      {review.done.length > 0 && <p className="mt-3 text-[13.5px] text-ink-2">✓ {review.done.slice(0, 3).map((t) => t.title).join(' · ')}{review.done.length > 3 ? ` · +${review.done.length - 3}` : ''}</p>}
      {left > 0
        ? <button className="tap mt-3 w-full rounded-xl bg-accent/12 font-semibold text-accent" onClick={onPostpone}>Tout reporter à demain ({left})</button>
        : <p className="mt-3 text-[13.5px] text-ink-3">Rien ne reste pour aujourd’hui.{tomorrow ? ` Demain : ${tomorrow} tâche${tomorrow > 1 ? 's' : ''} prévue${tomorrow > 1 ? 's' : ''}.` : ''}</p>}
    </section>
  )
}

function Stat({ n, label }: { n: number; label: string }) {
  return <div><div className="num text-[26px] font-bold">{n}</div><div className="text-[12px] text-ink-3">{label}</div></div>
}

function AgendaBlock({ agenda, now, onOpen, onCalendar }: { agenda: Agenda; now: Date; onOpen: (id: string) => void; onCalendar: () => void }) {
  const span = agenda.dayEnd.getTime() - agenda.dayStart.getTime()
  const pos = (d: Date) => `${Math.max(0, Math.min(100, ((d.getTime() - agenda.dayStart.getTime()) / span) * 100))}%`
  const width = (a: Date, b: Date) => `${Math.max(2.5, ((Math.min(b.getTime(), agenda.dayEnd.getTime()) - Math.max(a.getTime(), agenda.dayStart.getTime())) / span) * 100)}%`
  const inDay = now >= agenda.dayStart && now <= agenda.dayEnd
  const [all, setAll] = useState(false)
  if (!agenda.items.length && !agenda.free.length && !agenda.allDay.length) return null
  // V0.51 : en voyage, la journée est longue : le passé se replie, puis les 6 prochaines lignes
  const travel = agenda.items.some((i) => i.program)
  const listed = travel && !all ? agenda.items.filter((i) => i.end >= now).slice(0, 6) : agenda.items
  const hidden = agenda.items.length - listed.length
  return (
    <Block title="AGENDA" onTitle={onCalendar} right={<button className="text-[13px] font-semibold text-accent" onClick={onCalendar}>Calendrier ›</button>}>
      <div className="card p-3">
        <div className="relative h-9 rounded-lg bg-bg-3/60">
          {agenda.free.map((f) => (
            <div key={f.start.toISOString()} className="absolute inset-y-1 rounded-md border border-dashed" style={{ left: pos(f.start), width: width(f.start, f.end), borderColor: 'var(--c-lv1)' }} />
          ))}
          {/* V0.57 : la frise va de 8 h au soir, ce qui est en dehors reste dans la liste dessous */}
          {agenda.items.filter((it) => it.end > agenda.dayStart && it.start < agenda.dayEnd).map((it) => (
            <button key={it.id + it.start.toISOString()} onClick={() => it.kind !== 'event' && onOpen(it.id)} aria-label={`${hm(it.start)} ${it.title}`} className="absolute inset-y-1 rounded-md" style={{ left: pos(it.start), width: width(it.start, it.end), background: it.kind === 'deadline' ? 'var(--c-lv3)' : it.kind === 'event' ? 'var(--c-ok)' : 'var(--c-accent)', opacity: it.program === 'soft' ? 0.45 : 0.85 }} />
          ))}
          {inDay && <div className="absolute inset-y-0 w-[2px] rounded bg-[#ff3b30]" style={{ left: pos(now) }} />}
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-ink-3"><span>8 h</span><span>14 h</span><span>20 h</span></div>
        {agenda.allDay.length > 0 && <p className="mt-2 text-[13px] text-ink-2">📅 {agenda.allDay.map((e) => e.title).join(' · ')}</p>}
        <ul className="mt-2 space-y-1.5 text-[14px]">
          {[
            ...listed.map((it) => ({ key: 'l' + it.id, t: it.kind === 'deadline' ? it.end : it.start, past: it.end < now, node: <button className="flex w-full gap-2 text-left" onClick={() => it.kind !== 'event' && onOpen(it.id)}><span className="num w-12 shrink-0 text-ink-3">{hm(it.kind === 'deadline' ? it.end : it.start)}</span><span className="min-w-0 flex-1 truncate">{it.kind === 'deadline' ? 'Deadline · ' : it.program === 'soft' ? '🧭 ' : it.kind === 'event' ? (it.program ? '🎫 ' : '📅 ') : ''}{it.title}{it.kind === 'event' ? <span className="text-ink-3"> · jusqu’à {hm(it.end)}{it.where ? ` · ${it.where}` : ''}</span> : null}</span></button> })),
            ...agenda.free.slice(0, 2).map((f) => ({ key: 'f' + f.start.toISOString(), t: f.start, past: false, node: <span className="flex gap-2 text-ink-3"><span className="num w-12 shrink-0">{hm(f.start)}</span><span>Libre jusqu’à {hm(f.end)}</span></span> })),
          ].sort((x, y) => x.t.getTime() - y.t.getTime()).map((row) => <li key={row.key} className={row.past ? 'opacity-45' : ''}>{row.node}</li>)}
        </ul>
        {travel && (hidden > 0 || all) && <button className="tap mt-1 text-[13px] font-semibold text-accent" onClick={() => setAll(!all)}>{all ? 'Réduire' : `Toute la journée (${hidden} de plus)`}</button>}
      </div>
    </Block>
  )
}

/**
 * Ce qui compte aujourd'hui (V0.18) : toute la liste, pas seulement 3. Les critiques en tête, signalées ;
 * les 3 premières en grand, les suivantes en lignes compactes, le reste derrière « Voir plus ».
 */
function TodayBlock({ tasks, title, projects, now, onAll, onDone, onOpen, onSnooze }: { tasks: Task[]; title: string; projects: Project[]; now: Date; onAll: () => void; onDone: (t: Task) => void; onOpen: (t: Task) => void; onSnooze: (t: Task) => void }) {
  const [more, setMore] = useState(false)
  if (!tasks.length) return (
    <Block title={title} onTitle={onAll}>
      <div className="card px-4 py-3.5 text-[14.5px] text-ink-2">Rien d’urgent aujourd’hui. <button className="font-semibold text-accent" onClick={onAll}>Voir toutes les tâches ›</button></div>
    </Block>
  )
  const pname = (id?: string) => projects.find((p) => p.id === id)?.name
  const LIMIT = 7
  const shown = more ? tasks : tasks.slice(0, LIMIT)
  return (
    <Block title={title} onTitle={onAll} right={<span className="num text-[12.5px] text-ink-3">{tasks.length}</span>}>
      <div className="card divide-y divide-line">
        {shown.map((t, i) => {
          const due = t.hardDeadline ?? t.dueAt
          const crit = isCritical(t)
          const late = due && new Date(due) < now
          const when = due ? (late ? (t.hardDeadline ? 'deadline passée' : 'en retard') : isSameDay(new Date(due), now) ? (format(new Date(due), 'HH:mm') === '09:00' && !t.timed ? 'aujourd’hui' : `à ${format(new Date(due), 'HH:mm')}`) : t.hardDeadline ? `avant ${format(new Date(due), 'EEE d', { locale: fr })}` : `revient ${format(new Date(due), 'EEE d', { locale: fr })}`) : ''
          const meta = [t.kind === 'thread' ? 'fil continu' : '', pname(t.projectId), when, t.snoozeCount >= 3 ? `reportée ${t.snoozeCount}×` : '', t.status === 'drift' ? 'à la dérive' : ''].filter(Boolean).join(' · ')
          const big = i < 3
          return (
            <SwipeRow key={t.id} onDone={() => onDone(t)} onSnooze={() => onSnooze(t)} doneLabel={t.kind === 'thread' ? 'Séance' : 'Fait'}>
            <div className={`flex items-center gap-3 px-3 ${big ? 'py-3' : 'py-2'}`}>
              <button aria-label={`Fait : ${t.title}`} onClick={() => onDone(t)} className="tap -m-2 flex shrink-0 items-center justify-center p-2">
                <span className={`${big ? 'h-[24px] w-[24px]' : 'h-[20px] w-[20px]'} rounded-full border-2`} style={{ borderColor: crit ? 'var(--c-lv3)' : t.importance ? levelColor(t.importance) : 'var(--c-ink-3)' }} />
              </button>
              <button className="min-w-0 flex-1 text-left" onClick={() => onOpen(t)}>
                <div className={`${big ? 'text-[16px] font-semibold' : 'text-[15px]'} leading-snug`}>
                  {crit && <span className="mr-1.5 rounded px-1 py-px align-[2px] text-[10.5px] font-bold text-white" style={{ background: 'var(--c-lv3)' }}>CRITIQUE</span>}
                  {t.title}
                </div>
                {meta && <div className={`truncate text-[12.5px] ${late ? 'text-[color:var(--c-lv3)]' : 'text-ink-3'}`}>{meta}</div>}
              </button>
              <button aria-label={`Reporter : ${t.title}`} onClick={() => onSnooze(t)} className="tap -m-2 flex shrink-0 items-center justify-center p-2 text-ink-3"><IconClock width={18} height={18} /></button>
            </div>
            </SwipeRow>
          )
        })}
        {tasks.length > LIMIT && (
          <button className="w-full px-4 py-2.5 text-left text-[14px] font-semibold text-accent" onClick={() => setMore((m) => !m)}>{more ? 'Réduire' : `Voir les ${tasks.length - LIMIT} autres`}</button>
        )}
      </div>
    </Block>
  )
}

const TONE: Record<RadarItem['tone'], string> = { alert: 'var(--c-lv3)', warn: 'var(--c-lv2)', calm: 'var(--c-ink-3)' }

function RadarBlock({ items, onGo }: { items: RadarItem[]; onGo: (x: RadarItem) => void }) {
  if (!items.length) return null
  return (
    <Block title="RADAR">
      <div className="flex flex-wrap gap-2">
        {items.slice(0, 6).map((x) => (
          <button key={x.key} onClick={() => onGo(x)} className="max-w-full rounded-full border px-3 py-1.5 text-left text-[13px]" style={{ borderColor: TONE[x.tone], background: x.tone === 'calm' ? 'transparent' : `color-mix(in srgb, ${TONE[x.tone]} 12%, transparent)` }}>
            <span className="font-semibold">{x.label}</span><span className="text-ink-2"> · {x.detail}</span>
          </button>
        ))}
      </div>
    </Block>
  )
}

function Cover({ p }: { p: Project }) {
  const { url } = useAttachmentUrl(p.coverAttachmentId)
  if (url) return <img src={url} alt="" className="h-20 w-full object-cover" />
  return <div className="flex h-20 w-full items-center justify-center bg-gradient-to-br from-accent/25 to-accent/5 text-[30px]">{p.emoji ?? '◆'}</div>
}

function ProjectsBlock({ cards, onOpen, onAll }: { cards: ProjectCard[]; onOpen: (id: string) => void; onAll: () => void }) {
  if (!cards.length) return null
  return (
    <Block title="PROJETS" onTitle={onAll}>
      <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-1">
        {cards.map((c) => (
          <button key={c.project.id} onClick={() => onOpen(c.project.id)} className="card w-[200px] shrink-0 snap-start overflow-hidden text-left">
            <Cover p={c.project} />
            <div className="p-3">
              <div className="truncate text-[15px] font-semibold">{c.project.name}</div>
              {c.stage && <div className="truncate text-[12px] text-ink-3">Étape : {c.stage}</div>}
              <div className="mt-2 h-1.5 rounded-full bg-bg-3"><div className="h-1.5 rounded-full bg-accent" style={{ width: `${Math.round(c.progress * 100)}%` }} /></div>
              <div className="num mt-1 text-[12px] text-ink-3">{c.done}/{c.total} tâches</div>
              <div className="mt-1 truncate text-[13px] text-ink-2">{c.next ? `→ ${c.next.title}` : 'Pas de prochaine action'}</div>
            </div>
          </button>
        ))}
      </div>
    </Block>
  )
}

function StreaksBlock({ cards, onPlus, onAll }: { cards: StreakCard[]; onPlus: (r: Resolution) => void; onAll: () => void }) {
  const shown = cards.filter((c) => !c.resolution.autoTrack || c.state?.current)
  if (!shown.length) return null
  return (
    <Block title="SUIVIS" onTitle={onAll}>
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
        {shown.map((c) => {
          const fire = c.state && c.state.current > 0
          const done = c.state ? c.state.doneThisPeriod : c.today > 0
          return (
            <button key={c.resolution.id} onClick={() => onPlus(c.resolution)} disabled={!!c.resolution.autoTrack} aria-label={`${c.resolution.name} +1`} className="flex w-[74px] shrink-0 flex-col items-center gap-1">
              <span className="num relative flex h-14 w-14 items-center justify-center rounded-full border-2 text-[17px] font-bold" style={{ borderColor: done ? 'var(--c-lv2)' : 'var(--c-line)', background: done ? 'color-mix(in srgb, var(--c-lv2) 14%, transparent)' : 'var(--c-bg-2)' }}>
                {fire ? c.state!.current : c.total}
                {fire && <span className="absolute -top-1 -right-1 text-[14px]">🔥</span>}
              </span>
              <span className="w-full truncate text-center text-[12px] text-ink-2">{c.resolution.name}</span>
            </button>
          )
        })}
      </div>
    </Block>
  )
}
