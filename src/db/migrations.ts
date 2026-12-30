/**
 * Migrations de données, en fonctions pures (testables, réutilisées par l'import de sauvegarde).
 * v1 → v2 : important/urgent (booléens) deviennent importance/urgence de 0 à 3.
 *   important = true → importance 2 (« importante »), sa source est conservée (un choix utilisateur reste un choix utilisateur) ;
 *   urgent = true → urgence 2 (« urgent »).
 */
export function migrateTaskV1(t: Record<string, unknown>): Record<string, unknown> {
  if (t.importance === undefined) {
    t.importance = t.important ? 2 : 0
    t.importanceSource = t.importantSource ?? 'rule'
  }
  if (t.urgency === undefined) {
    t.urgency = t.urgent ? 2 : 0
    t.urgencySource = t.urgentSource ?? 'rule'
  }
  delete t.important
  delete t.importantSource
  delete t.urgent
  delete t.urgentSource
  if (!t.kind) t.kind = 'task'
  if (!Array.isArray(t.tags)) t.tags = []
  return t
}

export function migrateNoteV1(n: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(n.tags)) n.tags = []
  return n
}
