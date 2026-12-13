import { NavProvider, useNav } from './nav'
import { ToastProvider } from '../ui/Toast'
import { BottomNav } from './BottomNav'
import { PwaProvider, UpdateBanner } from './pwa'
import { useBoot } from './lifecycle'
import { CockpitView } from '../features/cockpit/CockpitView'
import { ProjectsView } from '../features/projects/ProjectsView'
import { ListView } from '../features/lists/ListView'
import { NotesView } from '../features/notes/NotesView'
import { NoteEditor } from '../features/notes/NoteEditor'
import { ResolutionsView } from '../features/resolutions/ResolutionsView'
import { InboxView } from '../features/inbox/InboxView'
import { CaptureSheet } from '../features/inbox/CaptureSheet'
import { JarvisAnnouncer } from '../features/jarvis/JarvisBar'
import { JarvisChat, openJarvis } from '../features/jarvis/JarvisChat'
import { useEffect } from 'react'
import { trackViewport } from '../lib/viewport'
import { CommandPalette } from '../features/jarvis/CommandPalette'
import { TaskEditor } from '../features/cockpit/TaskEditor'
import { ArchiveView } from '../features/cockpit/ArchiveView'
import { TagsView } from '../features/settings/TagsView'
import { SettingsView } from '../features/settings/SettingsView'
import { SearchView } from '../features/search/SearchView'
import { ProjectView } from '../features/projects/ProjectView'
import { DashboardView } from '../features/dashboard/DashboardView'
import { NetworkView } from '../features/network/NetworkView'
import { ReviewView } from '../features/review/ReviewView'
import { MailView } from '../features/mail/MailView'
import { FocusHost } from '../features/focus/Focus'
import { EdgeSwipeBack, FloatingButtons, JarvisWorking } from './Floating'
import { Guard } from '../ui/Guard'

function Screens() {
  const { tab, stack } = useNav()
  const top = stack[stack.length - 1]
  let content
  if (top) {
    switch (top.kind) {
      case 'inbox': content = <InboxView />; break
      case 'list': content = <ListView id={top.id} />; break
      case 'note': content = <NoteEditor id={top.id} projectId={top.projectId} />; break
      case 'task': content = <TaskEditor id={top.id} />; break
      case 'settings': content = <SettingsView />; break
      case 'archive': content = <ArchiveView />; break
      case 'search': content = <SearchView initial={top.q} />; break
      case 'project': content = <ProjectView id={top.id} />; break
      case 'tags': content = <TagsView />; break
      case 'tasks': content = <CockpitView />; break
      case 'network': content = <NetworkView focus={top.focus} />; break
      case 'review': content = <ReviewView />; break
      case 'mail': content = <MailView />; break
    }
  } else {
    content = tab === 'cockpit' ? <DashboardView /> : tab === 'lists' ? <ProjectsView /> : tab === 'notes' ? <NotesView /> : <ResolutionsView />
  }
  const key = top ? `${top.kind}-${'id' in top ? top.id : ''}` : tab
  return <main key={key} className="pb-nav min-h-dvh anim-screen"><Guard name="écran" screen resetKey={key}>{content}</Guard></main>
}

function Shell() {
  const boot = useBoot()
  // V0.23 : ouvrir Jarvis depuis l'extérieur (notification, widget, raccourci iOS, bouton Action) :
  // ?jarvis=1 ou ?jarvis=clavier → la conversation, prête à écrire ; ?jarvis=micro → dictée tout de suite ;
  // ?capture=1 → la feuille de capture ; V0.31 : ?note=1 → une note vierge, prête à écrire
  const { setCaptureOpen, push } = useNav()
  // V0.24 : barre du bas et boutons flottants recollés au bas visible, même après le clavier
  useEffect(() => trackViewport(), [])
  useEffect(() => {
    if (!boot.ready) return
    const go = () => {
      const u = new URL(location.href)
      const j = u.searchParams.get('jarvis')
      const c = u.searchParams.get('capture')
      const n = u.searchParams.get('note')
      if (!j && !c && !n) return
      u.searchParams.delete('jarvis')
      u.searchParams.delete('capture')
      u.searchParams.delete('note')
      history.replaceState(history.state, '', u.pathname + u.search + u.hash)
      if (n) push({ kind: 'note' })
      else if (c) setCaptureOpen(true)
      else openJarvis(/^(?:micro?|mic|voix|parler)$/i.test(j ?? '') ? { listen: true } : { keyboard: true })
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
