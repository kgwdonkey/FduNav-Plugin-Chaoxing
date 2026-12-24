import assert from 'node:assert/strict'
import {test} from 'node:test'
import {ReadInterrupted} from '../src/model.ts'
import {applyStatistics, parseStatContext, readStatistics, statisticsIndex, statisticsPages} from '../src/statistics.ts'
import {course as html, courseUrl, finalCourseUrl} from './fixtures.mjs'

const course = {courseId: '101', classId: '201', courseName: '示例课程', url: courseUrl}
const middle = {url: finalCourseUrl, html}
const index = 'https://stat2-ans.chaoxing.com/study-data/index'
const detail = 'https://stat2-ans.chaoxing.com/stat2/task/s/progress/detail'
const indexUrl = index + '?courseid=101&clazzid=201&cpi=example&ut=s'
const portal = '<input id="pEnc" value="portal"><script>var jobEnc = "stat";</script>'
const video = {chapterId: 402, jobId: '503', type: '视频', status0: 1, status: '已完成'}
const quiz = {chapterId: 401, jobId: 'work-demo', workRelationId: 502, type: '章节测验', status0: -1, status: '未完成'}
const page = (list, totalPage = 1) => JSON.stringify({
    data: {results: [{id: 400, completePercent: 88, list}], pageInfo: {totalPage}}
})
const item = (kind, id, knowledgeId, status = 'unknown') => ({
    kind, id, knowledgeId, status, title: '条目', chapter: '第一章', knowledgeName: '基础', progress: null,
    statusText: '状态未知', courseId: course.courseId, classId: course.classId, courseName: course.courseName
})
const clip = item('video', '503', '402')
const work = item('quiz', 'workid502', '401')

async function run(...pages) {
    const requests = []
    const reports = []
    const stats = await readStatistics(course, middle, async url => {
        const response = requests.length ? pages[requests.length - 1] : portal
        requests.push(url)
        if (response instanceof Error) throw response
        return typeof response === 'string' ? {url, html: response} : response
    }, message => reports.push(message))
    return {stats, requests, reports}
}

test('入口限定本人课程，读取静态统计参数，缺少参数、身份不符或地址越界时降级', () => {
    assert.deepEqual(statisticsPages, [index, detail])
    assert.equal(statisticsIndex(course, middle), indexUrl)
    assert.equal(statisticsIndex(course, {url: finalCourseUrl, html: html.replace('101', '102')}), null)
    assert.deepEqual(parseStatContext({url: indexUrl, html: portal}, course),
        {pEnc: 'portal', jobEnc: 'stat', cpi: 'example'})
    assert.deepEqual(parseStatContext({url: indexUrl, html: '<input id="pEnc" value="fallback">'}, course),
        {pEnc: 'fallback', jobEnc: 'fallback', cpi: 'example'})
    assert.deepEqual(parseStatContext({url: indexUrl, html: "<script>var jobEnc='standalone';</script>"}, course),
        {pEnc: '', jobEnc: 'standalone', cpi: 'example'})
    for (const url of [indexUrl.replace('https:', 'http:'), indexUrl.replace('101', '102'),
        indexUrl.replace('201', '202'), indexUrl + '&cpi=other', indexUrl.replace('example', 'other'), indexUrl.replace('ut=s', 'ut=t'),
        indexUrl.replace('study-data/index', 'other'), indexUrl.replace('stat2-', 'other-')]) {
        assert.equal(parseStatContext({url, html: portal}, course), null)
    }
    assert.equal(parseStatContext({url: indexUrl, html: portal + '<input id="cpi" value="other">'}, course), null)
    assert.equal(parseStatContext({url: indexUrl, html: '<main>暂不可用</main>'}, course), null)
})

test('统计主页兼容学生入口省略 ut、隐藏字段和静态字面量，排除脚本执行、注释和冲突值', () => {
    const parse = (html, url = indexUrl) => parseStatContext({url, html}, course)
    const expected = {cpi: 'example', pEnc: 'portal', jobEnc: 'stat'}
    assert.deepEqual(parse(portal, indexUrl.replace('&ut=s', '')), expected)
    assert.deepEqual(parse('<input name="pEnc" value="portal"><input id="jobEnc" value="stat">'), expected)
    assert.deepEqual(parse('<script>var pEnc="portal";var jobEnc="stat";</script>'), expected)
    assert.deepEqual(parse('<script>const pEnc="portal"\nlet jobEnc="stat"</script>'), expected)
    assert.deepEqual(parse('<script>window.pEnc="portal"; window.jobEnc="stat";</script>'), expected)
    assert.deepEqual(parse('<script type="application/json">{"pEnc":"portal","jobEnc":"stat"}</script>'), expected)
    assert.deepEqual(parse('<script>const data={pEnc:"portal", jobEnc:"stat"};</script>'), expected)
    assert.deepEqual(parse(portal + '<input name="pEnc" value="portal">'), expected)
    assert.equal(parse(portal + '<input name="pEnc" value="different">'), null)
    assert.equal(parse(portal + '<script>let jobEnc="different";</script>'), null)
    assert.equal(parse(portal, indexUrl + '&ut=t'), null)
    for (const html of ['<script>// pEnc="wrong";\n/* var jobEnc="wrong"; */</script>',
        '<script>const text=";pEnc=\'wrong\';";</script>', '<script>pEnc="one"+"two";</script>',
        '<script>pEnc=someFunction();globalThis.statRan=true;</script>', '<a href="/?pEnc=wrong">链接</a>']) {
        assert.equal(parse(html), null)
    }
    assert.equal(globalThis.statRan, undefined)
})

test('不透明任务编号完整匹配同节多个小测，兼容分组标题、单页及字段大小写变体', async () => {
    const one = 'work-a1b2c3d4', two = 'work-4d3c2b1a'
    const rows = [{chapterId: 401, jobId: one, workRelationId: 501, type: '章节测验', status0: 1},
        {knowledgeid: 401, jobid: two, workRelationId: 502, type: ' 单元小测 ', status: ' 未完成 '}]
    const result = await run('\uFEFF' + JSON.stringify({data: {results: [{id: 400, list: null}, {id: 401, list: rows}]}}))
    const originals = [item('quiz', two, '401'), item('quiz', one, '401'), item('quiz', 'work-a1b2c3d5', '401')]
    assert.deepEqual(applyStatistics(originals, result.stats).map(row => row.status), ['incomplete', 'completed', 'unknown'])
    assert.deepEqual(result.stats.tasks.map(row => row.relation), ['501', '502'])
    assert.equal((await run(page([{...rows[0], jobid: two}]))).stats, null)
    assert.equal((await run(page([{...rows[0], chapterid: 405}]))).stats, null)
    assert.equal((await run(JSON.stringify({data: {results: [{id: 401, list: Array(16).fill(rows[0])}]}}))).stats, null)
})

test('只取统计入口和任务点分页，按任务编号或测验关联编号补充，不返回身份、原文或条形图像素', async () => {
    const {stats, requests} = await run(page([{...video, name: 'private text', list: [{width: 565}]}], 2),
        page([quiz, {type: '文档', status0: 1}], 2))
    assert.deepEqual(requests, [indexUrl, ...[1, 2].map(n => detail +
        '?clazzid=201&courseid=101&cpi=example&ut=s&pEnc=stat&page=' + n + '&pageSize=16&status=0')])
    assert.doesNotMatch(JSON.stringify(stats), /example|private text|https:|pEnc|jobEnc|width/)
    const original = [clip, work, {...clip, classId: '202'}, {...work, courseId: '102'}]
    const rows = applyStatistics(original, stats)
    assert.deepEqual(rows.map(x => x.status), ['completed', 'incomplete', 'unknown', 'unknown'])
    assert(rows.every(row => row.progress === null))
    assert(original.every(row => row.status === 'unknown'))
})

test('只用精确匹配的统计明细补充累计观看时长，允许重看，时长本身不会证明完成', async () => {
    const row = {chapterId:402,jobId:'503',type:'视频'}
    for(const [list, expected] of [
        [[{watchTime:804000,width:565}],804], [[{watchTime:'123456'}],123],
        [[{watchTime:0}],0], [[{watchTime:null}],undefined], [[{watchTime:-1}],undefined],
        [[{watchTime:'50%' }],undefined], [[{watchTime:800},{watchTime:200}],undefined]
    ]) {
        const {stats} = await run(page([{...row,list}]))
        const [result] = applyStatistics([{...clip,durationSeconds:600}],stats)
        assert.equal(result.watchedSeconds, expected)
        assert.equal(result.status,'unknown')
        assert.equal(result.progress,null)
        assert.equal(result.durationSeconds,600)
        assert.equal(applyStatistics([{...clip,id:'card-0-1'}],stats)[0].watchedSeconds,undefined)
    }
})

test('按知识点和同类唯一性匹配，拒绝歧义、跨节、同类不同编号和矛盾状态', async () => {
    const {stats} = await run(page([video, quiz]))
    const uncertain = [item('video', 'other', '402'), item('quiz', 'workid900', '401'),
        item('quiz', 'workid502', '402'), item('video', '503', '401')]
    assert.deepEqual(applyStatistics(uncertain, stats), uncertain)
    const other = item('video', 'card-2-0', '402')
    assert.equal(applyStatistics([other], stats)[0].status, 'completed')
    const peers = [other, item('video', 'card-2-1', '402')]
    assert.deepEqual(applyStatistics(peers, stats), peers)
    const ambiguous = await run(page([video, {...video, jobId: '504'}]))
    assert.equal(applyStatistics([other], ambiguous.stats)[0].status, 'unknown')
    assert.equal(applyStatistics([clip], ambiguous.stats)[0].status, 'completed')
    const crossed = {...work, status: 'completed', score: '8', maxScore: '10'}
    const [conflict] = applyStatistics([crossed], stats)
    assert.equal(conflict.status, 'unknown')
    assert.equal(conflict.score, null)
    assert.equal(conflict.maxScore, null)
    const mismatch = await run(page([{...video, status: '未完成'}]))
    assert.equal(applyStatistics([clip], mismatch.stats)[0].status, 'unknown')
})

test('仅使用平台明确完成、允许公布且已评分的小测成绩，不把占位零分当作实际得分', async () => {
    const completed = {...quiz, status: '已完成', status0: 1}
    const grade = {status: 1, allowScore: 1, score: '4.0', fullScore: 5}
    for (const [record, score, maximum] of [
        [{...completed, workScore: grade}, '4', '5'],
        [{...completed, workScore: {...grade, score: 0, fullScore: undefined}}, '0', null],
        [{...completed, workScore: {...grade, allowScore: 0}}, undefined, undefined],
        [{...completed, workScore: {...grade, status: 0}}, undefined, undefined],
        [{...completed, workScore: {...grade, score: 6}}, undefined, undefined],
        [{...quiz, workScore: grade}, undefined, undefined],
        [{...completed, workScore: {score: 1, fullScore: 2}}, undefined, undefined]
    ]) {
        const {stats} = await run(page([record]))
        const [row] = applyStatistics([work], stats)
        assert.equal(row.score, score)
        assert.equal(row.maxScore, maximum)
    }
})

test('拒绝异常分页、课程不一致和额外跳转，半途失败不做不完整的唯一性推断', async () => {
    const wrong = detail + '?clazzid=201&courseid=101&cpi=other&ut=s&page=1'
    for (const response of [[page([], 101)], [page([video], 2), page([video], 2)],
        [page([video], 2), new Error('拒绝')], [page([{...video, courseId: '999'}])],
        [page([video], 3), page([quiz], 2)], [page([{...video, knowledgeId: 403}])],
        ['<html>访问受限</html>'], ['{}'], [{url: wrong, html: page([video])}]]) {
        const {stats, requests} = await run(...response)
        assert.equal(stats, null)
        assert.equal(requests.length, response.length + 1)
        assert.deepEqual(applyStatistics([clip], stats), [clip])
    }
    let calls = 0
    assert.equal(await readStatistics(course, middle, async () => { calls++; throw new Error('拒绝') }), null)
    assert.equal(calls, 1)
})

test('中止、限流和登录失效不重试，原样通知外层', async () => {
    for (const error of [new ReadInterrupted('429'), new ReadInterrupted('登录失效'), new DOMException('取消', 'AbortError')]) {
        await assert.rejects(readStatistics(course, middle, async () => { throw error }), error)
        await assert.rejects(run(page([video], 2), error), error)
    }
})

const full = Array.from({length: 16}, (_, i) => ({...video, chapterId: i + 1, jobId: 'video-' + i}))
const groups = full.map(row => ({id: row.chapterId, list: [row]}))
const body = (results, fields = {}) => JSON.stringify({data: {results, ...fields}})

test('按总记录数和分组数读取分页，显式总页数缺失时不丢掉第十七条', async () => {
    for (const key of ['total', 'count']) {
        for (const first of [groups, [{id: 1, list: full}]]) {
            const meta = {[key]: '17'}
            const {stats, requests, reports} = await run(body(first, meta), body([{id: 401, list: [quiz]}], meta))
            assert.equal(stats.tasks.length, 17)
            assert.equal(stats.tasks.at(-1).relation, '502')
            assert.equal(stats.partial, undefined)
            assert.equal(requests.length, 3)
            assert.deepEqual(reports, [])
        }
        const exact = await run(body(groups, {[key]: 16}))
        assert.equal(exact.stats.tasks.length, 16)
        assert.equal(exact.requests.length, 2)
    }
})

test('无页数时满页顺序读到短页或空尾页，异常总数、重复页仍拒绝', async () => {
    const first = body([{id: 1, list: full}], {pageInfo: {totalPage: 0}})
    const emptyTail = await run(first, body([]))
    assert.equal(emptyTail.requests.length, 3)
    assert.equal(emptyTail.stats.tasks.length, 16)
    const shortTail = await run(body(groups), body([{id: 401, list: [quiz]}]))
    assert.equal(shortTail.stats.tasks.length, 17)
    assert.equal(shortTail.requests.length, 3)
    for (const responses of [[first, first], [body(groups, {total: -1})], [body(groups, {count: 1601})],
        [body(groups, {total: 17}), body([{id: 401, list: [quiz]}], {total: 18})]]) {
        const result = await run(...responses)
        assert.equal(result.stats, null)
        assert.match(result.reports.at(-1), /重复|总数异常/)
    }
})

test('无关章节标题不影响结果，跳过坏记录或提前结束后仅按精确编号确认，不允许单项推断', async () => {
    const headers = [{id: 400, type: '章节'}, {id: 401, type: '标题', list: null}]
    const valid = {id: 402, list: [video]}
    const other = item('video', 'card-0-0', '402')
    const complete = await run(body([...headers, valid]))
    assert.equal(complete.stats.tasks.length, 1)
    assert.deepEqual(complete.reports, [])
    assert.equal(applyStatistics([other], complete.stats)[0].status, 'completed')
    const bad = {id: 0, list: [
        null, {...video, chapterId: 0}, {...video, chapterId: -2},
        {...video, jobId: ''}, {...video, jobId: 'private?account=not-for-display'}
    ]}
    for (const replies of [[body([valid, bad])], [page([video], 2), body([])]]) {
        const {stats, reports} = await run(...replies)
        assert.equal(stats.partial, true)
        assert.equal(stats.tasks.length, 1)
        assert.equal(stats.tasks[0].explicitChapter, true)
        assert.equal(applyStatistics([other], stats)[0].status, 'unknown')
        assert.equal(applyStatistics([clip], stats)[0].status, 'completed')
        assert.match(reports[0], /第 [12] 页(跳过|提前结束)/)
        assert.doesNotMatch(JSON.stringify({stats, reports}), /private|account|not-for-display/)
    }
    const foreign = await run(body([valid, {id: 401, list: [{...quiz, cpi: 'other'}]}]))
    assert.equal(foreign.stats, null)
    assert.match(foreign.reports[0], /归属不匹配/)
})

test('只报告静态失败阶段和页码，不能携带外部返回值、地址或异常内容', async () => {
    const secret = 'https://example.org/private?cpi=other'
    for (const [response, reason] of [
        [new Error(secret), '读取失败'], [secret, '响应格式无法解析'],
        [JSON.stringify({status: false, msg: secret}), '未返回成功结果'],
        [body({raw: secret}), '列表结构无法识别'], [body([]), '没有记录'],
        [body([{id: 1, list: [{type: '文档', name: secret}]}]), '没有可识别的视频或小测']
    ]) {
        const {stats, reports} = await run(response)
        assert.equal(stats, null)
        assert.deepEqual(reports, ['任务点第 1 页' + reason])
    }
    const reports = []
    const result = await readStatistics(course, middle, async url => ({url, html: secret}), msg => reports.push(msg))
    assert.equal(result, null)
    assert.deepEqual(reports, ['学习统计入口无法确认'])
})
