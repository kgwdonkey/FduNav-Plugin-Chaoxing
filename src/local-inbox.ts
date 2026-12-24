import type {PluginClient} from '@host/plugin-sdk'
import {digest} from './cache.ts'
import {createInboxReadStore} from './inbox-read.ts'
import type {InboxCourse, InboxMessage} from './model.ts'

type LocalClient = Pick<PluginClient, 'storage' | 'secrets'>

function restoreCopy(raw: string | null): InboxMessage | null {
    if (!raw) return null
    const row: unknown = JSON.parse(raw)
    if (!row || typeof row !== 'object') return null
    const item = row as Partial<InboxMessage>
    if (typeof item.id !== 'string' || !item.id || typeof item.title !== 'string' ||
        typeof item.sender !== 'string' || typeof item.source !== 'string' || typeof item.content !== 'string' ||
        !item.kind || !['course', 'homework', 'exam', 'activity', 'other'].includes(item.kind) ||
        !(item.sentAt === null || typeof item.sentAt === 'string' && Number.isFinite(Date.parse(item.sentAt))) ||
        typeof item.summary !== 'boolean') return null
    return {id: item.id, title: item.title, sender: item.sender, source: item.source, kind: item.kind,
        courseId: typeof item.courseId === 'string' ? item.courseId : undefined,
        classId: typeof item.classId === 'string' ? item.classId : undefined,
        courseName: typeof item.courseName === 'string' ? item.courseName : undefined,
        sentAt: item.sentAt, content: item.content, summary: item.summary, read: null, localRead: true, localOnly: true}
}

export function localInbox(client: LocalClient, scope: string) {
    const marks = createInboxReadStore(client.storage, scope)
    const prefix = 'inbox.saved.' + scope + '.'
    const copies = new Map<string, InboxMessage>()
    const muteKey = 'inbox.muted.v1.' + scope
    let muted: Set<string> | undefined
    let loaded = false
    let archiveFailed = false
    const key = async (id: string) => prefix + (await digest(scope + '\0' + id)).slice(0, 32)
    const keys = async () => (await client.secrets.keys()).filter(name => name.startsWith(prefix))
    const courseHash = (course: InboxCourse) => digest(scope + '\0course\0' + course.key)

    async function mutedCourses() {
        if (!muted) {
            const ids = scope ? await client.storage.get(muteKey) : null
            if (ids != null && (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)))) {
                throw new Error('无法载入拒收设置。')
            }
            muted = new Set<string>(ids ?? [])
        }
        return muted
    }

    async function preferences(courses: InboxCourse[]) {
        const ids = await mutedCourses()
        return Promise.all(courses.map(async course => ({...course, muted: ids.has(await courseHash(course))})))
    }

    async function toggle(course: InboxCourse) {
        const ids = new Set(await mutedCourses())
        const id = await courseHash(course)
        if (!ids.delete(id)) ids.add(id)
        if (scope) await client.storage.set(muteKey, [...ids])
        muted = ids
        return ids.has(id)
    }

    async function merge(messages: InboxMessage[]) {
        const merged = await marks.merge(messages)
        if (!scope || !client.secrets) return merged
        if (!loaded) {
            for (const name of await keys().catch(() => {
                archiveFailed = true
                return []
            })) {
                try {
                    const item = restoreCopy(await client.secrets.get(name))
                    if (item && await key(item.id) === name) copies.set(item.id, item)
                } catch {
                    archiveFailed = true
                }
            }
            loaded = true
        }
        const live = new Set(merged.map(item => item.id))
        for (const saved of copies.values()) {
            if (!live.has(saved.id)) merged.push(saved)
        }
        return merged
    }

    async function mark(item: InboxMessage) {
        await marks.mark(item)
        if (!scope || !client.secrets || item.localOnly) return
        const previous = copies.get(item.id)
        if (previous && (!previous.summary || item.summary || !item.content)) return
        const copy = {...item, read: null, localRead: true, localOnly: true}
        try {
            await client.secrets.set(await key(item.id), JSON.stringify(copy))
            copies.set(item.id, copy)
        } catch {
            archiveFailed = true
        }
    }

    async function clear() {
        await marks.clear()
        if (scope && client.secrets) for (const name of await keys()) await client.secrets.delete(name)
        copies.clear()
        archiveFailed = false
    }

    return {merge, mark, clear, preferences, toggle, get archiveFailed() {return archiveFailed}}
}
