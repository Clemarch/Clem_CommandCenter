/**
 * V0.37.1 : « Dossiers de la boîte ». Chaque boîte nomme ses dossiers à sa façon (La Poste, Gmail, école…) :
 * tu choisis une fois où vont Spam, Corbeille et Archiver. Proposé à la première ouverture d'une boîte,
 * et dès qu'une action ne trouve pas son dossier. Une seule connexion à la boîte pour lire la liste.
 */
import { useEffect, useState } from 'react'
import { Sheet } from '../../ui/Sheet'
import { Button } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { boxFolders, saveBoxFolders, type BoxFolders, type FolderKind, type FolderMap } from '../../domain/mail'

const ROWS: Array<{ k: FolderKind; label: string; hint: string }> = [
  { k: 'junk', label: 'Spam', hint: 'Indésirables, Spam, Junk…' },
  { k: 'trash', label: 'Corbeille', hint: 'Corbeille, Trash, Éléments supprimés…' },
  { k: 'archive', label: 'Archiver', hint: 'Archives (créé s’il manque)' },
]

export function FolderMapSheet({ acc, onClose, onSaved }: { acc: string | null; onClose: () => void; onSaved?: () => void }) {
  const toast = useToast()
  const [data, setData] = useState<BoxFolders | null>(null)
  const [map, setMap] = useState<FolderMap>({ junk: '', trash: '', archive: '' })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!acc) return
    let live = true
    setData(null); setError('')
    boxFolders(acc)
      .then((d) => { if (!live) return; setData(d); setMap({ junk: d.map?.junk || d.guess.junk, trash: d.map?.trash || d.guess.trash, archive: d.map?.archive || d.guess.archive }) })
      .catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'Dossiers illisibles') })
    return () => { live = false }
  }, [acc])

  const save = async () => {
    if (!acc) return
    setSaving(true)
    try { await saveBoxFolders(acc, map); toast.show('Dossiers enregistrés : Spam, Corbeille et Archiver iront au bon endroit'); onSaved?.(); onClose() } catch (e) { toast.show(e instanceof Error ? e.message : 'Enregistrement impossible') } finally { setSaving(false) }
  }
  const choices = (data?.folders ?? []).filter((f) => !/^inbox$/i.test(f.name))
  return (
    <Sheet open={!!acc} onClose={onClose} title={`Dossiers de ${data?.box ?? 'la boîte'}`}>
      <div className="space-y-3 pb-2">
        <p className="px-1 text-[13.5px] text-ink-2">Où le Cockpit range-t-il les e-mails dans ta boîte ? Choisis une fois, il s’en souvient.</p>
        {!data && !error && <p className="px-1 text-[13.5px] text-ink-3">Lecture des dossiers de la boîte…</p>}
        {error && <p className="px-1 text-[13.5px] text-imp">{error}</p>}
        {data && ROWS.map((r) => (
          <label key={r.k} className="block rounded-xl bg-bg-2 p-3">
            <span className="flex items-baseline justify-between"><span className="text-[14.5px] font-semibold">{r.label}</span>{map[r.k] && map[r.k] === data.guess[r.k] && !data.map && <span className="text-[12px] text-accent">proposé</span>}</span>
            <select aria-label={`Dossier pour ${r.label}`} className="field mt-1.5" value={map[r.k]} onChange={(e) => setMap({ ...map, [r.k]: e.target.value })}>
              <option value="">{r.k === 'archive' ? 'Créer « Archives »' : '— choisir —'}</option>
              {choices.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}
            </select>
            <span className="mt-1 block text-[12px] text-ink-3">{r.hint}</span>
          </label>
        ))}
        {data && (
          <div className="flex gap-2">
            <Button className="flex-1" onClick={onClose}>Plus tard</Button>
            <Button variant="primary" className="flex-1" disabled={saving} onClick={() => void save()}>Enregistrer</Button>
          </div>
        )}
      </div>
    </Sheet>
  )
}
