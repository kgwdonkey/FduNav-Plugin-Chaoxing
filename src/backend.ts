import type {Activate, Result} from '@host/plugin-sdk'
import {commands, type Reply} from './commands.ts'
import {services} from './services.ts'
import {validTicket} from './tickets.ts'

export const activate: Activate = ctx => {
    const tickets = new Map<string, {windowId: string; expires: number}>()
    const account = services(ctx)
    let active: {windowId: string; app: ReturnType<typeof commands>} | undefined
    function reset() {
        tickets.clear()
        active?.app.dispose()
        active = undefined
    }
    const offAccount = ctx.events.on('host:account.changed', reset)
    const off = ctx.events.on<{ticket: string; windowId: string}>('chaoxing.authorize', message => {
        const now = performance.now()
        for (const [key, value] of tickets) if (value.expires <= now) tickets.delete(key)
        if (!validTicket(message?.ticket) || !validTicket(message.windowId) || tickets.size >= 32) return
        tickets.set(message.ticket, {windowId: message.windowId, expires: now + 10000})
    })
    ctx.services.expose({
        async homework(ticket: string, name: unknown, value: unknown, request?: {signal: AbortSignal}): Promise<Result<Reply>> {
            const grant = tickets.get(ticket)
            tickets.delete(ticket)
            if (!grant || grant.expires <= performance.now() || ctx.plugin.signal.aborted || request?.signal?.aborted) {
                return {ok: false, error: '请从学习通页面操作。'}
            }
            if (active?.windowId !== grant.windowId) {
                if (name !== 'resume' && !(name === 'poll' && value === -1)) {
                    return {ok: false, error: '学习通窗口已变化，请重新打开页面。'}
                }
                reset()
                active = {windowId: grant.windowId, app: commands(account)}
                name = 'resume'
            }
            const {app} = active
            const data = await app.invoke(name, value)
            if (app !== active?.app || ctx.plugin.signal.aborted) return {ok: false, error: '学习通页面已关闭。'}
            return {ok: true, data}
        }
    })
    return () => {
        off()
        offAccount()
        reset()
    }
}
