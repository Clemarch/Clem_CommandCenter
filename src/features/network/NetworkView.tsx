import { useEffect, useState } from 'react'
import { db } from '../../db/schema'
import { useToast } from '../../ui/Toast'
import { useLiveQuery } from 'dexie-react-hooks'
import { useNav } from '../../app/nav'
import { Header, SectionTitle, Empty } from '../../ui/primitives'
import { acceptAttach, dropAttach, loadGraph, refreshAiLinks, type AiLinkState } from '../../domain/network'
import { neighbors, orphans, themes, TYPE_LABEL, type Graph, type GraphNode, type NodeKey, type NodeType } from '../../domain/rules/graph'
import { ItemChip, askJarvis } from '../jarvis/JarvisChat'

const COLOR: Record<NodeType, string> = { task: 'var(--c-accent)', note: '#af52de', resolution: '#34c759', project: '#ff9500', list: '#8e8e93' }

/** Un libellé du dessin sur deux lignes au plus, sinon les points voisins se recouvrent ; la liste juste dessous le donne en entier. */
function Lines({ x, text }: { x: number; text: string }) {
  const lines = text.split(/\s+/).reduce<string[]>((ls, w) => {
    const last = ls[ls.length - 1]
    return last !== undefined && last.length + w.length < 18 ? [...ls.slice(0, -1), `${last} ${w}`] : [...ls, w]
  }, [])
  return lines.slice(0, 2).map((l, i) => <tspan key={i} x={x} dy={i ? '1.15em' : 0}>{l}</tspan>)
}

/** Vue en étoile : l'objet au centre, ses voisins autour (plus le lien est fort, plus il est proche et épais). */
function EgoGraph({ g, center, onPick }: { g: Graph; center: GraphNode; onPick: (k: NodeKey) => void }) {
  const ns = neighbors(g, center.key, 10)
  const W = 340
  const H = 300
  const cx = W / 2
  const cy = H / 2
  const pos = new Map<NodeKey, { x: number; y: number }>([[center.key, { x: cx, y: cy }]])
  ns.forEach((n, i) => {
    const a = (i / ns.length) * Math.PI * 2 - Math.PI / 2
    const r = 70 + (1 - n.w) * 60
    pos.set(n.node.key, { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r })
  })
  // Liens entre voisins (le réseau, pas seulement l'étoile)
  const cross: Array<[NodeKey, NodeKey, number]> = []
  for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
    const e = g.adj.get(ns[i].node.key)?.get(ns[j].node.key)
    if (e) cross.push([ns[i].node.key, ns[j].node.key, e.w])
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Réseau autour de ${center.label}`}>
      {cross.map(([a, b, w]) => <line key={a + b} x1={pos.get(a)!.x} y1={pos.get(a)!.y} x2={pos.get(b)!.x} y2={pos.get(b)!.y} stroke="var(--c-ink-3)" strokeOpacity={0.25} strokeWidth={0.5 + w * 2} />)}
      {ns.map((n) => <line key={n.node.key} x1={cx} y1={cy} x2={pos.get(n.node.key)!.x} y2={pos.get(n.node.key)!.y} stroke={COLOR[n.node.type]} strokeOpacity={0.55} strokeWidth={0.8 + n.w * 4} />)}
      {ns.map((n) => {
        const p = pos.get(n.node.key)!
        return (
          <g key={n.node.key} onClick={() => onPick(n.node.key)} style={{ cursor: 'pointer' }}>
            <circle cx={p.x} cy={p.y} r={6 + n.node.weight * 8} fill={COLOR[n.node.type]} fillOpacity={n.node.dormant ? 0.35 : 0.9} />
            <text x={p.x} y={p.y + 22} textAnchor="middle" fontSize="10.5" fill="var(--c-ink-2)"><Lines x={p.x} text={n.node.label} /></text>
          </g>
        )
      })}
      <circle cx={cx} cy={cy} r={16} fill={COLOR[center.type]} />
      <text x={cx} y={cy + 32} textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--c-ink-1)"><Lines x={cx} text={center.label} /></text>
    </svg>
  )
}

export function NetworkView({ focus: initial }: { focus?: string }) {
  const { pop } = useNav()
  const [focus, setFocus] = useState<NodeKey | undefined>(initial as NodeKey | undefined)
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const g = useLiveQuery(() => loadGraph(), [])
  const ai = useLiveQuery(async () => (await db.meta.get('aiLinks'))?.value as AiLinkState | undefined, [])
  useEffect(() => { void refreshAiLinks() }, [])
  if (!g) return <Header title="Réseau" onBack={pop} />
  const findLinks = async () => {
    setBusy(true)
    try {
      const r = await refreshAiLinks({ force: true })
      toast.show(r ? `Jarvis a trouvé ${r.links.length} lien${r.links.length > 1 ? 's' : ''} de sens${r.attach.length ? ` et ${r.attach.length} rattachement${r.attach.length > 1 ? 's' : ''} à valider` : ''}` : 'IA indisponible (réglages › Jarvis IA)')
    } finally { setBusy(false) }
  }
  const center = focus ? g.nodes.get(focus) : undefined
  const edges = [...g.adj.values()].reduce((a, m) => a + m.size, 0) / 2
  const th = themes(g)
  const lonely = orphans(g)
  const item = (n: GraphNode, detail?: string) => ({ type: n.type, id: n.id, label: n.label, detail: detail ?? TYPE_LABEL[n.type] })
  return (
    <>
      <Header title="Réseau" kicker={`${g.nodes.size} objets · ${Math.round(edges)} liens`} onBack={center && !initial ? () => setFocus(undefined) : pop} />
      <div className="px-4 pb-6">
        {center ? (
          <>
            <div className="card p-2"><EgoGraph g={g} center={center} onPick={setFocus} /></div>
            <p className="mt-2 px-1 text-[12.5px] text-ink-3">Touche un point pour te déplacer dans le réseau. Plus un lien est fort, plus le point est proche et le trait épais. Couleurs : tâches bleu, notes violet, suivis vert, projets orange.</p>
            <SectionTitle>Liens de « {center.label} »</SectionTitle>
            <div className="space-y-1.5">
              <ItemChip it={item(center, 'ouvrir')} onGo={() => {}} />
              {neighbors(g, center.key, 12).map((n) => <ItemChip key={n.node.key} it={item(n.node, `${Math.round(n.w * 100)} % · ${n.reasons[0]}`)} onGo={() => {}} />)}
            </div>
            <button className="mt-4 w-full rounded-xl bg-accent/15 px-3 py-2.5 text-left text-[14.5px] font-semibold text-accent" onClick={() => void askJarvis(`Qu’est-ce que tu vois comme liens autour de « ${center.label} » ? Que devrais-je en faire ?`, { preferAi: true })}>Demander à Jarvis ce qu’il en pense</button>
          </>
        ) : (
          <>
            <p className="px-1 text-[14px] text-ink-2">Le Cockpit relie tout seul tes tâches, notes, suivis et projets : même projet, tags communs, mots en commun, tâche née d’une note, choses faites le même jour. Chaque lien a un poids ; Jarvis s’en sert pour répondre à tes questions.</p>
            <SectionTitle count={th.length}>Thèmes</SectionTitle>
            {th.length === 0 && <Empty>Pas encore assez de liens : ajoute des tags, des projets ou des notes.</Empty>}
            <div className="space-y-3">
              {th.map((t) => (
                <div key={t.keys[0]} className="card p-3">
                  <button className="flex w-full items-baseline justify-between text-left" onClick={() => setFocus(t.keys.find((k) => k.startsWith('project:') || k.startsWith('resolution:')) ?? t.keys[0])}>
                    <span className="text-[16px] font-semibold">{t.label}</span>
                    <span className="text-[12.5px] text-ink-3">{t.keys.length} objets ›</span>
                  </button>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {t.keys.slice(0, 8).map((k) => { const n = g.nodes.get(k)!; return <button key={k} onClick={() => setFocus(k)} className="rounded-2xl border border-line px-2.5 py-1 text-left text-[12.5px] wrap-anywhere" style={{ borderColor: COLOR[n.type] }}>{n.label}</button> })}
                  </div>
                </div>
              ))}
            </div>
            <SectionTitle>Liens trouvés par l’IA</SectionTitle>
            <p className="mb-2 px-1 text-[13px] text-ink-3">Une fois par jour, Jarvis lit les titres (et les débuts de notes si tu l’as permis) et relie ce qui va ensemble par le sens, même sans mot commun.{ai?.at ? ` Dernière fois : ${new Date(ai.at).toLocaleDateString('fr-FR', { weekday: 'long', hour: '2-digit', minute: '2-digit' })}, ${ai.links.length} lien${ai.links.length > 1 ? 's' : ''}.` : ''}</p>
            {(ai?.attach ?? []).filter((a) => g.nodes.has(a.item) && g.nodes.has(`project:${a.project}`)).map((a) => (
              <div key={a.item} className="card mb-2 p-3">
                <p className="text-[14px]">Rattacher « {g.nodes.get(a.item)!.label} » au projet <b>{g.nodes.get(`project:${a.project}`)!.label}</b> ?</p>
                <p className="text-[12.5px] text-ink-3">{a.why}</p>
                <div className="mt-2 flex gap-2">
                  <button className="rounded-full bg-accent px-3 py-1.5 text-[13.5px] font-semibold text-accent-ink" onClick={async () => { const u = await acceptAttach(a.item, a.project); toast.show('Rattaché au projet', { undo: u }) }}>Rattacher</button>
                  <button className="rounded-full bg-bg-3 px-3 py-1.5 text-[13.5px]" onClick={() => void dropAttach(a.item)}>Non</button>
                </div>
              </div>
            ))}
            <button disabled={busy} className="w-full rounded-xl bg-accent/15 px-3 py-2.5 text-left text-[14.5px] font-semibold text-accent disabled:opacity-50" onClick={() => void findLinks()}>{busy ? 'Jarvis cherche…' : 'Chercher des liens maintenant'}</button>
            {lonely.length > 0 && (
              <>
                <SectionTitle count={lonely.length}>Sans lien</SectionTitle>
                <p className="mb-2 px-1 text-[13px] text-ink-3">Importants mais isolés : un tag ou un projet les rattacherait au reste.</p>
                <div className="space-y-1.5">{lonely.map((n) => <ItemChip key={n.key} it={item(n)} onGo={() => {}} />)}</div>
              </>
            )}
          </>
        )}
      </div>
    </>
  )
}
