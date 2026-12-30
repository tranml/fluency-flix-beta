import { env } from 'cloudflare:workers'
import { defineMiddleware } from 'hono/handler'
import { createRemoteJWKSet, jwtVerify } from 'jose'

// Google's public keys for Firebase ID tokens
const JWKS = createRemoteJWKSet(new URL(
    'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
))

// what requireAuth leaves behind for the routes: c.get('userId')
export type AuthEnv = { Variables: { userId: string } }

export const requireAuth = defineMiddleware<AuthEnv>(async (c, next) => {
    const header = c.req.header('Authorization')
    if (!header?.startsWith('Bearer ')) return c.json({ error: 'Please log in' }, 401)

    try {
        const { payload } = await jwtVerify(header.slice(7), JWKS, {
            algorithms: ['RS256'],
            issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
            audience: env.FIREBASE_PROJECT_ID,
        })
        if (!payload.sub) throw new Error('Token has no user ID')
        c.set('userId', payload.sub)
    } catch {
        return c.json({ error: 'Invalid or expired token' }, 401)
    }

    await next()
})