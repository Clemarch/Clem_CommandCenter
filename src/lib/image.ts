/** Compression locale d'une photo/screenshot (HEIC décodé par Safari) → JPEG ≤ 1600 px. */
export async function compressImage(file: Blob, maxSide = 1600, quality = 0.8): Promise<{ blob: Blob; width: number; height: number }> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image()
      i.onload = () => res(i)
      i.onerror = () => rej(new Error('Image illisible'))
      i.src = url
    })
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
    const width = Math.round(img.naturalWidth * scale)
    const height = Math.round(img.naturalHeight * scale)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas indisponible')
    ctx.drawImage(img, 0, 0, width, height)
    const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Compression impossible'))), 'image/jpeg', quality))
    // Libère la mémoire du canvas (important sur iOS)
    canvas.width = 0
    canvas.height = 0
    return { blob, width, height }
  } finally {
    URL.revokeObjectURL(url)
  }
}
