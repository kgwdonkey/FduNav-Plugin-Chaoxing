import {connect, type Result} from '@host/plugin-sdk'
import type {Command, Reply} from './commands.ts'
import {failed, mount} from './page.ts'
import {bounded, unwrap} from './services.ts'
import {validTicket} from './tickets.ts'

async function connectPage() {
    const key = 'chaoxing.handshake-retry'
    let timer: number | undefined
    const stop = () => {
        window.clearTimeout(timer)
        window.removeEventListener('load', arm)
    }
    function arm() {
        timer = window.setTimeout(() => {
            if (window.parent === window || location.protocol !== 'fdunav-plugin:') return
            try {
                if (Number(sessionStorage.getItem(key)) > Date.now()) return failed()
                sessionStorage.setItem(key, String(Date.now() + 15000))
                location.reload()
            } catch {
                failed()
            }
        }, 2500)
    }
    const connected = connect()
    if (document.readyState === 'complete') arm()
    else window.addEventListener('load', arm, {once: true})
    window.addEventListener('pagehide', stop, {once: true})
    const ctx = await connected
    stop()
    try {
        sessionStorage.removeItem(key)
    } catch {
    }
    return ctx
}

async function start() {
    const ctx = await connectPage()
    const previous = ctx.router.current.path.slice('/view/'.length)
    const windowId = ctx.router.current.path.startsWith('/view/') && validTicket(previous) ? previous : crypto.randomUUID()
    let routed = windowId === previous
    const reset = mount(async (name, value, lifetime) => {
        const ticket = crypto.randomUUID()
        const setup = AbortSignal.any([lifetime, AbortSignal.timeout(2200)])
        if (!routed) {
            await bounded(setup, () => unwrap(ctx.router.replace('/view/' + windowId)))
            routed = true
        }
        await bounded(setup, () => unwrap(ctx.events.emit('chaoxing.authorize', {ticket, windowId})))
        setup.throwIfAborted()
        const timeout = name === 'resume' || name === 'poll' ? 2500 : 15000
        const signal = AbortSignal.any([lifetime, AbortSignal.timeout(timeout)])
        const backend = ctx.services.self<{
            homework(ticket: string, name: Command, value?: number | string): Promise<Result<Reply>>
        }>(signal)
        return bounded(signal, () => unwrap(backend.homework(ticket, name, value)))
    })
    ctx.events.on('host:account.changed', () => reset(false))
    ctx.events.on('host:backend.ready', () => reset(true))
}

void start().catch(failed)
