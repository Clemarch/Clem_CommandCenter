import { FICHE_KINDS, type Fiche, type Origin } from '../../domain/jarvis/fiche'
import type { KinLink } from '../../domain/jarvis/kin'
import { useNav } from '../../app/nav'
import { domainOf } from '../../lib/text'

const FROM: Record<Origin, string> = { lu: 'lu', deduit: 'déduit', web: 'web', toi: 'dit par toi' }
const HINT: Record<Origin, string> = { lu: 'écrit dans ce que tu as envoyé', deduit: 'conclu par Jarvis, à vérifier', web: 'trouvé sur le web', toi: 'dans ta réponse' }

/** V0.76 : ce que Jarvis a compris d'un contenu, et d'où vient chaque information. */
export function FicheCard({ fiche, onLeave }: { fiche: Fiche; /** Une feuille est ouverte : elle se ferme avant de montrer l'objet. */ onLeave?: () => void }) {
  const { push } = useNav()
  const open = (l: KinLink) => { onLeave?.(); push(l.type === 'listItem' ? { kind: 'list', id: l.listId! } : { kind: l.type, id: l.id }) }
  return (
    <section aria-label="Ce que Jarvis a compris" className="mb-2 rounded-2xl border border-line px-3.5 py-3">
      <p className="text-[12.5px] text-ink-3">{FICHE_KINDS[fiche.kind]}</p>
      {fiche.title && <p className="text-[16px] leading-snug font-semibold [overflow-wrap:anywhere]">{fiche.title}</p>}
      {fiche.why && <p className="mt-0.5 text-[14px] leading-snug text-ink-2">{fiche.why}</p>}
      {fiche.facts.length > 0 && (
        <dl className="mt-2 space-y-1.5 text-[14px] leading-snug">
          {fiche.facts.map((f, i) => (
            <div key={i} className="flex gap-2">
              <dt className="w-[74px] shrink-0 text-ink-3 [overflow-wrap:anywhere]">{f.label}</dt>
              <dd className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {f.value}{' '}
                {f.url
                  ? <a href={f.url} target="_blank" rel="noreferrer" className="text-[12px] whitespace-nowrap text-accent underline" aria-label={`trouvé sur le web : ${domainOf(f.url)}`}>{domainOf(f.url)}</a>
                  : <span title={HINT[f.from]} className={`text-[12px] whitespace-nowrap ${f.from === 'deduit' ? 'text-[color:var(--c-lv2)]' : 'text-ink-3'}`}>{FROM[f.from]}</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {!!fiche.links?.length && (
        <div className="mt-2.5 text-[14px] leading-snug">
          <p className="text-ink-3">Déjà gardé</p>
          <ul>
            {fiche.links.map((l) => (
              <li key={l.id}><button type="button" className="tap py-1 text-left text-accent [overflow-wrap:anywhere]" onClick={() => open(l)}>{l.label}{l.where && <span className="text-ink-3"> · {l.where}</span>}</button></li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
