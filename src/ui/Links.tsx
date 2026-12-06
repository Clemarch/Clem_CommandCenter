import { URL_RE, domainOf } from '../lib/text'

/** Affiche les liens trouvés dans un texte, cliquables. */
export function LinksIn({ text }: { text?: string }) {
  if (!text) return null
  const urls = [...new Set(text.match(new RegExp(URL_RE.source, 'gi')) ?? [])]
  if (urls.length === 0) return null
  return (
    <div className="flex flex-wrap gap-2">
      {urls.map((u) => (
        <a key={u} href={u} target="_blank" rel="noreferrer" className="rounded-full border border-line px-3 py-1.5 text-[13px] text-urg">↗ {domainOf(u)}</a>
      ))}
    </div>
  )
}
