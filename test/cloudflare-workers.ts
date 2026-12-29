// Stand-in for the `cloudflare:workers` module (see vitest.config.ts)
export const env = { FIREBASE_PROJECT_ID: 'test-project' }

export class DurableObject {}

// instead of sending through WebSockets, remember what was sent to whom
export const delivered: { to: string; message: any }[] = []

export const exports = {
  ChatUser: {
    getByName: (to: string) => ({
      createTicket: async () => 'test-ticket',
      deliver: async (message: any) => void delivered.push({ to, message }),
    }),
  },
}

export const waitUntil = (_promise: Promise<unknown>) => {}