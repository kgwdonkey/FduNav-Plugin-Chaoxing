import type {BackendContext, PluginClient, PluginServices, Result} from '@host/plugin-sdk'

type Methods = {
    'accounts.getState': PluginServices['accounts']['getState']
    'todos.list': PluginServices['todos']['list']
    'todos.save': PluginServices['todos']['save']
}

export interface SchoolClient {
    call<K extends keyof Methods>(operation: K, ...args: Parameters<Methods[K]>): ReturnType<Methods[K]>
    storage: Pick<PluginClient['storage'], 'get' | 'set' | 'delete'>
    secrets: Pick<PluginClient['secrets'], 'get' | 'set' | 'delete' | 'keys'>
    browser: {
        open(options: Parameters<PluginClient['browser']['open']>[0], signal?: AbortSignal): Promise<{sessionId: string}>
        waitForReturn?(id: string, url: string, signal: AbortSignal): Promise<void>
        close(id: string): Promise<void>
    }
    net: Pick<PluginClient['net'], 'fetch' | 'abort'>
}

export async function unwrap<T>(promise: Promise<Result<T>>): Promise<T> {
    const result = await promise
    if (!result.ok) throw new Error(result.error)
    return result.data
}

export async function bounded<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
    signal.throwIfAborted()
    let abort: () => void
    const aborted = new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, {once: true})
    })
    try {
        return await Promise.race([action(), aborted])
    } finally {
        signal.removeEventListener('abort', abort!)
    }
}

export function services(ctx: BackendContext): SchoolClient {
    const api: Methods = {
        'accounts.getState': () => bounded(AbortSignal.timeout(3500), ctx.host.accounts.getState),
        'todos.list': ctx.host.todos.list,
        'todos.save': ctx.host.todos.save
    }
    const {sessions, storage} = ctx
    const {secrets} = storage
    return {
        call<K extends keyof Methods>(operation: K, ...args: Parameters<Methods[K]>) {
            const invoke = api[operation] as (...params: Parameters<Methods[K]>) => ReturnType<Methods[K]>
            return invoke(...args)
        },
        storage: {
            get: <T>(key: string) => bounded(AbortSignal.timeout(3500), () => unwrap(storage.get<T>(key))),
            set: (key, value) => unwrap(storage.set(key, value)),
            delete: key => unwrap(storage.delete(key))
        },
        secrets: {
            get: key => unwrap(secrets.get(key)),
            set: (key, value) => unwrap(secrets.set(key, value)),
            delete: key => unwrap(secrets.delete(key)),
            keys: () => unwrap(secrets.keys())
        },
        browser: {
            async open(options, signal) {
                if (!signal || 'sessionId' in options) return unwrap(sessions.open(options))
                signal.throwIfAborted()
                const opening = unwrap(sessions.open(options))
                try {
                    return await bounded(signal, () => opening)
                } catch (error) {
                    if (signal.aborted) void opening.then(({sessionId}) => sessions.close(sessionId)).catch(() => undefined)
                    throw error
                }
            },
            waitForReturn: (id, url, signal) => bounded(signal, () => unwrap(sessions.waitForReturn(id, url))),
            close: id => unwrap(sessions.close(id))
        },
        net: {
            fetch: request => unwrap(sessions.fetch(request)),
            abort: id => unwrap(sessions.abort(id))
        }
    }
}
