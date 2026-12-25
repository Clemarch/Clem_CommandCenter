/**
 * Le texte de n'importe quel document (V0.71), lu sur l'iPhone, hors ligne et sans IA : Word, Excel, PowerPoint,
 * OpenDocument, billet Wallet, calendrier, e-mail, tableur, texte. '' : format inconnu, le fichier est gardé quand même.
 */
import { unzip, type ZipEntry } from './unzip'

const extOf = (name: string) => /\.([a-z0-9]{2,8})$/i.exec(name)?.[1].toLowerCase() ?? ''

const MIMES: Record<string, string> = {
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation',
  pkpass: 'application/vnd.apple.pkpass', ics: 'text/calendar', eml: 'message/rfc822', csv: 'text/csv', tsv: 'text/tab-separated-values', md: 'text/markdown', txt: 'text/plain', rtf: 'application/rtf',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', html: 'text/html', htm: 'text/html',
}
/** Le type d'un fichier : le sien s'il est précis, sinon d'après son nom. */
export const mimeOf = (type: string, name: string): string => (type && !/octet-stream|^application\/zip$/i.test(type) ? type.split(';')[0].trim() : MIMES[extOf(name)] ?? (type || 'application/octet-stream'))
/** Le format à lire, d'après le nom, sinon le type. */
const formatOf = (type: string, name: string): string => { const e = extOf(name); return MIMES[e] ? e : Object.entries(MIMES).find(([, m]) => m === type.split(';')[0].trim().toLowerCase())?.[0] ?? '' }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (s: string) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, x, d, n) => (x || d ? String.fromCodePoint(parseInt(x ?? d, x ? 16 : 10)) : ENTITIES[n] ?? all))
const tidy = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[ \u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
const strip = (xml: string) => decode(xml.replace(/<[^>]+>/g, ''))

/** Texte d'un XML bureautique : paragraphes, tabulations et cellules gardés. */
const paragraphs = (xml: string) => strip(xml.replace(/<(?:w:tab|text:tab)\b[^>]*\/>/g, '\t').replace(/<(?:w:br|a:br|text:line-break)\b[^>]*\/>/g, '\n').replace(/<\/(?:w:tc|table:table-cell)>/g, ' | ').replace(/<\/(?:w:p|a:p|text:p|text:h|table:table-row|w:tr)>/g, '\n')).replace(/\n \| /g, ' | ')

const byNumber = (a: ZipEntry, b: ZipEntry) => Number(/(\d+)\.xml$/.exec(a.name)?.[1] ?? 0) - Number(/(\d+)\.xml$/.exec(b.name)?.[1] ?? 0)

async function sheets(files: ZipEntry[]): Promise<string> {
  const shared = await files.find((f) => f.name === 'xl/sharedStrings.xml')?.text() ?? ''
  const strings = [...shared.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => strip(m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')))
  // Une date est un nombre de jours : seul le style de la cellule le dit
  const styles = await files.find((f) => f.name === 'xl/styles.xml')?.text() ?? ''
  const custom = new Map([...styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)].map((m) => [Number(m[1]), m[2]]))
  const isDate = [...(/<cellXfs\b[\s\S]*?<\/cellXfs>/.exec(styles)?.[0] ?? '').matchAll(/<xf\b[^>]*numFmtId="(\d+)"/g)].map((m) => { const n = Number(m[1]); return (n >= 14 && n <= 22) || /[dy]/i.test((custom.get(n) ?? '').replace(/"[^"]*"|\[[^\]]*\]/g, '')) })
  const out: string[] = []
  for (const f of files.filter((x) => /^xl\/worksheets\/sheet\d+\.xml$/.test(x.name)).sort(byNumber)) {
    for (const row of (await f.text()).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [...row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map(([, attrs, body = '']) => {
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? ''
        if (/\bt="s"/.test(attrs)) return strings[Number(raw)] ?? ''
        if (/\bt="inlineStr"/.test(attrs)) return strip(body)
        if (raw && !/\bt="/.test(attrs) && isDate[Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? -1)]) return serialDate(Number(raw))
        return decode(raw)
      })
      if (cells.some((c) => c.trim())) out.push(cells.join(' | '))
    }
    out.push('')
  }
  return out.join('\n')
}
const p2 = (n: number) => String(n).padStart(2, '0')
function serialDate(n: number): string {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n * 1440) * 60_000)
  return `${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}${n % 1 ? ` ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}` : ''}`
}

const localStamp = (iso: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : iso }
/** Billet Wallet : ses champs (« Départ : 09:45 »), sans les données techniques. */
function pass(json: string): string {
  const p = JSON.parse(json) as Record<string, unknown>
  const kind = ['boardingPass', 'eventTicket', 'coupon', 'storeCard', 'generic'].find((k) => p[k])
  const fields = Object.values((kind ? p[kind] : {}) as Record<string, unknown>).flatMap((x) => (Array.isArray(x) ? x : [])) as Array<{ label?: string; value?: unknown }>
  return [
    kind === 'boardingPass' ? 'Carte d’embarquement' : kind === 'eventTicket' ? 'Billet' : '', String(p.organizationName ?? ''), String(p.description ?? ''),
    typeof p.relevantDate === 'string' ? `Date : ${localStamp(p.relevantDate)}` : '',
    ...fields.filter((f) => f.value !== undefined && f.value !== '').map((f) => `${f.label ? `${f.label} : ` : ''}${typeof f.value === 'string' ? localStamp(f.value) : String(f.value)}`),
  ].filter(Boolean).join('\n')
}

/** Calendrier : une ligne par événement, dates en clair (heure UTC ramenée à celle de l'iPhone). */
function calendar(ics: string): string {
  const get = (b: string, k: string) => new RegExp(`^${k}(?:;[^:\\n]*)?:(.*)$`, 'mi').exec(b)?.[1].trim().replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1') ?? ''
  const when = (s: string) => {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}(Z?))?/.exec(s)
    if (!m) return ''
    const d = m[6] ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])) : new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0))
    return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}${m[4] ? ` ${p2(d.getHours())}:${p2(d.getMinutes())}` : ''}`
  }
  return [...ics.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').matchAll(/BEGIN:VEVENT\n([\s\S]*?)END:VEVENT/g)].map(([, b]) => {
    const end = when(get(b, 'DTEND'))
    return [`${when(get(b, 'DTSTART'))}${/ /.test(end) ? ` - ${end.split(' ')[1]}` : ''} ${get(b, 'SUMMARY')}`, get(b, 'LOCATION'), get(b, 'DESCRIPTION')].filter(Boolean).join('\n')
  }).join('\n\n')
}

const html = (s: string) => strip(s.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(?:p|div|tr|li|h\d)>/gi, '\n').replace(/<\/t[dh]>/gi, ' | '))
const rtf = (s: string) => s.replace(/\{\\(?:fonttbl|colortbl|stylesheet|info|pict|\*)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, '').replace(/\\'([0-9a-f]{2})/gi, (_, h) => new TextDecoder('windows-1252').decode(new Uint8Array([parseInt(h, 16)]))).replace(/\\u(-?\d+)\s?\??/g, (_, n) => String.fromCharCode((Number(n) + 65536) % 65536)).replace(/\\(?:par|line)\b ?/g, '\n').replace(/\\tab\b ?/g, '\t').replace(/\\[a-z]+-?\d* ?/gi, '').replace(/[{}]/g, '')

export async function fileText(file: Blob, name: string): Promise<string> {
  const f = formatOf(file.type, name)
  if (f === 'pdf') return (await import('./pdf')).pdfToText(file)
  if (/^(?:docx|xlsx|pptx|od[tsp]|pkpass)$/.test(f)) {
    const files = await unzip(file)
    const one = async (n: string) => (await files.find((x) => x.name === n)?.text()) ?? ''
    if (f === 'xlsx') return tidy(await sheets(files))
    if (f === 'pkpass') return tidy(pass(await one('pass.json')))
    if (f === 'docx') return tidy(paragraphs(await one('word/document.xml')))
    if (f === 'pptx') return tidy((await Promise.all(files.filter((x) => /^ppt\/slides\/slide\d+\.xml$/.test(x.name)).sort(byNumber).map((x) => x.text()))).map(paragraphs).join('\n\n'))
    return tidy(paragraphs((await one('content.xml')).replace(/<office:(?:automatic-styles|font-face-decls)\b[\s\S]*?<\/office:(?:automatic-styles|font-face-decls)>/g, '')))
  }
  if (/^image\//.test(file.type) || (!f && !/^text\//.test(file.type))) return ''
  const raw = await file.text()
  if (f === 'ics') return tidy(calendar(raw))
  if (f === 'html' || f === 'htm') return tidy(html(raw))
  if (f === 'rtf') return tidy(rtf(raw))
  return tidy(raw)
}
