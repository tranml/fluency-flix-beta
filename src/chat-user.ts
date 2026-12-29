import { DurableObject } from 'cloudflare:workers'

const TICKET_LIFETIME = 30_000 // 30 seconds

// One of these exists for each user. It holds that user's open WebSockets.
export class ChatUser extends DurableObject<Env> {
    constructor(ctx: DurableObjectState, env: Env) {
        super(ctx, env)
        // answer "ping" with "pong" without waking this object up
        ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    }

    async createTicket() {
        // throw away old tickets that nobody used
        const tickets = await this.ctx.storage.list<number>({ prefix: 'ticket:' })
        const expired = [...tickets].filter(([, expires]) => expires < Date.now()).map(([key]) => key)
        await this.ctx.storage.delete(expired)

        const ticket = crypto.randomUUID()
        await this.ctx.storage.put(`ticket:${ticket}`, Date.now() + TICKET_LIFETIME)
        return ticket
    }

    // the browser wants to open a WebSocket
    async fetch(request: Request) {
        const key = `ticket:${new URL(request.url).searchParams.get('ticket')}`
        const expires = await this.ctx.storage.get<number>(key)
        await this.ctx.storage.delete(key) // a ticket works only once
        if (!expires || expires < Date.now()) return new Response('Bad ticket', { status: 403 })

        // a pair is like the two ends of a phone line: one for the browser, one for us
        const { 0: browserEnd, 1: ourEnd } = new WebSocketPair()
        this.ctx.acceptWebSocket(ourEnd)
        return new Response(null, { status: 101, webSocket: browserEnd })
    }

    // send a message to every tab this user has open
    async deliver(message: unknown) {
        const text = JSON.stringify(message)
        for (const socket of this.ctx.getWebSockets()) {
            try {
                socket.send(text)
            } catch {
                // this tab is closing; it will get the message when it reconnects
            }
        }
    }

    // browsers send messages through the API, so we ignore anything that arrives here
    async webSocketMessage() { }

    async webSocketClose(socket: WebSocket) {
        socket.close()
    }
}