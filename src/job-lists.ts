import type {Course, LearningItem, ReadPage} from './model.ts'

export const jobListPages: readonly string[] = [
    'https://mooc1-api.chaoxing.com/api/phone/jobfinishedList',
    'https://mooc1-api.chaoxing.com/api/phone/jobunfinishedList'
]

type Fields = Record<string, unknown>
type Status = 'completed' | 'incomplete'
type Job = {knowledgeId: string, status: Status}
type CourseIdentity = Course & {userId?: string}
const pageSize = 20
const pageLimit = 20
const positive = new Set<unknown>([true, 1, '1', 'true'])
const negative = new Set<unknown>([false, 0, '0', 'false'])

function object(value: unknown): value is Fields {
    return !!value && typeof value === 'object' && !Array.isArray(value)
}

function id(value: unknown) {
    if (typeof value !== 'string' && !Number.isSafeInteger(value)) return ''
    const text = String(value)
    if (/^(?:0+|null|undefined|unknown|anonymous|card-\d+-\d+)$/i.test(text)) return ''
    return /^[a-z0-9][\w.:-]{0,255}$/i.test(text) ? text : ''
}

function inScope(data: Fields, course: CourseIdentity, cpi: string) {
    for (const [field, value] of Object.entries(data)) {
        const key = field.toLowerCase().replaceAll('_', '')
        if (key === 'courseid' && id(value) !== course.courseId) return false
        if ((key === 'classid' || key === 'clazzid') && id(value) !== course.classId) return false
        if ((key === 'cpi' || key === 'personid') && (!cpi || id(value) !== cpi)) return false
        if (['userid', 'uid', 'puid', 'studentid'].includes(key) && (!course.userId || id(value) !== course.userId)) return false
        if (['anonymous', 'isanonymous', 'isguest'].includes(key) && !negative.has(value)) return false
    }
    return true
}

function field(data: Fields, names: RegExp) {
    const values = Object.entries(data).filter(([key]) => names.test(key)).map(([, value]) => id(value))
    if (!values.length) return ''
    return values[0] && values.every(value => value === values[0]) ? values[0] : null
}

function decode(text: string, course: CourseIdentity, cpi: string) {
    let root: unknown
    try {
        root = JSON.parse(text.trim())
    } catch {
        throw new Error('任务点列表未返回有效数据')
    }
    if (!object(root) || !inScope(root, course, cpi) || root.errorMsg ||
        ['401', '403', '429', '202'].includes(String(root.code)) || root.challenge || root.captcha ||
        ['result', 'status', 'success'].some(key => key in root && !positive.has(root[key]))) {
        throw new Error('任务点列表不可用')
    }
    const data = object(root.data) ? root.data : {}
    const rows = Array.isArray(root.data) ? root.data : data.list
    if (!Array.isArray(rows) || rows.length > pageSize || !inScope(data, course, cpi)) {
        throw new Error('无法确认任务点列表')
    }
    const info = object(data.pageInfo) ? data.pageInfo : data
    const total = info.totalPage ?? root.totalPage
    if (total != null && (typeof total !== 'string' && typeof total !== 'number' ||
        !/^\d{1,6}$/.test(String(total)) || !Number(total) && rows.length)) throw new Error('任务点列表页数无效')
    return {rows, total: total == null ? undefined : Number(total)}
}

function parseRows(rows: unknown[], course: CourseIdentity, cpi: string) {
    const entries = []
    const invalid = new Set<string>()
    let partial = false
    for (const row of rows) {
        if (!object(row) || !inScope(row, course, cpi)) {
            partial = true
            continue
        }
        const jobId = field(row, /^jobid$/i)
        const knowledgeId = field(row, /^(?:chapter|knowledge)_?id$/i)
        if (!jobId || knowledgeId === null) {
            for (const [name, value] of Object.entries(row)) {
                if (/^jobid$/i.test(name) && id(value)) invalid.add(id(value))
            }
            partial = true
            continue
        }
        entries.push({jobId, knowledgeId})
    }
    return {entries, invalid, partial, size: rows.length, signature: JSON.stringify(entries)}
}

async function readList(endpoint: string, course: CourseIdentity, cpi: string, read: ReadPage, parallel: number) {
    let pageCount: number | undefined
    const pages: ReturnType<typeof parseRows>[] = []
    const signatures = new Set<string>()
    let stopped = false
    let failure: {error: unknown} | undefined
    async function fetchPage(page: number) {
        const url = endpoint + '?' + new URLSearchParams({
            courseid: course.courseId, clazzid: course.classId, knowledgeid: '', jobid: '',
            page: String(page), pageSize: String(pageSize), view: 'json'
        })
        try {
            const response = await read(url)
            if (response.url !== url) throw new Error('任务点列表地址不匹配')
            const {rows, total} = decode(response.html, course, cpi)
            if (pageCount !== undefined && total !== pageCount) throw new Error('任务点列表页数不一致')
            pageCount = total
            const parsed = parseRows(rows, course, cpi)
            pages[page - 1] = parsed
            if (!parsed.size || parsed.partial || signatures.has(parsed.signature)) stopped = true
            signatures.add(parsed.signature)
        } catch (error) {
            stopped = true
            failure ??= {error}
        }
    }
    await fetchPage(1)
    const width = pageCount === undefined || !Number.isFinite(parallel) ? 1 : Math.max(1, Math.min(3, Math.floor(parallel)))
    let next = 2
    async function worker() {
        while (!stopped && next <= pageLimit) {
            if (pageCount === undefined ? pages[next - 2].size < pageSize : next > pageCount) return
            await fetchPage(next++)
        }
    }
    await Promise.all(Array.from({length: width}, worker))
    if (failure) throw failure.error
    return {pages, pageCount}
}

export async function readJobLists(course: CourseIdentity, read: ReadPage, parallel = 1) {
    const {courseId, classId} = course
    if (!id(courseId) || !id(classId)) throw new Error('课程或班级标识无效')
    const identity = URL.canParse(course.url) ? new URL(course.url).searchParams.getAll('cpi') : []
    const cpi = identity.length === 1 ? id(identity[0]) : ''
    const jobs = new Map<string, Job>()
    const ambiguous = new Set<string>()
    let partial = false
    for (const [index, endpoint] of jobListPages.entries()) {
        const status = index === 0 ? 'completed' : 'incomplete'
        const seen = new Set<string>()
        const {pages, pageCount} = await readList(endpoint, course, cpi, read, parallel)
        for (const [offset, page] of pages.entries()) {
            if (!page.size) {
                if (pageCount && offset + 1 < pageCount) partial = true
                break
            }
            for (const key of page.invalid) {
                jobs.delete(key)
                ambiguous.add(key)
            }
            if (!page.entries.length || seen.has(page.signature)) {
                partial = true
                break
            }
            seen.add(page.signature)
            for (const {jobId, knowledgeId} of page.entries) {
                if (jobs.has(jobId) || ambiguous.has(jobId)) {
                    jobs.delete(jobId)
                    ambiguous.add(jobId)
                    partial = true
                } else jobs.set(jobId, {knowledgeId, status})
            }
            if (page.partial) {
                partial = true
                break
            }
            if (offset + 1 === pageLimit && (pageCount === undefined ? page.size === pageSize : pageCount > pageLimit)) {
                partial = true
            }
        }
    }
    return {courseId, classId, jobs, warning: partial ? '部分任务点记录未能确认。' : undefined}
}

export function applyJobLists(items: LearningItem[], results: Awaited<ReturnType<typeof readJobLists>>): LearningItem[] {
    const scoped = (item: LearningItem) => item.courseId === results.courseId && item.classId === results.classId
    const counts = new Map<string, number>()
    for (const item of items) if (scoped(item)) counts.set(item.id, (counts.get(item.id) ?? 0) + 1)
    return items.map(item => {
        if (!scoped(item) || counts.get(item.id) !== 1 || item.locked || item.status !== 'unknown' ||
            item.statusConflict || item.scoreHidden) return item
        const job = results.jobs.get(item.id)
        if (!job || job.knowledgeId && job.knowledgeId !== item.knowledgeId) return item
        const completed = job.status === 'completed'
        if (!completed && item.kind === 'quiz' && item.score != null) return item
        const updated = {...item, status: job.status, statusText: completed ? '已完成（任务点）' : '未完成（任务点）'}
        delete updated.bySection
        if (!completed) delete updated.sectionComplete
        return updated
    })
}
