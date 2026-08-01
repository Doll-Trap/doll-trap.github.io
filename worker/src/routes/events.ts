import { Hono } from 'hono'
import { dbFirst, dbAll, dbRun } from '../db'
import { authMiddleware } from '../middleware/auth'
import type { HonoEnv } from '../types'

export const eventsRouter = new Hono<HonoEnv>()

const SELECT_FIELDS = 'id, title, description, date, end_time, location, image_url, poster_urls, event_category, event_category AS category, link, kind, cover_photo_id, created_by, created_at, updated_at'

// Upload event poster (admin only)
eventsRouter.post('/upload-poster', authMiddleware, async (c) => {
  try {
    const formData = await c.req.formData()
    const file = formData.get('poster') as File | null
    if (!file) return c.json({ error: 'No file uploaded' }, 400)

    const allowedMimes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif']
    const allowedExts = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif']
    if (!allowedMimes.includes(file.type) && !allowedExts.some(e => file.name.toLowerCase().endsWith(e)))
      return c.json({ error: 'Invalid file type' }, 400)
    if (file.size > 20 * 1024 * 1024) return c.json({ error: 'File too large (max 20MB)' }, 400)

    const ext = file.name.includes('.') ? '.' + file.name.split('.').pop()!.toLowerCase() : ''
    const key = `posters/poster-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`
    await c.env.R2.put(key, await file.arrayBuffer(), {
      httpMetadata: { contentType: file.type },
    })

    const url = `${c.env.R2_PUBLIC_URL.replace(/\/$/, '')}/${key}`
    return c.json({ url })
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})

eventsRouter.get('/', async (c) => {
  try {
    const rows = await dbAll(c.env.DB,
      `SELECT ${SELECT_FIELDS} FROM events ORDER BY CASE WHEN kind='album' THEN 1 ELSE 0 END, date DESC NULLS LAST, created_at DESC`,
    )
    return c.json(rows)
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})

eventsRouter.get('/:id', async (c) => {
  try {
    const row = await dbFirst(c.env.DB, `SELECT ${SELECT_FIELDS} FROM events WHERE id = ?`, c.req.param('id'))
    if (!row) return c.json({ error: 'Event not found' }, 404)
    return c.json(row)
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})

eventsRouter.post('/', authMiddleware, async (c) => {
  try {
    const { title, description, date, end_time, location, image_url, poster_urls, category, event_category, link, kind } = await c.req.json<any>()
    const resolvedKind = kind === 'album' ? 'album' : 'event'
    const resolvedCategory = event_category ?? category ?? (resolvedKind === 'event' ? 'Live' : null)
    if (!title) return c.json({ error: 'Title required' }, 400)
    if (resolvedKind === 'event' && !date) return c.json({ error: 'Date required for events' }, 400)

    const me = c.get('user') as any
    const row = await dbFirst(c.env.DB,
      'INSERT INTO events (title,description,date,end_time,location,image_url,poster_urls,event_category,link,kind,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING *',
      title, description ?? null, date ?? null, end_time ?? null, location ?? null, image_url ?? null, poster_urls ?? null, resolvedCategory, link ?? null, resolvedKind, me.id,
    )
    return c.json(row, 201)
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})

eventsRouter.put('/:id', authMiddleware, async (c) => {
  try {
    const { title, description, date, end_time, location, image_url, poster_urls, category, event_category, link, kind } = await c.req.json<any>()
    const resolvedKind = kind === 'album' ? 'album' : 'event'
    const resolvedCategory = event_category ?? category ?? (resolvedKind === 'event' ? 'Live' : null)
    if (!title) return c.json({ error: 'Title required' }, 400)
    if (resolvedKind === 'event' && !date) return c.json({ error: 'Date required for events' }, 400)

    const row = await dbFirst(c.env.DB,
      'UPDATE events SET title=?,description=?,date=?,end_time=?,location=?,image_url=?,poster_urls=?,event_category=?,link=?,kind=?,updated_at=CURRENT_TIMESTAMP WHERE id=? RETURNING *',
      title, description ?? null, date ?? null, end_time ?? null, location ?? null, image_url ?? null, poster_urls ?? null, resolvedCategory, link ?? null, resolvedKind, c.req.param('id'),
    )
    if (!row) return c.json({ error: 'Event not found' }, 404)
    return c.json(row)
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})

eventsRouter.patch('/:id/cover', authMiddleware, async (c) => {
  try {
    const { photo_id } = await c.req.json<any>()
    const row = await dbFirst(c.env.DB,
      'UPDATE events SET cover_photo_id=?, updated_at=CURRENT_TIMESTAMP WHERE id=? RETURNING *',
      photo_id ?? null, c.req.param('id'),
    )
    if (!row) return c.json({ error: 'Event not found' }, 404)
    return c.json(row)
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})

eventsRouter.delete('/:id', authMiddleware, async (c) => {
  try {
    const id = c.req.param('id')
    // Clean up related records before deleting to avoid FK constraint errors
    await dbRun(c.env.DB, 'UPDATE photos SET event_id=NULL WHERE event_id=?', id)
    await dbRun(c.env.DB, 'UPDATE videos SET event_id=NULL WHERE event_id=?', id)
    await dbRun(c.env.DB, 'DELETE FROM member_saved_events WHERE event_id=?', id)
    await dbRun(c.env.DB, 'DELETE FROM member_checkins WHERE event_id=?', id)
    const row = await dbFirst(c.env.DB, 'DELETE FROM events WHERE id=? RETURNING *', id)
    if (!row) return c.json({ error: 'Event not found' }, 404)
    return c.json({ message: 'Event deleted', event: row })
  } catch (err: any) {
    return c.json({ error: err.message }, 500)
  }
})
