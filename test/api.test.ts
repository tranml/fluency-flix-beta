import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import app from '../src/index'
import library from '../src/data/library.json'

const PROJECT = 'test-project'
const ISSUER = `https://securetoken.google.com/${PROJECT}`

let googleKey: CryptoKey
let otherKey: CryptoKey

type TokenOptions = { key?: CryptoKey; issuer?: string; audience?: string; subject?: string; expires?: string }

const makeToken = ({
  key = googleKey,
  issuer = ISSUER,
  audience = PROJECT,
  subject = 'user-1',
  expires = '1h',
}: TokenOptions = {}) =>
  new SignJWT({})
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(expires)
    .sign(key)

const get = (path: string, token?: string) =>
  app.request(path, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined)

const getSignedIn = async (path: string) => get(path, await makeToken())

beforeAll(async () => {
  const google = await generateKeyPair('RS256')
  googleKey = google.privateKey
  otherKey = (await generateKeyPair('RS256')).privateKey

  // Serve our own public key in place of Google's; tokens still go through real verification
  const jwk = { ...(await exportJWK(google.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' }
  vi.stubGlobal('fetch', async () => Response.json({ keys: [jwk] }))
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('auth', () => {
  it.each([
    '/api/videos',
    '/api/videos/34-br-pr-blends-1',
    '/api/videos/34-br-pr-blends-1/cues',
    '/api/categories',
    '/api/playlists',
    '/api/playlists/unit-34',
  ])('%s needs a signed-in user', async (path) => {
    const res = await get(path)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Please log in' })
  })

  it('accepts a valid token', async () => {
    expect((await getSignedIn('/api/videos')).status).toBe(200)
  })

  it.each<[string, () => TokenOptions]>([
    ['expired', () => ({ expires: '-1h' })],
    ['for another project', () => ({ audience: 'someone-else' })],
    ['from another issuer', () => ({ issuer: 'https://example.com' })],
    ['signed with the wrong key', () => ({ key: otherKey })],
    ['without a user ID', () => ({ subject: '' })],
  ])('rejects a token that is %s', async (_name, options) => {
    const res = await get('/api/videos', await makeToken(options()))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'Invalid or expired token' })
  })

  it('rejects a malformed token', async () => {
    expect((await get('/api/videos', 'not-a-token')).status).toBe(401)
  })
})

describe('videos', () => {
  it('lists every video', async () => {
    expect(await (await getSignedIn('/api/videos')).json()).toEqual(library.videos)
  })

  it('returns one video by slug', async () => {
    const res = await getSignedIn('/api/videos/34-br-pr-blends-1')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ slug: '34-br-pr-blends-1' })
  })

  it('returns 404 for an unknown video', async () => {
    const res = await getSignedIn('/api/videos/nope')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Video not found' })
  })

  it('returns the cues of a video', async () => {
    const cues: unknown[] = await (await getSignedIn('/api/videos/34-br-pr-blends-1/cues')).json()
    expect(cues[0]).toEqual({ start: 54.83, end: 57.23, text: "I'm Paul Gruber, and thank you for being" })
  })

  it('returns no cues when there is no transcript', async () => {
    const res = await getSignedIn('/api/videos/nope/cues')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([])
  })
})

describe('playlists and categories', () => {
  it('lists every playlist', async () => {
    expect(await (await getSignedIn('/api/playlists')).json()).toEqual(library.playlists)
  })

  it('returns a playlist with its videos in order', async () => {
    const playlist: { slug: string; videos: { slug: string }[] } = await (await getSignedIn('/api/playlists/unit-34')).json()
    expect(playlist.slug).toBe('unit-34')
    expect(playlist.videos.map((v) => v.slug)).toEqual(['34-br-pr-blends-1', '34-br-pr-blends-2'])
  })

  it('returns 404 for an unknown playlist', async () => {
    const res = await getSignedIn('/api/playlists/nope')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Playlist not found' })
  })

  it('returns categories with their playlists in order', async () => {
    const categories: { slug: string; playlists: { slug: string }[] }[] = await (
      await getSignedIn('/api/categories')
    ).json()
    const speaking = categories.find((c) => c.slug === 'speaking')
    expect(speaking?.playlists.map((p) => p.slug)).toEqual(['unit-34', 'pronunciation'])
  })
})
