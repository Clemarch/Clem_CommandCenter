import type { ProjectLook } from '../../db/types'
import { headline, type PageData } from '../../domain/projectPage'
import { IconBack } from '../../ui/icons'
import { Cover, solid } from './scenes'

/** En-tête plein cadre : la couverture, le nom et où on en est en une ligne. */
export function ProjectHeader({ d, look, now, onBack, onMore, preview }: { d: PageData; look: ProjectLook; now: Date; onBack?: () => void; onMore?: () => void; preview?: boolean }) {
  const p = d.project
  const color = solid(p, !!d.trip)
  const round = 'flex h-11 w-11 items-center justify-center rounded-full bg-white text-[#1c1c1e] shadow-sm active:opacity-70'
  const Name = preview ? 'p' : 'h1'
  return (
    <header className="relative overflow-hidden" style={{ height: preview ? 250 : 'calc(var(--sat) + 250px)', background: color }}>
      <Cover p={p} trip={!!d.trip} className="absolute inset-0 h-full w-full" />
      <div className="absolute inset-x-0 bottom-0 h-[150px]" style={{ background: `linear-gradient(to top, ${color} 28%, color-mix(in srgb, ${color} 78%, transparent) 62%, transparent)` }} />
      {!preview && (
        <div className="absolute inset-x-3 flex justify-between" style={{ top: 'calc(var(--sat) + 8px)' }}>
          <button type="button" onClick={onBack} aria-label="Retour" className={round}><IconBack /></button>
          <button type="button" onClick={onMore} aria-label="Réglages du projet" className={round}><svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg></button>
        </div>
      )}
      <div className="absolute inset-x-5 bottom-9 text-white">
        <Name className="line-clamp-2 text-[32px] leading-[1.1] font-bold tracking-tight">{p.name}</Name>
        <p className="mt-0.5 text-[15px] font-medium">{headline(d, look, now)}</p>
        {!preview && p.coverCredit && p.coverAttachmentId && <a href={p.coverCredit.url} target="_blank" rel="noreferrer" className="mt-0.5 block truncate text-[11px] text-white/80">Photo : {p.coverCredit.label}</a>}
      </div>
    </header>
  )
}
