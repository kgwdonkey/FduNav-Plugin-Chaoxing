import {load} from 'cheerio/slim'
import type {Course, CoursePage, ReadPage} from './model.ts'

export const directoryPage = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse'
type Document = ReturnType<typeof load>

export interface Section {
    chapter: string
    knowledgeId: string
    knowledgeName: string
    locked: boolean
    allCompleted: boolean
    pending: number | null
    minimumJobs: number
    explicitZeroJobs?: boolean
    nodeProgress?: {completed: number, total: number}
    opensAt?: string
    closesAt?: string
}

interface Directory {
    sections: Section[]
    cpi: string
    courseProgress?: {completed: number, total: number}
}

export function learningLabel(value: unknown) {
    if (typeof value !== 'string') return ''
    const text = value.replace(/\s+/g, ' ').trim()
    return /https?:|\/\/|[<>]|(?:token|cookie|enc|cpi)=/i.test(text) ? '' : text.slice(0, 240)
}

function checkCourse($: Document, course: Course) {
    const id = $('#courseid, #courseId').attr('value')?.trim()
    const group = $('#clazzid, #clazzId, #classId').attr('value')?.trim()
    if ((id && id !== course.courseId) || (group && group !== course.classId)) {
        throw new Error('章节目录与课程或班级不符')
    }
}

const entries = '[id^="cur"], [knowledgeid], [chapterid], [data-knowledgeid], [onclick*="toOld("], [href*="toOld("]'
const inactive = 'script, style, noscript, template'
const excluded = inactive + ', [hidden], a, .clicktitle, .catalog_name, .chapter_name, .posCatalog_name'
const timeNodes = '.catalog_task, .catalog_state, .bntHoverTips, .prevHoverTips'
const indicators = timeNodes + ', input.knowledgeJobCount, .catalog_points_yi'
const nested = entries + ', .chapter_item, .chapter_unit, .catalog_unit'
const actionable = 'a, [onclick], [role="button"], [knowledgeid], [data-knowledgeid], [id^="cur"]'

function emptyDirectory($: Document) {
    const placeholders = $('.nodata, .null-data, .no-data, #fanyaChapter')
        .filter((_, node) => !$(node).closest(inactive + ', [hidden]').length).clone()
    placeholders.find(inactive + ', [hidden]').remove()
    return /暂无(?:章节|知识点)/.test(placeholders.text())
}

function companionTasks(element: ReturnType<Document>) {
    const name = element.parent()
    const anchor = element.is('a') && name.is('.catalog_name, .chapter_name, .posCatalog_name') ? name : element
    const parent = anchor.parent()
    const wrapper = parent.is('[chapterid]') && !parent.is(actionable) && element.is('a')
    const siblings = []
    if (parent.is('li, .chapter_item') && (wrapper || !parent.is(entries))) {
        for (let sibling = anchor.next(); sibling.is(indicators); sibling = sibling.next()) {
            if (sibling.is(nested) || sibling.find(nested).length) break
            siblings.push(sibling)
        }
    }
    return siblings
}

function directoryResult($: Document, sections: Section[], cpi: string): Directory {
    const result: Directory = {sections, cpi}
    for (const node of $('h2.xs_head_name, .chapter_head h2')) {
        const head = $(node)
        if (head.closest(excluded + ', ' + entries + ', .chapter_item, .chapter_unit, .catalog_unit').length ||
            head.find(excluded + ', ' + entries).length) continue
        const text = head.text().trim()
        if (!text.startsWith('已完成任务点')) continue
        const counts = /^已完成任务点\s*[:：]\s*(\d+)\s*\/\s*(\d+)$/.exec(text)
        if (!counts) return {sections, cpi}
        const completed = Number(counts[1]), total = Number(counts[2])
        const previous = result.courseProgress
        if (!Number.isSafeInteger(completed) || !Number.isSafeInteger(total) || completed > total ||
            previous && (previous.completed !== completed || previous.total !== total)) return {sections, cpi}
        result.courseProgress = {completed, total}
    }
    return result
}

function beijingTime(value: string) {
    const local = value.replace(' ', 'T')
    const ms = Date.parse(local + ':00+08:00')
    if (!Number.isFinite(ms) || new Date(ms + 8 * 3600000).toISOString().slice(0, 16) !== local) return null
    return new Date(ms).toISOString()
}

function opening(text: string) {
    const range = /(?:^|。)\s*开放时间\s*[:：]\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\s*至\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2})[。.]?$/.exec(text)
    if (!range || text.indexOf('开放时间') !== text.lastIndexOf('开放时间')) return null
    const opensAt = beijingTime(range[1]), closesAt = beijingTime(range[2])
    return opensAt && closesAt && opensAt < closesAt ? {opensAt, closesAt} : null
}

function parseSections($: Document, course: Course) {
    const sections = new Map<string, Section>()
    const windows = new Map<string, ReturnType<typeof opening>>()
    const units = '.chapter_unit, .catalog_unit'
    const chapters = new WeakMap<object, string>([...$(units)].map(node => {
        const unit = $(node)
        const names = unit.find('.catalog_name, .chapter_name').filter((_, el) => !$(el).closest('li, ' + inactive).length)
        const heading = (names.length ? names : unit.find('h2')).first()
        const title = learningLabel(heading.attr('title') ?? heading.find('[title]').first().attr('title') ?? heading.text())
        const number = learningLabel(unit.find('.catalog_num').first().text())
        return [node, number && !title.startsWith(number) ? (number + ' ' + title).trim() : title] as const
    }))
    for (const node of $(entries)) {
        const element = $(node)
        if (element.closest(inactive).length) continue
        const call = element.attr('onclick') || element.attr('href') || ''
        const handler = /\btoOld\(\s*['"](\d+)['"]\s*,\s*['"](\d+)['"](?:\s*,\s*['"](\d+)['"])?/.exec(call)
        if (handler && (handler[1] !== course.courseId || handler[3] && handler[3] !== course.classId)) {
            throw new Error('知识点与课程或班级不符')
        }
        const knowledgeId = /^cur(\d+)$/.exec(element.attr('id') ?? '')?.[1] ?? element.attr('knowledgeid') ??
            element.attr('data-knowledgeid') ?? element.attr('chapterid') ?? handler?.[2]
        if (!knowledgeId || !/^\d{1,32}$/.test(knowledgeId)) continue
        const chapter = chapters.get(element.closest(units)[0]) ?? ''
        const row = element.clone()
        row.find(inactive).remove()
        const hasChildren = row.find(entries).length > 0
        if (row.is('li')) {
            row.children('.chapter_item').not(entries).filter((_, el) => !$(el).find(entries).length)
                .removeClass('chapter_item')
        }
        for (const child of row.find(entries)) {
            for (const task of companionTasks($(child))) task.remove()
        }
        row.find('li').filter((_, el) => $(el).find(entries).length > 0).remove()
        row.find(nested).remove()
        const link = row.is('a') ? row : row.find('a.clicktitle').first()
        const section = learningLabel(row.find('.catalog_sbar').first().text())
        row.find('.catalog_sbar').remove()
        const name = learningLabel(link.attr('title') || row.attr('title') || link.text() ||
            row.find('.catalog_name, .chapter_name').first().text()) || '知识点 ' + knowledgeId
        const knowledgeName = section && !name.startsWith(section) ? section + ' ' + name : name
        const info = $('<div>').append(row)
        for (const task of companionTasks(element)) info.append(task.clone())
        if ((hasChildren || element.closest('[hidden]').length) && element.is('[chapterid]') && !element.is(actionable) &&
            !row.find(actionable).length && !info.find(indicators).length) continue
        info.find(excluded).remove()
        const tips = info.find(timeNodes)
        const hints = tips.toArray().flatMap(el => [$(el).text().trim(), $(el).attr('title')?.trim() ?? ''])
        const hint = hints.join(' ')
        const locked = /未开放|(?<!已)解锁|锁定/.test(hint) ||
            row.is('.locked, .lock') || !!info.find('.icon_locked, .icon_lock').length
        const completeIcon = info.find('.icon_yiwanc:not(.icon_yiwanctwo), .icon_Completed')
        const allCompleted = !locked && !info.find('.icon_yiwanctwo').length &&
            (!!completeIcon.length || hints.some(text => /已完成所有任务点|任务点全部完成|^已完成$/.test(text)))
        const count = info.find('.catalog_points_yi').first().text().trim() ||
            /(\d+)\s*个(?:任务点未完成|待完成任务点)/.exec(hint)?.[1]
        const pending = count && /^\d+$/.test(count) ? Number(count) : null
        const jobs = info.find('input.knowledgeJobCount').first().attr('value')?.trim() ?? ''
        const minimumJobs = /^\d+$/.test(jobs) ? Number(jobs) : 0
        for (const source of tips) {
            const tip = $(source)
            const text = tip.text().replace(/\s+/g, ' ').trim()
            if (!text.includes('开放时间')) continue
            if (tip.find(timeNodes).length || tip.closest(excluded).length || tip.find(excluded).length ||
                element.closest('[hidden]').length) continue
            const range = opening(text)
            const prior = windows.get(knowledgeId)
            windows.set(knowledgeId, prior === undefined || prior?.opensAt === range?.opensAt &&
                prior?.closesAt === range?.closesAt ? range : null)
        }
        const previous = sections.get(knowledgeId)
        if (previous) {
            if (previous.knowledgeName === '知识点 ' + knowledgeId) previous.knowledgeName = knowledgeName
            previous.locked ||= locked
            previous.allCompleted = !previous.locked && (previous.allCompleted || allCompleted)
            previous.pending ??= pending
            previous.minimumJobs = Math.max(previous.minimumJobs, minimumJobs)
            if (jobs === '0') previous.explicitZeroJobs = true
        } else sections.set(knowledgeId, {chapter, knowledgeId, knowledgeName, locked, allCompleted, pending, minimumJobs,
            ...(jobs === '0' ? {explicitZeroJobs: true} : {})})
    }
    for (const [id, range] of windows) {
        const section = sections.get(id)
        if (section && range) Object.assign(section, range)
    }
    return [...sections.values()]
}

export async function readSections(course: Course, page: CoursePage, read: ReadPage) {
    const $ = load(page.html)
    checkCourse($, course)
    const field = (id: string) => $('#' + id).attr('value')?.trim()
    const cpi = field('cpi') || new URL(course.url).searchParams.get('cpi')
    if (!cpi) throw new Error('课程缺少章节目录参数')
    const embedded = parseSections($, course)
    if (embedded.length || emptyDirectory($)) {
        return directoryResult($, embedded, cpi)
    }
    const params = new URLSearchParams({courseid: course.courseId, clazzid: course.classId, cpi})
    for (const key of ['enc', 'openc']) {
        const value = field(key)
        if (value) params.set(key, value)
    }
    params.set('fromMiddle', '1')
    params.set('ut', 's')
    const directory = await read(directoryPage + '?' + params)
    const address = new URL(directory.url)
    if (address.username || address.password || address.protocol !== 'https:' || address.origin + address.pathname !== directoryPage) {
        throw new Error('章节目录地址无效')
    }
    for (const [name, value] of address.searchParams) {
        if ((name.toLowerCase() === 'courseid' && value !== course.courseId) ||
            (['classid', 'clazzid'].includes(name.toLowerCase()) && value !== course.classId)) {
            throw new Error('章节目录与课程或班级不符')
        }
    }
    const document = load(directory.html)
    checkCourse(document, course)
    const sections = parseSections(document, course)
    if (!sections.length && !emptyDirectory(document)) {
        throw new Error('无法识别课程章节目录')
    }
    return directoryResult(document, sections, cpi)
}
