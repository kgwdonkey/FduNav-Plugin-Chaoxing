import {connectPlugin, type PluginClient} from '@host/plugin-sdk'
import {controller} from './controller.ts'
import {itemKey, type Actions, type Homework, type ViewState} from './model.ts'
import {createView} from './view.ts'

function background(client: PluginClient) {
    let revision = 0
    let dataRevision = 0
    const app = controller(client, (_state, progressOnly) => {
        revision++
        if (!progressOnly) dataRevision = revision
    })
    window.addEventListener('pagehide', app.dispose, {once: true})
    return async (name: unknown, value: unknown) => {
        const {actions} = app
        if (name === 'resume') await app.resume()
        else if (name === 'poll') {
            if (revision === value) return null
            if (typeof value === 'number' && value >= dataRevision) return {revision, message: app.state.message}
        } else if (name === 'markRead' && typeof value === 'string') await actions.markRead(value)
        else if (name === 'toggleCourse' && typeof value === 'string') await actions.toggleCourse(value)
        else if (name === 'read') actions.read(value === 'full')
        else if (name === 'setUrgentDays' && typeof value === 'number') actions.setUrgentDays(value)
        else if (name === 'syncTodos' && value === undefined) actions.syncTodos()
        else if (name === 'open' || name === 'toggleHandled' || name === 'syncTodos') {
            const item = app.state.items.find(row => itemKey(row) === value)
            if (item) actions[name](item)
        } else if (name === 'login' || name === 'cancel' || name === 'disconnect' || name === 'clear') {
            actions[name]()
        }
        return {revision, state: app.state}
    }
}

async function start() {
    let handle: ReturnType<typeof background>
    const client = await connectPlugin({commands: {homework: (name, value) => handle(name, value)}})
    if (client.surface === 'operations') {
        handle = background(client)
        client.ready()
        return
    }
    let revision = -1
    let state: ViewState | undefined
    let pending = false
    let timer: number | undefined
    let stopped = false
    async function send(name: keyof Actions | 'resume' | 'poll', value?: number | string) {
        try {
            const result = await client.runCommand<Awaited<ReturnType<typeof handle>>>('homework', name, value)
            if (stopped) return
            if (result && result.revision >= revision) {
                revision = result.revision
                if (result.state) state = result.state
                else if (state) state = {...state, message: result.message}
                if (state) {
                    pending = !!state.busy
                    render(state)
                }
            }
            window.clearTimeout(timer)
            if (pending) timer = window.setTimeout(() => void send('poll', revision), 250)
        } catch {
            if (stopped) return
            pending = false
            window.clearTimeout(timer)
            const feedback = document.getElementById('feedback')
            if (feedback) {
                document.querySelector('header')?.append(feedback)
                feedback.hidden = false
                feedback.classList.add('error')
                document.getElementById('progress')?.setAttribute('hidden', '')
            }
            const message = document.getElementById('message')
            if (message) message.textContent = '无法连接学习通同步服务，请重新打开插件。'
        }
    }
    const itemAction = (name: 'open' | 'toggleHandled' | 'syncTodos') =>
        (item?: Homework) => void send(name, item && itemKey(item))
    const render = createView(document.getElementById('app')!, {
        login: () => void send('login'), markRead: id => send('markRead', id),
        toggleCourse: key => send('toggleCourse', key),
        read: force => void send('read', force ? 'full' : undefined), cancel: () => void send('cancel'),
        disconnect: () => void send('disconnect'), clear: () => void send('clear'),
        setUrgentDays: days => void send('setUrgentDays', days), toggleHandled: itemAction('toggleHandled'),
        open: itemAction('open'), syncTodos: itemAction('syncTodos')
    })
    client.ready()
    const resume = () => { if (!document.hidden && !pending) void send('resume') }
    window.addEventListener('focus', resume)
    const interval = window.setInterval(resume, 5 * 60_000)
    window.addEventListener('pagehide', () => {
        stopped = true
        window.clearInterval(interval)
        window.clearTimeout(timer)
    }, {once: true})
    await send('resume')
    const theme = await client.call('accounts.getTheme')
    if (theme.ok && (theme.data === 'dark' || theme.data === 'light')) document.documentElement.style.colorScheme = theme.data
}

void start().catch(() => {
    const message = document.getElementById('message')
    if (message) message.textContent = '插件启动失败，请检查 FduNav 版本和授权后重试。'
})
