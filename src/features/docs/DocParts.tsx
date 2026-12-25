/** Petites pièces communes aux documents (V0.52) : vignette, badge, boutons. */
import { docType } from '../../domain/docRead'
import type { DocEntry } from '../../domain/docs'
import { IconNote, IconSpark } from '../../ui/icons'
import { Button } from '../../ui/primitives'
import { openJarvis } from '../jarvis/JarvisChat'

/** Une page miniature, avec la couleur du type en tête. */
export function DocThumb({ type, size = 44 }: { type: DocEntry['type']; size?: number }) {
  return (
    <span aria-hidden className="block shrink-0 rounded-md border border-line bg-white p-[5px] shadow-sm" style={{ width: size, height: Math.round(size * 1.3) }}>
      <span className="block h-[5px] w-2/3 rounded-sm" style={{ background: docType(type).color }} />
      {[100, 100, 60, 100, 80].map((w, i) => <span key={i} className="mt-[4px] block h-[2.5px] rounded-sm bg-[#d1d1d6]" style={{ width: `${w}%` }} />)}
    </span>
  )
}

const TONE = { soon: 'var(--c-lv2)', late: 'var(--c-lv3)', ok: 'var(--c-lv1)', info: 'var(--c-accent)' } as const
export function DocBadge({ badge }: { badge?: DocEntry['badge'] }) {
  if (!badge) return null
  const c = TONE[badge.tone]
  return <span className="num shrink-0 rounded-lg px-2 py-0.5 text-[12.5px] font-semibold" style={{ background: `color-mix(in srgb, ${c} 16%, transparent)`, color: `color-mix(in srgb, ${c} 72%, var(--c-ink-1))` }}>{badge.text}</span>
}

/** Les deux gestes d'un document, nommés en entier (V0.59.1) : ouvrir le fichier, ou en parler à Jarvis. */
export function DocActions({ doc, onOpen }: { doc: DocEntry; onOpen: () => void }) {
  const ask = () => openJarvis({ keyboard: true, ...(doc.noteId ? { page: { type: 'note', id: doc.noteId } } : doc.taskId ? { page: { type: 'task', id: doc.taskId } } : {}) })
  return (
    <div className="mt-3 flex gap-2">
      <Button className="flex-auto !gap-1.5 !px-2 text-[14.5px] whitespace-nowrap" onClick={onOpen}><IconNote width={17} height={17} />{doc.card.image ? 'Ouvrir l’image' : doc.card.file ? 'Ouvrir le fichier' : 'Ouvrir le PDF'}</Button>
      <Button variant="tinted" className="flex-auto !gap-1.5 !px-2 text-[14.5px] whitespace-nowrap" onClick={ask}><IconSpark width={17} height={17} />Demander à Jarvis</Button>
    </div>
  )
}
