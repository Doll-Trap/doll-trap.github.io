import { Hono } from 'hono'
import { dbFirst, dbAll } from '../db'
import { authMiddleware } from '../middleware/auth'
import type { HonoEnv } from '../types'

export const songsRouter = new Hono<HonoEnv>()

type Link = { platform: string; url: string }

const PLATFORMS: [RegExp, string][] = [
  [/open\.spotify\.com/, 'Spotify'],
  [/music\.apple\.com/, 'Apple Music'],
  [/music\.youtube\.com/, 'YouTube Music'],
  [/(youtube\.com|youtu\.be)/, 'YouTube'],
  [/music\.amazon\./, 'Amazon Music'],
  [/(tidal\.com|listen\.tidal)/, 'TIDAL'],
  [/deezer\.com/, 'Deezer'],
  [/soundcloud\.com/, 'SoundCloud'],
  [/kkbox\.com/, 'KKBOX'],
  [/music\.line\.me/, 'LINE MUSIC'],
  [/pandora\.com/, 'Pandora'],
  [/music\.163\.com/, 'NetEase Music'],
  [/y\.qq\.com/, 'QQ Music'],
]

function platformOf(url: string): string | null {
  for (const [re, name] of PLATFORMS) if (re.test(url)) return name
  return null
}

function decodeHtml(s: string) {
  return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

function metaContent(html: string, prop: string): string | null {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']`, 'i')
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`, 'i')
  const m = html.match(re) || html.match(re2)
  return m ? decodeHtml(m[1]) : null
}

async function lookupHyperFollow(url: string) {
  const res = await fetch(url, { headers: UA })
  if (!res.ok) throw new Error(`HyperFollow page returned ${res.status}`)
  const html = await res.text()
  const links: Link[] = []
  const seen = new Set<string>()
  for (const m of html.matchAll(/https?:\/\/[^"'\s<>\\]+/g)) {
    const href = decodeHtml(m[0])
    const platform = platformOf(href)
    if (!platform || seen.has(platform)) continue
    if (/\/(artist|user|channel)\//.test(href) && platform !== 'YouTube') continue
    seen.add(platform)
    links.push({ platform, url: href })
  }
  const ogTitle = metaContent(html, 'og:title') || ''
  const [artist, title] = ogTitle.includes(' - ') ? ogTitle.split(' - ', 2) : ['', ogTitle]
  return { title: title.trim(), artist: artist.trim(), cover_url: metaContent(html, 'og:image'), links }
}

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; PixipiBot/1.0)' }
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

async function searchApple(title: string, artist: string): Promise<any | null> {
  const res = await fetch(`https://itunes.apple.com/search?entity=song&limit=10&term=${encodeURIComponent(`${artist} ${title}`)}`)
  if (!res.ok) return null
  const { results = [] } = await res.json<any>()
  return results.find((r: any) => norm(r.trackName) === norm(title) && norm(r.artistName) === norm(artist)) ?? null
}

const appleUrl = (hit: any) => String(hit.trackViewUrl).replace(/[?&]uo=\d+/, '')

async function findDeezer(title: string, artist: string): Promise<string | null> {
  const res = await fetch(`https://api.deezer.com/search?q=${encodeURIComponent(`${artist} ${title}`)}`)
  if (!res.ok) return null
  const { data = [] } = await res.json<any>()
  const hit = data.find((r: any) => norm(r.title) === norm(title) && norm(r.artist?.name ?? '') === norm(artist))
  return hit?.link ?? null
}

// Chinese platforms often list a localized title in front (e.g. "梦境重联Re:Connect"), so match by containment
const titleMatches = (found: string, title: string) => norm(found).includes(norm(title))

async function findNetEase(title: string, artist: string): Promise<string | null> {
  const res = await fetch(`https://music.163.com/api/search/get?type=1&limit=10&s=${encodeURIComponent(`${artist} ${title}`)}`, {
    headers: { ...UA, Referer: 'https://music.163.com/' },
  })
  if (!res.ok) return null
  const songs = (await res.json<any>())?.result?.songs ?? []
  const hit = songs.find((s: any) => titleMatches(s.name, title) && (s.artists ?? []).some((a: any) => norm(a.name) === norm(artist)))
  return hit ? `https://music.163.com/#/song?id=${hit.id}` : null
}

async function findQQMusic(title: string, artist: string): Promise<string | null> {
  const res = await fetch(`https://c.y.qq.com/soso/fcgi-bin/client_search_cp?format=json&n=10&p=1&cr=1&w=${encodeURIComponent(`${artist} ${title}`)}`, {
    headers: { ...UA, Referer: 'https://y.qq.com/' },
  })
  if (!res.ok) return null
  const list = (await res.json<any>())?.data?.song?.list ?? []
  const hit = list.find((s: any) => titleMatches(s.songname ?? '', title) && (s.singer ?? []).some((a: any) => norm(a.name) === norm(artist)))
  return hit?.songmid ? `https://y.qq.com/n/ryqq/songDetail/${hit.songmid}` : null
}

async function searchOtherPlatforms(title: string, artist: string) {
  const [apple, youtube, deezer, netease, qq] = await Promise.all([
    searchApple(title, artist).catch(() => null),
    findYouTube(title, artist).catch(() => [] as Link[]),
    findDeezer(title, artist).catch(() => null),
    findNetEase(title, artist).catch(() => null),
    findQQMusic(title, artist).catch(() => null),
  ])
  const links: Link[] = []
  if (apple) links.push({ platform: 'Apple Music', url: appleUrl(apple) })
  links.push(...youtube)
  if (deezer) links.push({ platform: 'Deezer', url: deezer })
  if (netease) links.push({ platform: 'NetEase Music', url: netease })
  if (qq) links.push({ platform: 'QQ Music', url: qq })
  return { apple, links }
}

// Title + artist only (no Spotify link): Apple's catalog supplies cover art and release date
async function lookupByName(title: string, artist: string) {
  const { apple, links } = await searchOtherPlatforms(title, artist)
  return {
    title: apple?.trackName ?? title,
    artist: apple?.artistName ?? artist,
    cover_url: apple?.artworkUrl100 ? String(apple.artworkUrl100).replace(/\d+x\d+bb/, '600x600bb') : null,
    release_date: apple?.releaseDate ? String(apple.releaseDate).slice(0, 10) : null,
    links,
  }
}

// No keyless YouTube API: read the search page's embedded ytInitialData.
// The distributor-generated "<Artist> - Topic" upload is the YouTube Music track; an upload
// from the artist's own channel with the title in it is treated as the MV.
async function findYouTube(title: string, artist: string): Promise<Link[]> {
  const res = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(`${artist} ${title}`)}`, {
    headers: { ...UA, 'Accept-Language': 'en-US', Cookie: 'CONSENT=YES+1' },
  })
  if (!res.ok) return []
  const m = (await res.text()).match(/var ytInitialData = (\{.*?\});<\/script>/s)
  if (!m) return []
  const videos: { id: string; title: string; owner: string }[] = []
  const walk = (o: any) => {
    if (Array.isArray(o)) return o.forEach(walk)
    if (!o || typeof o !== 'object') return
    const v = o.videoRenderer
    if (v?.videoId) videos.push({
      id: v.videoId,
      title: (v.title?.runs ?? []).map((r: any) => r.text).join(''),
      owner: (v.ownerText?.runs ?? []).map((r: any) => r.text).join(''),
    })
    Object.values(o).forEach(walk)
  }
  try { walk(JSON.parse(m[1])) } catch { return [] }
  const links: Link[] = []
  const topic = videos.find(v => norm(v.owner) === norm(`${artist} - Topic`) && norm(v.title) === norm(title))
  if (topic) links.push({ platform: 'YouTube Music', url: `https://music.youtube.com/watch?v=${topic.id}` })
  const mv = videos.find(v => norm(v.owner) === norm(artist) && norm(v.title).includes(norm(title)))
  if (mv) links.push({ platform: 'YouTube', url: `https://www.youtube.com/watch?v=${mv.id}` })
  return links
}

// Spotify track page exposes title / artist / cover / release date in its meta tags
async function lookupSpotify(url: string) {
  const clean = url.split('?')[0]
  const res = await fetch(clean, { headers: UA })
  if (!res.ok) throw new Error(`Spotify returned ${res.status}`)
  const html = await res.text()
  const title = metaContent(html, 'og:title') ?? ''
  const artist = metaContent(html, 'music:musician_description')
    ?? (metaContent(html, 'og:description') ?? '').split(' · ')[0]
  const links: Link[] = [{ platform: 'Spotify', url: clean }]
  if (title && artist) {
    links.push(...(await searchOtherPlatforms(title, artist)).links)
  }
  return {
    title, artist,
    cover_url: metaContent(html, 'og:image'),
    release_date: metaContent(html, 'music:release_date'),
    links,
  }
}

function parseLinks(raw: unknown): Link[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((l: any) => l && typeof l.url === 'string' && /^https?:\/\//.test(l.url))
    .map((l: any) => ({ platform: String(l.platform || platformOf(l.url) || 'Listen'), url: l.url }))
}

type Credit = { role: string; name: string }

function parseCredits(raw: unknown): Credit[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((c: any) => ({ role: String(c?.role ?? '').trim().slice(0, 60), name: String(c?.name ?? '').trim().slice(0, 200) }))
    .filter(c => c.role && c.name)
}

function toSong(row: Record<string, unknown> | null) {
  if (!row) return row
  let links: Link[] = [], credits: Credit[] = []
  try { links = JSON.parse(String(row.links || '[]')) } catch {}
  try { credits = JSON.parse(String(row.credits || '[]')) } catch {}
  return { ...row, links, credits }
}

songsRouter.get('/', async (c) => {
  try {
    const rows = await dbAll(c.env.DB,
      'SELECT * FROM songs ORDER BY COALESCE(release_date, created_at) DESC, id DESC')
    return c.json(rows.map(toSong))
  } catch (err: any) { return c.json({ error: err.message }, 500) }
})

songsRouter.post('/lookup', authMiddleware, async (c) => {
  try {
    const { url, title, artist } = await c.req.json<any>()
    if (!url && title && artist) return c.json(await lookupByName(String(title), String(artist)))
    if (!url || !/^https?:\/\//.test(url)) return c.json({ error: 'Paste a link, or fill in title and artist' }, 400)
    if (/hyperfollow/i.test(url)) return c.json(await lookupHyperFollow(url))
    if (/open\.spotify\.com\/(intl-[a-z]+\/)?track\//.test(url)) return c.json(await lookupSpotify(url))
    return c.json({ error: 'Paste a Spotify track link or a DistroKid HyperFollow link' }, 400)
  } catch (err: any) { return c.json({ error: err.message }, 502) }
})

songsRouter.post('/', authMiddleware, async (c) => {
  try {
    const { title, artist, cover_url, release_date, links, source_url, description, credits } = await c.req.json<any>()
    if (!title) return c.json({ error: 'Title is required' }, 400)
    const row = await dbFirst(c.env.DB,
      'INSERT INTO songs (title,artist,cover_url,release_date,links,source_url,description,credits) VALUES (?,?,?,?,?,?,?,?) RETURNING *',
      title, artist || null, cover_url || null, release_date || null, JSON.stringify(parseLinks(links)), source_url || null,
      description || null, JSON.stringify(parseCredits(credits)),
    )
    return c.json(toSong(row), 201)
  } catch (err: any) { return c.json({ error: err.message }, 500) }
})

songsRouter.put('/:id', authMiddleware, async (c) => {
  try {
    const { title, artist, cover_url, release_date, links, source_url, description, credits } = await c.req.json<any>()
    if (!title) return c.json({ error: 'Title is required' }, 400)
    const row = await dbFirst(c.env.DB,
      'UPDATE songs SET title=?,artist=?,cover_url=?,release_date=?,links=?,source_url=?,description=?,credits=? WHERE id=? RETURNING *',
      title, artist || null, cover_url || null, release_date || null, JSON.stringify(parseLinks(links)), source_url || null,
      description || null, JSON.stringify(parseCredits(credits)), c.req.param('id'),
    )
    if (!row) return c.json({ error: 'Song not found' }, 404)
    return c.json(toSong(row))
  } catch (err: any) { return c.json({ error: err.message }, 500) }
})

songsRouter.delete('/:id', authMiddleware, async (c) => {
  try {
    const row = await dbFirst(c.env.DB, 'DELETE FROM songs WHERE id=? RETURNING id', c.req.param('id'))
    if (!row) return c.json({ error: 'Song not found' }, 404)
    return c.json({ message: 'Song deleted' })
  } catch (err: any) { return c.json({ error: err.message }, 500) }
})
