import type {Course, LearningItem, ReadPage} from './model.ts'
import type {IncompleteSection} from './learning.ts'
import {applyStatistics, matchesStatScope, type Statistics} from './statistics.ts'
import {parseScore, scoreHidden} from './scores.ts'

export const quizList = 'https://stat2-ans.chaoxing.com/stat2/chapter-exam/s/tests/data'

interface Result {
    id: string
    chapter: string
    courseId: string
    classId: string
    status: LearningItem['status']
    label: string
    score: string | null
    maxScore: string | null
    scoreHidden: boolean
    statusConflict?: boolean
}

const ungraded = new Set(['已提交', '待批阅', '待批改', '已交卷', '已交', '待批', '待互评'])
const finished = new Set(['已完成', '已批阅', '已批改', '已批', ...ungraded])
const incomplete = new Set([
    '未完成', '待重做', '未提交', '未交', '待做', '未开始', '未作答',
    '草稿', '已保存', '已暂存', '未做', '待完成', '未交卷', '待提交', '待作答', '缺交', '逾期未交', '逾期未提交'
])

function quizState(row: Record<string, unknown>) {
    const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
    const primary = text(row.statusStr)
    const labels = [primary, text(row.status), text(row.scoreStr)]
    const known = labels.filter(label => finished.has(label) || incomplete.has(label))
    const label = !primary || /^[-—]+$/.test(primary) ? known[0] ?? '' : primary
    const conflict = known.some(value => finished.has(value)) && known.some(value => incomplete.has(value))
    const status: Result['status'] = conflict ? 'unknown' :
        finished.has(label) ? 'completed' : incomplete.has(label) ? 'incomplete' : 'unknown'
    const hidden = scoreHidden(row) || scoreHidden({scoreStr: primary}) || known.some(value => ungraded.has(value))
    return {label, status, hidden, conflict}
}

function numberId(value: unknown) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
    if (typeof value === 'string' && /^[1-9]\d{0,31}$/.test(value)) return value
    return ''
}

function numericText(value: unknown) {
    return typeof value === 'string' || typeof value === 'number' ? String(value) : null
}

function consistentId(...values: unknown[]) {
    const ids = values.filter(value => value != null && value !== '' && value !== 0 && value !== '0').map(numberId)
    return ids.length && ids.every(id => id === ids[0]) ? ids[0] : ''
}

export async function readQuizList(course: Course, context: {pEnc: string, cpi: string}, read: ReadPage,
                                   pageSize: 16 | 200 = 16) {
    const results = new Map<string, Result>()
    if (!context.pEnc) return results
    let pages: number | undefined
    let records: number | undefined
    let received = 0
    for (let n = 1; n <= 100; n++) {
        const query = new URLSearchParams({
            clazzid: course.classId, courseid: course.courseId, cpi: context.cpi, ut: 's',
            pEnc: context.pEnc, page: String(n), pageSize: String(pageSize), status: '0'
        })
        const url = quizList + '?' + query
        const page = await read(url)
        if (page.url !== url) throw new Error('章节测验统计地址不匹配')
        const body = JSON.parse(page.html.replace(/^\uFEFF/, ''))
        const rows = body?.data?.results
        if (body?.status === false || !Array.isArray(rows) ||
            !matchesStatScope(body, course, context.cpi) || !matchesStatScope(body.data, course, context.cpi)) {
            throw new Error('无法识别章节测验统计')
        }
        const info = body.data.pageInfo
        const total = Number(info?.totalPage ?? body.data.totalPage ?? body.data.totalPages ?? 0)
        if (!Number.isSafeInteger(total) || total < 0 || total > 100 || total && (n > total || pages && total !== pages)) {
            throw new Error('测验统计页数异常')
        }
        if (total) pages = total
        if (!pages) {
            const count = Number(body.data.total ?? info?.total ?? body.data.count ?? 0)
            if (!Number.isSafeInteger(count) || count < 0 || count > 100 * pageSize || count && records && count !== records) {
                throw new Error('测验统计总数异常')
            }
            if (count) records = count
        }
        if (!rows.length) {
            if (pages && n <= pages && (n > 1 || pages > 1) || records && received < records) throw new Error('测验统计缺页')
            break
        }
        const size = results.size
        for (const row of rows) {
            const id = consistentId(...[row?.workId, row?.workid, row?.work_id].map(value =>
                typeof value === 'string' ? value.replace(/^work-(?=[1-9]\d{0,31}$)/, '') : value))
            const chapter = consistentId(row?.chapterId, row?.chapterid, row?.knowledgeId, row?.knowledgeid)
            if (!id || !chapter) continue
            if (!matchesStatScope(row, course, context.cpi)) continue
            const {label, status, hidden, conflict} = quizState(row)
            const graded = status === 'completed' && !hidden
            const {score, maxScore} = parseScore(graded ? numericText(row.actualScore) ?? numericText(row.scoreStr) : null,
                numericText(row.fullScore))
            if (maxScore && (Number(maxScore) <= 0 || score && Number(score) > Number(maxScore))) continue
            const key = chapter + ':' + id
            const previous = results.get(key)
            const withheld = hidden || !!previous?.scoreHidden
            if (previous && (previous.status !== status || !withheld && previous.score !== score ||
                previous.maxScore !== maxScore)) throw new Error('测验统计存在矛盾记录')
            results.set(key, {id, chapter, status, label, score: withheld ? null : score, maxScore, scoreHidden: withheld,
                ...(conflict || previous?.statusConflict ? {statusConflict: true} : {}),
                courseId: course.courseId, classId: course.classId})
        }
        if (n > 1 && size === results.size) throw new Error('测验统计分页重复')
        received += rows.length
        if (pages ? n === pages : records ? received >= records : rows.length < 16) break
        if (n === 100) throw new Error('测验统计超过页数上限')
    }
    return results
}

export function applyQuizList(items: LearningItem[], results: Map<string, Result>, stats?: Statistics | null,
                              counters?: {matched: number, unrecognized: number, conflicts: number}) {
    if (!results.size) return items
    const byChapter = new Map<string, Result[]>()
    const counts = new Map<string, number>()
    for (const row of results.values()) {
        const group = byChapter.get(row.chapter) ?? []
        group.push(row)
        byChapter.set(row.chapter, group)
    }
    for (const item of items) if (item.kind === 'quiz') {
        counts.set(item.knowledgeId, (counts.get(item.knowledgeId) ?? 0) + 1)
    }
    return items.map(item => {
        if (item.kind !== 'quiz' || item.locked) return item
        const related = stats && stats.courseId === item.courseId && stats.classId === item.classId
            ? stats.tasks.filter(row => row.kind === 'quiz' && row.knowledgeId === item.knowledgeId && row.jobId === item.id)
            : []
        if (related.length > 1) return item
        const work = related[0]?.relation || /^(?:work-?|workid-?)?(\d+)$/i.exec(item.id)?.[1]
        const group = byChapter.get(item.knowledgeId)
        const row = work ? results.get(item.knowledgeId + ':' + work)
            : group?.length === 1 && counts.get(item.knowledgeId) === 1 ? group[0] : undefined
        if (!row || item.courseId !== row.courseId || item.classId !== row.classId) return item
        if (counters && item.status === 'unknown') counters.matched++
        if (item.statusConflict || related[0]?.status === 'conflict') {
            if (counters) counters.conflicts++
            return item
        }
        const maxScore = row.maxScore ?? item.maxScore
        const base = row.scoreHidden ? {...item, scoreHidden: true, score: null} : item
        if (row.statusConflict || !item.bySection && row.status !== 'unknown' && item.status !== 'unknown' && item.status !== row.status) {
            if (counters) counters.conflicts++
            return {...base, status: 'unknown' as const, statusConflict: true, statusText: '状态未知', score: null, maxScore}
        }
        if (row.status === 'unknown') {
            if (counters && item.status === 'unknown') counters.unrecognized++
            return {...base, maxScore}
        }
        const updated = {...base, status: row.status, statusText: row.label, maxScore,
            score: row.status === 'completed' && !base.scoreHidden ? row.score ?? item.score : null}
        delete updated.bySection
        if (row.status === 'incomplete') delete updated.sectionComplete
        return updated
    })
}

export function recoverMissingTasks(course: Course, items: LearningItem[], incomplete: IncompleteSection[],
                                    stats: Statistics | null, list: Map<string, Result>) {
    if (!incomplete.length) return items
    const {courseId, classId, courseName} = course
    const tasks = stats?.courseId === courseId && stats.classId === classId ? stats.tasks : []
    const updated = [...items]
    for (const {section, offset, details} of incomplete.toReversed()) {
        if (section.locked) continue
        const {knowledgeId, knowledgeName, chapter} = section
        const candidates: LearningItem[] = []
        for (const kind of ['video', 'quiz'] as const) {
            if (items.some(item => item.knowledgeId === knowledgeId && item.kind === kind)) continue
            const relevant = tasks.filter(row => row.knowledgeId === knowledgeId && row.kind === kind && row.explicitChapter)
            const ids = relevant.map(row => row.jobId || (row.relation ? 'workid' + row.relation : ''))
            if (kind === 'quiz' && !relevant.length) {
                for (const row of list.values()) {
                    if (row.courseId === courseId && row.classId === classId && row.chapter === knowledgeId) {
                        ids.push('workid' + row.id)
                    }
                }
            }
            for (const [n, id] of ids.entries()) {
                if (!id || ids.indexOf(id) !== ids.lastIndexOf(id)) continue
                const name = kind === 'video' ? '视频' : '单元小测'
                const title = name + (ids.length > 1 ? ' ' + (n + 1) : '') + '（学习统计）'
                candidates.push({courseId, classId, courseName, knowledgeId, knowledgeName, chapter, kind, id, title, ...details,
                    status: 'unknown', statusText: '状态未知', progress: null})
            }
        }
        const verified = applyQuizList(applyStatistics(candidates, stats), list, stats)
        updated.splice(offset, 0, ...verified.filter(item => item.status !== 'unknown'))
    }
    return updated
}
