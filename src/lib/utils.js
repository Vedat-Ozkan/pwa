import { supabase } from './supabase.js'

export function fmtDate(iso) {
  if (!iso) return ''
  const [y, m, d] = iso.split('-')
  return `${m}-${d}-${y}`
}

export function randomId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  // Fallback for older Android WebViews that lack crypto.randomUUID
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16)
  })
}

// Photos with a storage path are served from private R2 via a signed-URL
// redirect (api/photos.js); older entries may only carry a url.
export function photoSrc(photo) {
  return photo.path ? `/api/photos?path=${encodeURIComponent(photo.path)}` : photo.url
}

export async function photosApi(body) {
  const { data: { session } } = await supabase.auth.getSession()
  const res = await fetch('/api/photos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`Photos API ${res.status}`)
  return res.json()
}

export function deleteWithUndo({ item, setItems, table, label, show }) {
  setItems(xs => xs.filter(x => x.id !== item.id))
  let undone = false
  show(label, {
    actionLabel: 'Undo',
    duration: 5000,
    onAction: () => { undone = true; setItems(xs => [item, ...xs]) },
    onTimeout: async () => {
      if (undone) return
      await supabase.from(table).delete().eq('id', item.id)
    },
  })
}
