import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

/** Exécute scriptable/Cockpit Widget.js dans un faux Scriptable et rend les lignes affichées. */
const SCRIPT = readFileSync(new URL('../scriptable/Cockpit Widget.js', import.meta.url), 'utf8')
const files: Record<string, string> = {}
async function show(family: string, snap: object | null, param: string | null = null) {
  const lines: string[] = []
  let shown: { refreshAfterDate?: Date } = {}
  class Text { minimumScaleFactor = 1; font: unknown; textColor: unknown; lineLimit = 0; centerAlignText() {} }
  class ListWidget { url = ''; refreshAfterDate?: Date; setPadding() {} addText(t: string) { lines.push(t); return new Text() } addSpacer() {} }
  class Color { static dynamic() { return new Color() } static white() { return new Color() } }
  class Req { timeoutInterval = 60; async loadJSON() { if (!snap) throw new Error('offline'); return { entries: [{ text: JSON.stringify(snap) }] } } }
  const ctx = {
    ListWidget, Color, Request: Req, args: { widgetParameter: param }, config: { widgetFamily: family, runsInWidget: true },
    Font: new Proxy({}, { get: () => () => ({}) }), Keychain: { contains: () => true, get: () => 'x' },
    FileManager: { local: () => ({ documentsDirectory: () => '/d', joinPath: (a: string, b: string) => `${a}/${b}`, fileExists: (f: string) => f in files, readString: (f: string) => files[f], writeString: (f: string, s: string) => { files[f] = s } }) },
    Script: { setWidget: (w: typeof shown) => { shown = w }, complete() {} },
  }
  await vm.runInNewContext(`(async () => {${SCRIPT}\n})()`, ctx)
  return { lines, refresh: shown.refreshAfterDate }
}
const h = (n: number) => new Date(Date.now() + n * 3600_000).toISOString()
const snap = {
  at: h(-1), day: '2026-12-27', focus: [{ t: 'Focus' }], next: [{ h: '18:00', t: 'Dentiste', ev: 1, at: h(3) }], inbox: 0, late: 1, alerts: [], streaks: [],
  lock: [{ t: 'Retard', d: h(-2) }, { t: 'A' }, { t: 'B' }, { t: 'C' }, { t: 'Fil', f: h(-1), d: h(-1), k: 1 }, { t: 'Plus tard', f: h(0.1), d: h(9) }],
}

describe('Cockpit Widget V0.85 sur l’écran verrouillé', () => {
  it('3 lignes par widget, retards d’abord, sans agenda ni « plus tard »', async () => {
    const a = await show('accessoryRectangular', snap)
    expect(a.lines).toEqual(['! Retard', '↻ Fil', '○ A'])
    // Se rafraîchit quand « Plus tard » arrive à son heure (6 min), avant les 15 min habituelles
    expect(a.refresh!.getTime()).toBeLessThan(Date.now() + 7 * 60_000)
    expect((await show('accessoryRectangular', snap, '2')).lines).toEqual(['○ B', '○ C'])
    expect((await show('accessoryInline', snap)).lines).toEqual(['5 à faire · 2 en retard'])
  })
  it('sans réseau, la dernière liste reste ; liste vide et ancien résumé restent clairs', async () => {
    expect((await show('accessoryRectangular', null)).lines).toEqual(['! Retard', '↻ Fil', '○ A'])
    expect((await show('accessoryRectangular', { ...snap, lock: [] })).lines).toEqual(['Rien à faire ✓'])
    expect((await show('accessoryRectangular', { ...snap, lock: undefined })).lines).toEqual(['Ouvre le Cockpit une fois'])
  })
})
