import type {Command, Invoke} from './commands.ts'
import type {ViewState} from './model.ts'

export function updates(invoke: Invoke, render: (state: ViewState) => void, failed: () => void) {
    const lifetime = new AbortController()
    let state: ViewState | undefined
    let revision = -1
    let sequence = 0
    let accepted = 0
    let attempts = 0
    let resuming = false
    const {signal} = lifetime
    let timer: ReturnType<typeof setTimeout> | undefined

    async function send(name: Command, value?: number | string) {
        if (signal.aborted || name === 'resume' && resuming) return
        if (name === 'resume') resuming = true
        const request = ++sequence
        try {
            const reply = await invoke(name, value, signal)
            if (signal.aborted || request < accepted && (!reply || reply.revision <= revision)) return
            accepted = Math.max(accepted, request)
            attempts = 0
            if (reply && (reply.revision >= revision || name === 'poll' && value === -1 && request === sequence)) {
                revision = reply.revision
                if ('state' in reply) state = reply.state
                else if (state) state = {...state, message: reply.message}
                if (state) render(state)
            }
            clearTimeout(timer)
            if (state?.busy) timer = setTimeout(() => void send('poll', revision), 250)
        } catch {
            if (signal.aborted || request !== sequence) return
            failed()
            clearTimeout(timer)
            if (++attempts <= 3) timer = setTimeout(() => void send('poll', -1), attempts * 1000)
        } finally {
            if (name === 'resume') resuming = false
        }
    }
    return {
        send,
        resume() {
            if (!state?.busy || attempts) void send('resume')
        },
        stop() {
            lifetime.abort()
            clearTimeout(timer)
        }
    }
}
