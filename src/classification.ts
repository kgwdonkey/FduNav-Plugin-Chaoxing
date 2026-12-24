import {itemKey, type Homework} from './model.ts'

export const sections = {
    urgent: '临近截止',
    pending: '其他未交',
    overdue: '已逾期',
    unknown: '状态未知',
    submitted: '待批阅',
    completed: '已完成',
    handled: '本地已处理'
}

type Section = keyof typeof sections

export function courseKey(item: Homework) {
    return item.courseId + ':' + item.classId
}

function calendarDay(timestamp: number) {
    return Math.floor((timestamp + 8 * 3600_000) / 86400_000)
}

export function daysLeft(deadline: string, now: number) {
    return calendarDay(Date.parse(deadline)) - calendarDay(now)
}

function inactiveSection(item: Homework, handled: ReadonlySet<string>, now: number) {
    if (item.status !== 'pending') return item.status
    if (item.deadline && Date.parse(item.deadline) <= now) return 'overdue'
    if (handled.has(itemKey(item))) return 'handled'
}

export function canSync(item: Homework, handled: ReadonlySet<string>, now = Date.now()): boolean {
    return !item.datesUnavailable && !inactiveSection(item, handled, now)
}

interface Filters {
    course: string
    query: string
    section: string
}

export function groupAssignments(items: Homework[], handled: ReadonlySet<string>, now: number,
                                 urgentDays: number, filters: Filters) {
    const groups = new Map<Section, Homework[]>()
    const query = filters.query.trim().toLowerCase()
    for (const item of items) {
        if (filters.course && courseKey(item) !== filters.course) continue
        if (query && !(item.courseName + ' ' + item.title).toLowerCase().includes(query)) continue
        const section = inactiveSection(item, handled, now) ??
            (item.deadline && daysLeft(item.deadline, now) <= urgentDays ? 'urgent' : 'pending')
        if (filters.section === 'current' && section === 'overdue') continue
        if (!['current', 'all', section].includes(filters.section)) continue
        const rows = groups.get(section) ?? []
        rows.push(item)
        groups.set(section, rows)
    }
    return (Object.keys(sections) as Section[]).flatMap(section => {
        const rows = groups.get(section)
        if (!rows) return []
        const time = (item: Homework) => item.deadline ? Date.parse(item.deadline) : Infinity
        rows.sort((a, b) => time(a) - time(b) || a.title.localeCompare(b.title, 'zh-CN'))
        return [{section, rows}]
    })
}
