import { Hono } from 'hono'
import { cors } from 'hono/cors'
import videos from './data/videos.json'

const app = new Hono()

app.use('/api/*', cors({
  origin: ['http://127.0.0.1:3000', 'http://localhost:3000'],
}))

app.get('/', (c) => {
  return c.text('Hello Hono!')
})

// all videos
app.get('/api/videos', (c) => {
  return c.json(videos)
})

// one video by slug
app.get('/api/videos/:slug', (c) => {
  const video = videos.find((v) => v.slug === c.req.param('slug'))

  if (!video) {
    return c.json({ error: 'Video not found' }, 404)
  }

  return c.json(video)
})

export default app
