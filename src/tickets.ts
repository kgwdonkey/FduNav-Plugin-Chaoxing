const key = (ticket: string) => 'chaoxing.command.' + ticket
export const validTicket = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)

export async function authorize<T>(store: Storage, send: (ticket: string) => Promise<T>): Promise<T> {
    const ticket = crypto.randomUUID()
    store.setItem(key(ticket), String(Date.now() + 10000))
    try {
        return await send(ticket)
    } finally {
        store.removeItem(key(ticket))
    }
}

export function consume(store: Storage, ticket: unknown) {
    if (!validTicket(ticket)) return false
    const expires = Number(store.getItem(key(ticket)))
    store.removeItem(key(ticket))
    return Number.isFinite(expires) && expires > Date.now()
}
