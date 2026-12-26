export interface Course {
    courseId: string
    classId: string
    courseName: string
    url: string
}

export interface CoursePage {
    url: string
    html: string
}

export interface InboxMessage {
    id: string
    courseId?: string
    classId?: string
    courseName?: string
    courseKey?: string
    title: string
    sender: string
    source: string
    kind: 'course' | 'homework' | 'exam' | 'activity' | 'other'
    sentAt: string | null
    read: boolean | null
    localRead?: boolean
    localOnly?: boolean
    content: string
    summary: boolean
}

export interface InboxCourse {
    key: string
    name: string
    muted: boolean
}

export function isInboxMuted(item: InboxMessage, courses: InboxCourse[]): boolean {
    return !!item.courseKey && courses.some(course => course.key === item.courseKey && course.muted)
}

export function isInboxRead(item: InboxMessage): boolean {
    return item.read === true || item.localRead === true
}

export type ReadPage = (url: string) => Promise<CoursePage>

export class ReadInterrupted extends Error {}

export function isFatalRead(error: unknown) {
    return error instanceof ReadInterrupted || error instanceof Error && error.name === 'AbortError'
}

export interface Exam extends Omit<Course, 'url'> {
    id: string
    title: string
    statusText: string
    status: 'pending' | 'active' | 'completed' | 'expired' | 'unknown'
    startAt: string | null
    endAt: string | null
    score: string | null
    maxScore?: string | null
}

export interface LearningItem extends Omit<Course, 'url'> {
    id: string
    title: string
    kind: 'video' | 'quiz'
    chapter: string
    knowledgeId: string
    knowledgeName: string
    courseProgress?: {completed: number, total: number}
    nodeProgress?: {completed: number, total: number}
    opensAt?: string
    closesAt?: string
    statusText: string
    sectionComplete?: boolean
    locked?: boolean
    sectionPending?: number
    bySection?: boolean
    statusConflict?: boolean
    scoreHidden?: boolean
    status: 'completed' | 'incomplete' | 'unknown'
    progress: number | null
    durationSeconds?: number
    watchedSeconds?: number
    score?: string | null
    maxScore?: string | null
}

export interface Homework extends Omit<Course, 'url'> {
    id: string
    title: string
    status: 'pending' | 'submitted' | 'completed' | 'unknown'
    statusText: string
    deadline: string | null
    assignedAt: string | null
    score: string | null
    maxScore?: string | null
    datesUnavailable?: boolean
    canOpen?: boolean
    url: string | null
}

export function itemKey(item: Homework): string {
    return [item.courseId, item.classId, item.id].join(':')
}

export interface ViewState {
    items: Homework[]
    exams: Exam[]
    learning: LearningItem[]
    knowledgeCount: number
    lockedCount: number
    messages: InboxMessage[]
    inboxCourses: InboxCourse[]
    inboxSyncedAt: string | null
    inboxWarning?: string
    examSyncedAt: string | null
    learningSyncedAt: string | null
    examWarning?: string
    learningWarning?: string
    statsSummary?: string
    semester: string
    courseCount: number
    syncedAt: string | null
    handled: string[]
    urgentDays: number
    connected: boolean
    busy: 'login' | 'read' | 'todos' | 'save' | null
    message: string
    warning?: string
    error: boolean
}

export interface Actions {
    login(): void
    markRead(id: string): Promise<void> | void
    toggleCourse(key: string): Promise<void> | void
    read(force?: boolean): void
    disconnect(): void
    cancel(): void
    clear(): void
    open(item: Homework): void
    toggleHandled(item: Homework): void
    setUrgentDays(days: number): void
    syncTodos(item?: Homework): void
}
