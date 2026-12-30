/** V0.35 : une couleur stable par projet (même projet, même couleur partout). */
const PALETTE = ['#ff9500', '#34c759', '#007aff', '#af52de', '#ff2d55', '#5ac8fa', '#ffcc00', '#a2845e', '#30b0c7', '#5856d6']
export function projectColor(id: string): string {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return PALETTE[h % PALETTE.length]
}
