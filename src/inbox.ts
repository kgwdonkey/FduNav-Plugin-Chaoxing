import {load} from 'cheerio/slim'
import {isFatalRead, type CoursePage, type InboxMessage, type ReadPage} from './model.ts'

export const inboxPages: readonly string[] = [
    'https://notice.chaoxing.com/mobile/notice/getNoticeList',
    'https://notice.chaoxing.com/apis/other/getNoticeList'
]

type Fields = Record<string, unknown>

function object(value: unknown): Fields {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {}
}

function flag(value: unknown): boolean | null {
    if (value === 1 || value === true || value === '1' || value === 'true') return true
    if (value === 0 || value === false || value === '0' || value === 'false') return false
    return null
}

function key(value: unknown) {
    if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value)
    return typeof value === 'string' && !value.includes('://') && /^[\w.+:/=-]{1,256}$/.test(value) ? value : ''
}

function time(value: unknown) {
    const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
    if (/^[1-9]\d{9}(?:\d{3})?$/.test(text)) return new Date(Number(text) * (text.length === 10 ? 1000 : 1)).toISOString()
    const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(text)
    if (!match) return null
    const local = match[1] + 'T' + match[2] + ':' + (match[3] ?? '00')
    const ms = Date.parse(local + (match[4] ?? '') + (match[5] ?? '+08:00'))
    if (!Number.isFinite(ms) || new Date(local + 'Z').toISOString().slice(0, 19) !== local) return null
    return new Date(ms).toISOString()
}

function plain(raw: unknown) {
    if (typeof raw !== 'string') return ''
    let text = raw.trim()
    for (let round = 0; round < 2 && /<|&(?:#\w+|[a-z]+);/i.test(text); round++) {
        const $ = load(text)
        $('script, style, noscript, template, iframe, object, embed, svg, img, video, audio, form, [hidden]').remove()
        $('br, p, div, li, tr').after('\n')
        text = $.root().text()
    }
    return text.replace(/<\/?[a-z][^<>]*>/gi, '')
        .replace(/(?:[a-z][\w+.-]{0,20}:\/\/|\/\/|https?%3a%2f%2f|javascript:|data:)[^\s<>"'，。；！？]+/gi, '〔链接〕')
        .replace(/[?&#][\w.-]+(?:=|%3d)[^\s<>"'，。；！？]*/gi, '')
        .replace(/\b(?:enc|stuenc|token|access_token|ticket|sign|cpi|puid|idCode|sessionId)(?:=|%3d)[^\s<>"'，。；！？]*/gi, '')
        .replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

function kind(type: string, label: string, course: string): InboxMessage['kind'] {
    const name = label.replace(/^(?:【|\[)/, '')
    if (type === '14' || name.startsWith('作业通知')) return 'homework'
    if (type === '12' || name.startsWith('考试通知')) return 'exam'
    if (['2', '3', '5'].includes(type) || /^(?:活动|签到)通知/.test(name)) return 'activity'
    if (course || name.startsWith('课程通知')) return 'course'
    return 'other'
}

function embedded(value: unknown): unknown {
    if (typeof value !== 'string') return value
    if (value.length > 65536) return null
    try {
        return JSON.parse(value)
    } catch {
        return null
    }
}

function noticeCourse(raw: Fields) {
    const courseIds = new Set<string>(), classIds = new Set<string>(), names = new Set<string>()
    function collect(fields: Fields) {
        for (const [field, value] of Object.entries(fields)) {
            const id = key(value)
            if (!/^[\w-]{1,128}$/.test(id) || id === '0') continue
            if (/^courseid$/i.test(field)) courseIds.add(id)
            if (/^(?:class|clazz)id$/i.test(field)) classIds.add(id)
        }
        const name = plain(fields.courseName)
        if (name) names.add(name)
    }
    function fromLink(value: unknown) {
        if (typeof value !== 'string' || !URL.canParse(value)) return
        const url = new URL(value)
        if (url.protocol !== 'https:' || url.port || url.username || url.password ||
            !url.hostname.endsWith('.chaoxing.com')) return
        const keys = [...url.searchParams.keys()]
        if (!keys.some(name => /^courseid$/i.test(name)) || !keys.some(name => /^(?:class|clazz)id$/i.test(name))) return
        for (const [name, id] of url.searchParams) {
            if (/^(?:course|class|clazz)id$/i.test(name)) collect({[name]: id})
        }
    }
    collect(raw)
    collect(object(raw.extendParam))
    fromLink(raw.sourceUrl)
    if (Array.isArray(raw.receiverArray)) {
        for (const receiver of raw.receiverArray) {
            const {courseId, clazzId, classId} = object(receiver)
            if (courseId && (clazzId || classId)) collect({courseId, clazzId, classId})
        }
    }
    const attachment = embedded(raw.attachment)
    for (const entry of Array.isArray(attachment) ? attachment : [attachment]) {
        const item = object(entry)
        const web = object(embedded(item.att_web))
        collect(item)
        collect(web)
        collect(object(embedded(item.att_course)))
        fromLink(web.url)
    }
    if (courseIds.size > 1 || names.size > 1) return {}
    return {
        ...(courseIds.size ? {courseId: [...courseIds][0]} : {}),
        ...(classIds.size === 1 ? {classId: [...classIds][0]} : {}),
        ...(names.size ? {courseName: [...names][0]} : {})
    }
}

function message(raw: Fields, id: string, summary: boolean): InboxMessage {
    const category = object(object(raw.extendParam).noticePropertyDictMap).category
    const tag = Array.isArray(category) ? plain(object(category[0]).valueName) : ''
    const identity = noticeCourse(raw)
    const course = identity.courseName ?? ''
    const title = plain(raw.title) || plain(raw.noticeTitle) || '无标题通知'
    const content = plain(raw.content) || plain(raw.rtf_content)
    return {
        id, title, content, ...identity, summary: summary || !content,
        sender: plain(raw.createrName) || plain(raw.senderName),
        source: course || plain(raw.sourceName) || plain(raw.groupName) || tag,
        kind: kind(key(raw.sourceType), title, course),
        sentAt: time(raw.sendTime) ?? time(raw.insertTime) ?? time(raw.createTime),
        read: flag(raw.isread)
    }
}

function parseList(page: CoursePage, summary: boolean, continuation: boolean) {
    const url = URL.canParse(page.url) && new URL(page.url)
    if (!url || url.username || url.password || url.protocol !== 'https:' ||
        url.origin + url.pathname !== inboxPages[summary ? 1 : 0]) throw new Error('收件箱地址不匹配')
    const root = object(JSON.parse(page.html.trim()))
    if (!flag(summary ? root.result : root.status)) throw new Error('无法获取学习通通知')
    const data = summary ? object(root.data) : root
    const notices = object(data.notices)
    if (continuation && !summary && notices.list == null &&
        (data.notices == null || (typeof data.notices === 'object' && !Array.isArray(data.notices)))) {
        return {rows: [], empty: true, last: true, next: ''}
    }
    const top = data.topNotices ?? []
    const urgent = data.urgentNotices ?? []
    if (!Array.isArray(top) || !Array.isArray(urgent)) throw new Error('无法识别学习通收件箱')
    const list = notices.list ?? (top.length || urgent.length ? [] : null)
    if (!Array.isArray(list)) throw new Error('无法识别学习通收件箱')
    return {
        rows: [...top, ...urgent, ...list],
        empty: !list.length,
        last: flag(notices.lastPage),
        next: key(notices.lastGetId)
    }
}

export async function readInbox(read: ReadPage, progress: (page: number) => void):
    Promise<{messages: InboxMessage[], warning?: string}> {
    const messages = new Map<string, InboxMessage>()
    const cursors = new Set<string>()
    const warnings = new Set<string>()
    let summary = false
    let cursor = ''
    let page = 1
    progress(page)
    for (let attempt = 1; attempt <= 5; attempt++) {
        const url = new URL(inboxPages[summary ? 1 : 0])
        url.search = summary ? 'type=2&crossOrigin=true&pageSize=50' : 'type=2'
        if (cursor) {
            url.searchParams.set(summary ? 'lastGetId' : 'lastValue', cursor)
            if (!summary) {
                url.searchParams.set('isProcess', '')
                url.searchParams.set('tag', '')
            }
        }
        let list
        try {
            list = parseList(await read(url.href), summary, page > 1)
        } catch (error) {
            if (isFatalRead(error)) throw error
            if (!summary && page === 1) {
                summary = true
                warnings.add('收件箱仅显示通知摘要。')
                continue
            }
            if (!messages.size) throw new Error('暂时无法读取学习通收件箱。')
            warnings.add('后续通知读取失败，仅显示已获取的内容。')
            break
        }
        const size = messages.size
        for (const row of list.rows) {
            const item = object(row)
            const id = key(item.idCode) || key(item.id) || key(item.uuid)
            if (!id) {
                warnings.add('部分通知缺少有效标识，已跳过。')
                continue
            }
            const earlier = messages.get(id)
            if (earlier) {
                const read = flag(item.isread)
                if (read === true || earlier.read === null) earlier.read = read
                if (!earlier.courseId && !earlier.classId && !earlier.courseName) Object.assign(earlier, noticeCourse(item))
                if (!earlier.content) {
                    earlier.content = plain(item.content) || plain(item.rtf_content)
                    earlier.summary = summary || !earlier.content
                }
                continue
            }
            if (messages.size >= 250) {
                warnings.add('仅显示最近 250 条通知。')
                return {messages: [...messages.values()], warning: [...warnings].join('')}
            }
            messages.set(id, message(item, id, summary))
        }
        if (list.last || (list.empty && (summary || !list.next))) break
        if (!list.next || cursors.has(list.next) || messages.size === size) {
            if (list.last === false || list.next) warnings.add('无法继续翻页，部分历史通知未显示。')
            break
        }
        if (attempt === 5 || messages.size >= 250) {
            warnings.add('仅显示近期通知，仍有更早的消息。')
            break
        }
        cursors.add(list.next)
        cursor = list.next
        progress(++page)
    }
    return {messages: [...messages.values()], warning: [...warnings].join('') || undefined}
}
