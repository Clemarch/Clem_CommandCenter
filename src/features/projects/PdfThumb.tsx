import { useEffect, useState } from 'react'
import { db } from '../../db/schema'

/** Première page déjà dessinée : gardée tant que l'app est ouverte. */
const cache = new Map<string, string>()
let queue: Promise<unknown> = Promise.resolve()

async function draw(id: string): Promise<string | undefined> {
  if (cache.has(id)) return cache.get(id)
  const att = await db.attachments.get(id)
  if (!att) return undefined
  const { openPdf } = await import('../../lib/pdf')
  const { doc, close } = await openPdf(att.blob)
  try {
    const page = await doc.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: 260 / base.width })
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(viewport.width)
    canvas.height = Math.floor(viewport.height)
    await page.render({ canvas, viewport }).promise
    const url = canvas.toDataURL('image/jpeg', 0.8)
    cache.set(id, url)
    return url
  } finally { await close() }
}

/** Vignette d'un PDF : sa première page, dessinée sur l'iPhone (une à la fois). Illisible : une page neutre. */
export function PdfThumb({ id }: { id: string }) {
  const [url, setUrl] = useState(() => cache.get(id))
  useEffect(() => {
    let stop = false
    if (cache.has(id)) { setUrl(cache.get(id)); return }
    queue = queue.then(() => (stop ? undefined : draw(id))).then((u) => { if (!stop && u) setUrl(u) }).catch(() => {})
    return () => { stop = true }
  }, [id])
  return (
    <span className="block h-[118px] overflow-hidden rounded-xl border border-line bg-white">
      {url ? <img src={url} alt="" className="w-full object-cover object-top" /> : (
        <span className="flex h-full flex-col gap-1.5 p-3" aria-hidden="true">
          <span className="h-9 rounded" style={{ background: 'var(--pj)', opacity: 0.35 }} />
          {[100, 100, 60].map((w, i) => <span key={i} className="h-1 bg-[#d5d5db]" style={{ width: `${w}%` }} />)}
        </span>
      )}
    </span>
  )
}
