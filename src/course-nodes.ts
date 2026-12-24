import type {Course, ReadPage} from './model.ts'

export const courseNodesPage = 'https://mooc1-api.chaoxing.com/gas/clazz'
const fields = 'id,course.fields(id,knowledge.fields(id,finishcount,unfinishcount))'
const origins = new Set(['https://fycourse.fanya.chaoxing.com', 'https://mooc1.chaoxing.com', 'https://mooc2-ans.chaoxing.com'])
const success = new Set<unknown>([1, '1', true, 'true'])

type Row = Record<string, unknown>
type Counts = {finished: number, unfinished: number}

function object(value: unknown): value is Row {
    return !!value && typeof value === 'object' && !Array.isArray(value)
}

function identifier(value: unknown) {
    if (typeof value !== 'string' && !Number.isSafeInteger(value)) return ''
    const text = String(value)
    return /^[1-9]\d{0,31}$/.test(text) ? text : ''
}

function count(row: Row, names: RegExp) {
    let value: number | undefined
    for (const [key, raw] of Object.entries(row)) {
        if (!names.test(key)) continue
        if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^(?:0|[1-9]\d*)$/.test(raw))) return null
        const n = Number(raw)
        if (!Number.isSafeInteger(n) || n < 0 || value !== undefined && value !== n) return null
        value = n
    }
    return value
}

function counts(row: Row): Counts | null {
    const finished = count(row, /^(?:finishcount|jobfinishedcount)$/i)
    const unfinished = count(row, /^(?:unfinishcount|jobunfinishedcount)$/i)
    const total = count(row, /^(?:jobcount|totalcount)$/i)
    if (finished == null || unfinished == null || !Number.isSafeInteger(finished + unfinished) ||
        total !== undefined && total !== finished + unfinished) return null
    return {finished, unfinished}
}

export async function readCourseNodes(course: Course & {userId?: string}, read: ReadPage) {
    const {courseId, classId, userId} = course
    const entry = URL.canParse(course.url) && new URL(course.url)
    if (!entry || entry.protocol !== 'https:' || !origins.has(entry.origin) || entry.username || entry.password ||
        !identifier(courseId) || !identifier(classId) || !identifier(userId)) throw new Error('无法确认当前课程身份')
    const params = entry.searchParams
    const cpi = params.get('cpi')
    if (!cpi || params.getAll('cpi').length !== 1 || !/^[\w-]{1,128}$/.test(cpi) ||
        /^(?:0+|null|undefined|unknown|anonymous)$/i.test(cpi)) throw new Error('缺少有效的学生课程标识')

    const expected = new Map([
        ['courseid', courseId], ['clazzid', classId], ['classid', classId], ['cpi', cpi], ['personid', cpi],
        ['userid', userId], ['uid', userId], ['puid', userId], ['studentid', userId], ['ut', 's']
    ])
    function verify(pairs: Iterable<[string, unknown]>) {
        for (const [key, value] of pairs) {
            const name = key.toLowerCase().replaceAll('_', '')
            if (['anonymous', 'isanonymous', 'isguest'].includes(name) && success.has(value)) {
                throw new Error('无法确认当前课程身份')
            }
            const wanted = expected.get(name)
            if (wanted && (typeof value !== 'string' && !Number.isSafeInteger(value) || String(value) !== wanted)) {
                throw new Error('知识点统计与当前课程身份不符')
            }
        }
    }
    verify(params)
    const url = courseNodesPage + '?' + new URLSearchParams({id: classId, personid: cpi, fields, view: 'json'})
    const response = await read(url)
    if (response.url !== url) throw new Error('知识点统计地址不匹配')
    let root: unknown
    try {
        root = JSON.parse(response.html.trim())
    } catch {
        throw new Error('知识点统计未返回有效数据')
    }
    if (!object(root) || root.errorMsg || root.challenge || root.captcha ||
        ['401', '403', '429', '202'].includes(String(root.code)) ||
        ['result', 'status', 'success'].some(key => key in root && !success.has(root[key]))) {
        throw new Error('知识点统计不可用')
    }
    verify(Object.entries(root))
    function single(value: unknown, id: string): Row {
        const row = Array.isArray(value) && value.length === 1 ? value[0] : value
        if (!object(row) || identifier(row.id) !== id) throw new Error('知识点统计未提供唯一匹配的课程或班级')
        verify(Object.entries(row))
        return row
    }
    function unwrap(value: unknown) {
        if (!object(value) || !('data' in value)) return value
        verify(Object.entries(value))
        return value.data
    }
    const group = single(root.data, classId)
    const subject = single(unwrap(group.course), courseId)
    const rows = unwrap(subject.knowledge)
    if (!Array.isArray(rows)) throw new Error('无法确认知识点统计结构')
    const nodes = new Map<string, Counts>()
    const invalid = new Set<string>()
    for (const row of rows) {
        if (!object(row)) continue
        verify(Object.entries(row))
        const id = identifier(row.id)
        if (!id || invalid.has(id)) continue
        const value = counts(row)
        const previous = nodes.get(id)
        if (!value || Object.entries(row).some(([key, raw]) => /^knowledgeid$/i.test(key) && identifier(raw) !== id) ||
            previous && (value.finished !== previous.finished || value.unfinished !== previous.unfinished)) {
            nodes.delete(id)
            invalid.add(id)
        } else nodes.set(id, value)
    }
    return {courseId, classId, nodes}
}
