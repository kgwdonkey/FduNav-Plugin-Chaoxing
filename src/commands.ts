import {controller} from './controller.ts'
import {itemKey, type Actions, type ViewState} from './model.ts'
import type {SchoolClient} from './services.ts'

export type Command = keyof Actions | 'resume' | 'poll'
export type Reply = {revision: number; state: ViewState} | {revision: number; message: string} | null
export type Invoke = (name: Command, value: number | string | undefined, signal: AbortSignal) => Promise<Reply>

export function commands(client: SchoolClient) {
    let revision = 0
    let dataRevision = 0
    const app = controller(client, (_state, progressOnly) => {
        revision++
        if (!progressOnly) dataRevision = revision
    })
    async function invoke(name: unknown, value: unknown): Promise<Reply> {
        const {actions} = app
        if (name === 'resume') await app.resume()
        else if (name === 'poll') {
            if (value === -1) await app.restore()
            if (revision === value) return null
            if (typeof value === 'number' && value >= dataRevision && value < revision) return {revision, message: app.state.message}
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
        } else throw new Error('未知的学习通操作。')
        const items = app.state.items.map(item => ({...item, canOpen: !!item.url, url: null}))
        return {revision, state: {...app.state, items}}
    }
    return {invoke, dispose: app.dispose}
}
