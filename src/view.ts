import {canSync, courseKey, daysLeft, groupAssignments, sections} from './classification.ts'
import {createInboxView} from './inbox-view.ts'
import {createLearningView, learningNames} from './learning-view.ts'
import {isInboxMuted, isInboxRead, itemKey, type Actions, type Homework, type ViewState} from './model.ts'
import {scoreLabel} from './scores.ts'
import './styles.css'

const dateOptions = {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
} as const
const compact = new Intl.DateTimeFormat('zh-CN', dateOptions)
const full = new Intl.DateTimeFormat('zh-CN', {...dateOptions, year: 'numeric', month: 'long'})
const clock = new Intl.DateTimeFormat('zh-CN', {...dateOptions, month: undefined, day: undefined})

function timestamp(value: string | null, format = full) {
    return value ? format.format(new Date(value)) : '未知'
}

function deadlineLabel(item: Homework, now: number) {
    if (item.datesUnavailable) return '截止时间未核验'
    if (!item.deadline) return '截止时间未知'
    const days = daysLeft(item.deadline, now)
    if (days === 0 || days === 1) return (days === 0 ? '今天 ' : '明天 ') + timestamp(item.deadline, clock)
    return timestamp(item.deadline, compact)
}

function label(text: string, tag = 'span') {
    const node = document.createElement(tag)
    node.textContent = text
    return node
}

const names = {homework: '作业', ...learningNames, inbox: '收件箱'}
type Tab = keyof typeof names
const tabs = Object.keys(names) as Tab[]

function sameRows<T extends object>(current: T[], previous: T[]) {
    return current === previous || current.length === previous.length && current.every((item, index) => {
        const old = previous[index]
        if (old === item) return true
        const keys = Object.keys(item) as (keyof T)[]
        return keys.length === Object.keys(old).length && keys.every(key => item[key] === old[key])
    })
}

function emptyLabel(name: string, stamp: string | null, warning: string | undefined, syncing: boolean) {
    if (warning) return '暂时无法获取' + name
    if (stamp) return '本学期未查到' + name
    return syncing ? '正在同步' + name + '…' : name + '尚未同步'
}

export function createView(root: HTMLElement, actions: Actions): (state: ViewState) => void {
    function el<T extends HTMLElement = HTMLElement>(selector: string) {
        const node = root.querySelector<T>(selector)
        if (!node) throw new Error('缺少页面元素 ' + selector)
        return node
    }
    const main = el('main')
    const panel = el('#learning')
    const learning = createLearningView(panel)
    const inboxPanel = el('#inbox')
    const pendingReads = new Map<string, {value: boolean}>()
    const pendingCourses = new Map<string, {value: boolean}>()
    const inbox = createInboxView(inboxPanel, {
        markRead: id => track(pendingReads, id, true, () => actions.markRead(id)),
        toggleCourse: key => {
            const course = state.inboxCourses.find(item => item.key === key)
            if (course) track(pendingCourses, key, !course.muted, () => actions.toggleCourse(key))
        }
    })
    const list = el('#list')
    const search = el<HTMLInputElement>('#search')
    const course = el<HTMLSelectElement>('#course')
    const section = el<HTMLSelectElement>('#section')
    const options = el<HTMLDialogElement>('#options')
    const question = el<HTMLDialogElement>('#question')
    const urgentDays = el<HTMLSelectElement>('#urgentDays')
    const welcome = el('#welcome')
    const detail = el('#detail')
    const feedback = el('#feedback')
    const header = el('header')
    const receipt = el('#receipt')
    let receiptFor = ''
    const assignmentKeys = new WeakMap<Element, string>()
    let state: ViewState
    let selected: Homework | undefined
    let handled: Set<string>
    let current: HTMLButtonElement | undefined
    let active: Tab = 'homework'
    let lastLearning: {stamp: string | null, count: number, empty: string} | undefined

    for (const tab of tabs) {
        el('#tab-' + tab).onclick = () => {
            if (active === tab) return
            active = tab
            render(state, true)
        }
    }
    el('#views').onkeydown = event => {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        const index = tabs.findIndex(tab => event.target === el('#tab-' + tab))
        if (index < 0) return
        const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length :
            event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length :
                event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1
        if (next < 0) return
        event.preventDefault()
        const tab = el('#tab-' + tabs[next])
        tab.focus()
        tab.click()
    }
    root.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat ||
            event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
            event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement ||
            root.querySelector('dialog[open]')) return
        const back = active === 'inbox' ? el('#inboxBack') : el('#back')
        if (!back.checkVisibility()) return
        event.preventDefault()
        back.click()
    })
    for (const [id, name] of Object.entries(sections)) section.add(new Option(name, id))
    for (let i = 0; i <= 30; i++) urgentDays.add(new Option(i ? i + ' 天' : '截止当天', String(i)))

    function leaveInbox() {
        if (active !== 'inbox') return
        active = 'homework'
        render(state, true)
    }

    function track(changes: Map<string, {value: boolean}>, key: string, value: boolean, run: () => Promise<void> | void) {
        if (changes.has(key)) return
        const request = run()
        if (!request) return
        const change = {value}
        changes.set(key, change)
        renderInbox()
        const settle = () => {
            if (changes.get(key) !== change) return
            changes.delete(key)
            renderInbox()
        }
        void request.then(settle, settle)
    }

    function renderInbox() {
        const courses = state.inboxCourses.map(item => {
            const pending = pendingCourses.get(item.key)
            return pending ? {...item, muted: pending.value} : item
        })
        const messages = state.messages.filter(item => !isInboxMuted(item, courses))
            .map(item => pendingReads.has(item.id) && !isInboxRead(item) ? {...item, localRead: true} : item)
        const unread = messages.filter(item => !isInboxRead(item)).length
        const badge = el('#inboxBadge')
        badge.hidden = !unread
        badge.textContent = unread ? String(unread) : ''
        el('#tab-inbox').setAttribute('aria-label', '收件箱' + (unread ? '，' + unread + ' 条未读' : '') +
            (state.inboxWarning ? '，数据不完整' : ''))
        if (active !== 'inbox') return
        const empty = !state.connected ? '登录学习通后查看通知' : state.messages.length && !messages.length ? '通知来自已拒收的课程' :
            state.inboxWarning ? '暂时无法获取通知' : state.inboxSyncedAt ? '未查到通知' :
                state.busy === 'read' ? '正在同步通知…' : '收件箱尚未同步'
        inbox.show(messages, courses, empty, new Set(pendingReads.keys()), new Set(pendingCourses.keys()))
    }

    function resetSelection() {
        selected = current = undefined
        detail.hidden = true
        main.classList.remove('reading')
        for (const id of ['courseName', 'title', 'status', 'assigned', 'score', 'deadline', 'remaining']) {
            el('#' + id).textContent = ''
        }
        el('#handled').setAttribute('aria-pressed', 'false')
    }

    function showDetail(item: Homework, button: HTMLButtonElement, now: number) {
        if (feedback.parentElement === receipt && itemKey(item) !== receiptFor) feedback.hidden = true
        selected = item
        current?.removeAttribute('aria-current')
        current = button
        button.setAttribute('aria-current', 'true')
        detail.hidden = false
        el('#courseName').textContent = item.courseName
        el('#title').textContent = item.title
        el('#status').textContent = item.statusText
        el('#status').dataset.status = item.status
        el('#assigned').textContent = timestamp(item.assignedAt)
        const points = scoreLabel(item)
        el('#score').textContent = points
        el('#grade').hidden = points === '—'
        el('#due').hidden = points !== '—' && !item.deadline && !item.datesUnavailable
        el('#deadline').textContent = item.datesUnavailable ? '未核验' : timestamp(item.deadline)
        const remaining = el('#remaining')
        remaining.hidden = !!item.datesUnavailable || !item.deadline || item.status !== 'pending'
        if (item.deadline && !remaining.hidden) {
            const days = daysLeft(item.deadline, now)
            const late = Date.parse(item.deadline) <= now
            remaining.textContent = late ? '已逾期' : days === 0 ? '今天截止' : days === 1 ? '明天截止' : '剩余 ' + days + ' 天'
            remaining.className = late ? 'late' : days <= state.urgentDays ? 'soon' : ''
        }
        const marked = handled.has(itemKey(item))
        el('#handled').setAttribute('aria-pressed', String(marked))
        el('#handled span').textContent = marked ? '本地已处理' : '标记为本地已处理'
        el('#handled').hidden = item.status !== 'pending'
        el('#single').hidden = !canSync(item, handled, now)
        el('#open').hidden = !state.connected || !(item.url || item.canOpen)
    }

    function renderList() {
        const now = Date.now()
        const groups = groupAssignments(state.items, handled, now, state.urgentDays, {
            course: course.value, query: search.value, section: section.value
        })
        const previous = selected && itemKey(selected)
        const focus = document.activeElement && assignmentKeys.get(document.activeElement)
        let focusTarget: HTMLButtonElement | undefined
        const content = document.createDocumentFragment()
        let match: {item: Homework, button: HTMLButtonElement} | undefined
        for (const {section: id, rows} of groups) {
            const heading = label(sections[id], 'h3')
            heading.append(label(String(rows.length)))
            heading.className = id
            content.append(heading)
            for (const item of rows) {
                const button = document.createElement('button')
                button.append(label(item.title, 'strong'), label(item.courseName), label(deadlineLabel(item, now), 'time'))
                const id = itemKey(item)
                assignmentKeys.set(button, id)
                if (id === focus) focusTarget = button
                button.onclick = () => {
                    showDetail(item, button, Date.now())
                    main.classList.add('reading')
                    detail.scrollTop = 0
                    if (el('#back').checkVisibility()) el('#back').focus()
                }
                if (!match || id === previous) match = {item, button}
                content.append(button)
            }
        }
        list.replaceChildren(content)
        el('#sync').toggleAttribute('disabled', !!state.busy || !state.items.some(item => canSync(item, handled, now)))
        el('#empty').hidden = !!match
        if (match) {
            showDetail(match.item, match.button, now)
            if (focus) (focusTarget ?? current)?.focus({preventScroll: true})
        } else {
            resetSelection()
            el('#empty p').textContent = state.items.length ? '没有符合条件的作业'
                : emptyLabel('作业', state.syncedAt, state.warning, state.busy === 'read')
            el('#showAll').hidden = !state.items.length
        }
    }

    function confirm(title: string, body: string, action: () => void) {
        options.close()
        el('#prompt').textContent = title
        el('#consequence').textContent = body
        el('#confirm').onclick = () => {
            question.close()
            header.append(feedback)
            action()
        }
        question.showModal()
    }

    el('#settings').onclick = () => {
        urgentDays.value = String(state.urgentDays)
        options.showModal()
    }
    el('#save').onclick = () => {
        options.close()
        if (Number(urgentDays.value) !== state.urgentDays) {
            header.append(feedback)
            actions.setUrgentDays(Number(urgentDays.value))
        }
    }
    el('#close').onclick = () => options.close()
    el('#dismiss').onclick = () => question.close()
    el('#disconnect').onclick = () => confirm('断开学习通登录？', '关闭登录会话并清空收件箱，保留本机课程缓存。', () => {
        leaveInbox()
        actions.disconnect()
    })
    el('#clear').onclick = () => confirm('清理本机缓存？', '清除当前账号的课程缓存、作业处理标记、本地已读记录及通知留存副本。已添加的待办不变。', () => {
        leaveInbox()
        actions.clear()
    })
    el('#sync').onclick = () => confirm('批量同步到待办？',
        '同步全部课程中未逾期、未标记的未交作业，包含当前筛选范围以外的作业。', () => actions.syncTodos())
    el('#login').onclick = () => {
        leaveInbox()
        header.append(feedback)
        actions.login()
    }
    el('#read').onclick = event => {
        header.append(feedback)
        actions.read(event.shiftKey)
    }
    el('#cancel').onclick = () => {
        leaveInbox()
        actions.cancel()
    }

    function itemAction(action: (item: Homework) => void) {
        return () => {
            if (!selected) return
            receiptFor = itemKey(selected)
            receipt.append(feedback)
            action(selected)
        }
    }
    el('#handled').onclick = itemAction(actions.toggleHandled)
    el('#open').onclick = itemAction(actions.open)
    el('#single').onclick = itemAction(actions.syncTodos)
    el('#back').onclick = () => {
        main.classList.remove('reading')
        current?.focus()
    }
    el('#showAll').onclick = () => {
        search.value = course.value = ''
        section.value = 'all'
        renderList()
        search.focus()
    }
    search.oninput = course.onchange = section.onchange = () => {
        list.scrollTop = 0
        renderList()
    }
    function refreshTime() {
        if (!document.hidden && !main.hidden && !state.busy) renderList()
    }
    const timer = window.setInterval(refreshTime, 60_000)
    document.addEventListener('visibilitychange', refreshTime)
    window.addEventListener('pagehide', () => {
        pendingReads.clear()
        pendingCourses.clear()
        inbox.clear()
        window.clearInterval(timer)
        document.removeEventListener('visibilitychange', refreshTime)
    }, {once: true})

    function render(value: ViewState, switching = false) {
        const previousState = state
        state = value.connected && value.busy !== 'login' ? value :
            {...value, messages: [], inboxCourses: [], inboxSyncedAt: null, inboxWarning: undefined}
        const videos = state.learning.reduce((sum, item) => sum + Number(item.kind === 'video'), 0)
        const sources = {
            homework: {count: state.items.length, stamp: state.syncedAt, warning: state.warning},
            exam: {count: state.exams.length, stamp: state.examSyncedAt, warning: state.examWarning},
            video: {count: videos, stamp: state.learningSyncedAt, warning: state.learningWarning},
            quiz: {count: state.learning.length - videos, stamp: state.learningSyncedAt, warning: state.learningWarning},
            inbox: {count: state.messages.length, stamp: state.inboxSyncedAt, warning: state.inboxWarning}
        }
        const cached = state.knowledgeCount > 0 || state.inboxCourses.length > 0 ||
            tabs.some(tab => sources[tab].stamp || sources[tab].count || sources[tab].warning)
        if (!state.connected || !cached || state.busy === 'login') {
            pendingReads.clear()
            pendingCourses.clear()
        }
        if (!cached) active = 'homework'
        const {count, stamp, warning} = sources[active]
        const syncing = state.busy === 'login' || state.busy === 'read'
        const retry = state.error || !!warning && (active === 'homework' || !stamp)
        root.classList.toggle('start', !cached)
        el('#warning').hidden = !warning
        el('#warning span').textContent = warning || ''
        el('#statsSummary').hidden = !state.statsSummary
        el('#statsSummary').textContent = state.statsSummary ?? ''
        let message = state.message === warning ? '' : state.message
        if (!message && state.busy === 'login') message = '请在学习通窗口完成登录，随后自动同步。'
        if (!message && state.busy === 'read') message = '正在同步本学期课程…'
        if (!message && !cached) message = state.connected ? '已连接学习通，可以刷新本学期课程。'
            : '查看作业、考试、学习进度和收件箱。'
        if ((!cached || syncing || !state.connected) && feedback.parentElement !== header) header.append(feedback)
        feedback.hidden = !message || feedback.parentElement === receipt && (!selected || itemKey(selected) !== receiptFor)
        el('#message').textContent = message
        feedback.classList.toggle('error', state.error)
        el('#progress').toggleAttribute('hidden', !syncing)
        el('#views').hidden = !cached
        for (const tab of tabs) {
            const button = el('#tab-' + tab)
            const source = sources[tab]
            const total = source.count || (source.stamp && !source.warning ? 0 : '—')
            button.setAttribute('aria-pressed', String(tab === active))
            button.toggleAttribute('data-warning', !!source.warning)
            if (tab === 'inbox') continue
            button.querySelector('span')!.textContent = String(total)
            button.setAttribute('aria-label', names[tab] + ' ' + total + (source.warning ? '，数据不完整' : ''))
        }
        const learningTab = active === 'video' || active === 'quiz'
        const learningPending = learningTab && !stamp && state.busy === 'read'
        const showKnowledge = learningTab && (stamp || state.knowledgeCount > 0)
        const knowledge = showKnowledge ? '本学期已检测 ' + state.knowledgeCount + ' 个知识点' +
            (state.lockedCount > 0 ? '（' + state.lockedCount + ' 个未开放）' : '') : ''
        const context = active === 'inbox' ? ['学习通收件箱'] : [state.semester, state.courseCount ? state.courseCount + ' 门课' : '']
        el('#summary').textContent = cached ? [...context,
            stamp ? '上次同步 ' + timestamp(stamp, compact) : learningPending ? '同步中' : ''].filter(Boolean).join(' · ') : ''
        if (knowledge) el('#summary').append(label(knowledge))
        for (const button of root.querySelectorAll<HTMLButtonElement>('header button, #detail button')) {
            button.disabled = !!state.busy && button.id !== 'back' && button.id !== 'cancel'
        }
        for (const id of ['save', 'clear', 'disconnect', 'confirm']) {
            el<HTMLButtonElement>('#' + id).disabled = !!state.busy
        }
        el('#login').hidden = syncing || (state.connected && !retry)
        el('#login').classList.toggle('primary', !state.connected)
        el('#login span').textContent = retry ? '重新登录' : '登录并同步'
        el('#read').hidden = !state.connected || syncing
        el('#read span').textContent = retry && !cached ? '重试同步' : '刷新'
        el('#cancel').hidden = !syncing
        el('#sync').hidden = !cached || active !== 'homework'
        el('#disconnect').hidden = !state.connected
        el('#clear').hidden = !cached && !state.handled.length
        main.hidden = !cached || active !== 'homework'
        if (!panel.hidden) learning.remember()
        panel.hidden = !cached || active === 'homework' || active === 'inbox'
        if (!inboxPanel.hidden && (active !== 'inbox' || !state.connected || !cached)) inbox.clear()
        inboxPanel.hidden = !cached || active !== 'inbox'
        if (switching || !previousState || !state.connected || state.connected !== previousState.connected ||
            state.inboxWarning !== previousState.inboxWarning || state.inboxSyncedAt !== previousState.inboxSyncedAt ||
            !state.messages.length && state.busy !== previousState.busy ||
            !sameRows(state.inboxCourses, previousState.inboxCourses) || !sameRows(state.messages, previousState.messages)) {
            renderInbox()
        }
        welcome.hidden = cached
        if (!cached) {
            receiptFor = ''
            learning.clear()
            lastLearning = undefined
            options.close()
            question.close()
            resetSelection()
            list.replaceChildren()
            course.replaceChildren()
            search.value = ''
            section.value = 'current'
            return
        }
        if (active === 'inbox') return
        if (active !== 'homework') {
            const empty = learningPending ? names[active] + '同步中…' : emptyLabel(names[active], stamp, warning, syncing)
            if (!switching && lastLearning?.stamp === stamp && lastLearning.count === count && lastLearning.empty === empty &&
                (!learningPending || sameRows(state.learning, previousState.learning))) return
            const rows = active === 'exam' ? state.exams : state.learning.filter(item => item.kind === active)
            learning.show(active, rows, empty)
            lastLearning = {stamp, count, empty}
            return
        }
        if (!switching && syncing && state.busy === previousState?.busy && state.syncedAt === previousState.syncedAt &&
            state.items.length === previousState.items.length && state.connected === previousState.connected &&
            state.warning === previousState.warning) return
        handled = new Set(state.handled)
        if (switching || state.items !== previousState?.items) {
            const previous = course.value
            const courses = new Map(state.items.map(item => [courseKey(item), item.courseName]))
            course.replaceChildren(new Option('全部课程', ''), ...Array.from(courses, ([id, name]) => new Option(name, id)))
            if (courses.has(previous)) course.value = previous
        }
        renderList()
    }
    return render
}
