import { compressImage } from './image'

/** Une image prête à montrer à l'IA : JPEG, assez grande pour se lire, assez légère pour partir vite (V0.76). */
export interface AiImage { type: string; data: string }

const SIDE = 1280
const RAW_MAX = 1_500_000

async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** null : image illisible ici, ou trop lourde ; le texte déjà lu suffira. */
export async function imageForAi(file: Blob): Promise<AiImage | null> {
  try {
    const small = typeof createImageBitmap === 'function' ? (await compressImage(file, SIDE, 0.72).catch(() => null))?.blob : undefined
    const blob = small ?? file
    return /^image\/(?:jpeg|png|webp|gif)$/.test(blob.type) && blob.size <= RAW_MAX ? { type: blob.type, data: await base64(blob) } : null
  } catch { return null }
}
