import { ProposalBanner } from '../features/jarvis/ProposalBanner'
import { NavProvider, useNav } from './nav'
import { ToastProvider } from '../ui/Toast'
import { BottomNav } from './BottomNav'
import { PwaProvider, UpdateBanner } from './pwa'
import { useBoot } from './lifecycle'
import { CaptureSheet } from '../features/inbox/CaptureSheet'
import { JarvisAnnouncer } from '../features/jarvis/JarvisBar'
import { JarvisChat, openJarvis } from '../features/jarvis/JarvisChat'
import { Suspense, useEffect } from 'react'
import { lazyScreen, prefetchScreens } from './screens'
import { trackViewport } from '../lib/viewport'
import { CommandPalette } from '../features/jarvis/CommandPalette'
import { DashboardView } from '../features/dashboard/DashboardView'
import { FocusHost } from '../features/focus/Focus'
import { EdgeSwipeBack, FloatingButtons, JarvisWorking } from './Floating'
import { Guard } from '../ui/Guard'

// V0.40 : chaque écran se charge quand on l'ouvre ; l'accueil reste dans le premier fichier pour démarrer tout de suite.
const CockpitView = lazyScreen(() => import('../features/cockpit/CockpitView').then((m) => ({ default: m.CockpitView })))
const ProjectsView = lazyScreen(() => import('../features/projects/ProjectsView').then((m) => ({ default: m.ProjectsView })))
const ListView = lazyScreen(() => import('../features/lists/ListView').then((m) => ({ default: m.ListView })))
const NotesView = lazyScreen(() => import('../features/notes/NotesView').then((m) => ({ default: m.NotesView })))
const NoteEditor = lazyScreen(() => import('../features/notes/NoteEditor').then((m) => ({ default: m.NoteEditor })))
const ResolutionsView = lazyScreen(() => import('../features/resolutions/ResolutionsView').then((m) => ({ default: m.ResolutionsView })))
const InboxView = lazyScreen(() => import('../features/inbox/InboxView').then((m) => ({ default: m.InboxView })))
const TaskEditor = lazyScreen(() => import('../features/cockpit/TaskEditor').then((m) => ({ default: m.TaskEditor })))
const ArchiveView = lazyScreen(() => import('../features/cockpit/ArchiveView').then((m) => ({ default: m.ArchiveView })))
const DoneView = lazyScreen(() => import('../features/cockpit/DoneView').then((m) => ({ default: m.DoneView })))
const TagsView = lazyScreen(() => import('../features/settings/TagsView').then((m) => ({ default: m.TagsView })))
const SettingsView = lazyScreen(() => import('../features/settings/SettingsView').then((m) => ({ default: m.SettingsView })))
const SearchView = lazyScreen(() => import('../features/search/SearchView').then((m) => ({ default: m.SearchView })))
const ProjectView = lazyScreen(() => import('../features/projects/ProjectView').then((m) => ({ default: m.ProjectView })))
const NetworkView = lazyScreen(() => import('../features/network/NetworkView').then((m) => ({ default: m.NetworkView })))
const ReviewView = lazyScreen(() => import('../features/review/ReviewView').then((m) => ({ default: m.ReviewView })))
const MailView = lazyScreen(() => import('../features/mail/MailView').then((m) => ({ default: m.MailView })))
const JarvisView = lazyScreen(() => import('../features/jarvis/JarvisView').then((m) => ({ default: m.JarvisView })))
const DocView = lazyScreen(() => import('../features/docs/DocView').then((m) => ({ default: m.DocView })))

function Screens() {
  const { tab, stack, motion } = useNav()
  const top = stack[stack.length - 1]
  let content
  if (top) {
    switch (top.kind) {
      case 'inbox': content = <InboxView />; break
      case 'list': content = <ListView id={top.id} item={top.item} />; break
      case 'note': content = <NoteEditor id={top.id} projectId={top.projectId} />; break
      case 'task': content = <TaskEditor id={top.id} />; break
      case 'settings': content = <SettingsView page={top.page} />; break
      case 'archive': content = <ArchiveView />; break
      case 'done': content = <DoneView />; break
      case 'search': content = <SearchView initial={top.q} />; break
      case 'project': content = <ProjectView id={top.id} />; break
      case 'tags': content = <TagsView />; break
      case 'tasks': content = <CockpitView />; break
      case 'network': content = <NetworkView focus={top.focus} />; break
      case 'review': content = <ReviewView />; break
      case 'mail': content = <MailView />; break
      case 'jarvis': content = <JarvisView missions={top.missions} />; break
      case 'doc': content = <DocView id={top.id} page={top.page} />; break
    }
  } else {
    content = tab === 'cockpit' ? <DashboardView /> : tab === 'lists' ? <ProjectsView /> : tab === 'notes' ? <NotesView /> : <ResolutionsView />
  }
  const key = top ? `${top.kind}-${'id' in top ? top.id : 'page' in top ? top.page : ''}` : tab
  return <main key={key} className={`pb-nav min-h-dvh ${motion === 'push' ? 'anim-screen' : motion === 'pop' ? 'anim-back' : 'anim-fade'}`}><Guard name="écran" screen resetKey={key}><Suspense fallback={null}>{content}</Suspense></Guard></main>
}

function Shell() {
  const boot = useBoot()
  // V0.23 : ouvrir Jarvis depuis l'extérieur (notification, widget, raccourci iOS, bouton Action) :
  // ?jarvis=1 ou ?jarvis=clavier → la conversation, prête à écrire ; ?jarvis=micro → dictée tout de suite ;
  // ?capture=1 → la feuille de capture ; V0.31 : ?note=1 → une note vierge, prête à écrire
  const { setCaptureOpen, push } = useNav()
  // V0.24 : barre du bas et boutons flottants recollés au bas visible, même après le clavier
  useEffect(() => trackViewport(), [])
  // V0.40 : une fois l'accueil affiché, les autres écrans arrivent en arrière-plan
  useEffect(() => {
    if (!boot.ready) return
    prefetchScreens()
    // V0.40.1 : l'app s'affiche : les filets de secours (rechargement unique) sont réarmés pour la prochaine fois
    sessionStorage.removeItem('cockpit.rescued'); sessionStorage.removeItem('cockpit.chunkReload')
  }, [boot.ready])
  useEffect(() => {
    if (!boot.ready) return
    const go = () => {
      const u = new URL(location.href)
      const j = u.searchParams.get('jarvis')
      const c = u.searchParams.get('capture')
      const n = u.searchParams.get('note')
      // V0.49 : ?jarvis=1&dire=… : la phrase est déjà commencée (compte rendu après une réunion)
      const said = u.searchParams.get('dire') ?? undefined
      if (!j && !c && !n) return
      u.searchParams.delete('dire')
      u.searchParams.delete('jarvis')
      u.searchParams.delete('capture')
      u.searchParams.delete('note')
      history.replaceState(history.state, '', u.pathname + u.search + u.hash)
      if (n) push({ kind: 'note' })
      else if (c) setCaptureOpen(true)
      else openJarvis(/^(?:micro?|mic|voix|parler)$/i.test(j ?? '') ? { listen: true } : { keyboard: true, ...(said ? { prefill: said } : {}) })
    }
    go()
    // App déjà ouverte en arrière-plan : iOS la ramène au premier plan avec la nouvelle adresse
    window.addEventListener('popstate', go)
    window.addEventListener('focus', go)
    return () => { window.removeEventListener('popstate', go); window.removeEventListener('focus', go) }
  }, [boot.ready])
  if (boot.error) {
    return (
      <div className="safe-top p-6">
        <h1 className="title-xl">Stockage indisponible</h1>
        <p className="mt-3 text-ink-2">Le Cockpit n'arrive pas à ouvrir sa base locale ({boot.error}). En navigation privée, Safari bloque IndexedDB : ouvre l'app normalement.</p>
      </div>
    )
  }
  if (!boot.ready) return <div className="min-h-dvh bg-bg-0" />
  return (
    <>
      <Screens />
      <BottomNav />
      <Guard name="boutons flottants"><FloatingButtons /></Guard>
      <Guard name="retour par glissement"><EdgeSwipeBack /></Guard>
      <Guard name="Jarvis au travail"><JarvisWorking /></Guard>
      <Guard name="capture"><CaptureSheet /></Guard>
      <Guard name="annonces Jarvis"><JarvisAnnouncer /></Guard>
      <Guard name="proposition de Jarvis"><ProposalBanner /></Guard>
      <Guard name="conversation Jarvis"><JarvisChat /></Guard>
      <Guard name="palette"><CommandPalette /></Guard>
      <Guard name="focus"><FocusHost /></Guard>
      <UpdateBanner />
    </>
  )
}

export function App() {
  return (
    <PwaProvider>
      <NavProvider>
        <ToastProvider>
          <Shell />
        </ToastProvider>
      </NavProvider>
    </PwaProvider>
  )
}
