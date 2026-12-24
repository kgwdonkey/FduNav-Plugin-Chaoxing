import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {applyJobLists, jobListPages, readJobLists} from '../src/job-lists.ts'
import {ReadInterrupted} from '../src/model.ts'
import {courseUrl} from './fixtures.mjs'

const course = {courseId: '101', classId: '201', courseName: '测试课程', url: courseUrl}
const finished = 'https://mooc1-api.chaoxing.com/api/phone/jobfinishedList'
const pending = 'https://mooc1-api.chaoxing.com/api/phone/jobunfinishedList'
const target = (base, n) => base + '?courseid=101&clazzid=201&knowledgeid=&jobid=&page=' + n + '&pageSize=20&view=json'
const page = (url, data) => ({url, html: JSON.stringify({result: 1, data})})
const item = (id, overrides) => ({
    courseId: '101', classId: '201', courseName: '测试课程', kind: 'video', chapter: '第一章', knowledgeId: '401',
    knowledgeName: '第一节', id, title: '同名任务', status: 'unknown', statusText: '状态未知', progress: null, ...overrides
})
const lists = (done, todo = [], subject = course) => readJobLists(subject, async url =>
    page(url, url === target(finished, 1) ? {list: done} : todo))
const twenty = n => Array.from({length: 20}, (_, i) => ({jobid: 'video-' + (20 * (n - 1) + i + 1)}))
const numbered = n => ({list: [{jobId: 'done-' + n}], pageInfo: {totalPage: 6}})

function controlledList() {
    const open = new Map()
    const calls = []
    const result = readJobLists(course, async url => {
        calls.push(url)
        if (url === target(pending, 1)) {
            assert.equal(open.size, 0, '上一份列表仍有请求在途')
            return page(url, [{jobId: 'todo'}])
        }
        const n = Number(new URL(url).searchParams.get('page'))
        assert.equal(url, target(finished, n))
        assert(!open.has(n))
        const gate = Promise.withResolvers()
        open.set(n, gate)
        try {
            return await gate.promise
        } finally {
            open.delete(n)
        }
    }, 3)
    async function release(n, data = numbered(n)) {
        assert(open.has(n), '第 ' + n + ' 页尚未请求')
        if (data instanceof Error) open.get(n).reject(data)
        else open.get(n).resolve(page(target(finished, n), data))
        await nextTurn()
    }
    return {open, calls, result, release}
}

test('先独立确认首页，再滑动并发三个不同页，乱序返回的结果与默认串行完全相同', async () => {
    const {open, calls, result, release} = controlledList()
    assert.deepEqual([...open.keys()], [1])
    await release(1)
    assert.deepEqual([...open.keys()], [2, 3, 4])
    await release(4)
    assert.deepEqual([...open.keys()], [2, 3, 5])
    await release(3)
    assert.deepEqual([...open.keys()], [2, 5, 6])
    for (const n of [6, 5, 2]) await release(n)
    const actual = await result
    const serial = await readJobLists(course, async url => page(url, url.startsWith(finished)
        ? numbered(Number(new URL(url).searchParams.get('page'))) : [{jobId: 'todo'}]))
    assert.deepEqual(actual, serial)
    assert.equal(actual.warning, undefined)
    assert.deepEqual([...actual.jobs.keys()], ['done-1', 'done-2', 'done-3', 'done-4', 'done-5', 'done-6', 'todo'])
    assert.deepEqual(calls, [...[1, 2, 3, 4, 5, 6].map(n => target(finished, n)), target(pending, 1)])
})

test('任意在途页先报错都停止派发，收尾中的第二个错误不覆盖首错，也不请求另一列表', async () => {
    const limited = new ReadInterrupted('429')
    for (const [data, expected] of [
        [limited, error => error === limited],
        [{list: [], totalPage: 8}, /页数不一致/],
        [{list: [], courseId: 'other'}, /任务点列表/]
    ]) {
        const {result, calls, release, open} = controlledList()
        const check = assert.rejects(result, expected)
        await release(1)
        await release(3, data)
        assert.deepEqual([...open.keys()], [2, 4])
        await release(2)
        assert.deepEqual([...open.keys()], [4])
        await release(4, new Error('后续错误'))
        await check
        assert.deepEqual(calls, [1, 2, 3, 4].map(n => target(finished, n)))
    }
})

test('提前空页、重复页或不可信记录使并发窗口停止，仅保留有效前缀', async () => {
    for (const data of [numbered(1), {list: [], totalPage: 6}, {list: [{jobId: 'bad', isGuest: 1}], totalPage: 6}]) {
        const {calls, result, release} = controlledList()
        await release(1)
        await release(3, data)
        await release(4)
        await release(2)
        const actual = await result
        assert(actual.warning)
        assert.deepEqual([...actual.jobs.keys()], ['done-1', 'done-2', 'todo'])
        assert.deepEqual(calls, [...[1, 2, 3, 4].map(n => target(finished, n)), target(pending, 1)])
    }
    const {result, release} = controlledList()
    await release(1)
    await release(4, numbered(3))
    for (const n of [3, 5, 2]) await release(n)
    assert.deepEqual([...(await result).jobs.keys()], ['done-1', 'done-2', 'done-3', 'todo'])
})

test('无总页数仍逐页读取，明确页数上限 20 页且并发上限为 3', async () => {
    for (const known of [false, true]) {
        let active = 0, peak = 0
        const calls = []
        const result = await readJobLists(course, async url => {
            calls.push(url)
            peak = Math.max(peak, ++active)
            await nextTurn()
            active--
            if (url.startsWith(pending)) return page(url, [])
            const n = Number(new URL(url).searchParams.get('page'))
            return page(url, known ? {list: twenty(n), totalPage: 50} : n < 3 ? twenty(n) : [{jobId: 'last'}])
        }, 99)
        assert.equal(peak, known ? 3 : 1)
        assert.equal(calls.length, known ? 21 : 4)
        assert.equal(result.jobs.size, known ? 400 : 41)
        assert.equal(!!result.warning, known)
    }
})

test('仅用本人任务点列表的两条查询，读取 data.list 和 data[]，不传凭据或拼接响应中的地址', async () => {
    const calls = []
    const results = await readJobLists(course, async (...args) => {
        assert.equal(args.length, 1)
        const [url] = args
        calls.push(url)
        if (url === target(finished, 1)) return page(url, {list: twenty(1), next: 'https://example.invalid/secret'})
        if (url === target(finished, 2)) return page(url, [{jobId: 21, chapterId: 401, name: 'secret'}])
        return page(url, {list: [{jobid: 'work-Ab1', knowledgeid: '401', score: 99}]})
    })
    assert.deepEqual(jobListPages, [finished, pending])
    assert.deepEqual(calls, [target(finished, 1), target(finished, 2), target(pending, 1)])
    assert.equal(results.jobs.size, 22)
    assert.equal(results.warning, undefined)
    assert.doesNotMatch(JSON.stringify([...results.jobs]), /secret|cpi|https|score|name/)
    const items = [item('video-1'), item('21'), item('work-Ab1', {kind: 'quiz'}), item('absent')]
    const original = structuredClone(items)
    const updated = applyJobLists(items, results)
    assert.deepEqual(updated.map(row => row.status), ['completed', 'completed', 'incomplete', 'unknown'])
    assert.deepEqual(updated.map(row => row.statusText), ['已完成（任务点）', '已完成（任务点）', '未完成（任务点）', '状态未知'])
    assert.equal(updated[2].score, undefined)
    assert.deepEqual(items, original)
})

test('只认唯一完整任务标识，相反状态、跨节、跨课和匿名卡片均不推测', async () => {
    const results = await lists([
        {jobid: 'shared'}, {jobid: 'twice'}, {jobid: 'twice'}, {jobid: 'multiple'},
        {jobid: 'work-AB'}, {jobid: 'other', chapterId: '402'}, {jobid: 'v', chapterId: 401, knowledgeid: '402'},
        {jobid: 'also', jobId: 'different'}, {jobid: 'card-1-0'}, {jobid: '0'}, {jobid: 'unknown'},
        {id: 'only-id'}, {jobid: 'removed', isAnonymous: true}, {jobid: 9007199254740992}, null
    ], [{jobid: 'shared'}, {jobid: 'also'}, {jobid: 'v'}])
    const items = ['shared', 'twice', 'multiple', 'work-ab', 'other', 'v', 'also', 'card-1-0',
        '0', 'unknown', 'only-id', 'removed'].map(id => item(id))
    items.push(item('multiple', {knowledgeId: '402'}), item('work-AB', {classId: '999'}),
        item('work-AB', {courseId: '999'}), item('work-AB', {kind: 'quiz'}))
    const actual = applyJobLists(items, results)
    assert.deepEqual(actual.slice(0, -1), items.slice(0, -1))
    assert.equal(actual.at(-1).statusText, '已完成（任务点）')
    assert(results.warning)
    assert.deepEqual(applyJobLists(items, await lists([], [])), items)
})

test('逐层核对课程、班级和已知学生身份，不从任务记录或列表自行选择用户', async () => {
    const mismatches = [{courseid: 102}, {courseId: 101, course_id: 103}, {classId: '903'}, {clazzid: 202},
        {cpi: 'wrong'}, {personId: 'other'}, {userId: '456'}, {puid: '456'}, {uid: 0}, {studentId: 456}, {isGuest: 1}]
    const rows = mismatches.map((fields, i) => ({jobId: 'job-' + i, ...fields}))
    const known = {jobId: 'mine', courseId: 101, clazzId: 201, cpi: 'example', userId: 123}
    assert.equal((await lists([known])).jobs.size, 0)
    const results = await lists([...rows, known], [], {...course, userId: '123'})
    assert.deepEqual([...results.jobs.keys()], ['mine'])
    for (const scope of mismatches) {
        for (const envelope of [{...scope, data: []}, {data: {...scope, list: []}}]) {
            await assert.rejects(readJobLists(course, async url => ({url, html: JSON.stringify(envelope)})), /任务点列表/)
        }
    }
    await assert.rejects(readJobLists({...course, classId: ''}, async () => assert.fail()), /标识无效/)
})

test('不覆盖已核实状态、冲突、未开放或隐藏信息，不从分数或标题反推完成', async () => {
    const rows = [item('v1', {status: 'incomplete'}), item('v2', {statusConflict: true}), item('v3', {locked: true}),
        item('v4', {scoreHidden: true}), item('v5', {kind: 'quiz', status: 'completed', score: '0'}),
        item('missing', {score: '39', maxScore: '40'}), item('graded', {kind: 'quiz', score: '36', maxScore: '40'}),
        item('zero', {kind: 'quiz', score: '0', maxScore: '40'})]
    const matched = await lists(rows.slice(0, 4).map(row => ({jobid: row.id})),
        [{jobid: 'v5'}, {jobid: 'graded'}, {jobid: 'zero'}])
    assert.deepEqual(applyJobLists(rows, matched), rows)
})

test('整页后的空尾页正常结束，重复页和页数上限保留已确认部分并提示', async () => {
    const calls = []
    const results = await readJobLists(course, async url => {
        calls.push(url)
        return page(url, url.startsWith(finished) && calls.length === 1 ? twenty(1) : [])
    })
    assert.deepEqual(calls, [target(finished, 1), target(finished, 2), target(pending, 1)])
    assert.equal(results.jobs.size, 20)
    assert.equal(results.warning, undefined)
    const repeated = await readJobLists(course, async url => page(url, url.startsWith(finished) ? twenty(1) : []))
    assert.equal(repeated.jobs.size, 20)
    assert(repeated.warning)
    let count = 0
    const limited = await readJobLists(course, async url => {
        count++
        const index = Number(new URL(url).searchParams.get('page'))
        return page(url, url.startsWith(finished) ? twenty(index) : [])
    })
    assert.equal(count, 21)
    assert.equal(limited.jobs.size, 400)
    assert(limited.warning)
})

test('按明确分页字段补读短页，矛盾页数或响应结构中止，不透出服务端内容', async () => {
    const valid = await readJobLists(course, async url => page(url, url.startsWith(finished) ?
        {list: [{jobId: new URL(url).searchParams.get('page')}], pageInfo: {totalPage: 2}} : []))
    assert.equal(valid.jobs.size, 2)
    const interrupted = await readJobLists(course, async url => page(url, url.startsWith(finished) ?
        {list: [], totalPage: 3} : [{jobid: 'untouched'}]))
    assert(interrupted.warning)
    assert.equal(interrupted.jobs.get('untouched').status, 'incomplete')
    await assert.rejects(readJobLists(course, async url => page(url, {
        list: [{jobId: 'v1'}], totalPage: url === target(finished, 1) ? 2 : 1
    })), /页数不一致/)
    for (const html of ['<html>secret</html>', '{}', '{"result":0,"data":[],"errorMsg":"secret"}',
        '{"code":403,"data":[]}', '{"challenge":true,"data":[]}', '{"captcha":true,"data":[]}',
        '{"status":false,"data":[]}', '{"data":{"list":"secret"}}', '{"data":{"list":[],"totalPage":-1}}']) {
        let count = 0
        await assert.rejects(readJobLists(course, async url => { count++; return {url, html} }), error => {
            assert.match(error.message, /任务点列表/)
            assert.doesNotMatch(error.message, /secret|http/)
            return true
        })
        assert.equal(count, 1)
    }
})

test('不跟随重定向，拒绝访问或取消时立即终止，不重试也不继续下一份列表', async () => {
    for (const url of [target(pending, 1), finished + '?courseid=other', 'https://other.invalid']) {
        await assert.rejects(readJobLists(course, async () => page(url, [])), /地址不匹配/)
    }
    for (const error of [new Error('401'), new Error('403'), new ReadInterrupted('429'),
        new Error('网页验证'), new DOMException('取消', 'AbortError')]) {
        let count = 0
        await assert.rejects(readJobLists(course, async () => { count++; throw error }), value => value === error)
        assert.equal(count, 1)
    }
})
