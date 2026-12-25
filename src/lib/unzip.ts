/**
 * Lecture minimale d'une archive ZIP (V0.71) : Word, Excel, PowerPoint, OpenDocument et billets Wallet en sont.
 * Le navigateur sait déjà décompresser (DecompressionStream) : aucune bibliothèque à charger.
 */
const MAX_ENTRY = 40_000_000

export interface ZipEntry { name: string; text: () => Promise<string> }

export async function unzip(blob: Blob): Promise<ZipEntry[]> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const v = new DataView(bytes.buffer)
  // Le sommaire est à la fin : on cherche sa signature en remontant (un commentaire de 64 Ko peut la suivre)
  let end = bytes.length - 22
  while (end >= 0 && end > bytes.length - 65_600 && v.getUint32(end, true) !== 0x06054b50) end--
  if (end < 0 || v.getUint32(end, true) !== 0x06054b50) throw new Error('Fichier compressé illisible')
  const count = v.getUint16(end + 10, true)
  let p = v.getUint32(end + 16, true)
  const out: ZipEntry[] = []
  for (let i = 0; i < count && p + 46 <= bytes.length && v.getUint32(p, true) === 0x02014b50; i++) {
    const method = v.getUint16(p + 10, true)
    const packed = v.getUint32(p + 20, true)
    const size = v.getUint32(p + 24, true)
    const nameLen = v.getUint16(p + 28, true)
    const local = v.getUint32(p + 42, true)
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen))
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true)
    out.push({
      name,
      text: async () => {
        if (size > MAX_ENTRY) throw new Error('Contenu trop volumineux')
        const from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true)
        const data = bytes.slice(from, from + packed)
        if (method === 0) return new TextDecoder().decode(data)
        if (method !== 8) throw new Error('Compression inconnue')
        return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text()
      },
    })
  }
  return out
}
