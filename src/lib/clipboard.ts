/**
 * Copie un texte produit de façon asynchrone.
 * Safari iOS exige que l'écriture démarre pendant le geste utilisateur :
 * on passe donc une Promise à ClipboardItem (supporté par Safari) plutôt
 * que d'attendre le texte puis d'appeler writeText.
 */
export async function copyAsync(text: Promise<string>): Promise<void> {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      const blob = text.then((t) => new Blob([t], { type: 'text/plain' }))
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
      return
    } catch {
      /* on tente writeText ci-dessous */
    }
  }
  await navigator.clipboard.writeText(await text)
}

/** Partage un fichier via la feuille de partage iOS (→ Fichiers, iCloud Drive, AirDrop), sinon téléchargement. */
export async function shareOrDownload(blob: Blob, filename: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([blob], filename, { type: blob.type })
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename })
      return 'shared'
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled'
    }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
  return 'downloaded'
}
