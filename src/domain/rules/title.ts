/**
 * Titres de tâche « à l'essentiel » (V0.17) : « Pour fais-moi penser il faut absolument réserver le bateau »
 * devient « Réserver le bateau ». On retire les formules d'amorce (rappelle-moi de, il faut, n'oublie pas,
 * penser à, je dois…), les insistances (absolument, vraiment, stp) et la ponctuation de fin. Le contexte
 * ajouté par le Cockpit (« — Río Ica, jeu. 3 déc. ») est gardé tel quel.
 */

const LEADS: RegExp[] = [
  /^(?:pour\s+)?(?:fais|fait|faire|faites)[- ]?moi\s+penser\s+(?:à\s+|a\s+|de\s+|d['’]\s*|que\s+|qu['’]\s*)?/i,
  /^(?:pour\s+)?(?:rappelle|rappeler|rappelez)[- ]?moi\s+(?:de\s+|d['’]\s*|que\s+|qu['’]\s*)?/i,
  /^(?:pour\s+)?(?:n['’]\s*)?oublie\s+pas\s+(?:de\s+|d['’]\s*)?/i,
  /^(?:pour\s+)?ne\s+pas\s+oublier\s+(?:de\s+|d['’]\s*)?/i,
  // « il faut (absolument) réserver » : seulement devant un infinitif (« il faut que je rende » reste tel quel)
  /^(?:il\s+)?(?:faut|faudrait|faudra)\s+(?:absolument\s+|vraiment\s+)?(?=[\p{L}'’-]+(?:er|ir|re|oir)\b)/iu,
  /^(?:je\s+|j['’]\s*)(?:dois|devrais|vais|voudrais|veux|aimerais)\s+/i,
  /^(?:penser|pense|pensez)\s+(?:à\s+|a\s+)/i,
  /^(?:todo|to do|à faire|a faire|tâche|tache)\s*:\s*/i,
  /^(?:absolument|vraiment|surtout|aussi|bien|urgent\s*:?|important\s*:?)\s+/i,
]

const TAILS: RegExp[] = [
  /[\s,]+(?:s['’]il\s+te\s+pla[iî]t|stp|svp|please)\s*$/i,
  /[\s,]+(?:c['’]est\s+)?(?:tr[eè]s\s+)?(?:important|urgent)\s*$/i,
  /[\s,]+(?:absolument|vraiment|sans faute)\s*$/i,
  /\s*[!…]+\s*$/,
  // Un point final, sauf après une abréviation (« déc. », « ven. »)
  /(?<!\b\p{L}{1,4})\.+\s*$/u,
]

/** Titre court et direct, sans les formules d'amorce. Ne touche pas un titre déjà propre. */
export function essentialTitle(raw: string): string {
  let t = raw.replace(/\s+/g, ' ').trim()
  // Le contexte ajouté par le Cockpit (« — lieu, date ») reste à part
  const dash = t.search(/\s[—–]\s/)
  const ctx = dash > 0 ? t.slice(dash) : ''
  if (dash > 0) t = t.slice(0, dash)
  for (let guard = 0; guard < 6; guard++) {
    const before = t
    for (const re of LEADS) t = t.replace(re, '')
    if (t === before) break
  }
  for (const re of TAILS) t = t.replace(re, '')
  t = t.trim()
  if (t.length < 3) return raw.trim()
  return `${t[0].toLocaleUpperCase('fr')}${t.slice(1)}${ctx}`
}
