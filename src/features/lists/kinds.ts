import type { ListItemKind } from '../../db/types'

/** V0.28–0.29 : icône et nom de chaque type d'élément de liste. */
export const KIND_ICON: Record<ListItemKind, string> = { item: '•', link: '🔗', place: '📍', photo: '🖼️', note: '📝', idea: '💡', product: '🎁', video: '🎬', book: '📚', event: '📅', recipe: '🍲', contact: '👤', document: '📄', voice: '🎙️', music: '🎵' }
export const KIND_NAME: Record<ListItemKind, string> = { item: 'Élément', link: 'Lien', place: 'Lieu', photo: 'Photo', note: 'Note', idea: 'Idée', product: 'Produit', video: 'Vidéo', book: 'Livre', event: 'Événement', recipe: 'Recette', contact: 'Contact', document: 'Document', voice: 'Vocal', music: 'Musique' }
