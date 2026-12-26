import assert from 'node:assert/strict'
import {test} from 'node:test'
import {controller} from '../src/controller.ts'
import {cacheKey, loadCache} from '../src/cache.ts'
import {readSemester, WindowClosed} from '../src/reader.ts'
import {addTodos, toTodo} from '../src/todos.ts'
import {allCoursesUrl, catalogUrl, currentTermUrl, readUrl, studentCourseUrl} from '../src/parser.ts'
import {matchCourses} from '../src/inbox-courses.ts'
import {isInboxMuted, isInboxRead} from '../src/model.ts'
import {jobListPages} from '../src/job-lists.ts'
import {courseNodesPage} from '../src/course-nodes.ts'
import * as page from './fixtures.mjs'

const options = '<a semesternum="20261">2026-2027第一学期</a>'
const allTerms = '<div>当前展示的是全部课程，可切换学期筛选课程</div>' + options
const term = currentTermUrl(allTerms)
const active = '<div>当前展示的是2026-2027第一学期的课程</div>' + options + page.catalog
const pages = new Map([[page.inboxUrl, page.inboxResult], [catalogUrl, allTerms], [term, active], [page.finalCourseUrl, page.fullCourse],
    [page.modernUrl, page.modern], [page.legacyUrl, page.legacy], ...page.studyPages])
const html = body => ({ok: true, status: 200, headers: {}, body})
const redirect = location => ({ok: false, status: 302, headers: {location}, body: ''})
async function readHomework(net, sessionId, signal, progress, delay) {
    for await (const batch of readSemester(net, sessionId, signal, progress, {delay})) {
        assert.equal(batch.kind, 'homework')
        return batch
    }
    assert.fail('未返回作业结果')
}
const read = (fetch, signal = new AbortController().signal) =>
    readHomework({fetch, async abort(id) {assert.ok(id)}}, 'window', signal, () => {}, async () => {})

function response(url) {
    if (url === page.courseUrl) return redirect(page.finalCourseUrl)
    assert(pages.has(url), 'unexpected URL')
    return html(pages.get(url))
}

async function semester(override = () => undefined, options = {}) {
    const requests = []
    const batches = []
    const net = {async abort(id) {assert.ok(id)}, async fetch(input) {
        assert.equal(input.method, 'GET')
        assert.equal(input.sessionId, 'window')
        requests.push(input.url)
        return override(input.url) ?? response(input.url)
    }}
    const signal = new AbortController().signal
    for await (const batch of readSemester(net, 'window', signal, () => {}, {delay: async () => {}, ...options})) {
        batches.push(batch)
    }
    return {requests, batches}
}

test('一次登录先交付作业，再读取考试和所有知识点，同一课程入口只查询一次', async () => {
    const {requests, batches} = await semester()
    assert.deepEqual(requests, [catalogUrl, term, page.courseUrl, page.finalCourseUrl, page.modernUrl,
        page.legacyUrl, ...page.studyPages.keys()])
    assert.deepEqual(batches.map(part => part.kind), ['homework', 'exam', 'learning'])
    assert(batches.every(part => !part.warning))
    assert.equal(batches[0].items.length, 2)
    assert.equal(batches[1].exams[0].endAt, '2027-01-04T03:00:00.000Z')
    assert.equal(batches[2].knowledgeCount, 2)
    assert.equal(batches[2].lockedCount, 0)
    assert.deepEqual(batches[2].learning.map(item => [item.knowledgeId, item.kind, item.status]),
        [['401', 'video', 'completed'], ['401', 'quiz', 'incomplete'], ['402', 'video', 'completed']])
    assert.equal(batches[2].learning[1].maxScore, '40')
    assert.match(batches[2].statsSummary, /任务点明细 1 条 · 测验统计 1 条 · 补全 1 项状态/)
    assert.equal(batches[2].learning[1].score, null)
    assert(!/examEnc|cpi=|openc=|workEnc/.test(JSON.stringify(batches.slice(1))))
})

test('学情入口只接受同一学生、课程、班级的规范化跳转', async () => {
    const address = page.statsUrl.replace('&ut=s', '')
    const result = await semester(url => url === page.statsUrl ? redirect(address) :
        url === address ? html('<script>const pEnc = "quiz"; const jobEnc = "stat";</script>') : undefined)
    assert.match(result.batches[2].statsSummary, /任务点明细 1 条 · 测验统计 1 条 · 补全 1 项状态/)
    assert.equal(result.requests.filter(url => url === address).length, 1)
    for (const location of [address.replace('example', 'other'), address.replace('201', '909'),
        address.replace('101', '909'), address + '&cpi=example', address + '&ut=t', address + '&ut=',
        address + '&ut=s&ut=s', address + '&classId=909', page.taskStatsUrl, page.quizStatsUrl]) {
        const {requests, batches} = await semester(url => url === page.statsUrl ? redirect(location) : undefined)
        assert.equal(requests.at(-1), page.statsUrl)
        assert.match(batches[2].statsSummary, /补全 0 项状态.*HTTP 302/)
    }
})

test('学情统计不可用时保留卡片原始状态，其他模块照常显示', async () => {
    for (const denied of [{ok: false, status: 403}, {ok: true, status: 202}, redirect(page.detail), html('无数据')]) {
        const {batches, requests} = await semester(url => url === page.statsUrl ? denied : undefined)
        assert.equal(batches[2].learning[2].status, 'unknown')
        assert.equal(batches[2].learning[0].status, 'completed')
        assert.match(batches[2].statsSummary, /补全 0 项状态/)
        assert.equal(requests.at(-1), page.statsUrl)
    }
})

test('任务明细缺失时独立读取可用的小测列表，遇到验证或限流则停止统计查询', async () => {
    for (const status of [404,403,202,401,429]) {
        const {requests, batches} = await semester(url => {
            if (url === page.taskStatsUrl) return {ok: false, status}
            if (url === page.cardUrl(401,1)) return html(page.cards([{type: 'workid', jobid:'work-hash'}]))
        })
        const quiz = batches[2].learning.find(item => item.kind === 'quiz')
        const fetchQuiz = [403,404].includes(status)
        assert.equal(requests.includes(page.quizStatsUrl), fetchQuiz)
        assert.equal(requests.filter(url => url === page.taskStatsUrl).length, 1)
        assert.equal(quiz.status, fetchQuiz ? 'incomplete' : 'unknown')
        assert.equal(quiz.maxScore, fetchQuiz ? '40' : undefined)
    }
})

const nodeRequests = requests => requests.filter(url => url.startsWith(courseNodesPage + '?'))
const nodeReply = rows => html(JSON.stringify({
    result: 1, data: [{id: 201, course: {data: [{id: 101, knowledge: {data: rows}}]}}]
}))

function withCourseNodes(url) {
    if (url === page.finalCourseUrl) return html(page.fullCourse + '<input id="userId" value="12345">')
    if (url === page.taskStatsUrl) return html(JSON.stringify({data: {results: []}}))
    if (url === page.cardUrl(402, 0)) return html(page.cards([
        {type: 'video', jobid: '503', job: true, property: {name: '极限概念'}},
        {type: 'video', jobid: 'optional', job: false, property: {name: '选做讲解'}}
    ]))
    if (url.startsWith(courseNodesPage + '?')) return nodeReply([
        {id: 401, finishcount: 1, unfinishcount: 1},
        {id: 402, finishcount: 1, unfinishcount: 0},
        {id: 999, finishcount: 1, unfinishcount: 0, name: '不在目录内的知识点'}
    ])
}

test('整课只查一次批量知识点，逐卡明细与选做项目仍完整保留', async () => {
    const {requests, batches} = await semester(withCourseNodes, {courseNodes: true})
    const calls = nodeRequests(requests)
    assert.equal(calls.length, 1)
    assert.deepEqual([...new URL(calls[0]).searchParams], [
        ['id', '201'], ['personid', 'example'],
        ['fields', 'id,course.fields(id,knowledge.fields(id,finishcount,unfinishcount))'], ['view', 'json']
    ])
    assert.deepEqual(requests.filter(url => url.includes('/knowledge/cards?')).sort(),
        [page.cardUrl(401, 0), page.cardUrl(401, 1), page.cardUrl(401, 2), page.cardUrl(402, 0), page.cardUrl(402, 1)].sort())
    const {learning, knowledgeCount, cardQueries, statsSummary} = batches[2]
    assert.equal(knowledgeCount, 2)
    assert.equal(cardQueries, 5)
    assert.match(statsSummary, /批量核对 2 个知识点/)
    assert.deepEqual(learning.map(row => [row.id, row.status, !!row.bySection]), [
        ['501', 'completed', false], ['workid502', 'incomplete', false],
        ['503', 'completed', true], ['optional', 'unknown', false]
    ])
    assert.deepEqual(learning[0].nodeProgress, {completed: 1, total: 2})
    assert.deepEqual(learning[2].nodeProgress, {completed: 1, total: 1})
    assert.equal(learning[3].title, '选做讲解')
    assert.doesNotMatch(JSON.stringify(batches), /不在目录内的知识点|12345|https:\/\/mooc1-api/)
})

test('缺少可信学生身份或没有开启批量查询时不访问课程节点接口', async () => {
    for (const user of ['', '<input id="userId" value="0">']) {
        const {requests, batches} = await semester(url => url === page.finalCourseUrl
            ? html(page.fullCourse + user) : withCourseNodes(url), {courseNodes: true})
        assert.deepEqual(nodeRequests(requests), [])
        assert.equal(batches[2].learning[2].status, 'unknown')
        assert.equal(batches[2].cardQueries, 5)
    }
    assert.deepEqual(nodeRequests((await semester(withCourseNodes)).requests), [])
})

test('批量知识点 HTTP 403 后同会话不再查询，新会话可用，卡片和独立测验统计不受影响', async () => {
    const blockedStats = new Set()
    for (const expected of [1, 0]) {
        const {requests, batches} = await semester(url => url.startsWith(courseNodesPage + '?')
            ? {ok: false, status: 403, headers: {'content-type': 'text/html'}, body: 'private'}
            : withCourseNodes(url), {courseNodes: true, blockedStats})
        assert.equal(nodeRequests(requests).length, expected)
        assert.ok(requests.includes(page.quizStatsUrl))
        assert.equal(batches[2].cardQueries, 5)
        assert.deepEqual(batches[2].learning.map(row => row.status), ['completed', 'incomplete', 'unknown', 'unknown'])
        if (expected) assert.match(batches[2].statsSummary, /批量知识点 HTTP 403（HTML）/)
        assert.doesNotMatch(batches[2].statsSummary, /private|12345|https:/)
    }
    const fresh = await semester(withCourseNodes, {courseNodes: true, blockedStats: new Set()})
    assert.equal(nodeRequests(fresh.requests).length, 1)
    assert.equal(fresh.batches[2].learning[2].status, 'completed')
})

test('批量总数或剩余数与目录矛盾时不覆盖目录、卡片和已核实状态', async () => {
    const replies = url => {
        if (url === page.chaptersUrl) return html(page.chapters.replace('id="cur402">',
            'id="cur402"><span class="catalog_points_yi">1</span>'))
        if (url.startsWith(courseNodesPage + '?')) return nodeReply([
            {id: 401, finishcount: 1, unfinishcount: 0}, {id: 402, finishcount: 1, unfinishcount: 0}
        ])
        return withCourseNodes(url)
    }
    const normal = await semester(replies)
    const {requests, batches} = await semester(replies, {courseNodes: true})
    assert.equal(nodeRequests(requests).length, 1)
    assert.match(batches[2].statsSummary, /已跳过与目录不符的知识点统计/)
    assert.deepEqual(batches[2].learning, normal.batches[2].learning)
    assert.equal(batches[2].learning[2].status, 'unknown')
})

test('统计明细拒绝后同会话不重试，精确任务列表仅补未确认条目，不附带额外身份字段', async () => {
    const blockedStats = new Set()
    const replies = url => {
        const target = new URL(url)
        if (url === page.finalCourseUrl) return html(page.fullCourse + '<input id="userId" value="12345">')
        if (url === page.taskStatsUrl) return {ok:false,status:403,headers:{'content-type':'text/html'},body:'private'}
        if (url === page.cardUrl(401,1)) return html(page.cards([{type:'workid', jobid:'work-xyz'}]))
        if (url === page.quizStatsUrl) return html(JSON.stringify({data:{results:[]}}))
        if (jobListPages.includes(target.origin+target.pathname)) {
            assert.equal(target.search,'?courseid=101&clazzid=201&knowledgeid=&jobid=&page=1&pageSize=20&view=json')
            return html(JSON.stringify({data:{list:[{courseId:101,clazzId:201,uid:12345,
                jobId:target.pathname.endsWith('/jobfinishedList') ? '503' : 'work-xyz'}]}}))
        }
    }
    for (const initial of [true,false]) {
        const {requests,batches}=await semester(replies,{jobLists:true,blockedStats})
        assert.equal(requests.includes(page.taskStatsUrl),initial)
        assert.equal(requests.filter(url=>url.includes('mooc1-api.chaoxing.com')).length,2)
        assert.match(batches[2].statsSummary,/任务列表补全 2 项/)
        assert.match(batches[2].statsSummary,/HTTP 403/)
        if (initial) assert.match(batches[2].statsSummary,/403，HTML/)
        assert.deepEqual(batches[2].learning.map(row=>row.status),['completed','incomplete','completed'])
        assert.equal(batches[2].learning[1].statusText,'未完成（任务点）')
        assert.doesNotMatch(JSON.stringify(batches),/private|12345|https:\/\/mooc1-api/)
    }
    const missingUser=await semester(url=>url===page.finalCourseUrl?undefined:replies(url),{jobLists:true})
    assert.ok(!missingUser.requests.some(url=>url.includes('mooc1-api')))
})

test('章节计数与直接提交记录冲突时，补查不能把冲突小测误标为已完成或未完成', async () => {
    for (const submitted of [false,true]) {
        const marker = submitted ? '<span class="catalog_points_yi">1</span>' : '<i class="icon_yiwanc"></i>'
        const {batches,requests} = await semester(url=>{
            if(url===page.finalCourseUrl) return html(page.fullCourse+'<input id="userId" value="12345">')
            if(url===page.chaptersUrl) return html('<div id="cur401"><input class="knowledgeJobCount" value="1">'+marker+'</div>')
            if(url===page.cardUrl(401,0)) return html('<input id="cardcount" value="1">'+page.cards([
                {type:'workid',job:true,jobid:'work-1',isSubmitted:submitted}
            ]))
            if(url===page.quizStatsUrl) return html(JSON.stringify({data:{results:[]}}))
            if(jobListPages.some(route=>url.startsWith(route+'?'))) return html(JSON.stringify({
                data:url.startsWith(jobListPages[Number(submitted)]) ? [{jobid:'work-1',knowledgeid:401}] : []
            }))
        },{jobLists:true})
        assert.equal(batches[2].learning[0].status, 'unknown')
        assert.equal(batches[2].learning[0].statusConflict, true)
        assert.equal(requests.filter(url=>url.includes('mooc1-api')).length,0)
    }
})

test('同一小测既在已完成又在未完成列表时，不再通过同节视频状态反推小测', async () => {
    for(const conflict of [true,false]){
        const {batches}=await semester(url=>{
            if(url===page.finalCourseUrl) return html(page.fullCourse+'<input id="userId" value="12345">')
            if(url===page.chaptersUrl) return html('<div id="cur401"><input class="knowledgeJobCount" value="2">'+
                '<span class="catalog_points_yi">1</span></div>')
            if(url===page.cardUrl(401,0)) return html('<input id="cardcount" value="1">'+page.cards([
                {type:'workid',job:true,jobid:'work-1'}, {type:'video',job:true,jobid:'video-1'}
            ]))
            if(url===page.quizStatsUrl) return html(JSON.stringify({data:{results:[]}}))
            if(url.startsWith(jobListPages[0])) return html(JSON.stringify({data:conflict ?
                [{jobid:'work-1'},{jobid:'video-1'}] : [{jobid:'video-1'}]}))
            if(url.startsWith(jobListPages[1])) return html(JSON.stringify({data:conflict ? [{jobid:'work-1'}] : []}))
        },{jobLists:true})
        const [quiz,clip]=batches[2].learning
        assert.equal(clip.status,'completed')
        assert.equal(quiz.status,conflict ? 'unknown' : 'incomplete')
        assert.equal(!!quiz.bySection,!conflict)
        assert.match(batches[2].statsSummary,conflict ? /补全 1 项状态/ : /补全 2 项状态/)
    }
})

test('补充任务列表无授权、验证、重定向或限流不重试，不清空可用网页结果', async () => {
    for (const status of [401,403,429,202,302]) {
        const blockedStats=new Set()
        const override=url=>{
            if (url===page.finalCourseUrl) return html(page.fullCourse+'<input id="userId" value="12345">')
            if (url===page.taskStatsUrl) return {status:403}
            if (url.includes('mooc1-api')) return {status, headers:{location:page.detail},body:'private'}
        }
        for(const initial of [true,false]){
            const {batches,requests}=await semester(override,{jobLists:true,blockedStats})
            assert.equal(requests.filter(url=>url.includes('mooc1-api')).length,Number(initial))
            assert.equal(requests.includes(page.detail),false)
            assert.equal(batches[0].items.length,2)
            assert.equal(batches[2].learning[2].status,'unknown')
            assert.doesNotMatch(batches[2].statsSummary,/private|https:|12345/)
        }
    }
})

test('知识点错误按静态原因归类，统计 403 和单节异常互不冒充，详情不带私有内容',async()=>{
    const {batches}=await semester(url=>{
        if (url===page.cardUrl(401,0)) return {status:404,body:'敏感原文'}
        if (url===page.cardUrl(402,0)) return html('<script>mArg={"private":"秘密"</script>')
    })
    assert.match(batches[2].statsSummary,/卡片 HTTP 404 1 节/)
    assert.match(batches[2].statsSummary,/卡片格式异常 1 节/)
    assert.doesNotMatch(batches[2].statsSummary,/敏感原文|秘密|HTTP 403|https:/)
    assert.match(batches[2].warning,/2 个知识点数据不完整/)
})

test('统计摘要按失败阶段和匹配结果计数，禁止夹带页面中的文本和参数', async () => {
    for (const [row, expected] of [[{chapterId: 401, workId: 502, statusStr:'不可识别的私有内容'}, /1 项小测状态未识别/],
        [{chapterId: 402, workId: 502, statusStr:'已完成'}, /1 项小测未匹配/]]) {
        const {batches} = await semester(url => {
            if (url === page.cardUrl(401, 1)) return html(page.cards([{type:'workid', jobid:'work-hash'}]))
            if (url === page.taskStatsUrl) return html('<title>不可识别的私有内容</title>')
            if (url === page.quizStatsUrl) return html(JSON.stringify({data:{results:[row]}}))
        })
        const {statsSummary, learning} = batches[2]
        assert.match(statsSummary, /任务点第 1 页/)
        assert.match(statsSummary, expected)
        assert.doesNotMatch(statsSummary, /私有内容|work-hash|cpi|pEnc|https:|401|502/)
        assert.equal(learning[1].status, 'unknown')
    }
})

test('某一门课没有统计入口不阻断其他课程，遇到验证或限流不继续请求统计', async () => {
    for (const status of [403,404,202,429]) {
        const second = page.catalog.slice(page.catalog.indexOf('<div')).replace('courseId=101','courseId=103')
        const {requests, batches} = await semester(url => {
            if (url === term) return html(second + active)
            if (url.includes('courseId=103') && url.includes('opencoursenewfy')) {
                return html(page.fullCourse.replace('value="101"','value="103"'))
            }
            if (url.includes('courseId=103') && url.includes('work/list')) return html(page.empty.replace('value="101"','value="103"'))
            if (url.includes('courseid=103') && url.includes('exam-list')) return html('<div class="null-data">暂无考试</div>')
            if (url.includes('courseid=103') && url.includes('studentcourse')) return html(page.chapters)
            if (url.includes('courseid=103') && url.includes('knowledge/cards')) return html(
                new URL(url).searchParams.get('num') === '0' ? page.cards([{type:'video',jobid:'other'}]) : page.endCards)
            if (url.includes('courseid=103') && url.includes('study-data/index')) return {status, ok:false}
        })
        const safe = status === 403 || status === 404
        assert.equal(requests.includes(page.statsUrl), safe)
        assert.match(batches[2].statsSummary, new RegExp('HTTP ' + status))
        assert.equal(batches[2].learning.at(-1).status, safe ? 'completed' : 'unknown')
    }
})

test('仅大页参数被拒时回落到原始分页，限流、拒权和登录问题不能触发重查', async () => {
    const directory = page.chapters.replace('</div>\n', '</div>\n' +
        Array.from({length:35}, (_, index) => '<div class="chapter_item locked" id="cur' + (3000+index) + '"></div>').join(''))
    const big = page.quizStatsUrl.replace('pageSize=16','pageSize=200')
    for (const code of [400,422,429,403,401,202]) {
        const {requests,batches} = await semester(url => {
            if (url === page.chaptersUrl) return html(directory)
            if (url === big) return {ok:false, status:code}
        })
        assert.equal(requests.filter(url => url === big).length,1)
        assert.equal(requests.includes(page.quizStatsUrl), [400,422].includes(code))
        assert.equal(batches[2].learning[1].maxScore, [400,422].includes(code) ? '40' : undefined)
    }
})

test('缺页的知识点从同班统计补回确证项目，不把没有卡片的章节列为已成功读取', async () => {
    const video = {chapterId: 401, jobId:'video-001', type:'视频', status0:1}
    const outside = {...video, jobId:'video-untouched', chapterId:999}
    const stats = rows => html(JSON.stringify({data:{results:[{id:401, list:rows}],pageInfo:{totalPage:1}}}))
    const {requests, batches} = await semester(url => {
        if (url === page.cardUrl(401, 0)) return html('<p>错误页面</p>')
        if (url === page.taskStatsUrl) return stats([video, outside])
    })
    assert.match(batches[2].warning, /1 个知识点数据不完整/)
    assert.match(batches[2].statsSummary, /补全 2 项状态/)
    assert.deepEqual(batches[2].learning.map(item => [item.knowledgeId,item.kind,item.status]), [
        ['401','video','completed'], ['401','quiz','incomplete'], ['402','video','unknown']
    ])
    assert.ok(batches[2].learning.slice(0,2).every(item => item.title.includes('学习统计')))
    assert.equal(batches[2].learning[1].maxScore, '40')
    assert.equal(requests.filter(url => url.includes('knowledgeid=401')).length, 1)
    for (const invalid of [[video, video],[{...video, chapterId:undefined}], [{...video, status:'未完成'}],
        [{...video, jobId:''}], [{...video, classId:202}], [outside]]) {
        const check = await semester(url => url === page.taskStatsUrl ? stats(invalid) :
            url === page.cardUrl(401,0) ? html('无法读取') : undefined)
        assert.ok(!check.batches[2].learning.some(row => row.knowledgeId === '401' && row.kind === 'video'))
    }
    const locked = await semester(url => url === page.taskStatsUrl ? stats([video]) :
        url === page.cardUrl(401,0) ? html('章节未开放') : undefined)
    assert.equal(locked.batches[2].lockedCount, 1)
    assert.ok(!locked.batches[2].learning.some(row => row.knowledgeId === '401'))
})

test('统计补读保持知识点顺序，不重复已有卡片，仅为缺失类别补全', async () => {
    const {batches} = await semester(url => {
        if (url === page.cardUrl(401,1) || url === page.cardUrl(402,0)) return html('页面不完整')
        if (url === page.taskStatsUrl) return html(JSON.stringify({data:{results:[{list:[
            {chapterId:401, jobId:'501', type:'视频', status0:1},
            {chapterId:402, jobId:'503', type:'视频', status0:1}
        ]}]}}))
    })
    assert.deepEqual(batches[2].learning.map(item => [item.knowledgeId,item.kind,item.title.includes('学习统计')]), [
        ['401','quiz',true], ['401','video',false], ['402','video',true]
    ])
    assert.match(batches[2].warning, /2 个知识点数据不完整/)
})

test('作业入口缺失不影响考试和小测，考试列表不能重定向到答题或其他接口', async () => {
    const {batches} = await semester(url => url === page.finalCourseUrl
        ? html(page.fullCourse.replace('dataname="zy"', 'hidden')) : undefined)
    assert.match(batches[0].warning, /作业入口/)
    assert.equal(batches[1].exams.length, 1)
    assert.equal(batches[2].learning.length, 3)
    for (const route of [page.detail, page.modernUrl, page.chaptersUrl, page.examUrl.replace('exam-list', 'start')]) {
        const result = await semester(url => url === page.examUrl ? redirect(route) : undefined)
        assert.match(result.batches[1].warning, /考试列表/)
        assert.equal(result.batches[2].learning.length, 3)
        assert.equal(result.requests.filter(url => url === route).length, [page.modernUrl, page.chaptersUrl].includes(route) ? 1 : 0)
    }
})

test('在学习进度刷新间隔内复用同学期结果，换学期则强制刷新', async () => {
    const short = await semester(undefined, {skipLearningFor: '2026-2027第一学期'})
    assert.deepEqual(short.batches.map(batch => batch.kind), ['homework', 'exam'])
    assert.equal(short.requests.at(-1), page.examUrl)
    const next = await semester(undefined, {skipLearningFor: '2025-2026第二学期'})
    assert.equal(next.batches[2].learning.length, 3)
})

test('已由独立统计确认的完整章节可复用一天，期间重核状态且不会把上轮补判或成绩写回卡片', async t => {
    let now = 1800000000000
    t.mock.method(Date, 'now', () => now)
    const directory = '<div class="chapter_item" id="cur402"><a class="clicktitle">复变函数</a>' +
        '<input class="knowledgeJobCount" value="1"><i class="icon_yiwanc"></i></div>'
    let saved = []
    async function run(completed, force = false) {
        return semester(url => {
            if (url === page.chaptersUrl) return html(directory)
            if (url === page.cardUrl(402,0)) return html(page.cards([{type:'video',job:true,jobid:'503'}]))
            if (url === page.taskStatsUrl) return html(JSON.stringify({data:{results:[{list:[
                {type:'视频', chapterId:402, jobId:'503', status0:completed ? 1 : -1}
            ]}]}}))
        }, {
            previous:async () => force ? [] : structuredClone(saved),
            save:async (_course, _semester, rows) => {saved = structuredClone(rows)}
        })
    }
    const first = await run(true)
    assert.equal(first.batches[2].learning[0].status,'completed')
    assert.equal(saved[0].confirmedComplete,true)
    assert.equal(saved[0].items[0].status,'unknown')
    const savedAt = saved[0].checkedAt
    now += 31 * 60_000
    const warm = await run(true)
    assert(!warm.requests.includes(page.cardUrl(402,0)))
    assert.ok(warm.requests.includes(page.taskStatsUrl))
    assert.equal(saved[0].checkedAt,savedAt)
    now = savedAt + 24 * 60 * 60_000
    assert.ok((await run(true)).requests.includes(page.cardUrl(402,0)))
    now += 31 * 60_000
    const changed = await run(false)
    assert(!changed.requests.includes(page.cardUrl(402,0)))
    assert.equal(changed.batches[2].learning[0].status,'incomplete')
    assert(!saved[0].confirmedComplete)
    assert.ok((await run(true)).requests.includes(page.cardUrl(402,0)))
    assert.ok((await run(true,true)).requests.includes(page.cardUrl(402,0)))
})

test('收件箱识别历年课程，拒收国家安全教育不会误匹配上海市大学生安全教育，也不扫描历史课', async () => {
    const student = page.catalog.replace('复变函数', '上海市大学生安全教育（2026级）')
    const old = page.catalog.slice(page.catalog.indexOf('<div')).replace('复变函数', '大学生国家安全教育')
        .replace('courseId=101', 'courseId=803').replace('clazzId=201', 'clazzId=903')
    for (const alreadyAll of [true, false]) {
        const {batches, requests} = await semester(url => {
            if (url === catalogUrl) return html(alreadyAll ? allTerms + old : student)
            if (url === allCoursesUrl) return html(allTerms + old)
            if (url === term) return html(active.replace('复变函数', '上海市大学生安全教育（2026级）'))
        }, {includeInboxRoster: true})
        const message = {title: '《大学生国家安全教育》', source: '课程通知', content: '课程提醒'}
        const mapped = matchCourses([message], batches[0].courses)
        assert.equal(mapped.messages[0].courseKey, '803:903')
        assert.equal(mapped.courses.length, 2)
        assert.equal(batches[0].courseCount, 1)
        assert.equal(batches[0].historyAvailable, true)
        assert.equal(requests.includes(allCoursesUrl), !alreadyAll)
        assert(!requests.some(url => url.includes('803') || url.includes('903')))
        assert(!JSON.stringify(batches[0].courses).includes('cpi'))
    }
})

test('考试和知识点查询发生限流及登录失效均停止，不能把未读内容当成空列表', async () => {
    for (const [url, status] of [[page.examUrl, 429], [page.chaptersUrl, 401], [page.cardUrl(401, 0), 429]]) {
        await assert.rejects(semester(input => input === url ? {ok: false, status} : undefined),
            status === 429 ? /频繁/ : WindowClosed)
    }
})

test('从全部课程自动切到当前学期，只读作业入口，不访问作业详情', async () => {
    const requests = []
    const snapshot = await read(async request => {
        assert.equal(request.method, 'GET')
        assert.equal(request.sessionId, 'window')
        assert(!request.auth && !request.body && !request.headers)
        requests.push(request.url)
        return response(request.url)
    })
    assert.deepEqual(requests, [catalogUrl, term, page.courseUrl, page.finalCourseUrl, page.modernUrl, page.legacyUrl])
    assert.equal(snapshot.semester, '2026-2027第一学期')
    assert.equal(snapshot.items.length, 2)
    assert.equal(snapshot.items[1].score, '92')
})

test('切换失败时不访问全学期课程，空作业列表不查旧版', async () => {
    await assert.rejects(read(async () => html(allTerms)), /未切换/)
    const snapshot = await read(async ({url}) => url === page.modernUrl ? html(page.empty) : response(url))
    assert.deepEqual(snapshot.items, [])
})

test('学生课程中转、前缀变体和分页结果合并，同一作业不重复', async () => {
    const middle = 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=101&clazzid=201&cpi=example&ismooc2=1&v=2'
    const modern = page.modernUrl.replace('/mooc2/', '/mooc-ans/mooc2/')
    const received = []
    const snapshot = await read(async ({url}) => {
        received.push(url)
        if (url === page.courseUrl) return redirect('/unlisted/path?token=private')
        if (url === middle) return html(page.course.replace('/mooc2/', '/mooc-ans/mooc2/'))
        if (url === modern) {
            return html(page.modern.replace(/<li data="\/mooc2[\s\S]+?<\/li>/, '') +
                '<ul id="page"><li>1</li><li>2</li></ul>')
        }
        if (url === modern + '&pageNum=2') return html(page.modern)
        return response(url)
    })
    assert.equal(snapshot.items.length, 2)
    assert(!snapshot.warning)
    assert.deepEqual(received, [catalogUrl, term, page.courseUrl, middle, modern, modern + '&pageNum=2', page.legacyUrl])
    assert.equal(readUrl(middle + '#tab=home'), middle)
    assert.equal(studentCourseUrl({url: 'https://fycourse.fanya.chaoxing.com/courselist/study'}), null)
})

test('部分课程跳转异常时不跟随未知地址，仍读取后续课程且不暴露查询参数', async () => {
    const unknown = 'https://mooc1.chaoxing.com/other/entry?token=private'
    const snapshot = await read(async ({url}) => {
        if (url === term) return html(page.catalog.slice(page.catalog.indexOf('<div'))
            .replace('courseId=101', 'courseId=103').replace('example', '') + active)
        if (url.includes('courseId=103')) return redirect(unknown)
        return response(url)
    })
    assert.equal(snapshot.items.length, 2)
    assert.equal(snapshot.courseCount, 2)
    assert.match(snapshot.warning, /第 1 门课的课程入口/)
    assert.doesNotMatch(snapshot.warning, /token|private|https/)
})

test('宿主拒绝跨域跳转后，仍可沿已授权的标准学生课程入口查询', async () => {
    for (const message of ['目标地址超出插件授权范围', '目标地址不在当前会话范围内']) {
        const seen = []
        const snapshot = await read(async ({url}) => {
            seen.push(url)
            if (url === page.courseUrl) throw new Error(message)
            if (new URL(url).pathname === '/visit/stucoursemiddle') return html(page.course)
            return response(url)
        })
        assert.equal(snapshot.items.length, 2)
        assert.equal(seen.length, 6)
        assert.equal(new URL(seen[3]).origin, 'https://mooc1.chaoxing.com')
    }
})

test('单门课的 403 与 404 不影响其他课程，限流和登录失效则整批停止', async () => {
    for (const status of [403, 404, 429, 401]) {
        const get = async ({url}) => {
            if (url === term) return html(page.catalog.slice(page.catalog.indexOf('<div'))
                .replace('courseId=101', 'courseId=103') + active)
            if (url.includes('courseId=103')) return {status, ok: false}
            return response(url)
        }
        if (status === 401 || status === 429) {
            await assert.rejects(read(get), status === 401 ? WindowClosed : /频繁/)
        } else {
            const snapshot = await read(get)
            assert.equal(snapshot.items.length, 2)
            assert.match(snapshot.warning, /第 1 门课的课程入口/)
        }
    }
})

test('并行课程遇到限流或身份失效后取消在途查询，不再启动排队中的课程', async () => {
    const course = page.catalog.slice(page.catalog.indexOf('<div'))
    const catalog = page.catalog.slice(0,page.catalog.indexOf('<div')) +
        Array.from({length:9}, (_,i) => course.replace('courseId=101','courseId='+(101+i))).join('')
    for (const status of [429,401]) {
        const ids = [], pending = new Map(), cancelled = []
        const ready = Promise.withResolvers()
        const net = {
            async fetch({url, requestId}) {
                if (url === catalogUrl) return html(catalog)
                const id = new URL(url).searchParams.get('courseId')
                ids.push(id)
                if (ids.length === 5) ready.resolve()
                if (id === '101') {
                    await ready.promise
                    return {ok:false,status}
                }
                const request = Promise.withResolvers()
                pending.set(requestId, request)
                return request.promise
            },
            async abort(id) {
                cancelled.push(id)
                pending.get(id).resolve(html('取消'))
            }
        }
        await assert.rejects(readHomework(net,'window',new AbortController().signal,()=>{},async()=>{}),
            status === 401 ? WindowClosed : /频繁/)
        assert.deepEqual(ids,['101','102','103','104','105'])
        assert.deepEqual(new Set(cancelled),new Set(pending.keys()))
        assert.equal(cancelled.length,4)
    }
})

test('并行读取中出现不同学习通身份，不向前台发布混合结果', async () => {
    const other = page.catalog.slice(page.catalog.indexOf('<div')).replace('courseId=101','courseId=103')
    const received = []
    const net = {async fetch({url}) {
        if (url === catalogUrl) return html(page.catalog + other)
        if (url === page.courseUrl) return html(page.fullCourse + '<input id="userId" value="111">')
        if (url.includes('courseId=103')) return html(page.fullCourse.replace('value="101"','value="103"') +
            '<input id="userId" value="222">')
        return response(url)
    }, async abort() {}}
    await assert.rejects(async () => {
        for await(const next of readSemester(net,'window',new AbortController().signal,()=>{},{delay:async()=>{}})) {
            received.push(next)
        }
    }, WindowClosed)
    assert.equal(received.length,0)
})

test('旧版时间缺失时展示新版行，但禁止日期未核实的作业导入', async () => {
    const snapshot = await read(async ({url}) => url === page.legacyUrl ? html('<p>缺失</p>') : response(url))
    assert.match(snapshot.warning, /截止时间/)
    assert.equal(snapshot.items.length, 2)
    assert(snapshot.items.every(row => row.datesUnavailable))
    assert.match(await addTodos({}, snapshot.items, [], async () => {}), /没有可添加/)
})

test('拦截跨站、站内非查询、登录重定向及异常响应', async () => {
    for (const [page, pattern] of [
        [redirect('https://example.org/path'), /只读范围/],
        [redirect('/work/submit'), /只读范围/],
        [redirect('https://passport2.chaoxing.com/login'), WindowClosed],
        [html('<html><head><title>用户登录</title></head></html>'), WindowClosed],
        [redirect(''), /跳转地址/],
        [redirect(catalogUrl), /跳转过多/],
        [{status: 401}, WindowClosed], [{status: 403}, /拒绝/], [{status: 429}, /频繁/],
        [{status: 500}, /无法返回/]
    ]) await assert.rejects(read(async () => page), pattern)
})

test('取消进行中的请求，不继续发下一条', async () => {
    const signal = new AbortController()
    const request = Promise.withResolvers()
    let aborted
    const result = readHomework({
        async fetch({requestId}) {
            request.resolve(requestId)
            await new Promise(resolve => signal.signal.addEventListener('abort', resolve))
            return html(allTerms)
        },
        async abort(id) { aborted = id }
    }, 'window', signal.signal, () => {})
    const id = await request.promise
    signal.abort()
    await assert.rejects(result, {name: 'AbortError'})
    assert.equal(aborted, id)
})

function fixture() {
    const data = new Map()
    let username = 'example'
    let state
    const trace = []
    const client = {
        async call(method) {
            assert.equal(method, 'accounts.getState')
            return {ok: true, data: {username, status: username ? 'signed-in' : 'signed-out'}}
        },
        storage: {
            async set(key, next) {data.set(key, structuredClone(next))},
            async get(key) {return data.get(key)}
        },
        browser: {
            async open({url, sessionId}) {
                trace.push(sessionId ? 'detail' : 'login')
                if (sessionId) assert.equal(url, page.detail)
                else assert.equal(new URL(url).searchParams.get('refer'), catalogUrl)
                return {sessionId: 'demo'}
            },
            async waitForReturn(id, url) {
                trace.push('return')
                assert.equal(id, 'demo')
                assert.equal(url, catalogUrl.split('?')[0])
            },
            async close() {trace.push('close')}
        },
        net: {
            async fetch({url}) {
                trace.push('get')
                return response(url)
            },
            async abort() {}
        }
    }
    const app = controller(client, value => {state = value})
    return {app, data, client, trace, current: () => state, change: next => {username = next}}
}

function inboxFixture() {
    const setup = fixture()
    const {client, current, data} = setup
    const old = page.catalog.slice(page.catalog.indexOf('<div')).replace('复变函数', '大学生国家安全教育')
        .replace('courseId=101', 'courseId=803').replace('clazzId=201', 'clazzId=903')
    const inbox = JSON.parse(page.inboxResult)
    inbox.notices.list.push({id: 'old', title: '《大学生国家安全教育》课程通知', isread: 0})
    const replies = new Map([
        [page.inboxUrl, html(JSON.stringify(inbox))],
        [catalogUrl, html(page.catalog)],
        [allCoursesUrl, html(allTerms + old)],
        [page.finalCourseUrl, html(page.fullCourse + '<input id="userId" value="456"><div class="nodata">暂无章节</div>')],
        [page.modernUrl, html(page.empty)]
    ])
    client.storage.delete = async key => { data.delete(key) }
    client.net.fetch = async ({url}) => replies.get(url) ?? response(url)
    const unread = () => current().messages.filter(item =>
        !isInboxMuted(item, current().inboxCourses) && !isInboxRead(item)).length
    return {...setup, replies, unread}
}

test('目录与通知并行，取消时同时停止，不暴露尚未核实的收件箱', async () => {
    const {app, client, current} = fixture()
    const waiting = new Map()
    const starts = []
    const aborted = []
    client.net.fetch = async ({url, requestId}) => {
        starts.push(url)
        const gate = Promise.withResolvers()
        waiting.set(requestId,gate)
        await gate.promise
        return response(url)
    }
    client.net.abort = async requestId => {
        aborted.push(requestId)
        waiting.get(requestId).resolve()
    }
    await app.restore()
    const login = app.actions.login()
    for (let n=0; n<50 && starts.length<2; n++) await new Promise(resolve => setTimeout(resolve,5))
    app.actions.cancel()
    await login
    assert.deepEqual(starts,[page.inboxUrl,catalogUrl])
    assert.equal(new Set(aborted).size,2)
    assert.equal(current().messages.length,0)
    assert.equal(current().busy,null)
})

test('同一会话目录或历史课查询失败时，拒收课程不重新计入角标，完整目录恢复后替换旧记录', async () => {
    const {app, current, replies, unread, data} = inboxFixture()
    await app.restore()
    await app.actions.login()
    assert.equal(unread(), 2)
    await app.actions.toggleCourse('101:201')
    await app.actions.toggleCourse('803:903')
    assert.equal(unread(), 0)
    for (const [url, reply] of [
        [catalogUrl, html('<div>异常页面</div>')],
        [allCoursesUrl, {ok: false, status: 503}],
        [allCoursesUrl, html('<div>非课程目录</div>')]
    ]) {
        replies.set(catalogUrl, html(page.catalog))
        replies.set(url, reply)
        await app.actions.read()
        assert.equal(current().error, url === catalogUrl)
        assert.deepEqual(current().messages.map(item => item.courseKey), ['101:201', '803:903'])
        assert.equal(unread(), 0)
    }
    assert.doesNotMatch(JSON.stringify([...data]), /大学生国家安全教育|803:903/)
    replies.set(allCoursesUrl, html(allTerms + page.catalog))
    await app.actions.read()
    assert.deepEqual(current().inboxCourses.map(course => course.key), ['101:201'])
    assert.equal(unread(), 1)
})

test('清空、断开或切换账号后，历史目录不可用时不借用此前课程', async () => {
    for (const reset of ['clear', 'disconnect', 'switch']) {
        const {app, current, replies, change} = inboxFixture()
        await app.restore()
        await app.actions.login()
        assert.equal(current().messages[1].courseKey, '803:903')
        replies.set(allCoursesUrl, {ok: false, status: 503})
        if (reset === 'switch') {
            change('another')
            await app.restore()
        } else await app.actions[reset]()
        if (reset === 'clear') await app.actions.read()
        else await app.actions.login()
        assert.deepEqual(current().inboxCourses.map(course => course.key), ['101:201'], reset)
        assert.equal(current().messages[1].courseKey, undefined, reset)
    }
})

test('登录自动同步，处理标记可本地还原，失败保留缓存，切账号后清空旧状态', async () => {
    const {app, data, client, trace, current, change} = fixture()
    await app.restore()
    await app.actions.login()
    assert.deepEqual(trace.slice(0, 3), ['login', 'return', 'get'])
    assert.equal(current().items.length, 2)
    assert.equal(current().learning.length, 3)
    assert.equal(current().exams.length, 1)
    assert.equal(current().messages[0].sender, '测试教师')
    assert.equal(current().messages[0].read, false)
    await app.actions.open(current().items[0])
    assert.equal(trace.at(-1), 'detail')
    await app.actions.toggleHandled(current().items[0])
    assert.deepEqual(current().handled, ['101:201:301'])
    await app.actions.setUrgentDays(0)
    const persisted = JSON.stringify([...data.entries()])
    assert(!/https:|sessionId|student|cpi|example|stuenc|demo|fixture-01|测试教师|课程通知|课程安排|inboxSyncedAt/.test(persisted))
    client.net.fetch = async () => html('<div>异常页面</div>')
    await app.actions.read()
    assert.equal(current().error, true)
    assert.equal(current().items.length, 2)
    assert.equal(JSON.stringify([...data.entries()]), persisted)
    change('new-user')
    await app.restore()
    assert.equal(trace.at(-1), 'close')
    assert.equal(current().connected, false)
    assert.equal(current().items.length, 0)
    assert.equal(current().learning.length + current().exams.length, 0)
    assert.equal(current().messages.length, 0)
    change('example')
    await app.restore()
    assert.equal(current().items[0].url, null)
    assert.equal(current().exams[0].title, '综合测评')
    assert.equal(current().learning[0].title, '复数的几何表示')
    assert.equal(current().messages.length, 0)
    assert.equal(current().urgentDays, 0)
    assert.equal(current().handled.length, 1)
    await app.actions.toggleHandled(current().items[0])
    assert.equal(current().handled.length, 0)
    await app.actions.clear()
    assert.equal(current().items.length, 0)
    assert.equal(current().learning.length + current().exams.length, 0)
    assert.equal(current().knowledgeCount, 0)
})

test('相同用户名重新登录或宿主状态暂不可读时，旧窗口失效，恢复后重新读取该账号的缓存', async () => {
    const {app, trace, client, current} = inboxFixture()
    const call = client.call
    await app.restore()
    await app.actions.login()
    await app.actions.setUrgentDays(8)
    assert.equal(current().connected, true)
    client.call = async method => {
        const result = await call(method)
        result.data.lastLogin = '2026-12-26'
        return result
    }
    await app.resume()
    assert.equal(trace.at(-1), 'close')
    assert.equal(current().connected, false)
    assert.equal(current().messages.length, 0)
    assert.equal(current().urgentDays, 8)
    const renewed = client.call
    client.call = async () => ({ok: false, error: '读取失败'})
    await app.resume()
    assert.equal(current().urgentDays, 3)
    assert.match(current().message, /账号状态/)
    client.call = renewed
    await app.resume()
    assert.equal(current().urgentDays, 8)
    assert.equal(current().error, false)
})

test('同一会话连续两次缺页仍保留完整作业；新会话部分失败不拼入旧会话的结果', async () => {
    const {app, replies, current, data} = inboxFixture()
    replies.set(page.modernUrl, html(page.modern))
    await app.restore()
    await app.actions.login()
    const original = current().items
    assert.equal(original.length, 2)
    replies.set(page.modernUrl, {ok: false, status: 404})
    for (let i = 0; i < 2; i++) {
        await app.actions.read()
        assert.match(current().warning, /保留上次完整结果/)
        assert.deepEqual(current().items, original)
    }
    await app.actions.disconnect()
    replies.set(page.finalCourseUrl, html(page.fullCourse + '<input id="userId" value="789"><div class="nodata">暂无章节</div>'))
    await app.actions.login()
    assert.equal(current().items.length, 0)
    assert.equal(data.get(await cacheKey('example')).items.length, 0)
})

test('等待登录时可取消并释放交互窗口', async () => {
    const {app, trace, client, current} = fixture()
    const start = Promise.withResolvers()
    const wait = Promise.withResolvers()
    client.browser.waitForReturn = async () => {
        start.resolve()
        return wait.promise
    }
    client.browser.close = async () => wait.reject(new Error('已关闭'))
    await app.restore()
    const task = app.actions.login()
    await start.promise
    app.actions.cancel()
    await task
    assert.equal(current().connected, false)
    assert.equal(current().busy, null)
    assert(!trace.includes('get'))
})

test('重登后课程目录失败，旧课程和新通知不混用，也不能提交旧作业待办', async () => {
    const {app, client, replies} = inboxFixture()
    replies.set(page.modernUrl, html(page.modern))
    await app.resume()
    await app.actions.login()
    const oldItem = app.state.items[0]
    assert.ok(oldItem)
    await app.actions.disconnect()
    replies.set(catalogUrl, html('无法识别的目录'))
    replies.set(page.inboxUrl, html(page.inboxResult.replace('fixture-01','another')))
    let writes = 0
    const call = client.call
    client.call = async method => {
        if (method === 'todos.save') writes++
        return method.startsWith('todos.') ? {ok: true, data: []} : call(method)
    }
    await app.actions.login()
    assert.equal(app.state.error, true)
    assert.equal(app.state.items.length + app.state.messages.length + app.state.exams.length + app.state.learning.length, 0)
    await app.actions.syncTodos(oldItem)
    await app.actions.syncTodos()
    assert.equal(writes, 0)
    assert.match(app.state.message, /本次登录/)
    replies.set(catalogUrl, html(page.catalog))
    await app.actions.read()
    assert.equal(app.state.items.length, 2)
    assert.equal(app.state.messages[0].id, 'another')
    app.dispose()
})

test('重启后可按上次核实的账号范围清理，删除失败允许重试，保留拒收和其他账号数据', async () => {
    const {app, client, data, replies} = inboxFixture()
    replies.set(page.modernUrl, html(page.modern))
    const vault = new Map([['inbox.saved.other.untouched', 'other']])
    client.secrets = {
        async keys() {return [...vault.keys()]},
        async get(name) {return vault.get(name)},
        async set(name, value) {vault.set(name, value)},
        async delete() {throw new Error('删除失败，请重试。')}
    }
    await app.resume()
    await app.actions.login()
    await app.actions.markRead(app.state.messages[0].id)
    await app.actions.toggleCourse('101:201')
    assert.equal(vault.size, 2)
    assert.ok([...data.keys()].some(k => k.startsWith('sections.')))
    app.dispose()
    const second = controller(client, () => {})
    await second.resume()
    assert.ok(second.state.syncedAt)
    assert.equal(Object.hasOwn(second.state, 'scope'), false)
    await second.actions.clear()
    assert.equal(second.state.error, true)
    assert.equal(vault.size, 2)
    client.secrets.delete = async name => { vault.delete(name) }
    await second.actions.clear()
    assert.equal(second.state.error, false)
    assert.deepEqual([...vault.keys()], ['inbox.saved.other.untouched'])
    assert.ok([...data.keys()].every(k => !k.startsWith('inbox.read.') && !k.startsWith('sections.')))
    assert.ok([...data.keys()].some(k => k.startsWith('inbox.muted.')))
    await second.actions.login()
    assert.equal(second.state.messages[0].localRead, false)
    second.dispose()
})

test('无账号范围的历史缓存不会猜测或删除安全存储，清理结果说明范围', async () => {
    const {app, client, data} = inboxFixture()
    const key = await cacheKey('example')
    await app.restore()
    await app.actions.setUrgentDays(7)
    data.set(key, {...data.get(key), scope:'invalid'})
    client.secrets = {async keys() {throw Error('不应枚举')}}
    app.dispose()
    const next = controller(client, () => {})
    await next.restore()
    await next.actions.clear()
    assert.equal(next.state.error, false)
    assert.match(next.state.message, /归属未确认/)
})

test('缺页沿用完整作业时新标记和取消标记都可以持久化', async () => {
    const {app, replies, data, client} = inboxFixture()
    replies.set(page.modernUrl, html(page.modern))
    await app.resume()
    await app.actions.login()
    replies.set(page.modernUrl, {ok: false, status: 404})
    await app.actions.read()
    assert.match(app.state.warning, /保留上次完整结果/)
    for (const expected of [1, 0]) {
        await app.actions.toggleHandled(app.state.items[0])
        assert.equal(data.get(await cacheKey('example')).handled.length, expected)
        const reader = controller(client, () => {})
        await reader.resume()
        assert.equal(reader.state.handled.length, expected)
        reader.dispose()
    }
    app.dispose()
})

test('课程存储满时作业考试和学习结果仍可查看，显式修改报错且不污染持久化状态', async () => {
    const {app, client, data} = fixture()
    const key = await cacheKey('example')
    await app.resume()
    await app.actions.setUrgentDays(8)
    const previous = structuredClone(data.get(key))
    const set = client.storage.set
    client.storage.set = async (k, value) => {
        if (k === key) throw Error('空间不足')
        return set(k, value)
    }
    await app.actions.login()
    assert.deepEqual([app.state.items.length, app.state.exams.length, app.state.learning.length], [2, 1, 3])
    assert.match(app.state.message, /缓存未能保存/)
    assert.deepEqual(data.get(key), previous)
    await app.actions.toggleHandled(app.state.items[0])
    assert.equal(app.state.error, true)
    assert.deepEqual(app.state.handled, [])
    client.storage.set = set
    await app.actions.setUrgentDays(6)
    assert.equal(data.get(key).items.length, 2)
    assert.equal(data.get(key).urgentDays, 6)
    app.dispose()
})

test('取消后立即刷新不能重新获得六个请求名额，等待中的本轮可以独立取消', async t => {
    const {app, client} = inboxFixture()
    t.mock.method(performance, 'now', () => 100)
    const fetch = client.net.fetch
    let starts = 0
    const first = Promise.withResolvers()
    client.net.fetch = async req => {
        if (++starts === 6) first.resolve()
        return fetch(req)
    }
    await app.resume()
    const initial = app.actions.login()
    await first.promise
    app.actions.cancel()
    await initial
    const retry = app.actions.read()
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(starts, 6)
    app.actions.cancel()
    await retry
    assert.equal(app.state.busy, null)
    app.dispose()
})

test('批量写入逐条复核截止时间，等待中逾期的项目单独计数', async t => {
    let now = Date.parse('2026-12-01T00:00:00Z')
    t.mock.method(Date, 'now', () => now)
    const task = {courseId:'1',classId:'2',title:'合成作业',courseName:'合成课程',
        deadline:new Date(now+1000).toISOString(),status:'pending'}
    const writes = []
    const text = await addTodos({async call(method, value) {
        if (method === 'todos.list') return {ok:true, data:[]}
        writes.push(value)
        now += 2000
        return {ok:true, data:value}
    }}, [{...task, id:'1'}, {...task, id:'2'}], [], async () => {})
    assert.equal(writes.length, 1)
    assert.match(text, /已有的 0 项.*1 项.*逾期/)
})

test('所有课程失败时保留可读的失败阶段，隐藏地址参数与敏感字段', async () => {
    const {app, trace, client, current} = fixture()
    client.net.fetch = async ({url}) => url === catalogUrl ? html(page.catalog) :
        redirect('https://mooc1.chaoxing.com/mooc-ans/other?private=secret')
    await app.restore()
    await app.actions.login()
    assert.equal(current().connected, true)
    assert.match(current().message, /第 1 门课的课程入口/)
    assert.doesNotMatch(current().message, /private|secret|https|\?/)
    client.net.fetch = async () => html('<title>用户登录</title>')
    await app.actions.read()
    assert.equal(current().connected, false)
    assert.equal(trace.at(-1), 'close')
    assert.match(current().message, /请重新登录/)
})

test('重进页面只静默刷新过期记录，短时返回不重复查询，清空后不自动填回', async t => {
    const {app, trace, client, current} = fixture()
    client.net.fetch = async ({url}) => {
        trace.push('page')
        return url === page.modernUrl ? html(page.empty) : response(url)
    }
    await app.restore()
    await app.actions.login()
    const requests = trace.length
    assert.equal(current().error, false)
    assert.equal(current().learning.length, 3)
    await app.resume()
    assert.equal(trace.length, requests)
    const then = Date.now() + 6 * 60_000
    t.mock.method(Date, 'now', () => then)
    const fetched = Promise.withResolvers()
    client.net.fetch = async ({url}) => {
        if (url === page.inboxUrl) return html(page.inboxResult)
        trace.push('automatic')
        fetched.resolve()
        return {ok: false, status: 429}
    }
    await app.resume()
    await fetched.promise
    for (let i = 0; i < 100 && current().busy; i++) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(current().busy, null)
    assert.equal(current().error, true)
    await app.resume()
    assert.deepEqual(trace.slice(requests), ['automatic'])
    assert.equal(trace.filter(step => step === 'login').length, 1)
    await app.actions.clear()
    await app.resume()
    assert.equal(current().busy, null)
    assert.equal(current().syncedAt, null)
})

test('未登录 FduNav 时可只读同步，断开后不落盘也不写待办', async () => {
    const {app, data, current, change, client, trace} = fixture()
    change(null)
    client.net.fetch = async ({url}) => url === page.modernUrl ? html(page.empty) : response(url)
    await app.resume()
    await app.actions.login()
    assert.equal(current().courseCount, 1)
    await app.actions.syncTodos()
    assert.match(current().message, /请先登录 FduNav/)
    await app.actions.disconnect()
    assert.equal(trace.at(-1), 'close')
    assert.equal(current().messages.length, 0)
    assert.equal(data.size, 0)
})

test('切号恰逢查询失败，旧账号标记和错误不留在新账号页面', async () => {
    const {app, change, client, current, data} = fixture()
    await app.restore()
    await app.actions.setUrgentDays(8)
    client.net.fetch = async () => {
        change('another')
        await app.restore()
        throw new Error('network')
    }
    await app.actions.login()
    assert.equal(current().urgentDays, 3)
    assert(!current().connected)
    assert.equal(data.size, 1)
    await assert.rejects(loadCache({get: async () => ({items: [null]})}, await cacheKey('another')), /损坏/)
})

test('待办按课程、班级和作业号去重，无截止日期不捏造日期，保留已完成待办', async () => {
    const {items} = await read(async ({url}) => response(url))
    const base = {...items[0], deadline: null}
    const other = {...base, classId: '202'}
    const rows = [{...toTodo(base), completed: true}]
    const client = {async call(method, todo) {
        if (method === 'todos.list') return {ok: true, data: rows}
        assert.equal(method, 'todos.save')
        rows.push(todo)
        return {ok: true, data: todo}
    }}
    const batch = [base, other, items[1], {...base, id: 'old', deadline: '2020-01-01T00:00:00Z'},
        {...base, id: 'handled'}, {...base, status: 'unknown', id: 'unknown'}]
    for (let i = 0; i < 2; i++) await addTodos(client, batch, ['101:201:handled'], async () => {})
    assert.equal(rows.length, 2)
    assert.equal(rows[0].completed, true)
    assert.equal(rows[1].dueDate, '')
    assert(!rows[1].notes.includes('http'))
    const dated = toTodo(items[0])
    assert.equal(Date.parse(dated.dueDate + 'T' + dated.dueTime), Date.parse(items[0].deadline))
})

test('缓存临时不可用，恢复焦点后重读同一账号，不能拿空状态覆盖本地设置', async () => {
    const {app, client, data} = fixture()
    await app.restore()
    await app.actions.setUrgentDays(8)
    app.dispose()
    const get = client.storage.get
    client.storage.get = async () => { throw Error('unavailable') }
    const next = controller(client, () => {})
    await next.resume()
    assert.equal(next.state.error, true)
    await next.actions.setUrgentDays(5)
    assert.equal(data.get(await cacheKey('example')).urgentDays, 8)
    client.storage.get = get
    await next.resume()
    assert.equal(next.state.urgentDays, 8)
    assert.equal(next.state.error, false)
    assert.equal(data.get(await cacheKey('example')).urgentDays, 8)
    next.dispose()
})

test('初次账号检查中断，宿主恢复后点击一次登录就能打开窗口', async () => {
    const {app, client, trace} = fixture()
    const call = client.call
    client.call = async () => ({ok: false, error: '暂不可用'})
    await app.resume()
    assert.equal(app.state.error, true)
    client.call = call
    client.browser.waitForReturn = async () => { throw Error('窗口已关闭') }
    await app.actions.login()
    assert.deepEqual(trace, ['login', 'close'])
    assert.match(app.state.message, /登录窗口已关闭/)
    app.dispose()
})

test('已完成同步才收到的取消命令不应阻断下一次自动刷新', async t => {
    const {app, client} = inboxFixture()
    await app.restore()
    await app.actions.login()
    assert.equal(app.state.busy, null)
    const later = Date.now() + 6 * 60_000
    t.mock.method(Date, 'now', () => later)
    app.actions.cancel()
    client.net.fetch = async () => ({ok:false, status:429, body:'', headers:{}})
    await app.resume()
    assert.equal(app.state.busy, 'read')
    app.dispose()
})
