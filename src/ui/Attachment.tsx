import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/schema'

export function useAttachmentUrl(id?: string): { url?: string; mime?: string } {
  const att = useLiveQuery(() => (id ? db.attachments.get(id) : undefined), [id])
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!att) return
    const u = URL.createObjectURL(att.blob)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [att])
  return { url, mime: att?.mime }
}

export function AttachmentView({ id, compact }: { id: string; compact?: boolean }) {
  const { url, mime } = useAttachmentUrl(id)
  if (!url) return null
  if (mime?.startsWith('image/')) {
    return <img src={url} alt="" className={`${compact ? 'h-16 w-16' : 'max-h-72 w-full'} rounded-lg border border-line object-cover`} />
  }
  if (mime?.startsWith('audio/')) return <audio src={url} controls className="w-full" preload="metadata" />
  return null
}

/** PDF joint (V0.23) : une carte avec son nom et sa taille ; « Ouvrir » le lit dans l'app. */
export function PdfCard({ id, onOpen, onInfo, onRemove }: { id: string; onOpen: () => void; /** V0.52 : sa fiche (type, dates, montant). */ onInfo?: () => void; onRemove?: () => void }) {
  const att = useLiveQuery(() => db.attachments.get(id), [id])
  if (!att) return null
  const kb = att.bytes / 1024
  return (
    <div className="card flex items-center gap-3 p-3">
      <button className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 text-left" onClick={onOpen}>
        <span className="grid h-11 w-9 shrink-0 place-items-center rounded-md bg-[color-mix(in_srgb,var(--c-lv3)_18%,transparent)] text-[11px] font-bold text-[var(--c-lv3)]">PDF</span>
        <span className="min-w-0">
          <span className="block wrap-anywhere text-[15px] font-medium">{att.name ?? 'Document PDF'}</span>
          <span className="num block text-[12.5px] text-ink-3">{kb > 1024 ? `${(kb / 1024).toFixed(1).replace('.', ',')} Mo` : `${Math.max(1, Math.round(kb))} Ko`} · toucher pour lire</span>
        </span>
      </button>
      {onInfo && <button className="tap px-2 text-[13.5px] font-semibold text-accent" onClick={onInfo} aria-label={`Fiche de ${att.name ?? 'ce PDF'}`}>Fiche</button>}
      {onRemove && <button className="tap px-2 text-[13.5px] text-ink-3" onClick={onRemove} aria-label={`Retirer ${att.name ?? 'le PDF'}`}>Retirer</button>}
    </div>
  )
}
