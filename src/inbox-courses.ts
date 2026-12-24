import type {Course, InboxCourse, InboxMessage} from './model.ts'

type Subject = Pick<Course, 'courseId' | 'classId' | 'courseName'>

const identifier = /^[\w-]{1,128}$/
const generic = /^(?:学习通|超星学习通|超星|系统|平台|教务处?|通知中心|收件箱|消息中心|课程|作业|考试|课堂活动|(?:系统|平台|学校|校园|课程|作业|考试|活动|教务)?(?:通知|消息|公告|提醒))$/
const term = /20\d{2}级(?:本科生|学生)?|20\d{2}年?[春秋]季?(?:学期)?|20\d{2}(?:[-~至]20\d{2})?学年(?:第?[一二12]学期)?|20\d{2}[-~至]20\d{2}(?:-[12]|第?[一二12]学期)?/
const prefix = new RegExp('^[(【\\[]?(' + term.source + ')[)】\\]]?[-_·]?')
const suffix = new RegExp('[-_·(【\\[]?(' + term.source + ')[)】\\]]?$')

function normalized(name: string) {
    const flat = name.normalize('NFKC').replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase()
    const start = prefix.exec(flat)
    return start ? flat.slice(start[0].length) + '·' + start[1] : flat.replace(suffix, '·$1')
}

function nameKey(name: string) {
    let hash = 0xcbf29ce484222325n
    for (const byte of new TextEncoder().encode(normalized(name))) {
        hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n)
    }
    return 'name:' + hash.toString(16).padStart(16, '0')
}

function explicitName(item: InboxMessage) {
    const name = item.courseName?.trim()
    if (!name || generic.test(normalized(name)) || /:\/\/|〔链接〕/.test(name)) return ''
    return name
}

function annotations(item: InboxMessage) {
    const names = new Set<string>()
    for (const value of [item.source, item.title]) {
        const text = value.trim()
        for (const match of text.matchAll(/《([^《》]+)》|「([^「」]+)」|【([^【】]+)】/g)) {
            names.add(match[1] || match[2] || match[3])
        }
        const label = text.replace(/^(?:\[课程通知\]|【课程通知】|课程名称[:：]|课程[:：])\s*/, '')
        if (label !== text) names.add(label)
        const heading = /^(.{1,128}?)(?:—+|–+|--+|[:：])/.exec(label)
        if (heading) names.add(heading[1])
    }
    if (item.source && !generic.test(normalized(item.source))) names.add(item.source)
    const template = /^\s*《([^《》\n]{1,128})》\s*课程/.exec(item.content)
    if (template) names.add(template[1])
    return [...names]
}

function matches(name: string, roster: Subject[]) {
    const target = normalized(name)
    if (!target || generic.test(target)) return []
    const exact = roster.filter(course => normalized(course.courseName) === target)
    if (exact.length) return exact
    const short = target.replace(suffix, '')
    return roster.filter(course => {
        const actual = normalized(course.courseName)
        return short && (actual === short || actual.replace(suffix, '') === target)
    })
}

function lookup(item: InboxMessage, roster: Subject[]) {
    let candidates = roster
    if (item.courseId) candidates = candidates.filter(course => course.courseId === item.courseId)
    if (item.classId) candidates = candidates.filter(course => course.classId === item.classId)
    if (item.courseId && candidates.length === 1) return candidates[0]
    const name = explicitName(item)
    const found = new Set((name ? [name] : annotations(item)).flatMap(label => matches(label, candidates)))
    return found.size === 1 ? [...found][0] : undefined
}

function courseKey(course: Subject) {
    if (!course.courseId) return nameKey(course.courseName)
    return course.classId ? course.courseId + ':' + course.classId : 'course:' + course.courseId
}

export function matchCourses(messages: InboxMessage[], courses: Subject[]):
    {messages: InboxMessage[], courses: InboxCourse[]} {
    const catalog = new Map<string, Subject>()
    for (const course of courses) {
        if (identifier.test(course.courseId) && identifier.test(course.classId)) catalog.set(courseKey(course), course)
    }
    const extra = messages.filter(item => explicitName(item)).sort((a, b) => Number(!!b.classId) - Number(!!a.classId))
    for (const item of extra) {
        const {courseId, classId = ''} = item
        if (!courseId || !identifier.test(courseId) || (classId && !identifier.test(classId))) continue
        if (!classId && [...catalog.values()].some(course => course.courseId === courseId)) continue
        const course = {courseId, classId, courseName: explicitName(item)}
        if (!catalog.has(courseKey(course))) catalog.set(courseKey(course), course)
    }
    const identified = [...catalog.values()]
    for (const item of extra) {
        const courseName = explicitName(item)
        if (item.courseId || item.classId || matches(courseName, identified).length) continue
        catalog.set(nameKey(courseName), {courseName, courseId: '', classId: ''})
    }
    const roster = [...catalog.values()]
    const classified = messages.map(item => {
        const result = {...item}
        delete result.courseKey
        const match = lookup(item, roster)
        if (match) result.courseKey = courseKey(match)
        return result
    })
    const choices = roster.map(course => {
        const repeated = roster.some(other => other !== course && other.courseName === course.courseName)
        const suffix = repeated ? '（' + (course.classId ? '班级 ' + course.classId : '课程 ' + course.courseId) + '）' : ''
        return {key: courseKey(course), name: course.courseName + suffix, muted: false}
    })
    return {messages: classified, courses: choices}
}
