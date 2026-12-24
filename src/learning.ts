import {load} from 'cheerio/slim'
import {directoryPage, learningLabel, readSections, type Section} from './chapters.ts'
import {isFatalRead, type Course, type CoursePage, type LearningItem, type ReadPage} from './model.ts'
import {parseScore, scoreHidden} from './scores.ts'

const cardsPage = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards'
const cardRoutes = [cardsPage, 'https://mooc1.chaoxing.com/knowledge/cards']
export const learningPages: readonly string[] = [directoryPage, ...cardRoutes]
const maxCards = 50
export const knowledgeConcurrency = 6
type Metadata = Record<string, unknown>

export interface SectionSnapshot {
    knowledgeId: string
    fingerprint: string
    checkedAt: number
    items: LearningItem[]
    confirmedComplete?: boolean
    flagsChecked?: boolean
}

export interface IncompleteSection {
    section: Section
    offset: number
    details: Pick<LearningItem, 'courseProgress' | 'nodeProgress' | 'opensAt' | 'closesAt'>
    reason: string
}

interface SectionResult {
    items: LearningItem[]
    state: 'done' | 'partial' | 'locked'
    snapshot?: SectionSnapshot
    reused?: boolean
    reason?: string
}

export class CardProblem extends Error {
    constructor(reason: '卡片格式异常' | '归属不匹配' | '卡片总数冲突' | '卡片地址无效' |
        '卡片 HTTP 403' | '卡片 HTTP 404' | '卡片缺失' | '附件结构异常' | '重复卡片' | '超过卡片上限' |
        '首张无数据' | '后续无数据' | '首张为空' | '卡片缺少正文') {
        super(reason)
    }
}

function record(value: unknown): Metadata {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Metadata : {}
}

function cardData(html: string) {
    const match = /\bmArg\s*=\s*\{(?!\s*\})/.exec(html)
    if (!match) return null
    const start = match.index + match[0].length - 1
    let depth = 0
    let quoted = false
    for (let i = start; i < html.length; i++) {
        const ch = html[i]
        if (quoted && ch === '\\') i++
        else if (ch === '"') quoted = !quoted
        else if (!quoted && ch === '{') depth++
        else if (!quoted && ch === '}' && --depth === 0) {
            try {
                return record(JSON.parse(html.slice(start, i + 1)))
            } catch {
                throw new CardProblem('卡片格式异常')
            }
        }
    }
    throw new CardProblem('卡片格式异常')
}

function checkCard(page: CoursePage, course: Course, section: Section, num: number, defaults: Metadata) {
    const url = new URL(page.url)
    if (url.username || url.password || url.protocol !== 'https:' || !cardRoutes.includes(url.origin + url.pathname)) {
        throw new CardProblem('卡片地址无效')
    }
    const ids = new Map([
        ['courseid', course.courseId], ['clazzid', course.classId], ['classid', course.classId],
        ['knowledgeid', section.knowledgeId], ['num', String(num)]
    ])
    for (const [key, value] of [...url.searchParams, ...Object.entries(defaults)]) {
        const expected = ids.get(key.toLowerCase())
        if (expected && String(value) !== expected) throw new CardProblem('归属不匹配')
    }
}

function percentage(card: Metadata) {
    const value = card.progressPercent ?? card.percent ??
        (typeof card.progress === 'string' && card.progress.endsWith('%') ? card.progress : undefined)
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d{1,3}(\.\d+)?%?$/.test(value))) return null
    const number = typeof value === 'number' ? value : Number(value.replace(/%$/, ''))
    return number >= 0 && number <= 100 ? number : null
}

const statusLabels = {completed: '已完成', incomplete: '未完成', unknown: '状态未知'}

function videoDuration(seconds: unknown) {
    if (typeof seconds !== 'number' && (typeof seconds !== 'string' || !/^\d{1,5}$/.test(seconds.trim()))) return
    const value = Number(seconds)
    if (Number.isSafeInteger(value) && value > 0 && value <= 86400) return {durationSeconds: value}
}

function flag(value: unknown) {
    if (typeof value === 'string') value = value.trim().toLowerCase()
    if (value === true || value === 'true' || value === 1 || value === '1') return true
    if (value === false || value === 'false' || value === 0 || value === '0') return false
}

function videoResult(card: Metadata) {
    const flags = [flag(card.isPassed), ...[card.ispassed,card.passed].filter(value => typeof value === 'boolean')]
        .filter(value => value !== undefined)
    if (flags.length && flags.every(value => value === flags[0])) return flags[0]
}

function quizResult(card: Metadata) {
    const completed = flag(card.isCompleted)
    const submitted = flag(card.isSubmitted)
    return completed !== undefined && submitted !== undefined && completed !== submitted ? undefined : completed ?? submitted
}

function quizScore(card: Metadata, property: Metadata) {
    const field = (value: unknown) => typeof value === 'number' || typeof value === 'string' ? String(value) : null
    for (const source of [card, property]) {
        if (source.userScore == null) continue
        const result = parseScore(field(source.userScore), field(source.maxScore ?? source.totalScore))
        if (result.score === null || result.maxScore === null || Number(result.maxScore) <= 0 ||
            Number(result.score) > Number(result.maxScore)) return
        if ([source.maxScore, source.totalScore].some(value => value != null &&
            Number(parseScore(null, field(value)).maxScore) !== Number(result.maxScore))) return
        return result
    }
}

function locked(card: Metadata) {
    return flag(card.isLocked) === true || flag(card.unlocked) === false
}

function jobId(card: Metadata, property: Metadata) {
    for (const raw of [card.jobid, card.jobId, property._jobid, property.jobid, property.jobId]) {
        if (typeof raw !== 'string' && !Number.isSafeInteger(raw)) continue
        const id = String(raw).trim()
        if (id !== '0' && /^[\w.:-]{1,256}$/.test(id)) return id
    }
    return ''
}

function task(course: Course, section: Section, card: Metadata, fallback: string): LearningItem | null {
    const property = record(card.property)
    const job = jobId(card, property)
    const id = job || fallback
    const type = String(card.type || property.module || property.type || '').trim().toLowerCase()
    const kind = ['video', 'insertvideo'].includes(type) || /^videoid\d+$/i.test(job) ? 'video'
        : ['workid', 'worka', 'work', 'quiz'].includes(type) || /^workid\d+$/i.test(job) ? 'quiz' : null
    if (!kind) return null
    const title = learningLabel(property.title) || learningLabel(property.name) || learningLabel(card.name) ||
        (kind === 'video' ? '视频' : '单元小测')
    const passed = locked(card) ? undefined : kind === 'quiz' ? quizResult(card) : videoResult(card)
    const inconsistent = !locked(card) && passed === undefined && (kind === 'video'
        ? [flag(card.isPassed),card.ispassed,card.passed].some(value => typeof value === 'boolean')
        : flag(card.isCompleted) !== undefined && flag(card.isSubmitted) !== undefined)
    const status = passed === true ? 'completed' : passed === false ? 'incomplete' : 'unknown'
    const {courseId, classId, courseName} = course
    const {chapter, knowledgeId, knowledgeName} = section
    return {
        id, courseId, classId, courseName, title, kind, chapter, knowledgeId, knowledgeName,
        status, statusText: statusLabels[status], progress: locked(card) ? null : percentage(card),
        ...(locked(card) ? {locked:true} : {}),
        ...(inconsistent ? {statusConflict:true} : {}),
        ...(kind === 'video' && !locked(card) ? videoDuration(card.attDuration) : {}),
        ...(kind === 'quiz' && (scoreHidden(card) || scoreHidden(property)) ? {scoreHidden: true} :
            kind === 'quiz' && !locked(card) && status !== 'incomplete' ? quizScore(card, property) : {})
    }
}

function setStatus(item: LearningItem, status: LearningItem['status']) {
    item.status = status
    item.statusText = statusLabels[status]
    if (status === 'unknown') item.progress = null
    if (status !== 'completed') {
        delete item.score
        delete item.maxScore
    }
}

function cardCount(html: string, data: Metadata, defaults: Metadata) {
    const hidden = /<input\b[^>]*\b(?:id|name)\s*=\s*["']?cardcount\b/i.test(html)
        ? load(html)('input[id="cardcount" i], input[name="cardcount" i]').toArray().map(input => input.attribs.value?.trim()) : []
    const counts = [data.cardCount, data.cardcount, defaults.cardCount, defaults.cardcount, ...hidden]
        .filter(value => value != null)
    if (!counts.length) return undefined
    if (!counts.every(value => /^(?:0|[1-9]\d*)$/.test(String(value)) && Number(value) === Number(counts[0]))) {
        throw new CardProblem('卡片总数冲突')
    }
    return Number(counts[0])
}

function comparableCards(rows: unknown[]) {
    const identities = rows.map(value => {
        const card = record(value)
        const property = record(card.property)
        const id = jobId(card, property) || card.mid
        if (!id) return null
        return [id, card.type, property.module, property.title, property.name, card.name, card.job,
            card.isPassed, card.ispassed, card.passed, card.isSubmitted, card.isCompleted, card.userScore, card.totalScore, card.maxScore,
            property.userScore, property.totalScore, property.maxScore,
            locked(card), percentage(card), card.attDuration]
    })
    return JSON.stringify(identities.includes(null) ? rows : identities)
}

async function readCards(course: Course, section: Section, cpi: string, read: ReadPage,
                         items: Map<string, LearningItem>): Promise<SectionResult['state']> {
    let count: number | undefined
    let previousCard = ''
    let missing = false
    let jobs = 0
    const required: LearningItem[] = []
    const counted: LearningItem[] = []
    const unconfirmed: LearningItem[] = []
    const unavailable = new Set<LearningItem>()
    let contradiction = false
    let uncounted = false
    let othersDone = true
    function complete(): 'done' {
        if (missing) throw new CardProblem('卡片缺失')
        const whole = section.allCompleted && !section.pending
        const exactCount = jobs + unconfirmed.length === section.minimumJobs && section.minimumJobs > 0
        if (section.nodeProgress && (!exactCount || uncounted)) return 'done'
        if (whole && !contradiction && !uncounted && exactCount) {
            for (const row of unconfirmed) {
                if (row.kind === 'quiz') required.push(row)
                else if (row.status === 'incomplete') contradiction = true
            }
        }
        if (section.minimumJobs > jobs) othersDone = false
        const conflict = section.allCompleted && (section.pending || contradiction ||
            required.some(quiz => quiz.status === 'incomplete'))
        if (whole && !conflict) {
            for (const item of items.values()) if (!unavailable.has(item)) item.sectionComplete = true
        }
        const pending = whole ? 0 : section.pending
        if (!conflict && !contradiction && !uncounted && exactCount && jobs === counted.length &&
            !(section.pending === 1 && othersDone && required.length === 1 && required[0].status === 'completed') &&
            pending !== null && (pending > 0 || whole) && pending <= section.minimumJobs) {
            for (const item of [...counted, ...unconfirmed]) item.sectionPending = pending
        }
        for (const quiz of required) {
            if (conflict) {
                if (quiz.status !== 'unknown') quiz.statusConflict = true
                setStatus(quiz, 'unknown')
            }
            else if (whole && quiz.status === 'unknown') {
                setStatus(quiz, 'completed')
                quiz.bySection = true
                quiz.statusText = '已完成（按本节任务）'
            }
            else if (section.pending === 1 && required.length === 1 && othersDone) {
                if (quiz.status === 'unknown') quiz.bySection = true
                if (quiz.status === 'completed') quiz.statusConflict = true
                setStatus(quiz, quiz.status === 'completed' ? 'unknown' : 'incomplete')
            }
        }
        return 'done'
    }
    for (let num = 0; num < maxCards; num++) {
        const query = new URLSearchParams({
            clazzid: course.classId, courseid: course.courseId, knowledgeid: section.knowledgeId,
            num: String(num), ut: 's', cpi, mooc2: '1'
        })
        const address = cardsPage + '?' + query
        let page = await read(address)
        if (!num && !page.html.trim() && page.url === address) page = await read(address)
        const data = cardData(page.html)
        const defaults = record(data?.defaults)
        checkCard(page, course, section, num, defaults)
        if (/章节未开放|未开放章节/.test(page.html)) return 'locked'
        const total = cardCount(page.html, data ?? {}, defaults)
        if (total === 0 && num === 0 && !section.pending && !section.minimumJobs &&
            (data ? Array.isArray(data.attachments) && !data.attachments.length : /\bmArg\s*=\s*\$mArg\b/.test(page.html))) {
            return complete()
        }
        if (total !== undefined) {
            if (total <= num || (count && count !== total)) throw new CardProblem('卡片总数冲突')
            count = total
        }
        if (!data) {
            const end = /\bmArg\s*=\s*\$mArg\b/.test(page.html)
            if (num && !count && end) return complete()
            if (count && (end || !page.html.trim() || /\bmArg\s*=\s*\{\s*\}/.test(page.html))) {
                missing = true
                previousCard = ''
                if (num + 1 === count) throw new CardProblem('卡片缺失')
                continue
            }
            if (!page.html.trim()) throw new CardProblem(num ? '卡片缺少正文' : '首张为空')
            throw new CardProblem(num ? '后续无数据' : '首张无数据')
        }
        if (!Array.isArray(data.attachments)) throw new CardProblem('附件结构异常')
        if (!data.attachments.length) previousCard = ''
        if (!count && data.attachments.length) {
            const current = comparableCards(data.attachments)
            if (current === previousCard) throw new CardProblem('重复卡片')
            previousCard = current
        }
        for (const [index, raw] of data.attachments.entries()) {
            const card = record(raw)
            const item = task(course, section, card, 'card-' + num + '-' + index)
            if (item) {
                const key = [item.knowledgeId, item.kind, item.id].join(':')
                const previous = items.get(key)
                if (locked(card)) unavailable.add(previous ?? item)
                if (previous) {
                    if (previous.status !== item.status || unavailable.has(previous)) {
                        setStatus(previous, 'unknown')
                        previous.statusConflict = true
                        if (unavailable.has(previous)) previous.locked = true
                        othersDone = false
                        contradiction = true
                    }
                    continue
                }
                items.set(key, item)
            }
            const mandatory = flag(card.job)
            if (mandatory === false) continue
            if (locked(card)) {
                othersDone = false
                uncounted = true
                continue
            }
            if (item?.statusConflict || item?.kind === 'quiz' && item.status === 'unknown' &&
                (card.isCompleted !== undefined || card.isSubmitted !== undefined)) {
                contradiction = true
                othersDone = false
            }
            if (mandatory === undefined) {
                othersDone = false
                if (item && card.job == null && !item.id.startsWith('card-')) unconfirmed.push(item)
                else uncounted = true
                continue
            }
            jobs++
            if (item) counted.push(item)
            if (item?.kind === 'quiz') required.push(item)
            else if ((item?.kind === 'video' ? videoResult(card) : flag(card.isPassed)) !== true) {
                othersDone = false
                if (section.allCompleted && item?.status === 'incomplete') contradiction = true
            }
        }
        if (count === num + 1) return complete()
    }
    throw new CardProblem('超过卡片上限')
}

async function sectionFingerprint(course: Course, section: Section, cpi: string) {
    if (!globalThis.crypto?.subtle || (!section.allCompleted && section.pending === null) ||
        (section.allCompleted && section.pending)) return
    const key = JSON.stringify([section.minimumJobs ? 'v4' : 'v3', course.courseId, course.classId, course.courseName, cpi, section.knowledgeId,
        section.chapter, section.knowledgeName, section.allCompleted, section.pending, section.minimumJobs])
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

function reuse(course: Course, section: Section, previous: SectionSnapshot, fingerprint: string) {
    const age = Date.now() - previous.checkedAt
    if (previous.fingerprint !== fingerprint || !Number.isSafeInteger(previous.checkedAt) || age < 0 ||
        age >= 24 * 60 * 60_000 || !Array.isArray(previous.items)) return
    if (!previous.flagsChecked && previous.items.some(row => row?.status === 'unknown')) return
    const items: LearningItem[] = []
    const {courseId, classId, courseName} = course
    const {knowledgeId, chapter, knowledgeName} = section
    for (const row of previous.items) {
        if (!row || row.courseId !== courseId || row.classId !== classId || row.knowledgeId !== knowledgeId ||
            row.chapter !== chapter || row.knowledgeName !== knowledgeName ||
            typeof row.id !== 'string' || !/^[\w.:-]{1,256}$/.test(row.id) ||
            !['video', 'quiz'].includes(row.kind) || !Object.hasOwn(statusLabels, row.status) ||
            !row.title || learningLabel(row.title) !== row.title ||
            row.progress !== null && !(Number.isFinite(row.progress) && row.progress >= 0 && row.progress <= 100)) return
        const {id, title, kind, status, progress} = row
        const grade = kind === 'quiz' && !row.scoreHidden && status !== 'incomplete'
            ? quizScore({userScore: row.score, maxScore: row.maxScore}, {}) : undefined
        items.push({id, title, kind, courseId, classId, courseName, knowledgeId, chapter, knowledgeName,
            ...(kind === 'video' ? videoDuration(row.durationSeconds) : {}),
            ...(row.sectionComplete === true ? {sectionComplete: true} : {}),
            ...(row.locked === true ? {locked:true} : {}),
            ...(row.statusConflict === true ? {statusConflict:true} : {}),
            ...(row.sectionPending != null && Number.isSafeInteger(row.sectionPending) &&
                row.sectionPending >= 0 && row.sectionPending === (section.allCompleted ? 0 : section.pending)
                ? {sectionPending: row.sectionPending} : {}),
            ...(row.bySection === true ? {bySection: true} : {}),
            ...(row.scoreHidden === true ? {scoreHidden: true} : {}),
            status, statusText: status === 'completed' && row.statusText === '已完成（按本节任务）'
                ? row.statusText : statusLabels[status], progress, ...grade})
    }
    const counted = items.filter(row => row.sectionPending != null)
    if (counted.length && (counted.length !== section.minimumJobs || counted[0].sectionPending! > counted.length)) return
    const completed = section.allCompleted && items.length && (items.every(row => row.status === 'completed') ||
        previous.confirmedComplete === true && items.every(row => row.sectionPending === 0 && row.status !== 'incomplete'))
    if (!completed && age >= 30 * 60_000) return
    return {knowledgeId, fingerprint, items, checkedAt: previous.checkedAt, flagsChecked: true}
}

export function confirmSnapshots(snapshots: SectionSnapshot[], results: LearningItem[]) {
    const verified = new Set(results.filter(row => row.status === 'completed' && !row.bySection && !row.statusConflict)
        .map(row => [row.courseId, row.classId, row.knowledgeId, row.kind, row.id].join(':')))
    return snapshots.map(section => {
        if (!section.items.some(row => row.status === 'unknown') ||
            !section.items.every(row => row.sectionPending === 0 && row.status !== 'incomplete' &&
                verified.has([row.courseId, row.classId, row.knowledgeId, row.kind, row.id].join(':')))) return section
        return {...section, confirmedComplete: true}
    })
}

export function reconcileSections(items: LearningItem[]) {
    const groups = new Map<string, LearningItem[]>()
    for (const item of items) {
        if (item.sectionPending == null) continue
        const key = [item.courseId, item.classId, item.knowledgeId].join(':')
        const group = groups.get(key) ?? []
        group.push(item)
        groups.set(key, group)
    }
    const inferred = new Map<LearningItem, LearningItem>()
    for (const group of groups.values()) {
        const pending = group[0].sectionPending!
        if (group.some(row => row.statusConflict || row.sectionPending !== pending)) continue
        const known = group.filter(row => row.status === 'incomplete').length
        const unknown = group.filter(row => row.status === 'unknown')
        if (!unknown.length || pending !== known && pending !== known + unknown.length) continue
        const status = pending === known ? 'completed' : 'incomplete'
        for (const item of unknown) {
            if (status === 'incomplete' && item.score != null) continue
            inferred.set(item, {...item, status, bySection: true, statusText: statusLabels[status] + '（按本节任务）'})
        }
    }
    return inferred.size ? items.map(item => inferred.get(item) ?? item) : items
}

async function readSection(course: Course, section: Section, cpi: string, read: ReadPage,
                           previous?: SectionSnapshot): Promise<SectionResult> {
    if (section.locked) return {items: [], state: 'locked'}
    const fingerprint = await sectionFingerprint(course, section, cpi)
    const cached = fingerprint && previous && reuse(course, section, previous, fingerprint)
    if (cached) return {items: cached.items, state: 'done', snapshot: cached, reused: true}
    const rows = new Map<string, LearningItem>()
    let state: SectionResult['state']
    let reason: string | undefined
    try {
        state = await readCards(course, section, cpi, read, rows)
    } catch (error) {
        if (isFatalRead(error)) throw error
        reason = error instanceof CardProblem ? error.message : '卡片请求失败'
        state = 'partial'
    }
    const items = [...rows.values()]
    const snapshot = state === 'done' && fingerprint
        ? {knowledgeId: section.knowledgeId, fingerprint, items, checkedAt: Date.now(), flagsChecked: true} : undefined
    return {items, state, snapshot, reason}
}

export async function readLearning(course: Course, page: CoursePage, read: ReadPage,
                                   progress: (finished: number, total: number, inProgress: number) => void,
                                   preview?: (items: LearningItem[], processed: number, locked: number) => void,
                                   options: {concurrency?: number, previous?: SectionSnapshot[],
                                       enrichDirectory?: (sections: Section[]) => Promise<void>,
                                       prefetch?: (rows: LearningItem[], partial: boolean, total: number) => Promise<void> | undefined} = {}):
    Promise<{items: LearningItem[], warning?: string, knowledgeCount: number, lockedCount: number,
        sections: SectionSnapshot[], incomplete: IncompleteSection[], reusedCount: number}> {
    let directory
    try {
        directory = await readSections(course, page, read)
    } catch (error) {
        if (isFatalRead(error)) throw error
        return {items: [], warning: '无法确认课程章节目录', knowledgeCount: 0, lockedCount: 0,
            sections: [], incomplete: [], reusedCount: 0}
    }
    const {sections, cpi, courseProgress} = directory
    if (sections.length > 1 && sections.some(section => !section.locked && !section.explicitZeroJobs)) {
        await options.enrichDirectory?.(sections)
    }
    const previous = new Map(options.previous?.map(saved => [saved.knowledgeId, saved]))
    const pending = new Map<number, SectionResult>()
    const snapshots: SectionSnapshot[] = []
    const items: LearningItem[] = []
    let next = 0
    let finished = 0
    let processed = 0
    let locked = 0
    let reusedCount = 0
    const incomplete: IncompleteSection[] = []
    let failure: unknown
    let changed = false
    async function guardedRead(url: string) {
        if (failure) throw failure
        try {
            return await read(url)
        } catch (error) {
            if (isFatalRead(error)) failure ??= error
            throw error
        }
    }
    function publish() {
        let result
        while ((result = pending.get(processed))) {
            pending.delete(processed++)
            const section = sections[processed - 1]
            const details = {
                ...(courseProgress ? {courseProgress} : {}),
                ...(section.nodeProgress ? {nodeProgress: section.nodeProgress} : {}),
                ...(section.opensAt && section.closesAt ? {opensAt: section.opensAt, closesAt: section.closesAt} : {})
            }
            if (result.state === 'locked') locked++
            if (result.reused) reusedCount++
            if (result.state === 'partial') incomplete.push({section, offset: items.length, details,
                reason: result.reason ?? '卡片结构异常'})
            if (result.snapshot) snapshots.push(result.snapshot)
            const first = !items.length && result.items.length
            for (const item of result.items) items.push({...item, ...details})
            changed ||= !result.reused && result.state !== 'locked'
            if (preview && (first || changed && processed % 10 === 0 || processed === sections.length)) {
                changed = false
                preview(items.map(row => ({...row, ...(row.courseProgress ? {courseProgress: {...row.courseProgress}} : {}),
                    ...(row.nodeProgress ? {nodeProgress: {...row.nodeProgress}} : {})})), processed, locked)
            }
        }
    }
    async function worker(probe: boolean) {
        while (!failure && next < sections.length) {
            if (!probe && sections.length > concurrency && options.prefetch) {
                const work = options.prefetch(items, incomplete.length > 0, sections.length)
                if (work) {
                    await work
                    changed = true
                    continue
                }
            }
            const index = next++
            const section = sections[index]
            const result = await readSection(course, section, cpi, guardedRead, previous.get(section.knowledgeId))
            if (failure) return
            finished++
            progress(finished, sections.length, next - finished)
            pending.set(index, result)
            publish()
            if (probe && result.state === 'done' && !result.reused) return
        }
    }
    if (!sections.length) preview?.([], 0, 0)
    const concurrency = Math.max(1, Math.min(knowledgeConcurrency, Math.floor(options.concurrency || 1)))
    try {
        await worker(true)
        await Promise.all(Array.from({length: Math.min(concurrency, sections.length - next)}, () => worker(false)))
    } catch (error) {
        failure ??= error
        throw failure
    }
    return {
        items, knowledgeCount: sections.length, lockedCount: locked, sections: snapshots, incomplete, reusedCount,
        warning: incomplete.length ? incomplete.length + ' 个知识点数据不完整' : undefined
    }
}
