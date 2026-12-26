import type {SchoolClient} from './services.ts'
import {itemKey, type Exam, type Homework, type InboxCourse, type InboxMessage, type LearningItem, type ViewState} from './model.ts'

export const emptyInbox = () => ({
    messages: [] as InboxMessage[], inboxCourses: [] as InboxCourse[], inboxSyncedAt: null, inboxWarning: undefined
})

export const emptyCache = () => ({
    courseCount: 0, semester: '', syncedAt: null, items: [] as Homework[], handled: [] as string[],
    exams: [] as Exam[], examSyncedAt: null, learning: [] as LearningItem[], learningSyncedAt: null,
    knowledgeCount: 0, lockedCount: 0, warning: undefined, examWarning: undefined, learningWarning: undefined,
    statsSummary: undefined
})

export function initialState(): ViewState {
    return {...emptyCache(), ...emptyInbox(), urgentDays: 3, connected: false, busy: null, message: '', error: false}
}

export function withoutLinks(items: Homework[]) {
    return items.map(item => ({...item, url: null}))
}

export async function digest(text: string) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
}

export async function cacheKey(username: string) {
    return 'homework.v1.' + await digest(username)
}

function timestamp(value: unknown) {
    return value === null || typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function validEntry(item: Homework | Exam | LearningItem) {
    return item && [item.courseId, item.classId].every(value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value))
        && typeof item.id === 'string' && /^[\w.:-]{1,256}$/.test(item.id)
        && [item.score, item.maxScore].every(value => value == null || typeof value === 'string')
        && [item.title, item.courseName, item.statusText].every(value => typeof value === 'string' && value.length)
}

function validItem(item: Homework) {
    return validEntry(item)
        && ['pending', 'submitted', 'completed', 'unknown'].includes(item.status)
        && timestamp(item.deadline) && timestamp(item.assignedAt)
}

function validExam(item: Exam) {
    return validEntry(item) && ['pending', 'active', 'completed', 'expired', 'unknown'].includes(item.status)
        && timestamp(item.startAt) && timestamp(item.endAt)
}

export function validLearning(item: LearningItem) {
    return validEntry(item) && ['video', 'quiz'].includes(item.kind)
        && [item.courseProgress, item.nodeProgress].every(counts => counts === undefined || !!counts &&
            Number.isSafeInteger(counts.completed) && Number.isSafeInteger(counts.total) &&
            counts.completed >= 0 && counts.completed <= counts.total)
        && (item.opensAt === undefined && item.closesAt === undefined ||
            !!item.opensAt && !!item.closesAt && timestamp(item.opensAt) && timestamp(item.closesAt) &&
            Date.parse(item.opensAt) < Date.parse(item.closesAt))
        && (item.durationSeconds === undefined || item.kind === 'video' && Number.isSafeInteger(item.durationSeconds) &&
            item.durationSeconds > 0 && item.durationSeconds <= 86400)
        && (item.watchedSeconds === undefined || item.kind === 'video' && Number.isSafeInteger(item.watchedSeconds) &&
            item.watchedSeconds >= 0)
        && ['completed', 'incomplete', 'unknown'].includes(item.status)
        && typeof item.chapter === 'string' && typeof item.knowledgeName === 'string'
        && typeof item.knowledgeId === 'string' && /^[\w-]{1,128}$/.test(item.knowledgeId)
        && (item.progress === null || Number.isFinite(item.progress) && item.progress >= 0 && item.progress <= 100)
}

export type Cache = Pick<ViewState, 'courseCount' | 'semester' | 'urgentDays' | 'syncedAt' | 'items' | 'handled' |
    'examSyncedAt' | 'exams' | 'learningSyncedAt' | 'learning' | 'knowledgeCount' | 'lockedCount'> & {scope?: string}

export function cacheData(state: ViewState, last: Cache | null = null): Cache {
    const {courseCount, semester, urgentDays} = state
    const saved = last?.semester === semester ? last : emptyCache()
    const homework = state.warning ? saved : state
    const ids = new Set(homework.items.filter(item => item.status === 'pending').map(itemKey))
    const exams = state.examWarning ? saved : state
    const learning = state.learningWarning || !state.learningSyncedAt && state.learning.length ? saved : state
    return {
        courseCount, semester, urgentDays, syncedAt: homework.syncedAt, handled: state.handled.filter(id => ids.has(id)),
        items: withoutLinks(homework.items), exams: exams.exams, examSyncedAt: exams.examSyncedAt,
        learning: learning.learning, learningSyncedAt: learning.learningSyncedAt,
        knowledgeCount: learning.knowledgeCount, lockedCount: learning.lockedCount
    }
}

export async function loadCache(storage: SchoolClient['storage'], key: string): Promise<Cache | null> {
    const data = await storage.get<Cache>(key)
    if (!data) return null
    if (!Array.isArray(data.items) || !data.items.every(validItem) ||
        typeof data.semester !== 'string' || !timestamp(data.syncedAt) ||
        !Number.isSafeInteger(data.courseCount) || data.courseCount < 0 ||
        !Array.isArray(data.handled) || !Number.isInteger(data.urgentDays) || data.urgentDays < 0 || data.urgentDays > 30) {
        throw new Error('作业缓存损坏，请重新读取。')
    }
    const keys = new Set(data.items.map(itemKey))
    const withExams = Array.isArray(data.exams) && data.exams.every(validExam) && timestamp(data.examSyncedAt)
    const withLearning = Array.isArray(data.learning) && data.learning.every(validLearning) && timestamp(data.learningSyncedAt)
        && Number.isSafeInteger(data.knowledgeCount) && Number.isSafeInteger(data.lockedCount) &&
        data.knowledgeCount >= data.lockedCount && data.lockedCount >= 0
    return {
        scope: typeof data.scope === 'string' && /^[a-f0-9]{64}$/.test(data.scope) ? data.scope : undefined,
        items: withoutLinks(data.items), semester: data.semester, syncedAt: data.syncedAt, courseCount: data.courseCount,
        exams: withExams ? data.exams : [], examSyncedAt: withExams ? data.examSyncedAt : null,
        learning: withLearning ? data.learning : [], learningSyncedAt: withLearning ? data.learningSyncedAt : null,
        knowledgeCount: withLearning ? data.knowledgeCount : 0, lockedCount: withLearning ? data.lockedCount : 0,
        handled: data.handled.filter(key => keys.has(key)), urgentDays: data.urgentDays
    }
}
