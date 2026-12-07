import { useEffect, useRef, useState } from 'react'
import { loadGraph } from '../../domain/network'
import { retrieve, TYPE_LABEL } from '../../domain/rules/graph'
import { isQuestionFor, type AnswerItem } from '../../domain/jarvis/answer'
import { runJarvis } from '../../domain/jarvis/run'
import { ItemChip, askJarvis } from './JarvisChat'
import { useJarvisToast } from './JarvisBar'

/**
 * ⌘K (ou Ctrl+K) sur ordinateur et iPad avec clavier : chercher dans tout le Cockpit (réseau pondéré)
 * ou taper une commande / une question pour Jarvis. Échap ferme.
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [items, setItems] = useState<AnswerItem[]>([])
  const input = useRef<HTMLInputElement>(null)
  const show = useJarvisToast()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o) }
      else if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => { if (open) { setQ(''); setItems([]); setTimeout(() => input.current?.focus(), 0) } }, [open])
  useEffect(() => {
    if (!open || q.trim().length < 2) { setItems([]); return }
    let live = true
    void loadGraph().then((g) => { if (live) setItems(retrieve(g, q, 8).map(({ node }) => ({ type: node.type, id: node.id, label: node.label, detail: node.dormant ? 'terminé' : TYPE_LABEL[node.type] }))) })
    return () => { live = false }
  }, [q, open])

  if (!open) return null
  const submit = async () => {
    const t = q.trim()
    if (!t) return
    setOpen(false)
    if (await isQuestionFor(t)) void askJarvis(t)
    else show(await runJarvis(t, { fallback: 'task' }))
  }
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-label="Recherche et commandes">
      <div className="absolute inset-0 anim-fade" style={{ background: 'var(--backdrop)' }} onClick={() => setOpen(false)} />
      <div className="relative w-full max-w-xl rounded-2xl bg-bg-0 p-3 shadow-2xl">
        <form onSubmit={(e) => { e.preventDefault(); void submit() }}>
          <input ref={input} className="field" placeholder="Chercher, ou une commande, ou une question…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Recherche et commandes" />
        </form>
        {q.trim() && <p className="mt-2 px-1 text-[12.5px] text-ink-3">Entrée : {q.trim().endsWith('?') ? 'demander à Jarvis' : 'exécuter avec Jarvis (sinon tâche)'}</p>}
        <div className="mt-2 max-h-[50vh] space-y-1.5 overflow-y-auto">
          {items.map((it) => <ItemChip key={it.type + it.id} it={it} onGo={() => setOpen(false)} />)}
        </div>
      </div>
    </div>
  )
}
