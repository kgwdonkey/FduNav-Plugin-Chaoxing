import {test} from 'node:test'
import assert from 'node:assert/strict'
import {matchCourses} from '../src/inbox-courses.ts'
import {readInbox} from '../src/inbox.ts'
import {isInboxMuted} from '../src/model.ts'

const safety = {courseId: '101', classId: '201', courseName: '大学生国家安全教育（2026级）'}
const math = {courseId: '102', classId: '202', courseName: '复变函数'}
const catalog = [safety, math]
const rows = messages => messages.map((item, i) => ({
    id: String(i + 1), title: '提醒', sender: '测试教师', source: '', content: '', read: false,
    kind: 'other', sentAt: null, summary: false, ...item
}))

test('保留无通知的本学期课程，课程编号优先，只有课程编号时复用唯一班级', () => {
    const messages = rows([{courseId: '101', title: '《复变函数》参考资料'},
        {courseId: '101', courseName: '大学生国家安全教育'}, {source: '系统通知', courseKey: '旧键'}])
    const input = structuredClone(messages)
    const result = matchCourses(messages, [...catalog, safety])
    assert.deepEqual(messages, input)
    assert.deepEqual(result.courses, [
        {key: '101:201', name: safety.courseName, muted: false},
        {key: '102:202', name: math.courseName, muted: false}
    ])
    assert.deepEqual(result.messages.map(item => item.courseKey), ['101:201', '101:201', undefined])
    result.courses[0].muted = true
    assert.deepEqual(result.messages.map(item => isInboxMuted(item, result.courses)), [true, true, false])
})

test('课程标注、标题明确前缀和正文开头固定模板可识别，兼容年级和学年附注', () => {
    const notices = rows([
        {courseName: '大学生国家安全教育'}, {source: '大学生国家安全教育 (2026级)'},
        {source: '来 自《大学生国家安全教育》'}, {title: '「大学生国家安全教育」课堂任务'},
        {title: '大学生国家安全教育——章节提醒'}, {title: '【大学生国家安全教育】'},
        {title: '大学生国家安全教育：第一次作业'}, {content: '《大学生国家安全教育》课程发布了新通知'},
        {source: '2026级大学生国家安全教育'}, {source: '大学生国家安全教育2026级'},
        {source: '复变函数（2026-2027学年第一学期）'}, {title: '[课程通知]复变函数'},
        {source: '课程：复变函数'}, {title: '【复变函数】答疑'}
    ])
    const result = matchCourses(notices, catalog)
    assert.deepEqual(result.messages.map(item => item.courseKey), [
        ...Array(10).fill('101:201'), ...Array(4).fill('102:202')
    ])
    assert.equal(result.courses.length, 2)
})

test('忽略正文偶然提及、泛来源、不同年级、冲突标注和相似名称', () => {
    const notices = rows([
        {content: '复变函数通知'}, {content: '请阅读《复变函数》课程教材'}, {title: '复变函数与复变函数论'},
        {source: '系统通知'}, {title: '《大学生国家安全教育（2025级）》课堂任务'},
        {title: '《大学生国家安全教育》和《复变函数》'}, {title: '「复变函数（下）」提醒'},
        {source: '复变函数', title: '《大学生国家安全教育》章节'},
        {courseId: '999', title: '《复变函数》'}, {classId: '999', title: '《复变函数》'}
    ])
    const result = matchCourses(notices, [...catalog, {courseId: '10', classId: '20', courseName: '系统通知'}])
    assert.deepEqual(result.messages, notices)
})

test('同名和同一课程多班不推断班级，明确班级或完整别名才分类', () => {
    const roster = [math, {...math, classId: '203'}, safety, {courseId: '104', classId: '204',
        courseName: '大学生国家安全教育（2025级）'}]
    const messages = rows([{courseId: '102'}, {courseName: '复变函数'}, {source: '复变函数', classId: '203'},
        {courseId: '102', classId: '202'}, {title: '《大学生国家安全教育》'}, {source: safety.courseName}])
    const result = matchCourses(messages, roster)
    assert.deepEqual(result.messages.map(item => item.courseKey),
        [undefined, undefined, '102:203', '102:202', undefined, '101:201'])
    assert.equal(result.courses.length, 4)
    assert.notEqual(result.courses[0].name, result.courses[1].name)
})

test('平台明确标注的非本学期课程可单独拒收，标识稳定且不包含名称和跳转链接', () => {
    const messages = rows([
        {courseName: '古代汉语', courseId: '501'}, {courseName: '古代汉语', courseId: '501', classId: '66'},
        {courseName: '化学实验', courseId: '502'}, {courseName: '通识导论'}, {courseName: ' 通识 导论 '},
        {source: '行政通知'}, {courseName: '系统通知'}, {courseName: 'https://example.invalid/?enc=secret'}
    ])
    const first = matchCourses(messages, [])
    const second = matchCourses([...messages].reverse(), [])
    assert.equal(first.courses.length, 3)
    const keys = first.messages.map(item => item.courseKey)
    assert.deepEqual(keys.slice(0, 3), ['501:66', '501:66', 'course:502'])
    assert.match(keys[3], /^name:[0-9a-f]{16}$/)
    assert.equal(keys[3], keys[4])
    assert.deepEqual(keys.slice(5), [undefined, undefined, undefined])
    assert.deepEqual(second.messages.map(item => item.courseKey).reverse(), keys)
})

test('仅从列表内明确字段、超星链接和关联附件提取课程身份，不访问链接或保留敏感参数', async () => {
    const address = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=101&clazzid=201&enc=secret'
    const items = [
        {courseId: 101, classId: 201}, {sourceUrl: address},
        {attachment: JSON.stringify([{att_web: JSON.stringify({url: address})}])},
        {attachment: {att_course: {courseId: '102', clazzId: '202', courseName: '复变函数'}}},
        {extendParam: {courseid: '102', classid: '202'}},
        {receiverArray: [{courseId: '102', clazzId: '202', puid: 'secret', name: 'secret'}]},
        {sourceUrl: address.replace('.com/', '.com.invalid/')}, {sourceUrl: address.replace('https:', 'http:')},
        {sourceUrl: address.replace('clazzid', 'other')}, {attachment: 'not-json'},
        {attachment: [{courseId: '101', clazzId: '201'}, {courseId: '102', clazzId: '202'}]}
    ]
    const requests = []
    const {messages} = await readInbox(async url => {
        requests.push(url)
        return {url, html: JSON.stringify({status: true, notices: {list: rows(items)}})}
    }, () => {})
    const result = matchCourses(messages, catalog)
    assert.equal(requests.length, 1)
    assert.deepEqual(result.messages.map(item => item.courseKey), [
        '101:201', '101:201', '101:201', '102:202', '102:202', '102:202', ...Array(5).fill(undefined)
    ])
    assert.doesNotMatch(JSON.stringify(result), /secret|https|attachment|sourceUrl/)
})
