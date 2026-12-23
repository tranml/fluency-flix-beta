import { Hono } from 'hono'
import { requireAuth } from './auth'
import { allCategories, allVideos, findPlaylist, findVideo, playlists } from './library'
import cues from './data/cues.json'

const app = new Hono()

// every /api route needs a signed-in user
app.use('/api/*', requireAuth)

app.get('/api/videos', (c) => c.json(allVideos()))

app.get('/api/videos/:slug', (c) => {
  const video = findVideo(c.req.param('slug'))
  return video ? c.json(video) : c.json({ error: 'Video not found' }, 404)
})

app.get('/api/categories', (c) => c.json(allCategories()))

app.get('/api/playlists', (c) => c.json(playlists))

app.get('/api/playlists/:slug', (c) => {
  const playlist = findPlaylist(c.req.param('slug'))
  return playlist ? c.json(playlist) : c.json({ error: 'Playlist not found' }, 404)
})

app.get('/api/videos/:slug/cues', (c) =>
  c.json(cues.filter((cue) => cue.videoSlug === c.req.param('slug')))
)

export default app