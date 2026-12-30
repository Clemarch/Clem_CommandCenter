import { useEffect, useRef, useState } from 'react'
import type { Project } from '../../db/types'
import { Sheet } from '../../ui/Sheet'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { setProjectCover } from '../../domain/actions'
import { coverQuery, downloadCover, searchCovers, type CoverHit } from '../../lib/covers'
import { compressImage } from '../../lib/image'

export function CoverSheet({ project, open, onClose }: { project: Project; open: boolean; onClose: () => void }) {
  const toast = useToast()
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<CoverHit[] | null>(null)
  const [state, setState] = useState<'idle' | 'search' | 'save'>('idle')
  const [error, setError] = useState<string>()
  const file = useRef<HTMLInputElement>(null)

  const run = async (query: string) => {
    if (!query.trim()) return
    setState('search'); setError(undefined)
    try { setHits(await searchCovers(query)) } catch (e) {
      setHits(null)
      setError(navigator.onLine ? `Recherche impossible : ${(e as Error).message}` : 'Pas de réseau : la recherche d’image a besoin d’internet. Tu peux choisir une photo de ta galerie.')
    } finally { setState('idle') }
  }

  useEffect(() => {
    if (!open) return
    const query = coverQuery(project.name)
    setQ(query); setHits(null); setError(undefined)
    run(query)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, project.id])

  const choose = async (h: CoverHit) => {
    setState('save')
    try {
      const img = await downloadCover(h)
      const undo = await setProjectCover(project.id, { ...img, credit: { label: h.credit, url: h.page } })
      onClose(); toast.show('Couverture ajoutée', { undo })
    } catch (e) { setError((e as Error).message) } finally { setState('idle') }
  }
  const fromLibrary = async (f?: File) => {
    if (!f) return
    setState('save')
    try {
      const img = await compressImage(f, 1200, 0.8)
      const undo = await setProjectCover(project.id, img)
      onClose(); toast.show('Couverture ajoutée', { undo })
    } catch (e) { setError((e as Error).message) } finally { setState('idle') }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Couverture du projet">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run(q) }}>
        <input className="field" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ex. Finlande plage" enterKeyHint="search" />
        <Button variant="primary" type="submit" disabled={state !== 'idle'}>Chercher</Button>
      </form>
      <p className="mt-1.5 px-1 text-[12.5px] text-ink-3">Photos libres de Wikimedia Commons, gratuites et sans compte. L’image choisie est gardée sur ton iPhone.</p>
      {error && <p className="mt-2 px-1 text-[13.5px] text-[#ff3b30]">{error}</p>}
      {state === 'search' && <p className="mt-3 px-1 text-[14px] text-ink-3">Recherche…</p>}
      {state === 'save' && <p className="mt-3 px-1 text-[14px] text-ink-3">Téléchargement…</p>}
      {hits && hits.length === 0 && state === 'idle' && <p className="mt-3 px-1 text-[14px] text-ink-3">Rien trouvé. Essaie un mot plus simple (« Finlande », « Tokyo », « montagne »).</p>}
      {hits && hits.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          {hits.map((h) => (
            <button key={h.page} type="button" disabled={state !== 'idle'} onClick={() => choose(h)} className="overflow-hidden rounded-xl border border-line bg-bg-3 text-left active:opacity-70">
              <img src={h.thumb} alt={h.title} loading="lazy" className="aspect-[4/3] w-full object-cover" />
              <span className="block wrap-anywhere px-2 py-1 text-[11px] text-ink-3">{h.credit}</span>
            </button>
          ))}
        </div>
      )}
      <div className="mt-4 grid grid-cols-2 gap-2 pb-2">
        <Button onClick={() => file.current?.click()} disabled={state !== 'idle'}>Choisir une photo</Button>
        {project.coverAttachmentId
          ? <Button variant="ghost" className="!text-[#ff3b30]" onClick={async () => { const undo = await setProjectCover(project.id, undefined); onClose(); toast.show('Couverture retirée', { undo }) }}>Retirer</Button>
          : <Button variant="ghost" onClick={onClose}>Annuler</Button>}
      </div>
      <input ref={file} type="file" accept="image/*" className="hidden" onChange={(e) => fromLibrary(e.target.files?.[0])} />
    </Sheet>
  )
}
