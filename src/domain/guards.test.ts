/** V1.04 : ce qui compte passe toujours par le même chemin. Un écran ajouté demain ne peut pas oublier le bon jour, ni le journal. */
import { describe, expect, it } from 'vitest'

const files = import.meta.glob<string>(['../**/*.ts', '../**/*.tsx', '!../**/*.test.ts', '!../**/bench/**'], { query: '?raw', import: 'default', eager: true })
const where = (pattern: RegExp, allowed: string[]) =>
  Object.entries(files).filter(([path, code]) => pattern.test(code) && !allowed.some((a) => path.endsWith(a))).map(([path]) => path)

describe('un seul chemin pour ce qui compte', () => {
  it('le code est bien lu', () => { expect(Object.keys(files).length).toBeGreaterThan(200) })

  it('les +1 se lisent par `entriesHere`, qui leur rend le jour où ils ont été notés', () => {
    // Lectures sans date : retirer un +1, l'annuler, copier et restaurer. Compter les lignes ne dépend pas du jour.
    expect(where(/\bresolutionEntries\.(?!count\()/, ['/entries.ts', '/actions/index.ts', '/jarvis/more.ts', '/lib/backup.ts'])).toEqual([])
  })

  it('le journal s’écrit par `logEvent`, qui garde le décalage de l’iPhone', () => {
    expect(where(/\bevents\.(?:add|put|bulkAdd|bulkPut)\(/, ['/actions/index.ts'])).toEqual([])
  })

  it('un élément de liste se coche par `setItemDone`, qui le note au journal', () => {
    expect(where(/listItems\.update\([^\n]*\bdone(?::|,| \})/, ['/actions/index.ts'])).toEqual([])
  })
})
