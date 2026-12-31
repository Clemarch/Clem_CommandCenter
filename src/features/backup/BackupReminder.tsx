import { useLiveQuery } from 'dexie-react-hooks'
import { useNav } from '../../app/nav'
import { backupStatus } from '../../bridge/mediaBackup'

/** Rappel de sauvegarde (V0.58) : il ne se tait que si tout est vraiment copié, photos et PDF compris. V1.04 : et il dit quand la copie quotidienne ne part plus. */
export function BackupReminder({ className = '' }: { className?: string }) {
  const { push } = useNav()
  const s = useLiveQuery(() => backupStatus(), [])
  if (!s || (!s.late && (s.safe || s.young))) return null
  const files = `${s.missing} photo${s.missing > 1 ? 's' : ''} ou fichier${s.missing > 1 ? 's' : ''}`
  const text = s.late && s.failing ? `Pas de copie de tes données depuis ${s.failing.days} jours. ${s.failing.why}`
    : !s.auto || !s.missing ? 'Pense à une sauvegarde : tes données ne sont que sur cet iPhone'
      : s.error ? `${files} seulement sur cet iPhone (${s.error.toLowerCase()})` : `Copie en cours : ${files} encore à envoyer`
  return (
    <button onClick={() => push({ kind: 'settings', page: 'donnees' })} className={`card w-full px-4 py-3 text-left text-[13.5px] text-ink-2 ${className}`}>{text} →</button>
  )
}
