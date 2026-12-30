import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { db } from '../db/schema'
import { IconBack } from './icons'
import { Button } from './primitives'

/**
 * Lecteur de PDF plein écran, dans le Cockpit et hors ligne (pdf.js dessine chaque page).
 * V0.65 : un billet en image s'ouvre ici aussi (toucher pour agrandir).
 * `find` : un texte à chercher (« JEUDI 3 DÉCEMBRE ») pour ouvrir directement la bonne page.
 */
export function PdfViewer({ attachmentId, title, find, page: at, onClose }: { attachmentId: string; title?: string; find?: string; /** V0.72 : ouvre à cette page. */ page?: number; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [other, setOther] = useState<{ blob: Blob; name: string; text: string } | null>(null)
  const [state, setState] = useState<{ pages: number; done: number; error?: string }>({ pages: 0, done: 0 })

  useEffect(() => {
    let stop = false
    let closeDoc: (() => Promise<void>) | undefined
    const el = box.current!
    void (async () => {
      try {
        const att = await db.attachments.get(attachmentId)
        if (!att) throw new Error('Fichier introuvable sur cet iPhone : importe-le à nouveau.')
        if (/^image\//i.test(att.mime)) {
          const img = new Image()
          const url = URL.createObjectURL(att.blob)
          closeDoc = async () => URL.revokeObjectURL(url)
          img.alt = title ?? 'Image du document'
          img.className = 'mx-auto max-w-none rounded-lg'
          img.style.width = '100%'
          img.onclick = () => { img.style.width = img.style.width === '100%' ? '220%' : '100%' }
          img.onerror = () => { if (!stop) setState({ pages: 0, done: 0, error: 'Cette image ne peut pas s’afficher ici.' }) }
          img.src = url
          if (!stop) el.appendChild(img)
          return
        }
        // V0.71 : Word, tableur, billet Wallet… : le texte lu ici, et le fichier d'origine dans l'app qui sait l'ouvrir
        if (!/pdf/i.test(att.mime)) { if (!stop) setOther({ blob: att.blob, name: att.name ?? title ?? 'document', text: att.text ?? '' }); return }
        const { openPdf } = await import('../lib/pdf')
        const { doc, close } = await openPdf(att.blob)
        closeDoc = close
        if (stop) return
        setState({ pages: doc.numPages, done: 0 })
        const width = el.clientWidth || window.innerWidth
        const ratio = Math.min(window.devicePixelRatio || 1, 2.5)
        const needle = find ? find.toLocaleUpperCase('fr') : undefined
        let target: HTMLElement | null = null
        for (let i = 1; i <= doc.numPages && !stop; i++) {
          const page = await doc.getPage(i)
          const base = page.getViewport({ scale: 1 })
          const vp = page.getViewport({ scale: (width / base.width) * ratio })
          const canvas = document.createElement('canvas')
          canvas.width = Math.floor(vp.width)
          canvas.height = Math.floor(vp.height)
          canvas.style.width = '100%'
          canvas.style.display = 'block'
          canvas.className = 'mb-2 rounded-lg bg-white shadow-sm'
          canvas.dataset.page = String(i)
          el.appendChild(canvas)
          await page.render({ canvas, viewport: vp }).promise
          if (at === i) canvas.scrollIntoView({ block: 'start' })
          if (needle && !target) {
            const txt = (await page.getTextContent()).items.map((it) => ('str' in it ? it.str : '')).join(' ').toLocaleUpperCase('fr')
            if (txt.includes(needle)) { target = canvas; canvas.scrollIntoView({ block: 'start' }) }
          }
          setState((s) => ({ ...s, done: i }))
        }
      } catch (e) {
        if (!stop) setState((s) => ({ ...s, error: e instanceof Error ? e.message : 'Lecture du PDF impossible' }))
      }
    })()
    return () => { stop = true; el.replaceChildren(); void closeDoc?.() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachmentId, find, at])

  // Portail : une carte (flou d'arrière-plan) ne doit pas enfermer le lecteur plein écran
  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: 'var(--c-bg-0)' }} role="dialog" aria-label={title ?? 'PDF'}>
      <div className="flex items-center gap-2 px-3 pb-2" style={{ paddingTop: 'calc(var(--sat) + 8px)' }}>
        <button className="tap flex items-center gap-1 text-accent" onClick={onClose}><IconBack /> Fermer</button>
        <div className="flex-1 wrap-anywhere text-center text-[15px] font-semibold">{title ?? 'PDF'}</div>
        <div className="w-16 text-right text-[12.5px] text-ink-3 num">{state.pages ? `${state.done}/${state.pages}` : ''}</div>
      </div>
      {state.error && <p className="px-4 py-3 text-[14px] text-ink-2">{state.error}</p>}
      <div className="flex-1 overflow-auto px-2" style={{ paddingBottom: 'calc(var(--sab) + 16px)' }}>
        <div ref={box} />
        {other && (
          <div className="px-2">
            <Button variant="primary" className="w-full" onClick={() => void import('../lib/clipboard').then((m) => m.shareOrDownload(other.blob, other.name))}>Ouvrir dans une autre app</Button>
            <p className="mt-3 text-[15px] leading-relaxed whitespace-pre-wrap">{other.text || 'Le Cockpit ne sait pas lire ce format, mais le fichier est bien gardé.'}</p>
          </div>
        )}
        {!state.error && !other && state.done < state.pages && <p className="py-4 text-center text-[13px] text-ink-3">Chargement des pages…</p>}
      </div>
    </div>,
    document.body,
  )
}
