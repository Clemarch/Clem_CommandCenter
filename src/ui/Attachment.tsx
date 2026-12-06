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
