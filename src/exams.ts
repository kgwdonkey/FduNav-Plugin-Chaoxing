import {load} from 'cheerio/slim'
import type {Course, CoursePage, Exam, ReadPage} from './model.ts'
import {parseScore} from './scores.ts'

export const examPages: readonly string[] = ['https://mooc1.chaoxing.com/exam-ans/mooc2/exam/exam-list']

function checkCourse($: ReturnType<typeof load>, course: Course) {
    const courseId = $('#courseid, #courseId').attr('value')
    const classId = $('#clazzid, #clazzId, #classid, #classId').attr('value')
    if ((courseId && courseId !== course.courseId) || (classId && classId !== course.classId)) {
        throw new Error('考试页面与课程或班级不匹配')
    }
}

function listAddress(course: Course, page: CoursePage) {
    const $ = load(page.html)
    checkCourse($, course)
    const field = (id: string) => $('#' + id).attr('value')?.trim()
    const cpi = field('cpi'), enc = field('examEnc')
    if (!cpi || !enc) throw new Error('课程未提供考试列表入口')
    const url = new URL(examPages[0])
    const query = url.searchParams
    query.set('courseid', course.courseId)
    query.set('clazzid', course.classId)
    query.set('cpi', cpi)
    query.set('ut', 's')
    for (const [name, value] of Object.entries({t: field('t'), stuenc: field('enc'), enc, openc: field('openc')})) {
        if (value) query.set(name, value)
    }
    return url
}

function examStatus(text: string): Exam['status'] {
    if (['待做', '待考', '未开始', '待参加', '未参加'].includes(text)) return 'pending'
    if (['进行中', '考试中', '作答中', '答题中', '已开始'].includes(text)) return 'active'
    if (['已完成', '已交卷', '已提交', '已批阅', '待批阅'].includes(text)) return 'completed'
    if (['已过期', '已截止', '已结束', '已逾期', '缺考'].includes(text)) return 'expired'
    return 'unknown'
}

function rowIdentity(handlers: string[], courseId: string) {
    for (const handler of handlers) {
        const call = /^\s*(?:return\s+)?(goTest|viewExamAnswer)\s*\(([^)]{1,4096})\)\s*;?\s*$/.exec(handler)
        if (!call) continue
        const args = call[2].split(',', 4).map(value => value.trim().replace(/^(['"])(.*)\1$/, '$2'))
        if (call[1] === 'viewExamAnswer') return {id: args[0], end: null}
        if (args[0] !== courseId) throw new Error('考试所属课程不匹配')
        return {id: args[1], end: timestamp(args[3])}
    }
}

function timestamp(text?: string) {
    const parts = text && /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(text)
    if (!parts) return null
    const local = parts[1] + 'T' + parts[2].padStart(2, '0') + ':' + parts[3] + ':' + (parts[4] ?? '00')
    const ms = Date.parse(local + '+08:00')
    if (!Number.isFinite(ms) || new Date(ms + 8 * 3600000).toISOString().slice(0, 19) !== local) {
        throw new Error('考试时间无效')
    }
    return new Date(ms).toISOString()
}

function examTimes(text: string, end?: string | null) {
    const times = text.match(/\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}(?::\d{2})?/g) ?? []
    const first = times[0]
    const sameDay = first && /(?:至|到|~|～|—|–)\s*(\d{1,2}:\d{2}(?::\d{2})?)/.exec(text)
    const last = times[1] ?? (sameDay ? first.slice(0, 10) + ' ' + sameDay[1] : undefined)
    const startAt = last || /开始/.test(text) ? timestamp(first) : null
    const endAt = end ?? timestamp(last ?? (/截止|结束/.test(text) ? first : undefined))
    return {startAt, endAt}
}

function parseList(page: CoursePage, course: Course) {
    const address = URL.canParse(page.url) && new URL(page.url)
    if (!address || address.username || address.password || address.protocol !== 'https:' ||
        !examPages.includes(address.origin + address.pathname)) throw new Error('考试列表地址无效')
    for (const [name, expected] of [['courseid', course.courseId], ['clazzid', course.classId], ['ut', 's']]) {
        if (address.searchParams.getAll(name).some(value => value !== expected)) throw new Error('考试列表与课程身份不匹配')
    }
    const $ = load(page.html)
    checkCourse($, course)
    let pages = 1
    for (const node of $('#page li, .pageDiv li')) {
        const label = $(node).text().trim()
        if (/^\d+$/.test(label)) pages = Math.max(pages, Number(label))
    }
    for (const node of $('script')) {
        const count = /\bpageNum\s*:\s*(\d+)\b/.exec($(node).text())
        if (count) pages = Math.max(pages, Number(count[1]))
    }
    if (pages > 50) throw new Error('考试页数异常，已停止查询')
    $('script, style, template, noscript').remove()
    const list = $('.bottomList li').not('#page li, .pageDiv li')
    const rows = list.length ? list : $('.exam-list-item')
    const items: Exam[] = []
    if (!rows.length) {
        const empty = $('.null-data, .no-data, .has-content, .bottomList').toArray()
            .some(node => ['暂无考试', '暂无考试任务', '暂无考试安排'].includes($(node).text().trim()))
        if (empty && pages === 1) return {items, pages}
        throw new Error('无法识别超星考试列表')
    }
    const {courseId, classId, courseName} = course
    for (const node of rows) {
        const row = $(node)
        const handlers = [node, ...row.find('[onclick]')].map(el => $(el).attr('onclick') ?? '')
        const identity = rowIdentity(handlers, courseId)
        const id = identity?.id ?? row.attr('data-examid') ?? row.attr('examid')
        const name = row.find('.overHidden2, .exam-name, .right-content p:first-child').first()
        const title = name.attr('title')?.trim() || name.text().trim()
        const statusText = row.find('.status, .exam-status').first().text().trim()
        if (!id || !/^\d{1,64}$/.test(id) || !title || !statusText) throw new Error('考试编号、名称或状态不完整')
        const time = row.find('.time, .date, .exam-deadline').toArray().map(el => $(el).text().trim()).join(' ')
        const marks = row.clone()
        marks.find('.overHidden2, .exam-name, .right-content p:first-child, .time, .date, .exam-deadline').remove()
        const labels = marks.text()
        const maximum = marks.find('.max-score, .full-score, .total-score, .maxScore, .fullScore, .totalScore').first()
        const maxScore = maximum.text().trim() || ['data-max-score', 'data-total-score', 'data-full-score']
            .map(attr => marks.attr(attr) || marks.find('[' + attr + ']').attr(attr)).find(Boolean) ||
            (/(?:满分|总分|分值|共)/u.test(labels) ? labels : null)
        const earned = marks.find('.score, .exam-score').first()
        if (!/[\/／]/.test(earned.text())) maximum.remove()
        const score = earned.text().trim() ||
            /(?:得分|成绩|分数)\s*[:：]?\s*[\d.分\s/／]{1,48}[钟题%％]?/u.exec(labels)?.[0] ||
            /[\d.]{1,13}\s*分\s*[\/／]\s*[\d.]{1,13}\s*分(?!钟)/u.exec(labels)?.[0] || null
        items.push({
            id, courseId, classId, courseName, title, statusText, ...parseScore(score, maxScore),
            status: examStatus(statusText), ...examTimes(time, identity?.end)
        })
    }
    return {items, pages}
}

export async function readExams(course: Course, page: CoursePage, read: ReadPage): Promise<Exam[]> {
    const url = listAddress(course, page)
    const exams = new Map<string, Exam>()
    let pages = 1
    for (let n = 1; n <= pages; n++) {
        if (n > 1) url.searchParams.set('pageNum', String(n))
        const result = parseList(await read(url.href), course)
        pages = Math.max(pages, result.pages)
        const size = exams.size
        for (const item of result.items) exams.set(item.id, item)
        if (n > 1 && exams.size === size) throw new Error('考试分页未返回新的记录')
    }
    return [...exams.values()]
}
