import type {Exam, LearningItem} from './model.ts'
import {scoreLabel} from './scores.ts'

export const learningNames = {exam: '考试', video: '视频', quiz: '单元小测'}
export type LearningTab = keyof typeof learningNames
type Entry = Exam | LearningItem
type Filters = {query: string, course: string, status: string, displayed: number, top: number}

const examStatus = {active: '进行中', pending: '待考', completed: '已完成', expired: '已过期', unknown: '状态未知'}
const learningStatus = {completed: '已完成', incomplete: '未完成', unknown: '状态未知'}
const beijingTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23'
})
const batchSize = 80

function courseKey(row: Entry) {
    return row.courseId + ':' + row.classId
}

function element(tag: string, text: string, className = '') {
    const node = document.createElement(tag)
    node.className = className
    node.textContent = text
    return node
}

function schedule(exam: Exam) {
    const start = exam.startAt && new Date(exam.startAt)
    const end = exam.endAt && new Date(exam.endAt)
    if (start && end) return start <= end ? beijingTime.formatRange(start, end)
        : beijingTime.format(start) + ' 至 ' + beijingTime.format(end)
    if (start) return beijingTime.format(start) + ' 开始'
    if (end) return beijingTime.format(end) + ' 截止'
    return '考试时间未知'
}

function duration(seconds: number) {
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor(seconds % 3600 / 60)
    return [hours && hours + '小时', minutes && minutes + '分', (seconds % 60 || !seconds) && seconds % 60 + '秒']
        .filter(Boolean).join('')
}

function entryRow(item: Entry) {
    const row = element('div', '', 'learning-row')
    const body = element('div', '', 'learning-title')
    const metrics = element('div', '', 'learning-metrics')
    const fromSection = 'kind' in item && item.bySection && item.status !== 'unknown'
    const taskList = 'kind' in item && item.statusText.endsWith('（任务点）')
    const label = fromSection || taskList ? learningStatus[item.status] : item.status === 'unknown' ? '状态未知' : item.statusText
    const status = element('span', label, 'learning-state')
    status.dataset.status = item.status
    row.append(body)
    if ('kind' in item) {
        if (item.knowledgeName && item.knowledgeName !== item.title) body.append(element('p', item.knowledgeName))
        body.append(element('strong', item.title))
        if (item.nodeProgress && item.nodeProgress.total > 0) {
            body.append(element('p', '本节任务点 ' + item.nodeProgress.completed + ' / ' + item.nodeProgress.total))
        }
        if (item.kind === 'video' && (item.durationSeconds || item.watchedSeconds != null)) {
            const times = [item.durationSeconds && '视频时长 ' + duration(item.durationSeconds),
                item.watchedSeconds != null && '累计观看 ' + duration(item.watchedSeconds)].filter(Boolean)
            body.append(element('p', times.join(' · '), 'learning-duration'))
        }
        if (item.opensAt && item.closesAt) {
            const start = Date.parse(item.opensAt)
            const end = Date.parse(item.closesAt)
            if (start < end) {
                const period = element('p', '章节开放（北京时间）', 'learning-window')
                period.append(element('span', beijingTime.formatRange(start, end)))
                body.append(period)
            }
        }
        if (fromSection) body.append(element('p', '根据本节任务点推断'))
        if (taskList) body.append(element('p', item.kind === 'quiz' ? '平台任务点状态，交卷记录待确认' : '来自平台任务点记录'))
        if (item.status === 'unknown' && item.statusConflict) body.append(element('p', '平台记录不一致，暂无法确认'))
        if (item.status === 'unknown' && item.sectionComplete && !item.statusConflict) {
            body.append(element('p', '本节任务点已完成，' + (item.kind === 'quiz' ? '小测' : '视频') + '状态待确认'))
        }
        if (item.progress !== null) {
            const meter = document.createElement('progress')
            meter.max = 100
            meter.value = item.progress
            meter.setAttribute('aria-label', item.title + '进度')
            const progress = element('div', '', 'learning-progress')
            progress.append(meter, element('span', item.progress + '%'))
            metrics.append(progress)
        }
    } else {
        body.append(element('strong', item.title), element('p', schedule(item)))
    }
    if (!('kind' in item) || item.kind === 'quiz') {
        const score = scoreLabel(item)
        if (score !== '—') metrics.append(element('span', score, 'learning-score'))
    }
    if (metrics.childElementCount) row.append(metrics)
    row.append(status)
    return row
}

export function createLearningView(panel: HTMLElement) {
    const search = panel.querySelector<HTMLInputElement>('#learningSearch')!
    const course = panel.querySelector<HTMLSelectElement>('#learningCourse')!
    const status = panel.querySelector<HTMLSelectElement>('#learningStatus')!
    const summary = panel.querySelector<HTMLElement>('#learningSummary')!
    const list = panel.querySelector<HTMLElement>('#learningList')!
    const scroll = panel.querySelector<HTMLElement>('#learningScroll')!
    const empty = panel.querySelector<HTMLElement>('#learningEmpty')!
    const reset = panel.querySelector<HTMLButtonElement>('#learningClear')!
    const more = panel.querySelector<HTMLButtonElement>('#learningMore')!
    const filters = new Map<LearningTab, Filters>()
    const progressByCourse = new Map<string, string>()
    let active: LearningTab = 'exam'
    let rows: Entry[] = []
    let visible: Entry[] = []
    let displayed = 0
    let noData = ''

    function append(amount = batchSize) {
        const content = document.createDocumentFragment()
        const end = Math.min(displayed + amount, visible.length)
        for (; displayed < end; displayed++) {
            const item = visible[displayed]
            const previous = visible[displayed - 1]
            const first = !previous || courseKey(previous) !== courseKey(item)
            if (first) {
                const heading = element('h2', item.courseName)
                const progress = progressByCourse.get(courseKey(item))
                if (progress) heading.append(element('span', progress, 'learning-course-progress'))
                content.append(heading)
            }
            if ('kind' in item && (first || !('kind' in previous) || previous.chapter !== item.chapter)) {
                content.append(element('h3', item.chapter || '章节未知'))
            }
            content.append(entryRow(item))
        }
        list.append(content)
        more.hidden = displayed === visible.length
        more.textContent = '显示更多（剩余 ' + (visible.length - displayed) + ' 项）'
    }

    function filter(limit = batchSize) {
        const query = search.value.trim().toLowerCase()
        const groups = new Map<string, Entry[]>()
        const counts = new Map<string, number>()
        for (const row of rows) {
            const key = courseKey(row)
            if (course.value && key !== course.value || status.value && row.status !== status.value) continue
            const path = 'kind' in row ? row.chapter + ' ' + row.knowledgeName : ''
            if (query && !(row.courseName + ' ' + path + ' ' + row.title).toLowerCase().includes(query)) continue
            const group = groups.get(key) ?? []
            group.push(row)
            groups.set(key, group)
            counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
        }
        visible = [...groups.values()].flat()
        const totals = [visible.length === rows.length ? '共 ' + rows.length + ' 项' :
            '匹配 ' + visible.length + ' / ' + rows.length + ' 项']
        for (const [id, label] of Object.entries(active === 'exam' ? examStatus : learningStatus)) {
            if (counts.has(id)) totals.push(label + ' ' + counts.get(id))
        }
        if (active === 'exam') totals.push('北京时间')
        summary.replaceChildren()
        if (visible.length) {
            for (const total of totals) {
                if (summary.childElementCount) summary.append(' · ')
                summary.append(element('span', total))
            }
        }
        empty.hidden = !!visible.length
        empty.querySelector('p')!.textContent = rows.length ? '没有符合条件的' + learningNames[active] : noData
        reset.hidden = !rows.length
        list.replaceChildren()
        displayed = 0
        scroll.scrollTop = 0
        append(Math.max(batchSize, limit))
    }

    search.oninput = course.onchange = status.onchange = () => filter()
    more.onclick = () => append()
    reset.onclick = () => {
        search.value = course.value = status.value = ''
        filter()
        search.focus()
    }

    return {
        remember() {
            filters.set(active, {query: search.value, course: course.value, status: status.value,
                displayed, top: scroll.scrollTop})
        },
        show(tab: LearningTab, items: Entry[], emptyMessage: string) {
            active = tab
            rows = items
            noData = emptyMessage
            const saved = filters.get(tab)
            progressByCourse.clear()
            for (const item of rows) {
                if (!('kind' in item) || !item.courseProgress) continue
                const {completed, total} = item.courseProgress
                if (!Number.isSafeInteger(completed) || !Number.isSafeInteger(total) ||
                    total <= 0 || completed < 0 || completed > total) continue
                const key = courseKey(item)
                const label = '课程任务点 ' + completed + ' / ' + total
                const current = progressByCourse.get(key)
                progressByCourse.set(key, current === undefined || current === label ? label : '')
            }
            const courses = new Map(rows.map(row => [courseKey(row), row.courseName]))
            const statuses = Object.entries(tab === 'exam' ? examStatus : learningStatus)
            course.replaceChildren(new Option('全部课程', ''), ...Array.from(courses, ([id, label]) => new Option(label, id)))
            status.replaceChildren(new Option('全部状态', ''), ...statuses.map(([id, label]) => new Option(label, id)))
            search.placeholder = tab === 'exam' ? '搜索课程或考试' : '搜索课程、章节、知识点或' + learningNames[tab]
            search.setAttribute('aria-label', search.placeholder)
            search.value = saved?.query ?? ''
            if (saved && courses.has(saved.course)) course.value = saved.course
            status.value = saved?.status ?? ''
            panel.setAttribute('aria-labelledby', 'tab-' + tab)
            const restore = saved && course.value === saved.course
            filter(restore ? saved.displayed : batchSize)
            if (restore) scroll.scrollTop = saved.top
        },
        clear() {
            filters.clear()
            progressByCourse.clear()
            rows = []
            visible = []
            displayed = 0
            search.value = ''
            status.value = ''
            course.replaceChildren()
            list.replaceChildren()
            summary.textContent = ''
        }
    }
}
