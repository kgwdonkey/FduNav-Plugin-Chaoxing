import {load} from 'cheerio/slim'
import type {Course, Homework} from './model.ts'
import {parseScore} from './scores.ts'

const catalogPage = 'https://fycourse.fanya.chaoxing.com/courselist/study'
const mooc = 'https://mooc1.chaoxing.com'
const studentPortal = 'https://mooc2-ans.chaoxing.com'
const modernPages = new Set([mooc + '/mooc2/work/list', mooc + '/mooc-ans/mooc2/work/list'])
const middle = mooc + '/visit/stucoursemiddle'
const legacyPage = mooc + '/work/getAllWork'
const coursePages = new Set([
    'https://fycourse.fanya.chaoxing.com/courselist/opencoursenewfy',
    middle, mooc + '/mooc-ans/visit/stucoursemiddle', studentPortal + '/visit/stucoursemiddle',
    studentPortal + '/mooc2-ans/mycourse/stu', studentPortal + '/mooc2-ans/mycourse/studentcourse',
    mooc + '/mycourse/studentcourse', mooc + '/mooc-ans/mycourse/studentcourse',
    mooc + '/mycourse/transfer', mooc + '/mooc-ans/mycourse/transfer'
])
const readPages = new Set([...coursePages, catalogPage, ...modernPages, legacyPage, mooc + '/mooc-ans/work/getAllWork'])
const detailPages = new Set([mooc + '/mooc2/work/task', mooc + '/mooc-ans/mooc2/work/task', mooc + '/mooc-ans/mooc2/work/task'])
export const catalogUrl = catalogPage + '?v=1'
export const allCoursesUrl = catalogPage + '?' + new URLSearchParams({ctype: '0', semesternum: '0', showContent: '全部课程'})

function parseUrl(input: string, base?: string) {
    if (!input?.trim() || !URL.canParse(input, base)) return null
    return new URL(input, base)
}

function allowed(url: URL, pages: Set<string>) {
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash &&
        pages.has(url.origin + url.pathname)
}

export class UnrecognizedPage extends Error {
    route: string

    constructor(url: URL | null) {
        super('超星页面地址超出允许的只读范围')
        this.route = url && [mooc, studentPortal, new URL(catalogPage).origin].includes(url.origin)
            && /^\/(?:(?:mooc2(?:-ans)?|[a-zA-Z-]{1,24})\/){0,4}[a-zA-Z-]{1,24}$/.test(url.pathname)
            ? '（' + url.hostname.split('.')[0] + ' ' + url.pathname + '）' : ''
    }
}

export function readUrl(input: string, base?: string, routes: Set<string> = readPages): string {
    const url = parseUrl(input, base)
    if (url) url.hash = ''
    if (!url || !allowed(url, routes)) throw new UnrecognizedPage(url)
    return url.href
}

function identifier(input?: string) {
    return input && /^[\w-]{1,128}$/.test(input) ? input : null
}

function parameter(url: URL | null, key: string) {
    const values = url?.searchParams.getAll(key)
    return values?.length === 1 ? identifier(values[0]) : null
}

export function studentCourseUrl(course: Course) {
    const cpi = parameter(parseUrl(course.url), 'cpi')
    if (!cpi) return null
    return middle + '?' + new URLSearchParams({
        courseid: course.courseId, clazzid: course.classId, cpi, ismooc2: '1', v: '2'
    })
}

export function detailUrl(input: string): string | null {
    const url = parseUrl(input)
    return url && allowed(url, detailPages) && parameter(url, 'workId') ? url.href : null
}

export function gradeUrl(input: string, item: Homework, base?: string) {
    const url = parseUrl(input, base)
    if (!url || item.status !== 'completed' || !allowed(url, detailPages) || parameter(url, 'workId') !== item.id) {
        throw new UnrecognizedPage(null)
    }
    for (const [name, value] of url.searchParams) {
        const field = name.toLowerCase()
        if (field === 'courseid' && value !== item.courseId ||
            ['classid', 'clazzid'].includes(field) && value !== item.classId ||
            ['action', 'submit', 'start', 'redo', 'retake'].includes(field)) throw new UnrecognizedPage(null)
    }
    return url.href
}

export function gradeMaximum(html: string, item: Homework) {
    const $ = load(html)
    if (item.status !== 'completed') return null
    const workId = $('#workId, #workid').attr('value')
    if (workId && workId !== item.id) return null
    const full = $('#totalScore, #maxScore').attr('value') ?? $('.hpInfo .totalScore, .hpInfo .maxScore').first().text()
    const info = $('.hpInfo, .work-info, .workInfo').first().text()
    return parseScore(null, full || '作业 ' + info).maxScore
}

function termName(code: string) {
    const match = /^((?:19|20|21)\d{2})([12])$/.exec(code)
    if (!match) return null
    return match[1] + '-' + (Number(match[1]) + 1) + (match[2] === '1' ? '第一学期' : '第二学期')
}

function termCode(label: string) {
    if (label === '全部课程') return '0'
    const match = /^(\d{4})-\d{4}第([一二])学期$/.exec(label)
    if (!match) return undefined
    const code = match[1] + (match[2] === '一' ? '1' : '2')
    return termName(code) === label ? code : '0'
}

function catalogTerms($: ReturnType<typeof load>) {
    $('script, style, template, noscript').remove()
    const text = $.root().text().replace(/\s/g, '')
    const display = /当前展示的是(全部课程|\d{4}-\d{4}第[一二]学期(?=的课程))/.exec(text)
    const active = $('.zse_p').first()
    const current = active.text().replace(/\s/g, '')
    let selected = termCode(display?.[1] ?? current) ?? active.attr('semesternum')?.trim()
    let latest = ''
    for (const node of $('#yearList option[value], a[semesternum]')) {
        const entry = $(node)
        const code = entry.attr(node.name === 'option' ? 'value' : 'semesternum')?.trim()
        if (!code) continue
        const label = entry.text().replace(/\s/g, '')
        if (!selected && current && current === label) selected = code
        const name = termName(code)
        if (name && (label === name || (!label && node.name === 'option')) && code > latest) latest = code
    }
    return {selected: selected || $('#yearList option[selected]').attr('value')?.trim(), latest}
}

export function currentTermUrl(html: string): string | null {
    const {selected, latest} = catalogTerms(load(html))
    const showContent = termName(latest)
    if (!showContent || (selected && termName(selected) && selected >= latest)) return null
    const query = new URLSearchParams({ctype: '0', semesternum: latest, showContent})
    return readUrl(catalogPage + '?' + query)
}

export function parseCatalog(html: string): {semester: string, courses: Course[]} {
    const $ = load(html)
    const {selected} = catalogTerms($)
    if (!selected || !identifier(selected) || /^0+$/.test(selected)) throw new Error('无法确认学期，请重试同步。')
    const semester = termName(selected) ?? selected
    const courses = courseList($)
    if (!courses.length) throw new Error('未能读取本学期课程，请检查登录状态和课程列表')
    return {semester, courses}
}

export function inboxRoster(html: string) {
    const $ = load(html)
    if (catalogTerms($).selected !== '0') return null
    return courseList($, true).map(({courseId, classId, courseName}) => ({courseId, classId, courseName}))
}

function courseList($: ReturnType<typeof load>, namesOnly = false) {
    const courses = new Map<string, Course>()
    for (const node of $('div.myde_course_item, li.zmy_item')) {
        const item = $(node)
        const href = item.find('div.myde_course_pic a[href], a.zmy_pic[href]').attr('href')
        if (namesOnly && !href) continue
        if (!href) throw new Error('未找到课程入口')
        const url = parseUrl(href, catalogUrl)
        if (!url || !allowed(url, coursePages)) {
            if (namesOnly) continue
            throw new Error('课程入口地址无效')
        }
        const courseId = parameter(url, 'courseId')
        const classId = parameter(url, 'clazzId')
        const courseName = item.attr('cname')?.trim() ||
            item.find('dl.myde_course_dl > dt, dl.zmy_info > dt').first().text().replace(/\s*\([^)]*\)\s*$/, '').trim()
        if (!courseId || !classId || !courseName) {
            if (namesOnly) continue
            throw new Error('课程名称或班级标识不完整')
        }
        const key = courseId + ':' + classId
        if (!courses.has(key)) courses.set(key, {courseId, classId, courseName, url: url.href})
    }
    return [...courses.values()]
}

export function courseDocument(html: string, course: Course) {
    const $ = load(html)
    if ($('#courseid').attr('value')?.trim() !== course.courseId || $('#clazzid').attr('value')?.trim() !== course.classId) {
        throw new Error('超星返回的课程或班级不匹配')
    }
    return $
}

export function parseCourse(html: string, course: Course, finalUrl: string): {modernUrl: string, legacyUrl: string | null} {
    const $ = courseDocument(html, course)
    const field = (id: string) => $('#' + id).attr('value')?.trim()
    const {courseId, classId} = course
    const href = $('li[dataname="zy"] a[data-url], a[title="作业"][data-url]').attr('data-url')
    if (!href) throw new Error('未找到课程的作业入口')
    const modern = new URL(readUrl(href, finalUrl))
    if (!modernPages.has(modern.origin + modern.pathname)) throw new Error('作业列表地址无效')
    const cpi = field('cpi'), t = field('t'), stuenc = field('enc'), enc = field('workEnc')
    if (!cpi || !enc) throw new Error('课程作业参数不完整，请重新登录并同步')
    const common = {courseId, classId, cpi, ut: 's'}
    modern.search = new URLSearchParams({...common, ...(t && stuenc ? {t, stuenc} : {}), enc}).toString()
    const openc = field('openc'), oldenc = field('oldenc')
    const legacyUrl = openc && oldenc
        ? legacyPage + '?' + new URLSearchParams({...common, isdisplaytable: '2', openc, enc: oldenc})
        : null
    return {modernUrl: modern.href, legacyUrl}
}

const statuses = new Map<string, Homework['status']>([
    ['未交', 'pending'], ['待批阅', 'submitted'], ['已完成', 'completed'], ['已批阅', 'completed']
])

export function parseModernPage(html: string, course: Course, finalUrl: string) {
    const $ = load(html)
    const {courseId, classId, courseName} = course
    const actualCourse = $('#courseId').attr('value')
    const actualClass = $('#classId').attr('value')
    const filter = $('#status').attr('value')
    if ((actualCourse !== undefined && actualCourse !== courseId) || (actualClass !== undefined && actualClass !== classId)) {
        throw new Error('作业列表与课程或班级不匹配')
    }
    if (filter !== undefined && filter !== '0') throw new Error('作业列表已被筛选，无法确认完整结果')
    const rows = $('.bottomList li, li[data]:has(.overHidden2)')
    if (!rows.length) {
        if (actualCourse === courseId && filter === '0' && $('.task-list .has-content .null-data').text().trim() === '暂无作业') {
            return {items: [] as Homework[], pages: 1}
        }
        throw new Error('无法识别超星作业列表，请检查登录状态')
    }
    const items = new Map<string, Homework>()
    for (const node of rows) {
        const row = $(node)
        const url = parseUrl(row.attr('data') ?? '', finalUrl)
        const id = parameter(url, 'workId')
        const title = row.find('.overHidden2').first().text().trim()
        const statusText = row.find('.status').first().text().trim()
        if (!id || !title || !statusText) throw new Error('作业标识、标题或状态不完整')
        const existing = items.get(id)
        if (existing) {
            if (existing.title !== title || existing.statusText !== statusText) throw new Error('相同作业出现冲突记录')
            continue
        }
        const grade = parseScore(row.find('.score, .work-score').first().text(),
            row.attr('data-total-score') ?? row.find('.maxScore, .totalScore, .fullScore').first().text())
        items.set(id, {
            id, courseId, classId, courseName, title, statusText, status: statuses.get(statusText) ?? 'unknown',
            deadline: null, assignedAt: null, score: grade.score, url: url && detailUrl(url.href),
            ...(grade.maxScore ? {maxScore: grade.maxScore} : {})
        })
    }
    let pages = 1
    for (const el of $('#page li:not(.xl-prevPage):not(.xl-nextPage)')) {
        const value = $(el).text().trim()
        if (/^\d+$/.test(value)) pages = Math.max(pages, Number(value))
    }
    for (const script of $('script')) {
        const count = /\bpageNum\s*:\s*(\d+)\b/.exec($(script).text())
        if (count) pages = Math.max(pages, Number(count[1]))
    }
    if (pages > 50) throw new Error('作业页数异常，已停止查询')
    return {items: [...items.values()], pages}
}

function dateAt(lines: string[], label: string) {
    const line = lines.find(text => text.startsWith(label))
    const value = line?.slice(label.length).replace(/^[\s:：]+/, '').trim()
    if (!value || /^(?:无|不限|无截止时间|未设置|--)$/.test(value)) return null
    const parts = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?(?![:\d])/.exec(value)
    if (!parts) throw new Error('无法识别作业' + label)
    const local = parts[1] + 'T' + parts[2] + ':' + (parts[3] ?? '00')
    const time = Date.parse(local + '+08:00')
    if (!Number.isFinite(time) || new Date(time + 8 * 3600000).toISOString().slice(0, 19) !== local) {
        throw new Error('作业' + label + '无效')
    }
    return new Date(time).toISOString()
}

export function mergeDates(items: Homework[], html: string): Homework[] {
    const $ = load(html)
    const list = $('.ulDiv')
    if (!list.length) throw new Error('无法识别超星作业时间列表')
    const current = new Set(items.map(item => item.id))
    const dates = new Map<string, Pick<Homework, 'assignedAt' | 'deadline' | 'score' | 'maxScore'>>()
    for (const node of list.find('ul > li')) {
        const row = $(node)
        const link = row.find('.titTxt a[title]').first()
        const id = identifier(link.attr('data')?.trim()) || parameter(parseUrl(link.attr('href') ?? '', legacyPage), 'workId')
        if (!id || dates.has(id)) throw new Error('作业时间列表中的标识缺失或重复')
        if (!current.has(id)) continue
        const lines = row.find('.titTxt > .pt5').toArray().map(line => $(line).text().trim())
        const score = row.find('.titOper > span.fl, .titOper .score').first().text().trim()
        const maxScore = row.attr('data-total-score') ?? (row.find('.maxScore, .totalScore, .fullScore').first().text() ||
            '作业 ' + lines.join(' ') + ' ' + row.find('.titOper').text())
        dates.set(id, {
            assignedAt: dateAt(lines, '开始时间'), deadline: dateAt(lines, '截止时间'),
            ...parseScore(score, maxScore)
        })
    }
    return items.map(item => {
        const fields = dates.get(item.id)
        if (!fields) throw new Error('作业列表与时间列表不一致，请稍后重试')
        const maxScore = fields.maxScore ?? item.maxScore
        return {...item, assignedAt: fields.assignedAt, deadline: fields.deadline, score: fields.score ?? item.score,
            ...(maxScore ? {maxScore} : {})}
    })
}
