import {isInboxRead, type Actions, type InboxCourse, type InboxMessage} from './model.ts'

const kinds = {course: '课程通知', homework: '作业通知', exam: '考试通知', activity: '课堂活动', other: '其他通知'}
const time = {timeZone: 'Asia/Shanghai', hourCycle: 'h23', timeStyle: 'short'} as const
const compact = new Intl.DateTimeFormat('zh-CN', {...time, dateStyle: 'short'})
const full = new Intl.DateTimeFormat('zh-CN', {...time, dateStyle: 'long'})

function readLabel(item: InboxMessage, detail = false) {
    if (item.localOnly) return '本地留存'
    if (item.read === true) return '平台已读'
    const platform = item.read === false ? '平台未读' : '平台状态未知'
    if (isInboxRead(item)) return detail ? '本地已读 · ' + platform : '本地已读'
    return platform
}

function origin(message: InboxMessage) {
    return message.source || '来源未提供'
}

function text(tag: string, value: string) {
    const node = document.createElement(tag)
    node.textContent = value
    return node
}

function updateOptions(select: HTMLSelectElement, label: string, entries: [string, string][]) {
    const options = select.options
    if (options.length === entries.length + 1 && entries.every(([key, name], index) =>
        options[index + 1].value === key && options[index + 1].textContent === name)) return false
    const previous = select.value
    select.replaceChildren(new Option(label, ''), ...entries.map(([key, name]) => new Option(name, key)))
    if (entries.some(([key]) => key === previous)) select.value = previous
    return true
}

export function createInboxView(panel: HTMLElement, actions: Pick<Actions, 'markRead' | 'toggleCourse'>) {
    const el = <T extends HTMLElement = HTMLElement>(id: string) => panel.querySelector<T>('#inbox' + id)!
    const search = el<HTMLInputElement>('Search')
    const course = el<HTMLSelectElement>('Course')
    const toggle = el<HTMLButtonElement>('ToggleCourse')
    const manage = el<HTMLButtonElement>('Manage')
    const manager = el<HTMLDialogElement>('Manager')
    const managerSearch = el<HTMLInputElement>('ManagerSearch')
    const mutedOnly = el<HTMLButtonElement>('MutedOnly')
    const courseList = el('CourseList')
    const source = el<HTMLSelectElement>('Source')
    const status = el<HTMLSelectElement>('Status')
    const list = el('List')
    const detail = el('Detail')
    const empty = el('Empty')
    const back = el('Back')
    let messages: InboxMessage[] = []
    let courses = new Map<string, InboxCourse>()
    let reading = new Set<string>()
    let changing = new Set<string>()
    let selected = ''
    let current: HTMLButtonElement | undefined
    let openedIndex = -1
    let noData = ''
    let otherStates = false

    function courseOf(item: InboxMessage) {
        return item.courseKey ? courses.get(item.courseKey) : undefined
    }

    function renderManager() {
        const focused = document.activeElement instanceof HTMLButtonElement && courseList.contains(document.activeElement)
            ? document.activeElement.dataset.course : undefined
        let replacement: HTMLButtonElement | undefined
        const query = managerSearch.value.trim().toLowerCase()
        const fragment = document.createDocumentFragment()
        for (const item of courses.values()) {
            if (mutedOnly.ariaPressed === 'true' && !item.muted || !item.name.toLowerCase().includes(query)) continue
            const row = document.createElement('div')
            const button = document.createElement('button')
            button.dataset.course = item.key
            button.disabled = changing.has(item.key)
            if (item.key === focused && !button.disabled) replacement = button
            button.textContent = item.muted ? '恢复接收' : '拒收'
            button.setAttribute('aria-label', button.textContent + ' ' + item.name)
            button.onclick = () => void actions.toggleCourse(item.key)
            row.toggleAttribute('data-muted', item.muted)
            row.append(text('span', item.name), button)
            fragment.append(row)
        }
        if (!fragment.childElementCount) fragment.append(text('p', query ? '没有符合条件的课程' : '暂无已拒收课程'))
        courseList.replaceChildren(fragment)
        if (focused) (replacement ?? managerSearch).focus({preventScroll: true})
    }

    manage.onclick = () => {
        managerSearch.value = ''
        mutedOnly.ariaPressed = 'false'
        renderManager()
        manager.showModal()
        managerSearch.focus()
    }
    managerSearch.oninput = renderManager
    mutedOnly.onclick = () => {
        mutedOnly.ariaPressed = String(mutedOnly.ariaPressed !== 'true')
        renderManager()
    }
    el('ManagerClose').onclick = () => manager.close()
    toggle.onclick = () => { if (course.value) void actions.toggleCourse(course.value) }
    el('MuteMessage').onclick = () => {
        const key = messages.find(item => item.id === selected)?.courseKey
        if (key && courses.has(key)) {
            course.value = key
            void actions.toggleCourse(key)
        }
    }

    function close() {
        panel.classList.remove('reading')
        detail.hidden = true
        current?.removeAttribute('aria-current')
        current = undefined
        selected = ''
        openedIndex = -1
        for (const field of ['Kind', 'Read', 'Title', 'Sender', 'CourseName', 'Origin', 'Time', 'Type', 'Content']) el(field).textContent = ''
        delete el('Read').dataset.status
    }

    function display(item: InboxMessage, button?: HTMLButtonElement) {
        current?.removeAttribute('aria-current')
        current = button
        button?.setAttribute('aria-current', 'true')
        if (selected !== item.id) detail.scrollTop = 0
        selected = item.id
        detail.hidden = false
        panel.classList.add('reading')
        el('Kind').textContent = kinds[item.kind]
        el('Read').textContent = reading.has(item.id) ? '正在本机保存' : readLabel(item, true)
        el('Read').dataset.status = isInboxRead(item) ? 'read' : 'unread'
        el('Title').textContent = item.title
        el('Sender').textContent = item.sender || '未提供'
        const related = courseOf(item)
        el('CourseLabel').hidden = el('RelatedCourse').hidden = !related
        el('CourseName').textContent = related?.name ?? ''
        el<HTMLButtonElement>('MuteMessage').disabled = !!related && changing.has(related.key)
        el('OriginLabel').hidden = el('Origin').hidden = !!related && (!item.source || related.name === item.source)
        el('Origin').textContent = origin(item)
        el('Time').textContent = item.sentAt ? full.format(new Date(item.sentAt)) + '（北京时间）' : '未知'
        el('Type').textContent = !item.content ? '通知列表未提供内容' : item.summary ? '内容摘要' : '通知内容'
        el('Content').textContent = item.content
    }

    function filter(changedByUser = false) {
        const chosen = courses.get(course.value)
        toggle.hidden = !chosen
        toggle.disabled = !chosen || changing.has(chosen.key)
        toggle.textContent = chosen?.muted ? '恢复接收' : '本机拒收'
        toggle.toggleAttribute('data-muted', !!chosen?.muted)
        const query = search.value.trim().toLowerCase()
        const matching = messages.filter(item => (!course.value || item.courseKey === course.value) &&
            (!source.value || origin(item) === source.value) && (!query ||
                [item.title, item.sender, item.source, courseOf(item)?.name ?? '', kinds[item.kind], item.content]
                    .some(s => s.toLowerCase().includes(query))))
        const visible = matching.filter(item => {
            if (status.value === 'unknown') return !item.localOnly && item.read === null
            if (status.value === 'read') return isInboxRead(item)
            if (status.value === 'unread') return !isInboxRead(item)
            return true
        })
        const fragment = document.createDocumentFragment()
        let selectedButton: HTMLButtonElement | undefined
        for (const [index, item] of visible.entries()) {
            const button = document.createElement('button')
            const state = text('span', readLabel(item))
            state.dataset.status = isInboxRead(item) ? 'read' : 'unread'
            button.append(text('span', item.sender || '发件人未知'),
                text('time', item.sentAt ? compact.format(new Date(item.sentAt)) : '时间未知'),
                text('strong', item.title), text('span', courseOf(item)?.name || item.source || kinds[item.kind]), state)
            button.onclick = () => {
                openedIndex = index
                display(item, button)
                back.focus({preventScroll: true})
                if (!item.localOnly) void actions.markRead(item.id)
            }
            if (item.id === selected) selectedButton = button
            fragment.append(button)
        }
        list.replaceChildren(fragment)
        const unread = visible.filter(item => !isInboxRead(item)).length
        const unknown = visible.filter(item => !item.localOnly && item.read === null).length
        el('Summary').textContent = [
            unread ? '未读 ' + unread : '',
            visible.length > unread ? '已读 ' + (visible.length - unread) : '',
            unknown ? '其中平台状态未知 ' + unknown : ''
        ].filter(Boolean).join(' · ')
        empty.hidden = !!visible.length
        empty.querySelector('p')!.textContent = chosen?.muted ? '该课程已在本机拒收，可恢复接收。' :
            !messages.length ? noData : matching.length && status.value === 'unread' ? '没有未读通知' : '没有符合条件的通知'
        el('Clear').hidden = !messages.length || !!chosen?.muted
        otherStates = !!matching.length
        el('Clear').textContent = otherStates ? '查看全部状态' : '清除筛选'
        const opened = (changedByUser ? visible : messages).find(item => item.id === selected)
        if (opened) display(opened, selectedButton)
        else close()
    }

    search.oninput = course.onchange = source.onchange = status.onchange = () => {
        list.scrollTop = 0
        filter(true)
    }
    el('Clear').onclick = () => {
        if (!otherStates) search.value = source.value = course.value = ''
        status.value = ''
        filter()
        search.focus()
    }
    back.onclick = () => {
        const target = current ?? list.querySelectorAll('button')[Math.min(openedIndex, list.childElementCount - 1)] ?? status
        close()
        target.focus()
    }

    return {
        show(items: InboxMessage[], choices: InboxCourse[], emptyMessage: string,
             readingIds: Set<string>, changingKeys: Set<string>) {
            messages = [...items].sort((a, b) => (b.sentAt ? Date.parse(b.sentAt) : 0) - (a.sentAt ? Date.parse(a.sentAt) : 0))
            courses = new Map(choices.map(item => [item.key, item]))
            reading = readingIds
            const pendingChanged = changing.size !== changingKeys.size || [...changing].some(key => !changingKeys.has(key))
            changing = changingKeys
            el('CourseControls').hidden = manage.hidden = !courses.size
            const count = choices.filter(item => item.muted).length
            manage.textContent = '管理本机拒收' + (count ? ' · ' + count : '')
            const changed = updateOptions(course, '全部课程', choices.map(item =>
                [item.key, item.name + (item.muted ? '（已拒收）' : '')]))
            if (!courses.size) manager.close()
            else if (manager.open && (changed || pendingChanged)) renderManager()
            noData = emptyMessage
            updateOptions(source, '全部来源', Array.from(new Set(items.map(origin)), name => [name, name]))
            search.disabled = source.disabled = status.disabled = !messages.length
            filter()
        },
        clear() {
            messages = []
            courses.clear()
            reading.clear()
            changing.clear()
            manager.close()
            managerSearch.value = ''
            courseList.replaceChildren()
            course.replaceChildren()
            close()
            search.value = ''
            status.value = 'unread'
            source.replaceChildren()
            list.replaceChildren()
            otherStates = false
            el('Summary').textContent = ''
            empty.hidden = true
        }
    }
}
