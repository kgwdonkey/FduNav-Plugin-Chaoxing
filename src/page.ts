import type {Invoke} from './commands.ts'
import {initialState} from './cache.ts'
import {itemKey, type Homework} from './model.ts'
import {updates} from './updates.ts'
import {createView} from './view.ts'

export function failed() {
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

export function mount(invoke: Invoke) {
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
    let stream = updates(invoke, render, failed)
    let restart: number | undefined
    let closed = false
    const send: InvokeAction = (name, value) => stream.send(name, value)
    const resume = () => { if (!document.hidden && !document.querySelector('dialog[open]')) stream.resume() }
    window.addEventListener('focus', resume)
    const interval = window.setInterval(resume, 5 * 60_000)
    window.addEventListener('pagehide', () => {
        closed = true
        window.clearTimeout(restart)
        stream.stop()
        window.clearInterval(interval)
        window.removeEventListener('focus', resume)
    }, {once: true})
    void send('resume')
    return (ready: boolean) => {
        if (closed) return
        window.clearTimeout(restart)
        stream.stop()
        render({...initialState(), busy: 'save', message: '正在重新连接学习通…'})
        const recover = () => {
            if (closed) return
            stream = updates(invoke, render, failed)
            void send('poll', -1)
        }
        if (ready) recover()
        else restart = window.setTimeout(recover, 600)
    }
}

type InvokeAction = ReturnType<typeof updates>['send']
