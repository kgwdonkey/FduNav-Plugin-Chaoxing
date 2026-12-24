import {load} from 'cheerio/slim'
import {isFatalRead, type Course, type CoursePage, type LearningItem, type ReadPage} from './model.ts'
import {parseScore, scoreHidden} from './scores.ts'

const index = 'https://stat2-ans.chaoxing.com/study-data/index'
const detail = 'https://stat2-ans.chaoxing.com/stat2/task/s/progress/detail'
const pageSize = 16
const pageLimit = 100
export const statisticsPages: readonly string[] = [index, detail]

type RecordData = Record<string, unknown>
interface Task {
    knowledgeId: string
    explicitChapter: boolean
    kind: LearningItem['kind']
    jobId: string
    relation: string
    watchedSeconds?: number
    status: LearningItem['status'] | 'conflict'
    grade?: {score: string, maxScore: string | null}
    scoreHidden?: boolean
}

export interface Statistics {
    courseId: string
    classId: string
    tasks: Task[]
    partial?: true
}

function record(value: unknown): RecordData | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordData : null
}

function identifier(value: unknown) {
    return (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,31}$/.test(String(value))
        ? String(value) : ''
}

function matches(data: RecordData, course: Course, cpi: string) {
    return Object.entries(data).every(([key, value]) => {
        if (key.toLowerCase() === 'courseid') return String(value) === course.courseId
        if (/^(class|clazz)id$/i.test(key)) return String(value) === course.classId
        if (key.toLowerCase() === 'cpi') return String(value) === cpi
        return true
    })
}

export {matches as matchesStatScope}

function address(page: CoursePage, route: string, course: Course) {
    const url = URL.canParse(page.url) && new URL(page.url)
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.origin + url.pathname !== route) return null
    const query = url.searchParams
    for (const key of ['courseid', 'clazzid', 'cpi']) if (query.getAll(key).length !== 1) return null
    const cpi = query.get('cpi')
    if (!cpi || !/^[\w-]{1,128}$/.test(cpi) || !matches(Object.fromEntries(query), course, cpi)) return null
    if (query.has('ut') || route !== index) {
        if (query.getAll('ut').length !== 1 || query.get('ut') !== 's') return null
    }
    return query
}

function scope($: ReturnType<typeof load>, course: Course, cpi: string) {
    if (URL.canParse(course.url) && new URL(course.url).searchParams.getAll('cpi').some(value => value !== cpi)) return false
    const valid = (selector: string, expected: string) => $(selector).toArray().every(node => {
        const value = $(node).attr('value')?.trim()
        return !value || value === expected
    })
    return valid('#courseid, #courseId', course.courseId) && valid('#clazzid, #clazzId, #classId', course.classId) &&
        valid('#cpi', cpi)
}

export function statisticsIndex(course: Course, page: CoursePage): string | null {
    const $ = load(page.html)
    const cpi = $('#cpi').attr('value')?.trim() || (URL.canParse(course.url) && new URL(course.url).searchParams.get('cpi'))
    if (!cpi || !/^[\w-]{1,128}$/.test(cpi) || !scope($, course, cpi)) return null
    return index + '?' + new URLSearchParams({courseid: course.courseId, clazzid: course.classId, cpi, ut: 's'})
}

function contextFields($: ReturnType<typeof load>) {
    const fields = {pEnc: new Set<string>(), jobEnc: new Set<string>()}
    for (const name of ['pEnc', 'jobEnc'] as const) {
        for (const input of $('input#' + name + ', input[name="' + name + '"]')) {
            const value = $(input).attr('value')?.trim()
            if (value) fields[name].add(value)
        }
    }
    const tokens = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|(['"\x60])(?:\\[\s\S]|(?!\1)[^\\])*\1|\b(?:pEnc|jobEnc)\b/g
    const literal = /^\s*[:=]\s*(['"])([\w+/=-]{1,1024})\1(?=\s*(?:[,;}]|$)|[ \t]*[\r\n]\s*(?:var|let|const)\s)/
    for (const script of $('script:not([src])')) {
        const source = $(script).text()
        if (!/pEnc|jobEnc/.test(source)) continue
        for (const match of source.matchAll(tokens)) {
            const name = match[1] ? match[0].slice(1, -1) : match[0]
            if (name !== 'pEnc' && name !== 'jobEnc') continue
            const prefix = source.slice(Math.max(0, match.index - 80), match.index)
            if (match[1] ? !/[{,]\s*$/.test(prefix) :
                !/(?:^|[,;{}\r\n])\s*(?:(?:var|let|const)\s+|window\.)?$/.test(prefix)) continue
            const value = literal.exec(source.slice(match.index + match[0].length))?.[2]
            if (value) fields[name].add(value)
        }
    }
    if (fields.pEnc.size > 1 || fields.jobEnc.size > 1) return null
    const [pEnc = ''] = fields.pEnc
    const [jobEnc = pEnc] = fields.jobEnc
    if (!/^[\w+/=-]{1,1024}$/.test(jobEnc) || pEnc && !/^[\w+/=-]{1,1024}$/.test(pEnc)) return null
    return {pEnc, jobEnc}
}

export function parseStatContext(page: CoursePage, course: Course) {
    const cpi = address(page, index, course)?.get('cpi')
    if (!cpi) return null
    const $ = load(page.html)
    if (!scope($, course, cpi)) return null
    const fields = contextFields($)
    return fields && {cpi, ...fields}
}

function completion(row: RecordData): Task['status'] {
    const status = typeof row.status === 'string' ? row.status.trim() : ''
    if (status === '未开放' || status === '未解锁') return 'unknown'
    const completed = status === '已完成' || row.status0 === 1 || row.status0 === '1'
    const incomplete = status === '未完成' || row.status0 === -1 || row.status0 === '-1'
    if (completed && incomplete) return 'conflict'
    return completed ? 'completed' : incomplete ? 'incomplete' : 'unknown'
}

function grade(data: unknown) {
    const fields = record(data)
    if (!fields || (fields.allowScore !== 1 && fields.allowScore !== '1' && fields.allowScore !== true) ||
        (fields.status !== 1 && fields.status !== '1')) return
    const value = (input: unknown) => (typeof input === 'string' || typeof input === 'number')
        && /^\d{1,6}(?:\.\d{1,6})?$/.test(String(input)) ? String(input) : null
    const maximum = fields.fullScore ?? fields.totalScore ?? fields.maxScore
    const {score, maxScore} = parseScore(value(fields.score), value(maximum))
    if (score === null || (maximum != null && (!maxScore || Number(maxScore) <= 0 || Number(score) > Number(maxScore)))) return
    return {score, maxScore}
}

function taskKind(type: unknown) {
    const name = typeof type === 'string' ? type.trim() : ''
    if (name === '视频') return 'video'
    if (['章节测验', '测验', '单元测验', '单元小测'].includes(name)) return 'quiz'
}

function watchTime(row: RecordData) {
    if (!Array.isArray(row.list) || row.list.length !== 1 || row.status === '未开放' || row.status === '未解锁') return
    const raw = record(row.list[0])?.watchTime
    if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+$/.test(raw))) return
    const ms = Number(raw)
    if (Number.isSafeInteger(ms) && ms >= 0) return {watchedSeconds: Math.floor(ms / 1000)}
}

function taskRecord(row: RecordData, parentId: unknown, kind: Task['kind']): Task | null {
    const ids = [row.chapterId, row.chapterid, row.knowledgeId, row.knowledgeid]
        .filter(value => value != null && value !== '' && value !== 0 && value !== '0').map(identifier)
    const knowledgeId = ids.length ? ids[0] : identifier(parentId)
    if (!knowledgeId || ids.some(id => id !== knowledgeId)) return null
    const job = row.jobId ?? row.jobid
    if (job != null && typeof job !== 'string' && !Number.isSafeInteger(job)) return null
    if (row.jobid != null && String(row.jobid) !== String(job)) return null
    const jobId = job == null || job === 0 || job === '0' ? '' : String(job).trim()
    if (jobId && !/^[\w.:-]{1,256}$/.test(jobId)) return null
    const relation = kind === 'quiz' ? identifier(row.workRelationId) : ''
    if (!jobId && !relation) return null
    const status = completion(row)
    const hidden = kind === 'quiz' && (scoreHidden(row) || scoreHidden(record(row.workScore) ?? {}))
    return {knowledgeId, explicitChapter: ids.length > 0, kind, jobId, relation, status,
        ...(kind === 'video' ? watchTime(row) : {}),
        ...(hidden ? {scoreHidden: true} : {}),
        grade: !hidden && kind === 'quiz' && status === 'completed' ? grade(row.workScore) : undefined}
}

function parseTasks(groups: unknown[], course: Course, cpi: string) {
    const tasks: Task[] = []
    let skipped = false
    let entries = 0
    for (const group of groups) {
        const chapter = record(group)
        if (!chapter) {
            skipped = true
            continue
        }
        if (!matches(chapter, course, cpi)) return null
        if (chapter.list == null && !taskKind(chapter.type)) continue
        if (!Array.isArray(chapter.list)) {
            skipped = true
            continue
        }
        entries += chapter.list.length
        for (const entry of chapter.list) {
            const row = record(entry)
            if (!row) {
                skipped = true
                continue
            }
            if (!matches(row, course, cpi)) return null
            const kind = taskKind(row.type)
            if (!kind) continue
            const task = taskRecord(row, chapter.id, kind)
            if (task) tasks.push(task)
            else skipped = true
        }
    }
    return {tasks, skipped, entries}
}

function count(value: unknown) {
    if (value == null || value === '' || value === 0 || value === '0') return undefined
    return Number(identifier(value)) || NaN
}

export async function readStatistics(course: Course, page: CoursePage, read: ReadPage,
                                     report?: (message: string) => void): Promise<Statistics | null> {
    let current = 0
    let stage = '读取失败'
    const note = (reason: string) => report?.((current ? '任务点第 ' + current + ' 页' : '学习统计入口') + reason)
    function reject(reason: string) {
        note(reason)
        return null
    }
    try {
        const url = statisticsIndex(course, page)
        if (!url) return reject('参数不完整')
        const context = parseStatContext(await read(url), course)
        if (!context || context.cpi !== new URL(url).searchParams.get('cpi')) return reject('无法确认')
        const {courseId, classId} = course
        const query = new URLSearchParams({clazzid: classId, courseid: courseId, cpi: context.cpi, ut: 's',
            pEnc: context.jobEnc, page: '1', pageSize: String(pageSize), status: '0'})
        const tasks: Task[] = []
        const seen = new Set<string>()
        let pages: number | undefined, total: number | undefined
        let groupsRead = 0, entriesRead = 0
        let partial = false
        for (let n = 1; n <= pageLimit; n++) {
            current = n
            stage = '读取失败'
            query.set('page', String(n))
            const response = await read(detail + '?' + query)
            const final = address(response, detail, course)
            if (!final || [...query].some(([key, value]) => final.getAll(key).length !== 1 || final.get(key) !== value)) {
                return reject('地址不匹配')
            }
            stage = '响应格式无法解析'
            const root = record(JSON.parse(response.html.replace(/^\uFEFF/, '')))
            const data = record(root?.data)
            if (!root || root.status === false) return reject('未返回成功结果')
            if (!data || !Array.isArray(data.results)) return reject('列表结构无法识别')
            if (!matches(root, course, context.cpi) || !matches(data, course, context.cpi)) {
                return reject('归属不匹配')
            }
            const info = record(data.pageInfo)
            const declared = count(info?.totalPage) ?? count(data.totalPage) ?? count(data.totalPages)
            if (declared !== undefined) {
                if (!Number.isSafeInteger(declared) || declared > pageLimit || declared < n || pages && declared !== pages) {
                    return reject('页数异常')
                }
                pages = declared
            }
            if (!pages) {
                const size = count(data.total) ?? count(data.count) ?? count(info?.total)
                if (size !== undefined) {
                    if (!Number.isSafeInteger(size) || size > pageLimit * pageSize || total && size !== total) {
                        return reject('总数异常')
                    }
                    total = size
                }
            }
            if (!data.results.length) {
                if (n === 1) return reject('没有记录')
                if (pages || total) {
                    partial = true
                    note('提前结束，仅保留编号匹配结果')
                }
                break
            }
            const parsed = parseTasks(data.results, course, context.cpi)
            if (!parsed) return reject('行归属不匹配')
            if (parsed.skipped) {
                partial = true
                note('跳过异常记录，仅保留编号匹配结果')
            }
            if (parsed.tasks.length) {
                const key = JSON.stringify(parsed.tasks)
                if (seen.has(key)) return reject('分页重复')
                seen.add(key)
                tasks.push(...parsed.tasks)
            }
            groupsRead += data.results.length
            entriesRead += parsed.entries
            if (pages) {
                if (n === pages) break
            } else if (total) {
                if (groupsRead >= total || entriesRead === total && data.results.length < pageSize) break
            } else if (data.results.length < pageSize && parsed.entries < pageSize) break
            if (n === pageLimit) return reject('超过页数上限')
        }
        if (!tasks.length) return reject('没有可识别的视频或小测')
        return {courseId, classId, tasks, ...(partial ? {partial: true} : {})}
    } catch (error) {
        if (isFatalRead(error)) throw error
        return reject(stage)
    }
}

function exact(item: LearningItem, task: Task) {
    const workId = /^(?:workid-?|work-?)?(\d+)$/i.exec(item.id)?.[1]
    if (task.relation && workId) {
        const named = /^workid-?(\d+)$/i.exec(task.jobId)?.[1]
        return (!named || named === task.relation) && workId === task.relation
    }
    return item.id === task.jobId
}

function single(item: LearningItem, task: Task) {
    if (task.relation && /^(?:workid-?|work-?)?\d+$/i.test(item.id)) return false
    const otherFormat = task.kind === 'video' ? /^video-/i : /^work-/i
    return !task.jobId || /^card-\d+-\d+$/.test(item.id) ||
        (otherFormat.test(task.jobId) && /^(?:workid|videoid)?\d+$/i.test(item.id))
}

export function applyStatistics(items: LearningItem[], stats: Statistics | null): LearningItem[] {
    if (!stats) return items
    const scoped = items.filter(item => item.courseId === stats.courseId && item.classId === stats.classId)
    return items.map(item => {
        if (item.courseId !== stats.courseId || item.classId !== stats.classId || item.locked || item.statusConflict) return item
        const group = scoped.filter(other => other.kind === item.kind && other.knowledgeId === item.knowledgeId)
        const tasks = stats.tasks.filter(other => other.kind === item.kind && other.knowledgeId === item.knowledgeId)
        const matched = tasks.filter(row => exact(item, row))
        const task = matched.length === 1 && group.filter(row => exact(row, matched[0])).length === 1
            ? matched[0] : !stats.partial && group.length === 1 && tasks.length === 1 && single(item, tasks[0]) ? tasks[0] : null
        if (!task) return item
        const source = task.scoreHidden ? {...item, scoreHidden: true, score: undefined} :
            task.watchedSeconds != null && exact(item, task) ? {...item, watchedSeconds: task.watchedSeconds} : item
        if (task.status === 'unknown') return source
        if (task.status === 'conflict' || !item.bySection && item.status !== 'unknown' && item.status !== task.status) {
            return {...source, status: 'unknown', statusConflict: true, statusText: '状态未知', progress: null, score: null, maxScore: null}
        }
        const updated = {...source, status: task.status, statusText: task.status === 'completed' ? '已完成' : '未完成'}
        delete updated.bySection
        if (task.status === 'incomplete') delete updated.sectionComplete
        if (task.status === 'incomplete' && (item.score != null || item.maxScore != null)) {
            updated.score = updated.maxScore = null
        } else if (task.grade && !updated.scoreHidden) {
            if ((item.score != null && Number(item.score) !== Number(task.grade.score)) ||
                (item.maxScore != null && task.grade.maxScore != null && Number(item.maxScore) !== Number(task.grade.maxScore))) {
                return {...updated, score: null, maxScore: null}
            }
            updated.score = task.grade.score
            updated.maxScore = task.grade.maxScore ?? item.maxScore ?? null
        }
        return updated
    })
}
