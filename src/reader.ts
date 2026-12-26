import type {SchoolClient} from './services.ts'
import {isFatalRead, ReadInterrupted, type Course, type CoursePage, type Exam, type Homework, type LearningItem} from './model.ts'
import {
    allCoursesUrl, catalogUrl, courseDocument, currentTermUrl, gradeMaximum, gradeUrl, inboxRoster, mergeDates,
    parseCatalog, parseCourse, parseModernPage, readUrl, studentCourseUrl, UnrecognizedPage
} from './parser.ts'
import {examPages, readExams} from './exams.ts'
import {CardProblem, confirmSnapshots, knowledgeConcurrency, learningPages, readLearning, reconcileSections, type SectionSnapshot, type IncompleteSection} from './learning.ts'
import {digest} from './cache.ts'
import {inboxPages, readInbox} from './inbox.ts'
import {applyStatistics, parseStatContext, readStatistics, statisticsIndex, statisticsPages} from './statistics.ts'
import {applyQuizList, quizList, readQuizList, recoverMissingTasks} from './quiz-statistics.ts'
import {applyJobLists, jobListPages, readJobLists} from './job-lists.ts'
import {createReadPool} from './read-pool.ts'
import {courseNodesPage, readCourseNodes} from './course-nodes.ts'
import type {Section} from './chapters.ts'

export type Batch = {
    semester: string
    courseCount: number
    syncedAt: string
    warning?: string
} & ({kind: 'homework'; items: Homework[]; student: string; courses: Omit<Course, 'url'>[]; historyAvailable: boolean} |
    {kind: 'exam'; exams: Exam[]} |
    {kind: 'learning'; learning: LearningItem[]; knowledgeCount: number; lockedCount: number; statsSummary: string;
        cardQueries: number; reusedCount: number})

export class WindowClosed extends ReadInterrupted {
    constructor() {
        super('学习通会话已结束，请重新登录。')
    }
}

class PageUnavailable extends ReadInterrupted {}
class MissingStatistic extends Error {
    readonly status: number
    constructor(message: string, status: number) {
        super(message)
        this.status = status
    }
}
class PageSizeRejected extends Error {}
const statRoutes = new Set([...statisticsPages, quizList])
const jobRoutes = new Set(jobListPages)
const nodeRoutes = new Set([courseNodesPage])
const learningRoutes = new Set(learningPages)

function responseCategory(response: {headers?: Record<string, string>, body?: unknown}) {
    if (typeof response.body !== 'string' || !response.body.trim()) return '无正文'
    const type = response.headers?.['content-type']?.toLowerCase().split(';')[0]
    if (type === 'application/json') return 'JSON'
    if (type === 'text/html') return 'HTML'
    return '其他格式'
}

function sessionReader(net: SchoolClient['net'], sessionId: string, signal: AbortSignal,
                       pool = createReadPool(signal)) {
    async function fetchPage(url: string) {
        signal.throwIfAborted()
        const requestId = crypto.randomUUID()
        const abort = () => void net.abort(requestId).catch(() => undefined)
        signal.addEventListener('abort', abort, {once: true})
        try {
            return await net.fetch({
                sessionId, requestId, url, method: 'GET', responseType: 'text', responseHeaders: ['location']
            })
        } catch (error) {
            signal.throwIfAborted()
            if (error instanceof Error && /窗口不存在|窗口已关闭|授权已变更/.test(error.message)) throw new WindowClosed()
            if (error instanceof Error && /^(?:目标地址超出插件授权范围|目标地址不在当前会话范围内)$/.test(error.message)) {
                throw new UnrecognizedPage(null)
            }
            throw new PageUnavailable('未能访问学习通，请检查网络后重试。')
        } finally {
            signal.removeEventListener('abort', abort)
        }
    }

    return async function read(input: string, routes?: Set<string>, graded?: Homework) {
        const check = (target: string, base?: string) =>
            graded ? gradeUrl(target, graded, base) : readUrl(target, base, routes)
        let url = check(input)
        for (let step = 0; step < 10; step++) {
            const card = routes === learningRoutes && learningPages.slice(1).some(route => url.startsWith(route + '?'))
            const response = await pool(signal, () => fetchPage(url))
            signal.throwIfAborted()
            if ((routes === jobRoutes || routes === nodeRoutes) && response.status !== 200) {
                const kind = routes === jobRoutes ? '任务列表' : '批量知识点'
                throw new MissingStatistic(kind + ' HTTP ' + response.status + '（' + responseCategory(response) + '）', response.status)
            }
            if (card && (response.status === 403 || response.status === 404)) {
                throw new CardProblem(response.status === 403 ? '卡片 HTTP 403' : '卡片 HTTP 404')
            }
            if (card && response.status === 202) throw new ReadInterrupted('知识点查询暂不可用，已停止本轮读取。')
            if (routes === inboxRoutes && response.status !== 200) {
                if (response.status === 429) throw new ReadInterrupted('收件箱请求过于频繁，请稍后再试。')
                throw new Error('收件箱列表暂不可用')
            }
            if (routes === statRoutes && response.status !== 200) {
                if ((response.status === 400 || response.status === 422) && url.startsWith(quizList + '?')) {
                    const query = new URL(url).searchParams
                    if (query.get('page') === '1' && query.get('pageSize') === '200') throw new PageSizeRejected()
                }
                if ([403, 404].includes(response.status)) {
                    const source = url.startsWith(statisticsPages[0] + '?') ? '统计入口' :
                        url.startsWith(quizList + '?') ? '测验列表' : '任务明细'
                    throw new MissingStatistic(source + '未提供数据（HTTP ' + response.status + '，' + responseCategory(response) + '）', response.status)
                }
                const location = response.headers?.location
                if ([301, 302, 303, 307, 308].includes(response.status) && location && URL.canParse(location, url)) {
                    const next = new URL(location, url)
                    const before = new URL(url)
                    if (before.origin + before.pathname === statisticsPages[0] &&
                        next.origin + next.pathname === statisticsPages[0] &&
                        ['courseid', 'clazzid', 'cpi'].every(name => next.searchParams.getAll(name).length === 1 &&
                            next.searchParams.get(name) === before.searchParams.get(name)) &&
                        next.searchParams.getAll('ut').length <= 1 &&
                        next.searchParams.getAll('ut').every(role => role === 's') &&
                        [...next.searchParams.keys()].every(key => ['courseid', 'clazzid', 'cpi', 'ut'].includes(key))) {
                        url = check(next.href)
                        continue
                    }
                }
                throw new PageUnavailable('学习统计未返回可用页面（HTTP ' + response.status + '）')
            }
            if ([301, 302, 303, 307, 308].includes(response.status)) {
                const location = response.headers.location
                if (!location) throw new Error('学习通未返回跳转地址。')
                if (URL.canParse(location, url) && new URL(location, url).hostname === 'passport2.chaoxing.com') {
                    throw new WindowClosed()
                }
                url = check(location, url)
                continue
            }
            if (response.status === 401) throw new WindowClosed()
            if (response.status === 403) throw new Error('超星拒绝了本次访问，请稍后重试或重新登录。')
            if (response.status === 404) throw new Error('超星未找到此页面。')
            if (response.status === 429) throw new ReadInterrupted('请求过于频繁，请稍后再试。')
            if (!response.ok || typeof response.body !== 'string') throw new PageUnavailable('学习通暂时无法返回页面，请稍后重试。')
            if (routes !== inboxRoutes && routes !== statRoutes && routes !== jobRoutes && routes !== nodeRoutes &&
                /<title>\s*(?:用户|超星|学习通)登录\s*<\/title>/i.test(response.body)) {
                throw new WindowClosed()
            }
            return {url, html: response.body}
        }
        throw new Error('学习通页面跳转过多，请重新登录。')
    }
}

const inboxRoutes = new Set(inboxPages)

export async function readMessages(net: SchoolClient['net'], sessionId: string, signal: AbortSignal,
                                   progress: (text: string) => void, pool?: ReturnType<typeof createReadPool>) {
    const read = sessionReader(net, sessionId, signal, pool)
    progress('正在同步收件箱…')
    try {
        const result = await readInbox(url => read(url, inboxRoutes), n => progress('正在同步收件箱 · 第 ' + n + ' 页'))
        signal.throwIfAborted()
        return {messages: result.messages, inboxSyncedAt: new Date().toISOString(), inboxWarning: result.warning}
    } catch (error) {
        signal.throwIfAborted()
        if (error instanceof WindowClosed) throw error
        return {inboxWarning: '收件箱暂未同步，其他课程数据不受影响。'}
    }
}

interface SyncOptions {
    delay?: () => Promise<void>
    pool?: ReturnType<typeof createReadPool>
    jobLists?: boolean
    courseNodes?: boolean
    blockedStats?: Set<string>
    skipLearningFor?: string
    includeInboxRoster?: boolean
    previous?: (course: Course, semester: string) => Promise<SectionSnapshot[]>
    save?: (course: Course, semester: string, sections: SectionSnapshot[]) => Promise<void>
    preview?: (learning: LearningItem[], knowledgeCount: number, lockedCount: number) => void
}

export async function* readSemester(net: SchoolClient['net'], sessionId: string, signal: AbortSignal,
                                    progress: (text: string) => void, options: SyncOptions = {}): AsyncGenerator<Batch> {
    const workers = new AbortController()
    const active = AbortSignal.any([signal, workers.signal])
    const read = sessionReader(net, sessionId, active, options.pool ?? createReadPool(active, options.delay))
    const blocked = options.blockedStats ?? new Set<string>()
    const students = new Set<string>()
    const identified = new Map<Course, string>()
    let gradesAvailable = true
    async function ordered<T, R>(group: T[], task: (entry: T, index: number) => Promise<R>) {
        const results = new Array<R>(group.length)
        let next = 0
        async function worker() {
            while (next < group.length) {
                active.throwIfAborted()
                const index = next++
                try {
                    results[index] = await task(group[index], index)
                } catch (error) {
                    workers.abort(error)
                    throw error
                }
            }
        }
        const slots = Math.min(group.length, knowledgeConcurrency - 1)
        await Promise.all(Array.from({length: slots}, worker))
        active.throwIfAborted()
        return results
    }
    async function fillMaxScores(rows: Homework[]) {
        for (const item of rows) {
            if (!gradesAvailable || !item.url || item.status !== 'completed' || item.score === null || item.maxScore) continue
            try {
                const page = await read(item.url, undefined, item)
                item.maxScore = gradeMaximum(page.html, item)
            } catch (error) {
                signal.throwIfAborted()
                if (error instanceof PageUnavailable) gradesAvailable = false
                else if (isFatalRead(error)) throw error
            }
        }
    }

    async function coursePage(course: Course) {
        let page
        try {
            page = await read(course.url)
        } catch (error) {
            const middle = studentCourseUrl(course)
            if (!(error instanceof UnrecognizedPage) || !middle) throw error
            page = await read(middle)
        }
        const $ = courseDocument(page.html, course)
        const user = $('input#userId, input#userid').first().attr('value')?.trim()
        if (user && /^[1-9]\d{0,31}$/.test(user)) {
            students.add(user)
            identified.set(course, user)
        }
        if (students.size > 1) throw new WindowClosed()
        return page
    }

    async function workList(course: Course, url: string) {
        const items = new Map<string, Homework>()
        let pages = 1
        const list = new URL(url)
        for (let n = 1; n <= pages; n++) {
            if (n > 1) list.searchParams.set('pageNum', String(n))
            const page = await read(list.href)
            const parsed = parseModernPage(page.html, course, page.url)
            pages = Math.max(pages, parsed.pages)
            const size = items.size
            for (const row of parsed.items) items.set(row.id, row)
            if (n > 1 && size === items.size) throw new Error('作业分页返回重复结果')
        }
        return [...items.values()]
    }

    progress('正在读取本学期课程…')
    const catalog = await read(catalogUrl)
    const term = currentTermUrl(catalog.html)
    const selected = term ? await read(term) : catalog
    if (term && currentTermUrl(selected.html)) throw new Error('学习通未切换到当前学期，请重新同步。')
    const {semester, courses} = parseCatalog(selected.html)
    const roster = courses.map(({courseId, classId, courseName}) => ({courseId, classId, courseName}))
    let historyAvailable = false
    if (options.includeInboxRoster) {
        let all = inboxRoster(catalog.html)
        if (!all) {
            try {
                const history = await read(allCoursesUrl, new Set([allCoursesUrl.split('?')[0]]))
                all = inboxRoster(history.html)
            } catch (error) {
                if (isFatalRead(error) && !(error instanceof PageUnavailable)) throw error
            }
        }
        if (all?.length) {
            roster.push(...all)
            historyAvailable = true
        }
    }
    const available: {course: Course, page: CoursePage, index: number}[] = []
    const entryFailures: string[] = []
    const items: Homework[] = []
    const failures: string[] = []
    function describe(error: unknown, index: number, stage: string) {
        signal.throwIfAborted()
        if (isFatalRead(error) || !(error instanceof Error)) throw error
        const reason = error instanceof UnrecognizedPage ? '未支持的页面' + error.route :
            /^[\u3400-\u9fff]/.test(error.message) && !/https?:|[?&=]/i.test(error.message) ? error.message : '无法识别页面'
        return '第 ' + (index + 1) + ' 门课的' + stage + ' · ' + reason
    }
    function batch(issues: string[]) {
        const warning = issues.length ? '有 ' + issues.length + ' 门课数据不完整。' + issues[0] : undefined
        return {semester, courseCount: courses.length, syncedAt: new Date().toISOString(), warning}
    }
    const homework = await ordered(courses, async (course, index) => {
        progress('正在读取作业 ' + (index + 1) + ' / ' + courses.length + ' · ' + course.courseName)
        let stage = '课程入口'
        let rows: Homework[] = []
        let page: CoursePage | undefined
        try {
            page = await coursePage(course)
            stage = '作业列表'
            const {modernUrl, legacyUrl} = parseCourse(page.html, course, page.url)
            rows = await workList(course, modernUrl)
            if (!rows.length) return {page, rows}
            stage = '截止时间'
            if (!legacyUrl) throw new Error('未提供旧版时间列表')
            const dated = mergeDates(rows, (await read(legacyUrl)).html)
            await fillMaxScores(dated)
            return {page, rows: dated}
        } catch (error) {
            const reason = describe(error, index, stage)
            return {page, rows: rows.map(row => ({...row, datesUnavailable: true})), reason}
        }
    })
    for (const [index, {page, rows, reason}] of homework.entries()) {
        if (page) available.push({course: courses[index], page, index})
        items.push(...rows)
        if (reason) {
            failures.push(reason)
            if (!page) entryFailures.push(reason)
        }
    }
    if (!available.length) throw new Error(batch(failures).warning)
    const student = students.size ? await digest([...students][0]) : ''
    yield {...batch(failures), kind: 'homework', items, student, courses: roster, historyAvailable}

    const exams: Exam[] = []
    const examFailures = [...entryFailures]
    const examRoutes = new Set(examPages)
    const examLists = await ordered(available, async ({course, page, index}) => {
        progress('正在读取考试 ' + (index + 1) + ' / ' + courses.length + ' · ' + course.courseName)
        try {
            return {rows: await readExams(course, page, url => read(url, examRoutes))}
        } catch (error) {
            return {rows: [], reason: describe(error, index, '考试列表')}
        }
    })
    for (const {rows, reason} of examLists) {
        exams.push(...rows)
        if (reason) examFailures.push(reason)
    }
    yield {...batch(examFailures), kind: 'exam', exams}
    if (semester === options.skipLearningFor) return

    const learning: LearningItem[] = []
    let knowledgeCount = 0
    let lockedCount = 0
    let cardQueries = 0
    let reusedCount = 0
    const learningFailures = [...entryFailures]
    const cardIssues = new Map<string, number>()
    let statsAvailable = true
    let taskRows = 0
    let quizRows = 0
    let resolved = 0
    let missing = ''
    const counters = {matched: 0, unrecognized: 0, conflicts: 0}
    let unmatched = 0
    let tasksIssue = ''
    let listsIssue = ''
    let nodeIssue = ''
    let nodeMatches = 0
    let extra = 0
    let listCourses = 0
    let skipped = 0
    function courseStatistics(course: Course, page: CoursePage) {
        const userId = identified.get(course)
        let jobLists: Awaited<ReturnType<typeof readJobLists>> | undefined
        let jobCheckAt = 0
        let jobAttempted = false
        let started = false
        let running = false
        let quizzesRequested = false
        let context: ReturnType<typeof parseStatContext> = null
        let stats: Awaited<ReturnType<typeof readStatistics>> = null
        let list: Awaited<ReturnType<typeof readQuizList>> = new Map()
        let examined = 0
        let needsTasks = false
        let needsQuizzes = false

        async function enrichDirectory(sections: Section[]) {
            if (!options.courseNodes || !userId || blocked.has('nodes') || !statsAvailable) return
            try {
                const bulk = await readCourseNodes({...course, userId}, url => read(url, nodeRoutes))
                if (bulk.courseId !== course.courseId || bulk.classId !== course.classId) return
                let conflicts = 0
                for (const section of sections) {
                    const record = bulk.nodes.get(section.knowledgeId)
                    if (!record || section.locked || section.explicitZeroJobs) continue
                    const total = record.finished + record.unfinished
                    if (!total) continue
                    if (section.minimumJobs && section.minimumJobs !== total ||
                        section.pending !== null && section.pending !== record.unfinished ||
                        section.allCompleted && record.unfinished > 0) {
                        conflicts++
                        continue
                    }
                    nodeMatches++
                    section.nodeProgress = {completed: record.finished, total}
                    section.minimumJobs = total
                    section.pending = record.unfinished
                    section.allCompleted = record.unfinished === 0
                }
                if (conflicts) nodeIssue ||= '已跳过与目录不符的知识点统计'
            } catch (error) {
                active.throwIfAborted()
                if (error instanceof WindowClosed) throw error
                nodeIssue ||= error instanceof MissingStatistic ? error.message : '批量知识点未返回可核验记录'
                if (error instanceof MissingStatistic) {
                    blocked.add('nodes')
                    if ([202, 401, 429].includes(error.status)) blocked.add('jobs')
                    if ([202, 429].includes(error.status)) statsAvailable = false
                }
            }
        }

        async function load(total: number) {
            running = true
            try {
                if (!started) {
                    started = true
                    const index = statisticsIndex(course, page)
                    if (!index) {
                        missing ||= '课程未提供学习统计入口'
                        return
                    }
                    const indexPage = await read(index, statRoutes)
                    context = parseStatContext(indexPage, course)
                    if (!context) {
                        missing ||= '未能确认学习统计入口'
                        return
                    }
                    const key = 'details:' + course.courseId + ':' + course.classId
                    if (blocked.has(key)) tasksIssue ||= '任务明细本会话已拒绝（HTTP 403）'
                    else stats = await readStatistics(course, page, async url => {
                        if (url === index) return indexPage
                        try {
                            return await read(url, statRoutes)
                        } catch (error) {
                            if (error instanceof MissingStatistic) {
                                tasksIssue ||= error.message
                                if (error.status === 403) blocked.add(key)
                            }
                            throw error
                        }
                    }, issue => { tasksIssue ||= issue })
                    taskRows += stats?.tasks.length ?? 0
                }
                if (context?.pEnc && needsQuizzes && !quizzesRequested) {
                    quizzesRequested = true
                    try {
                        list = await readQuizList(course, context, url => read(url, statRoutes), total > 32 ? 200 : 16)
                    } catch (error) {
                        if (!(error instanceof PageSizeRejected)) throw error
                        list = await readQuizList(course, context, url => read(url, statRoutes))
                    }
                    quizRows += list.size
                }
            } catch (error) {
                signal.throwIfAborted()
                if (error instanceof WindowClosed) throw error
                if (error instanceof PageUnavailable) {
                    statsAvailable = false
                    missing = error.message
                } else missing ||= error instanceof MissingStatistic ? error.message : '部分课程未返回可匹配的学习统计'
            } finally {
                running = false
            }
        }

        function eligible(item: LearningItem) {
            return item.status === 'unknown' && !item.statusConflict && !item.locked &&
                !item.scoreHidden && !/^card-\d+-\d+$/.test(item.id)
        }

        async function loadJobs() {
            if (!options.jobLists || !userId || jobAttempted || !statsAvailable) return
            jobAttempted = true
            if (blocked.has('jobs')) {
                listsIssue ||= '本会话任务列表不可用'
                return
            }
            running = true
            try {
                jobLists = await readJobLists({...course, userId}, url => read(url, jobRoutes), 3)
                listCourses++
                listsIssue ||= jobLists.warning ?? ''
            } catch (error) {
                active.throwIfAborted()
                if (error instanceof WindowClosed) throw error
                blocked.add('jobs')
                if (error instanceof MissingStatistic && [202,429].includes(error.status)) statsAvailable = false
                listsIssue = error instanceof MissingStatistic ? error.message : '任务列表未返回可核验记录'
            } finally {
                running = false
            }
        }

        function prefetch(rows: LearningItem[], partial: boolean, total: number) {
            if (partial) needsQuizzes = true
            while (examined < rows.length) {
                const row = rows[examined++]
                needsTasks ||= row.status === 'unknown'
                needsQuizzes ||= row.kind === 'quiz'
            }
            if (running || !statsAvailable || !needsTasks && !needsQuizzes) return
            if (!started || needsQuizzes && !quizzesRequested && context?.pEnc) return load(total)
            if (options.jobLists && userId && !jobAttempted && rows.length >= jobCheckAt + 12) {
                jobCheckAt = rows.length
                if (reconcileSections(preview(rows)).some(eligible)) return loadJobs()
            }
        }

        function preview(rows: LearningItem[]) {
            const result = applyQuizList(applyStatistics(rows, stats), list, stats)
            return result.map(item => item.kind === 'quiz' && item.score != null && !list.size
                ? {...item, score: null} : item)
        }

        async function finish(rows: LearningItem[], incomplete: IncompleteSection[], total: number) {
            await prefetch(rows, !!incomplete.length, total)
            if (!started && (needsTasks || needsQuizzes) && !statsAvailable) skipped++
            let updated = applyStatistics(rows, stats)
            if (quizzesRequested && list.size) {
                const unknown = updated.filter(row => row.kind === 'quiz' && row.status === 'unknown').length
                const previousMatches = counters.matched
                updated = applyQuizList(updated, list, stats, counters)
                unmatched += Math.max(0, unknown - (counters.matched - previousMatches))
            }
            resolved += updated.filter((item, index) => rows[index].status === 'unknown' && item.status !== 'unknown').length
            const recovered = recoverMissingTasks(course, updated, incomplete, stats, list)
            resolved += recovered.length - updated.length
            const reconciled = reconcileSections(recovered)
            resolved += reconciled.filter((row, n) => row.status !== 'unknown' && recovered[n].status === 'unknown').length
            if (!reconciled.some(eligible)) return reconciled
            await loadJobs()
            if (!jobLists) return reconciled
            const updatedJobs = applyJobLists(reconciled, jobLists)
            extra += updatedJobs.filter((row, n) => row.status !== 'unknown' && reconciled[n].status === 'unknown').length
            const final = jobLists.warning ? updatedJobs : reconcileSections(updatedJobs)
            resolved += final.filter((row, n) => row.status !== 'unknown' && updatedJobs[n].status === 'unknown').length
            return final
        }
        return {prefetch, preview, finish, enrichDirectory}
    }

    for (const {course, page, index} of available) {
        signal.throwIfAborted()
        const label = '课程 ' + (index + 1) + ' / ' + courses.length + ' · '
        progress(label + '正在读取章节目录')
        try {
            const previous = await options.previous?.(course, semester)
            signal.throwIfAborted()
            const statistics = courseStatistics(course, page)
            const result = await readLearning(course, page, url => {
                if (url.startsWith(learningPages[1] + '?')) cardQueries++
                return read(url, learningRoutes)
            },
                (finished, total, inProgress) => progress(label + '已核对 ' + finished + ' / ' + total +
                    ' 个知识点' + (inProgress ? ' · 正在读取 ' + inProgress + ' 个' : '')),
                options.preview && ((rows, processed, locked) => {
                    signal.throwIfAborted()
                    options.preview?.([...learning, ...statistics.preview(rows)], knowledgeCount + processed, lockedCount + locked)
                }), {concurrency: knowledgeConcurrency, previous, prefetch: statistics.prefetch,
                    enrichDirectory: statistics.enrichDirectory})
            signal.throwIfAborted()
            if (result.items.length || result.incomplete.length) progress(label + '正在核对学习统计')
            const reconciled = await statistics.finish(result.items, result.incomplete, result.knowledgeCount)
            for (const gap of result.incomplete) cardIssues.set(gap.reason, (cardIssues.get(gap.reason) ?? 0) + 1)
            learning.push(...reconciled)
            knowledgeCount += result.knowledgeCount
            lockedCount += result.lockedCount
            reusedCount += result.reusedCount
            await options.save?.(course, semester, confirmSnapshots(result.sections, reconciled))
            if (result.warning) learningFailures.push(label + result.warning)
        } catch (error) {
            if (isFatalRead(error)) workers.abort()
            learningFailures.push(describe(error, index, '知识点'))
        }
    }
    const statsSummary = ['任务点明细 ' + taskRows + ' 条', '测验统计 ' + quizRows + ' 条', '补全 ' + (resolved + extra) + ' 项状态',
        nodeMatches ? '批量核对 ' + nodeMatches + ' 个知识点' : '', nodeIssue,
        listCourses ? '其中任务列表补全 ' + extra + ' 项' : '', listsIssue,
        ...Array.from(cardIssues, ([name, count]) => name + ' ' + count + ' 节'),
        tasksIssue, missing, skipped ? skipped + ' 门课未查统计' : '',
        unmatched ? unmatched + ' 项小测未匹配' : '',
        counters.unrecognized ? counters.unrecognized + ' 项小测状态未识别' : '',
        counters.conflicts ? counters.conflicts + ' 项小测状态冲突' : ''].filter(Boolean).join(' · ')
    yield {...batch(learningFailures), kind: 'learning', learning, knowledgeCount, lockedCount, statsSummary, cardQueries, reusedCount}
}
