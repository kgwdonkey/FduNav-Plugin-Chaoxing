import assert from 'node:assert/strict'
import {test} from 'node:test'
import {courseNodesPage, readCourseNodes} from '../src/course-nodes.ts'
import {ReadInterrupted} from '../src/model.ts'
import {courseUrl} from './fixtures.mjs'

const course = {courseId: '101', classId: '201', courseName: '测试课程', userId: '12345', url: courseUrl}
const node = {id: 401, finishcount: 2, unfinishcount: 1}
const group = rows => ({id: 201, course: {data: [{id: 101, knowledge: {data: rows}}]}})
const read = (body, subject = course) => readCourseNodes(subject, async url => ({url, html: JSON.stringify(body)}))

test('一条学生 GET 覆盖整课 341 个知识点，仅选择班级、课程、知识点标识与两项计数', async () => {
    const rows = Array.from({length: 341}, (_, index) => ({
        id: 4000 + index, finishcount: index % 3, unfinishcount: index % 2, jobcount: index % 3 + index % 2,
        userId: 12345, cpi: 'example', name: '不应保留', url: 'https://example.invalid/secret'
    }))
    const requests = []
    const result = await readCourseNodes(course, async (...args) => {
        requests.push(args)
        return {url: args[0], html: JSON.stringify({result: 1, data: [group(rows)]})}
    })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].length, 1)
    const url = new URL(requests[0][0])
    assert.equal(courseNodesPage, 'https://mooc1-api.chaoxing.com/gas/clazz')
    assert.equal(url.origin + url.pathname, courseNodesPage)
    assert.deepEqual(Object.fromEntries(url.searchParams), {
        id: '201', personid: 'example', fields: 'id,course.fields(id,knowledge.fields(id,finishcount,unfinishcount))', view: 'json'
    })
    assert.equal(result.courseId, '101')
    assert.equal(result.classId, '201')
    assert.equal(result.nodes.size, 341)
    for (const row of rows) {
        assert.deepEqual(result.nodes.get(String(row.id)), {finished: row.finishcount, unfinished: row.unfinishcount})
    }
    assert.doesNotMatch(JSON.stringify({...result, nodes: [...result.nodes]}), /不应保留|12345|example|https|secret|测试课程/)
})

test('兼容明确的两种计数字段和非数组课程容器，保留真实零值并按知识点去重', async () => {
    const data = {id: '201', classId: 201, personId: 'example', course: {
        id: '101', courseid: '101', knowledge: [
            node, {...node, jobFinishedCount: '2', jobUnfinishedCount: '1', totalcount: 3},
            {id: '402', jobFinishedCount: '0', jobUnfinishedCount: 0},
            {id: '403', knowledgeId: 403, finishCount: '0', unfinishCount: '1'}
        ]
    }}
    const result = await read({success: true, uid: course.userId, data})
    assert.deepEqual([...result.nodes], [
        ['401', {finished: 2, unfinished: 1}], ['402', {finished: 0, unfinished: 0}],
        ['403', {finished: 0, unfinished: 1}]
    ])
    assert.equal((await read({data: [group([])]})).nodes.size, 0)
})

test('计数缺失、无效、相互矛盾或仅有汇总不能推算，冲突知识点不能被后续重复行恢复', async () => {
    const rows = [
        node, {...node, finishcount: 1}, node, null, {}, {...node, id: 0}, {...node, id: 'bad-id'},
        {...node, id: 9007199254740992}, {id: 405, finishcount: 1, totalcount: 2},
        {id: 406, clickcount: 3, jobCount: 3}, {...node, id: 407, knowledgeId: 408},
        {...node, id: 409, jobFinishedCount: 1}, {...node, id: 410, jobcount: 2},
        {...node, id: 411, jobcount: 3, totalcount: 5},
        {...node, id: 412, finishcount: Number.MAX_SAFE_INTEGER}, {...node, id: 413}
    ]
    for (const [i, count] of [null, '', false, {}, [], -1, 1.2, '1.5', '2个', '1e3', '9007199254740992'].entries()) {
        rows.push({...node, id: 500 + i, unfinishcount: count})
    }
    const result = await read({data: group(rows)})
    assert.deepEqual([...result.nodes], [['413', {finished: 2, unfinished: 1}]])
})

test('未确认学生、课程或班级身份时不发送查询，入口地址不能混入其他用户', async () => {
    let calls = 0
    for (const change of [
        {classId: ''}, {courseId: '0'}, {userId: undefined}, {userId: 'unknown'}, {userId: '0'},
        ...['invalid', courseUrl.replace('https:', 'http:'), courseUrl.replace('.com/', '.com.invalid/'),
            courseUrl.replace('https://', 'https://someone@'), courseUrl.replace('cpi=', 'other='),
            courseUrl.replace('example', '0'), courseUrl + '&cpi=example', courseUrl + '&personId=other',
            courseUrl + '&userId=111', courseUrl + '&ut=t', courseUrl + '&classId=999', courseUrl + '&courseid=999'
        ].map(url => ({url}))
    ]) {
        await assert.rejects(readCourseNodes({...course, ...change}, async () => { calls++ }), /身份|标识/)
    }
    assert.equal(calls, 0)
})

test('不接受不唯一的课班对象或局部混入的其他账号、班级、课程与匿名记录', async () => {
    const valid = group([node])
    for (const body of [
        {data: []}, {data: [valid, valid]}, {data: {...valid, id: 202}}, {data: {...valid, id: undefined}},
        {data: {...valid, course: {data: [{id: 101}, {id: 102}]}}}, {data: {id: 201, course: {id: 902}}},
        {data: {id: 201, course: {knowledge: [node]}}}, {data: {id: 201, course: {id: 101, knowledge: {}}}}
    ]) await assert.rejects(read(body), /知识点统计/)
    for (const mismatch of [
        {userId: '999'}, {uid: ''}, {puid: 9}, {student_id: 0}, {cpi: 'other'}, {personId: 998},
        {courseId: 999}, {courseid: 'other'}, {clazzId: 202}, {class_id: 302}, {ut: 't'}, {anonymous: true}
    ]) {
        for (const body of [
            {...mismatch, data: valid}, {data: {...valid, ...mismatch}},
            {data: {...valid, course: {...valid.course, ...mismatch}}}, {data: group([node, {...node, id: 402, ...mismatch}])}
        ]) await assert.rejects(read(body), /身份/)
    }
})

test('请求被拒绝、页面要求验证或发生跳转均立即停止，不传递响应正文或重试', async () => {
    const responses = [
        '<html>secret</html>', 'null', '{"result":0,"errorMsg":"secret"}', '{"status":false}',
        '{"code":403}', '{"challenge":true}', '{"captcha":true}'
    ]
    for (const html of responses) {
        let calls = 0
        await assert.rejects(readCourseNodes(course, async url => { calls++; return {url, html} }), error => {
            assert.match(error.message, /知识点统计/)
            assert.doesNotMatch(error.message, /secret|https|example|12345/)
            return true
        })
        assert.equal(calls, 1)
    }
    await assert.rejects(readCourseNodes(course, async url => ({url: url + '&other=2', html: '{}'})), /地址不匹配/)
    for (const error of [new ReadInterrupted('取消'), new Error('401'), new Error('403'), new Error('429')]) {
        let calls = 0
        await assert.rejects(readCourseNodes(course, async () => { calls++; throw error }), value => value === error)
        assert.equal(calls, 1)
    }
})
