import { Hono } from 'hono'
import { requireAuth } from './auth'
import { allVideos, findVideo, playlists } from './library'

const app = new Hono()

// every /api route needs a signed-in user
app.use('/api/*', requireAuth)

app.get('/api/videos', (c) => c.json(allVideos()))

app.get('/api/videos/:slug', (c) => {
  const video = findVideo(c.req.param('slug'))
  return video ? c.json(video) : c.json({ error: 'Video not found' }, 404)
})

app.get('/api/playlists', (c) => c.json(playlists))

app.get('/api/playlists/:slug', (c) => {
  const playlist = playlists.find((p) => p.slug === c.req.param('slug'))
  if (!playlist) return c.json({ error: 'Playlist not found' }, 404)

  // keep the playlist's order and skip any unknown slug
  const videos = playlist.videos.map(findVideo).filter((v) => v !== undefined)

  return c.json({ ...playlist, videos })
})

export default app