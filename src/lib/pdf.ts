/**
 * pdf.js, chargé seulement quand on ouvre ou importe un PDF (version « legacy » : plus sûre sur les iPhone
 * qui n'ont pas le dernier iOS). Tout se passe sur l'iPhone, hors ligne : rien n'est envoyé.
 */
import { pagesText, type PdfTextItem } from './pdfText'

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs')
let lib: Promise<PdfJs> | null = null

export function pdfjs(): Promise<PdfJs> {
  lib ??= (async () => {
    const m = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const worker = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')
    m.GlobalWorkerOptions.workerSrc = worker.default
    return m
  })()
  return lib
}

export async function openPdf(blob: Blob) {
  const m = await pdfjs()
  const task = m.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) })
  const doc = await task.promise
  return { doc, close: () => task.destroy() }
}

/** Texte du PDF, ligne par ligne (paragraphes et pages gardés), pour la lecture des carnets. */
export async function pdfToText(blob: Blob): Promise<string> {
  const { doc, close } = await openPdf(blob)
  const pages: PdfTextItem[][] = []
  for (let i = 1; i <= doc.numPages; i++) pages.push((await (await doc.getPage(i)).getTextContent()).items as PdfTextItem[])
  await close()
  return pagesText(pages)
}
