import type {SchoolClient} from './services.ts'
import type {TodoInput} from '@host/shared/todos'
import {itemKey, type Homework} from './model.ts'
import {canSync} from './classification.ts'

function marker(item: Homework) {
    return '[学习通 ' + itemKey(item) + ']'
}

export function toTodo(item: Homework): TodoInput {
    const deadline = item.deadline && new Date(item.deadline)
    const pad = (value: number) => String(value).padStart(2, '0')
    return {
        title: (item.title + ' · ' + item.courseName).slice(0, 200),
        notes: marker(item) + '\n' + item.courseName.slice(0, 500),
        dueDate: deadline ? [deadline.getFullYear(), pad(deadline.getMonth() + 1), pad(deadline.getDate())].join('-') : '',
        dueTime: deadline ? pad(deadline.getHours()) + ':' + pad(deadline.getMinutes()) : '23:59',
        reminderMinutes: -1,
        completed: false
    }
}

export async function addTodos(client: Pick<SchoolClient, 'call'>, items: Homework[], handled: string[],
                               checkAccount: () => Promise<void>) {
    const marks = new Set(handled)
    const eligible = items.filter(item => canSync(item, marks))
    if (!eligible.length) return '没有可添加的未交作业。'
    const list = await client.call('todos.list')
    if (!list.ok) throw new Error('无法读取待办，请检查 FduNav 登录状态。')
    const existing = new Set(list.data.map(todo => todo.notes.split('\n', 1)[0]))
    let added = 0
    let expired = 0
    for (const item of eligible) {
        const name = marker(item)
        if (existing.has(name)) continue
        await checkAccount()
        if (!canSync(item, marks)) {
            expired++
            continue
        }
        const saved = await client.call('todos.save', toTodo(item))
        if (!saved.ok) throw new Error('已添加 ' + added + ' 项，后续添加失败。可再次同步，已有待办会跳过。')
        existing.add(name)
        added++
    }
    return '已添加 ' + added + ' 项待办，跳过已有的 ' + (eligible.length - added - expired) + ' 项' +
        (expired ? '，另有 ' + expired + ' 项在同步期间已逾期' : '') + '。'
}
