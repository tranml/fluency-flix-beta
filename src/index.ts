import { exports } from 'cloudflare:workers'
import { Hono } from 'hono'
import { requireAuth } from './auth'
import chat from './chat'
import { findTranscript } from './transcripts'
import { allCategories, allVideos, findPlaylist, findVideo, playlists } from './library'

const app = new Hono()

// every /api route needs a signed-in user
app.use('/api/*', requireAuth)

app.route('/api/chat', chat)

app.get('/api/videos', (c) => c.json(allVideos()))

app.get('/api/videos/:slug', (c) => {
  const video = findVideo(c.req.param('slug'))
  return video ? c.json(video) : c.json({ error: 'Video not found' }, 404)
})

app.get('/api/videos/:slug/cues', (c) => c.json(findTranscript(c.req.param('slug'))))

app.get('/api/categories', (c) => c.json(allCategories()))

app.get('/api/playlists', (c) => c.json(playlists))

app.get('/api/playlists/:slug', (c) => {
  const playlist = findPlaylist(c.req.param('slug'))
  return playlist ? c.json(playlist) : c.json({ error: 'Playlist not found' }, 404)
})

// not under /api, because a WebSocket can't send the login header; it uses a ticket
app.get('/chat-ws', (c) => {
  const user = c.req.query('user')
  if (!user || c.req.header('Upgrade') !== 'websocket') return c.text('Expected a WebSocket', 426)
  return exports.ChatUser.getByName(user).fetch(c.req.raw)
})

export { ChatUser } from './chat-user'
export default app