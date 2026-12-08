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
import { FocusHost } from '../features/focus/Focus'
import { EdgeSwipeBack, FloatingButtons, JarvisWorking } from './Floating'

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
    }
  } else {
    content = tab === 'cockpit' ? <DashboardView /> : tab === 'lists' ? <ProjectsView /> : tab === 'notes' ? <NotesView /> : <ResolutionsView />
  }
  return <main key={top ? `${top.kind}-${'id' in top ? top.id : ''}` : tab} className="pb-nav min-h-dvh anim-screen">{content}</main>
}

function Shell() {
  const boot = useBoot()
  // V0.23 : une notification touchée (briefing, digest, imprévu) ouvre la conversation de Jarvis
  useEffect(() => {
    if (!boot.ready) return
    const u = new URL(location.href)
    if (u.searchParams.get('jarvis') !== '1') return
    u.searchParams.delete('jarvis')
    history.replaceState(history.state, '', u.pathname + u.search + u.hash)
    openJarvis()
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
      <FloatingButtons />
      <EdgeSwipeBack />
      <JarvisWorking />
      <CaptureSheet />
      <JarvisAnnouncer />
      <JarvisChat />
      <CommandPalette />
      <FocusHost />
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
