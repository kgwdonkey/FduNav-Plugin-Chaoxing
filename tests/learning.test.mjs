import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {learningPages, readLearning, reconcileSections} from '../src/learning.ts'
import {ReadInterrupted} from '../src/model.ts'
import {course as middle, courseUrl, finalCourseUrl} from './fixtures.mjs'

const course = {courseId: '101', classId: '201', courseName: '复变函数', url: courseUrl}
const directory = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse'
const cards = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards'
const end = '<script>var mArg = $mArg;</script>'
const video = {jobid: 'v1', job: true, type: 'video', isPassed: true, property: {name: '测试视频'}}
const quiz = {jobid: 'workid502', job: true, type: 'workA', property: {title: '单元小测'}}
const done = '<span class="bntHoverTips">已完成所有任务点</span>'
const remaining = '<div class="catalog_task"><span class="catalog_points_yi">1</span></div>'
const section = (id = '401', status = '') => '<li><div class="chapter_item" id="cur' + id + '">' +
    '<a class="clicktitle"><span class="catalog_sbar">1.1</span> 极限</a>' + status + '</div></li>'
const tree = nodes => '<div class="chapter_unit"><div class="catalog_num">第一章</div>' +
    '<div class="catalog_name"><span title="基础">基础</span></div><ul>' + nodes + '</ul></div>'
const card = (attachments, cardCount, defaults) => '<script>var mArg = ' +
    JSON.stringify({attachments, cardCount, defaults}) + '; window.notExecuted = true</script>'

async function run(nodes, reply, preview, options) {
    const requests = [], progress = [], running = []
    const result = await readLearning(course, {url: finalCourseUrl, html: middle + nodes}, async url => {
        requests.push(url)
        const {searchParams} = new URL(url)
        const response = await reply(searchParams.get('knowledgeid'), Number(searchParams.get('num')), url)
        return typeof response === 'string' ? {url, html: response} : response
    }, (index, total, inProgress) => {
        progress.push([index, total])
        running.push(inProgress)
    }, preview, options)
    return {...result, requests, progress, running}
}

test('仅查询目录和卡片元数据，遍历空白中间卡及所有已完成知识点', async () => {
    const first = {...video, property: {name: '极限 } 和 "连续" { 的关系'}, progressPercent: 98.5}
    const pages = [card([first]), card([]), card([{...quiz, isSubmitted: false}]), end]
    const result = await run('', (id, num) => id ? pages[num] : tree(section('401', remaining)))
    assert.deepEqual(learningPages, [directory, cards, 'https://mooc1.chaoxing.com/knowledge/cards'])
    assert.deepEqual(result.requests, [
        directory + '?courseid=101&clazzid=201&cpi=example&enc=student&openc=open&fromMiddle=1&ut=s',
        ...pages.map((_, n) => cards + '?clazzid=201&courseid=101&knowledgeid=401&num=' + n + '&ut=s&cpi=example&mooc2=1')
    ])
    assert.equal(result.warning, undefined)
    assert.deepEqual(result.progress, [[1, 1]])
    assert.equal(result.knowledgeCount, 1)
    assert.equal(result.lockedCount, 0)
    assert.equal(result.items[0].chapter, '第一章 基础')
    assert.equal(result.items[0].knowledgeName, '1.1 极限')
    assert.deepEqual(result.items.map(row => [row.kind, row.title, row.status, row.progress]), [
        ['video', first.property.name, 'completed', 98.5], ['quiz', '单元小测', 'incomplete', null]
    ])
    assert.equal(globalThis.notExecuted, undefined)
})

test('支持 toOld 双参数和嵌套小节，去重不跳过已完成或非必做视频，锁定状态单独计数', async () => {
    const nodes = '<li><div onclick="toOld(\'101\',\'401\')" title="函数">' +
        '<input class="knowledgeJobCount" value="0">' + done + '</div><ul>' +
        section('402', '<span class="bntHoverTips">等待解锁</span>') + '</ul></li>' +
        section('401') + section('403') + section('404')
    const result = await run(tree(nodes), id => id === '403' ? '<div>章节未开放</div>' :
        card([{...video, job: false, isPassed: 'true'}, {type: 'doc'}], 1))
    assert.equal(result.warning, undefined)
    assert.equal(result.knowledgeCount, 4)
    assert.equal(result.lockedCount, 2)
    assert.deepEqual(result.progress, [[1, 4], [2, 4], [3, 4], [4, 4]])
    assert.deepEqual(result.requests.map(url => new URL(url).searchParams.get('knowledgeid')), ['401', '403', '404'])
    assert.deepEqual(result.items.map(row => [row.knowledgeId, row.status]), [['401', 'completed'], ['404', 'completed']])
})

test('视频识别明确布尔值和数字标志，拒绝其他枚举，不输出链接和凭据', async () => {
    const flags = [false, 'false', undefined, 1, '1', 0, '0', 2, 'unknown', null, -1]
    const rows = flags.map((isPassed, n) => ({type: 'video', isPassed, progress: n ? 0.8 : '41%',
        property: {name: 'https://example.org/private', _jobid: 'v' + n}, private: 'not-public'}))
    const {items} = await run(tree(section()), () => card([...rows, {...video, jobid: 'extra', percent: 106}], 1))
    assert.deepEqual(items.map(x => x.status), ['incomplete', 'incomplete', 'unknown', 'completed', 'completed',
        'incomplete', 'incomplete', ...Array(4).fill('unknown'), 'completed'])
    assert.deepEqual(items.map(x => x.progress), [41, ...Array(flags.length).fill(null)])
    assert.doesNotMatch(JSON.stringify(items), /https:|private|not-public|enc=|example/)
})

test('视频时长只取卡片的明确秒数，不计入完成状态，复用章节不会保留敏感字段', async () => {
    const raw = [804, '313', 0, undefined, null, '12分钟', 804000, -1, 1.5, '5e2']
    const rows = raw.map((attDuration,i) => ({type:'video',jobid:'v'+i,attDuration,attDurationEnc:'private',duration:77}))
    const nodes = tree(section('401',done))
    const result = await run(nodes, () => card([...rows,{...quiz,attDuration:20}],1))
    assert.deepEqual(result.items.map(item => item.durationSeconds),[804,313,...Array(9).fill(undefined)])
    assert.ok(result.items.filter(row => row.kind === 'video').every(row => row.status === 'unknown'))
    assert.doesNotMatch(JSON.stringify(result.sections),/private|attDurationEnc/)
    const repeated = await run(nodes, () => assert.fail(), undefined, {previous:result.sections})
    assert.deepEqual(repeated.items,result.items)
})

test('双样式图标不表示完成，只有完整的任务集合才推断缺少 job 字段的小测', async () => {
    const courseDone = '<i class="icon_yiwanc"></i><input class="knowledgeJobCount" value="2">'
    const missingJob = {...quiz, job: undefined, jobid: 'work-demo'}
    const exact = await run(tree(section('401',courseDone)), () => card([video, missingJob], 1))
    assert.equal(exact.items[1].status, 'completed')
    assert.equal(exact.items[1].statusText, '已完成（按本节任务）')
    for (const [marker, tasks] of [
        [courseDone.replace('icon_yiwanc','icon_yiwanc icon_yiwanctwo'), [video,quiz]],
        [courseDone.replace('value="2"','value="1"'), [video,missingJob]],
        [courseDone, [video,{...quiz,job:false}]],
        [courseDone, [video,{...quiz,isSubmitted:false}]],
        [courseDone, [video,missingJob,{type:'other'}]]
    ]) {
        const result = await run(tree(section('401',marker)), () => card(tasks, 1))
        assert.equal(result.items[1].status,'unknown')
    }
})

test('目录的完成信息不能替代选做小测的提交状态或覆盖锁定和冲突', async () => {
    const nodes = tree(section('401', done))
    const result = await run(nodes, () => card([{...quiz, job: false}, {...quiz, jobid: 'second', isLocked: 1}], 1))
    assert.deepEqual(result.items.map(item => [item.status, item.sectionComplete]), [['unknown', true], ['unknown', undefined]])
    const replay = await run(nodes, () => assert.fail(), undefined, {previous: result.sections})
    assert.deepEqual(replay.items, result.items)
    const conflict = await run(nodes, () => card([{...quiz, isSubmitted: 0}], 1))
    assert.equal(conflict.items[0].sectionComplete, undefined)
    assert.equal(conflict.items[0].status, 'unknown')
})

test('小测不借用视频通过状态，只有明确提交状态或完整唯一推论才分类', async () => {
    for (const [status, tasks, expected] of [
        ['', [{...quiz, isPassed: true}], ['unknown']],
        ['', [{...quiz, isPassed: false}], ['unknown']],
        ['', [{...quiz, isCompleted: 'true'}], ['completed']],
        ['', [{...quiz, isSubmitted: false}], ['incomplete']],
        [done, [video, quiz], ['completed']],
        [done, [{...quiz, job: false}], ['unknown']],
        [done, [{...quiz, isLocked: true}], ['unknown']],
        [done, [{...quiz, isCompleted: true, isSubmitted: false}], ['unknown']],
        [done + remaining, [quiz], ['unknown']],
        [remaining, [video, quiz], ['incomplete']],
        [remaining, [{...video, isPassed: false}, quiz], ['unknown']],
        [remaining, [{...quiz, isCompleted: true}], ['unknown']],
        [remaining, [quiz, {...quiz, jobid: 'workid2'}], ['unknown', 'unknown']]
    ]) {
        const {items} = await run(tree(section('401', status)), () => card(tasks, 1))
        assert.deepEqual(items.filter(x => x.kind === 'quiz').map(x => x.status), expected)
    }
})

test('嵌套任务文字去重，优先取有效的任务标识，同节多个小测与缓存核对保持一致', async () => {
    const nested = '<div class="catalog_task"><span class="bntHoverTips">已完成</span></div>'
    const nodes = tree(section('401', nested))
    const rows = ['', 0, '  ', 'https://example.invalid'].map((jobid, index) =>
        ({...quiz, jobid, property: {_jobid: 'work-hash' + index}}))
    const result = await run(nodes, () => card(rows, 1))
    assert.deepEqual(result.items.map(item => item.id), rows.map(row => row.property._jobid))
    assert.ok(result.items.every(item => item.status === 'completed' && item.bySection))
    const reused = await run(nodes, () => assert.fail(), undefined, {previous: result.sections})
    assert.deepEqual(reused.items, result.items)
    const pending = await run(tree(section('401', remaining)), () => card([quiz], 1))
    assert.equal(pending.items[0].bySection, true)
    const direct = await run(tree(section('401', remaining)), () => card([{...quiz, isSubmitted: false}], 1))
    assert.equal(direct.items[0].bySection, undefined)
})

test('卡片或其属性不允许展示成绩时不取个人得分，复用时仍生效', async () => {
    const nodes = tree(section('401', done))
    const records = [{...quiz, isSubmitted: 1, userScore: 36, maxScore: 40, property: {allowScore: 0}},
        {...quiz, jobid: 'q2', isCompleted: 1, allowScore: false, property: {userScore: 36, totalScore: 40}}]
    const result = await run(nodes, () => card(records, 1))
    assert.ok(result.items.every(item => item.scoreHidden && !item.score && item.status === 'completed'))
    const reused = await run(nodes, () => assert.fail(), undefined, {previous: result.sections})
    assert.deepEqual(reused.items, result.items)
})

test('任务总数和剩余数只能唯一决定整组状态时才补判，保留原始快照供下次核对', async () => {
    const tasks = [{...video, isPassed: undefined}, {...quiz, job: undefined}]
    const total = '<input class="knowledgeJobCount" value="2">'
    const verify = async (state, data = tasks, count = total) => {
        const nodes = tree(section('401', count + state))
        const source = await run(nodes, () => card(data,1))
        const merged = reconcileSections(source.items)
        if (source.sections.length) {
            const repeated = await run(nodes, () => assert.fail(), undefined, {previous: source.sections})
            assert.deepEqual(reconcileSections(repeated.items), merged)
        }
        return {source, merged}
    }
    const pending = remaining.replace('>1<','>2<')
    const both = await verify(pending)
    assert.ok(both.merged.every(row => row.status === 'incomplete' && row.statusText === '未完成（按本节任务）'))
    assert.ok(both.source.items.every(row => row.status === 'unknown'))
    const whole = await verify(done)
    assert.ok(whole.merged.every(row => row.status === 'completed' && row.bySection))
    for (const [state, data, count] of [[remaining], [pending, tasks, ''], [pending, tasks, total.replace('2','3')],
        [pending,[tasks[0],{...quiz,job:false}]], [pending,[tasks[0],{...quiz,isLocked:true}]],
        [pending,[...tasks,{type:'doc'}]], [pending,[tasks[0],{...quiz,isCompleted:true,isSubmitted:false}]]]) {
        const {merged} = await verify(state, data, count)
        assert.ok(merged.every(row => row.status === 'unknown'))
    }
    const {source} = await verify(remaining)
    const [clip, work] = source.items
    const matching = reconcileSections([clip, {...work,status:'incomplete'}])
    assert.equal(matching[0].status, 'completed')
    assert.equal(matching[0].bySection, true)
    assert.equal(reconcileSections([clip, {...work,status:'completed'}])[0].status,'incomplete')
    assert.equal(reconcileSections([clip, {...work,statusConflict:true}])[0].status, 'unknown')
})

test('卡片重复、缺页或损坏，不推断已完成，不无限查询，后续知识点仍读取', async () => {
    for (const next of [card([quiz]), '<script>mArg={}</script>', '<script>mArg={"attachments":', '', new Error('private')]) {
        const result = await run(tree(section('401', done) + section('402')), (id, n) => {
            if (id === '402') return card([video], 1)
            if (!n) return card([quiz])
            if (next instanceof Error) throw next
            return next
        })
        assert.equal(result.requests.length, 3)
        assert.equal(result.warning, '1 个知识点数据不完整')
        assert.deepEqual(result.items.map(x => x.status), ['unknown', 'completed'])
    }
    const missing = await run(tree(section('401', done)), (_, n) => n ? end : card([quiz], 2))
    assert.equal(missing.items[0].status, 'unknown')
    assert(missing.warning)
})

test('明确零张卡片的空小节不报错，空白首页只补查一次，不能掩盖缺失任务', async () => {
    const zero = '<input id="cardcount" value="0">' + end
    for (const page of [zero, card([], 0)]) {
        const result = await run(tree(section()), () => page)
        assert.equal(result.warning, undefined)
        assert.equal(result.items.length, 0)
        assert.equal(result.requests.length, 1)
        assert.ok((await run(tree(section('401', remaining)), () => page)).warning)
    }
    for (const response of ['', card([video], 1), card([video], 0)]) {
        let calls = 0
        const result = await run(tree(section()), () => calls++ ? response : ' ')
        assert.equal(result.requests.length, 2)
        assert.equal(!!result.warning, response !== card([video], 1))
    }
})

test('空卡隔开的相同视频不能提前截断，跳过空占位对象并去重', async () => {
    const result = await run(tree(section()), (_,n) =>
        [card([video]),card([]),card([video]),'<script>var mArg = {};</script>'+card([quiz]),end][n])
    assert.equal(result.requests.length,5)
    assert.equal(result.warning,undefined)
    assert.deepEqual(result.items.map(row=>row.kind),['video','quiz'])
})

test('卡数已知而中间返回空占位时继续读取后续卡，保留缺页提示且不推断完成', async () => {
    for (const declaredFirst of [false,true]) {
        const second = declaredFirst ? end : '<input name="cardcount" value="3">'+end
        const result = await run(tree(section('401',done)), (_,n) =>
            [card([video],declaredFirst ? 3 : undefined),second,card([quiz],3)][n])
        assert.equal(result.requests.length,3)
        assert.deepEqual(result.items.map(row=>row.status),['completed','unknown'])
        assert.equal(result.incomplete[0].reason,'卡片缺失')
        assert.equal(result.sections.length,0)
    }
    const blocked = await run(tree(section()), (_,n)=> n === 0 ? card([video],3) : '<html>没有权限</html>')
    assert.equal(blocked.requests.length,2)
    assert.equal(blocked.incomplete[0].reason,'后续无数据')
    const inconsistent = await run(tree(section()), () =>
        '<input name="cardcount" value="4"><input id="cardcount" value="2">'+card([video]))
    assert.equal(inconsistent.incomplete[0].reason,'卡片总数冲突')
})

test('卡片顶层布尔别名只用于视频，冲突或锁定均不能推断，缓存后保持不变', async () => {
    const raw = [{ispassed:true},{passed:false},{isPassed:'True'},{passed:true,isPassed:0},
        {type:'workid',passed:true},{ispassed:true,isLocked:true},{passed:3}]
    const nodes=tree(section('401',done))
    const first=await run(nodes,()=>card(raw.map((row,n)=>({type:'video',job:false,jobid:'t'+n,...row})),1))
    assert.deepEqual(first.items.map(row=>row.status),['completed','incomplete','completed','unknown','unknown','unknown','unknown'])
    assert.equal(first.items[3].statusConflict,true)
    assert.equal(first.items[5].locked,true)
    const again=await run(nodes,()=>assert.fail(),undefined,{previous:first.sections})
    assert.deepEqual(again.items,first.items)
    const previous = structuredClone(first.sections)
    delete previous[0].flagsChecked
    const newer=await run(nodes,()=>card([video],1),undefined,{previous})
    assert.equal(newer.requests.length,1)
})

test('仅接受小测明确的个人得分与满分，保留零分，拒绝缺失、冲突或越界的分数', async () => {
    const tasks = [
        {userScore: 0, totalScore: 20}, {userScore: '13.5', maxScore: '15分'},
        {property: {userScore: 7, totalScore: 10}}, {userScore: '9 / 10'},
        {userScore: 10}, {maxScore: 10}, {score: 10, weight: 10, totalScore: 100}, {userScore: 12, totalScore: 10},
        {userScore: 1, maxScore: 5, totalScore: 10}, {userScore: 2, totalScore: 4, isSubmitted: false},
        {userScore: 5, totalScore: 5, isLocked: true}, {userScore: 8, totalScore: 10, type: 'video'}
    ].map((fields, n) => ({type: 'workid', jobid: 'j' + n, ...fields}))
    const {items} = await run(tree(section()), () => card(tasks, 1))
    assert.deepEqual(items.slice(0, 4).map(row => [row.score, row.maxScore]), [
        ['0', '20'], ['13.5', '15'], ['7', '10'], ['9', '10']
    ])
    assert(items.slice(4).every(item => item.score === undefined && item.maxScore === undefined))
    assert.equal(items[0].status, 'unknown')
})

test('区分无章节与不识别页面，拒绝课程错配和域外跳转', async () => {
    const none = await run('', () => '<div class="nodata">暂无章节内容</div>')
    assert(!none.warning && !none.knowledgeCount && !none.lockedCount)
    for (const bad of ['<main>未知</main>', '<input id="courseid" value="5">' + tree(section()),
        {url: 'https://other.example.org/any', html: tree(section())}]) {
        const result = await run('', () => bad)
        assert(result.warning)
        assert.equal(result.knowledgeCount, 0)
        assert.equal(result.requests.length, 1)
    }
    for (const bad of [card([video], 1, {knowledgeid: '999'}), card([video], 1, {clazzid: '1'}),
        {url: 'https://other.example.org/any', html: card([video], 1)}]) {
        const result = await run(tree(section()), () => bad)
        assert(result.warning && !result.items.length)
    }
})

test('目录和卡片遇到限流、失效、用户中止都立即停止', async () => {
    for (const error of [new ReadInterrupted('429'), new ReadInterrupted('登录失效'), new DOMException('取消', 'AbortError')]) {
        for (const nodes of ['', tree(section() + section('402'))]) {
            let requests = 0
            await assert.rejects(run(nodes, () => { requests++; throw error }), reason => reason === error)
            assert.equal(requests, 1)
        }
    }
})

test('244 个知识点按首批、每十节和课程末尾返回独立快照，不增减请求或改变结果', async t => {
    t.mock.method(Date, 'now', () => 1_800_000_000_000)
    const locked = new Set([3, 20, 155, 244])
    const nodes = tree(Array.from({length: 244}, (_, i) => section(String(i + 1),
        locked.has(i + 1) ? '<span class="bntHoverTips">未开放</span>' : done)).join(''))
    const reply = (id, num) => {
        if (Number(id) < 14) return card([], 1)
        if (id === '14') return [card([quiz]), card([video]), end][num]
        return card([video], 1)
    }
    const expected = await run(nodes, reply)
    const snapshots = []
    const result = await run(nodes, reply, (rows, processed, count) => {
        snapshots.push({rows, processed, count})
    })
    assert.deepEqual(result, expected)
    assert.equal(result.requests.length, 244 - locked.size + 2)
    assert.deepEqual(snapshots.map(snapshot => snapshot.processed),
        [10, 14, ...Array.from({length: 23}, (_, i) => (i + 2) * 10), 244])
    for (const {rows, processed, count} of snapshots) {
        assert.equal(count, [...locked].filter(id => id <= processed).length)
        assert.deepEqual(rows, result.items.filter(item => Number(item.knowledgeId) <= processed))
    }
    assert.deepEqual(snapshots[1].rows.map(row => row.status), ['completed', 'completed'])
    snapshots[1].rows[0].title = '外部更改'
    snapshots[1].rows.pop()
    assert.deepEqual(snapshots.at(-1).rows, expected.items)
    assert.deepEqual(result, expected)
    const next = await run(nodes, reply, undefined, {concurrency: 3, previous: result.sections})
    assert.deepEqual(next.requests, [])
    assert.deepEqual(next.items, expected.items)
    assert.deepEqual(next.sections, expected.sections)
    assert.deepEqual(next.progress, expected.progress)
})

test('首个非空数据、十节和课程末尾重合时仅通知一次，合法空目录不产生虚假进度', async () => {
    const snapshots = []
    const preview = (items, processed, locked) => snapshots.push([items.length, processed, locked])
    const nodes = tree(Array.from({length: 10}, (_, i) => section(String(i + 1))).join(''))
    await run(nodes, id => card(id === '10' ? [video] : [], 1), preview)
    await run('', () => '<div class="nodata">暂无章节内容</div>', preview)
    assert.deepEqual(snapshots, [[1, 10, 0], [0, 0, 0]])
})

test('快照不把缺页小测标为完成，中止发生在节内时不回传该节或整课完成信号', async () => {
    const nodes = tree(section('401', done) + section('402', done))
    const snapshots = []
    await assert.rejects(run(nodes, (id, num) => {
        if (num === 0) return card([quiz], 2)
        if (id === '401') return end
        throw new ReadInterrupted('停止')
    }, (items, processed) => snapshots.push([items.map(item => item.status), processed])), ReadInterrupted)
    assert.deepEqual(snapshots, [[['unknown'], 1]])
})

test('首节先完整读取，最多六节并行，后面的节先完成也按目录顺序发布预览和快照', async () => {
    const ids = Array.from({length: 13}, (_, n) => String(n + 1))
    const nodes = tree(ids.map(id => section(id, done)).join(''))
    const pending = Promise.withResolvers(), started = Promise.withResolvers()
    const full = Promise.withResolvers(), last = Promise.withResolvers()
    const previews = [], requests = []
    let active = 0, peak = 0
    const task = run(nodes, async (id, num) => {
        requests.push([id, num])
        peak = Math.max(peak, ++active)
        if (id === '1' && num === 1) {
            started.resolve()
            await pending.promise
        } else if (id !== '1') {
            if (active === 6) full.resolve()
            await full.promise
            if (id === '2') await last.promise
            if (id === '13') last.resolve()
        }
        active--
        return id === '1' && num === 0 ? card([], 2) : card([video], id === '1' ? 2 : 1)
    }, (items, processed) => previews.push([processed, items.map(item => item.knowledgeId)]), {concurrency: 99})
    await started.promise
    await nextTurn()
    assert.deepEqual(requests, [['1', 0], ['1', 1]])
    pending.resolve()
    const result = await task
    assert.equal(peak, 6)
    assert.equal(requests.length, 14)
    assert.equal(result.warning, undefined)
    assert.deepEqual(previews, [1, 10, 13].map(n => [n, ids.slice(0, n)]))
    assert.deepEqual(result.progress, ids.map(id => [Number(id), 13]))
    assert.equal(result.running[0], 0)
    assert.equal(Math.max(...result.running), 5)
    assert.equal(result.running.at(-1), 0)
    assert.deepEqual(result.items.map(row => row.knowledgeId), ids)
    assert.deepEqual(result.sections.map(row => row.knowledgeId), ids)
})

test('首节失败不启动并发，遇限流后其他在途节不再请求下一张卡', async () => {
    const nodes = tree(Array.from({length: 9}, (_, n) => section(String(n + 1))).join(''))
    const options = {concurrency: 3}
    const launched = []
    await assert.rejects(run(nodes, id => {
        launched.push(id)
        if (id === '1') throw new Error('未找到章节')
        throw new ReadInterrupted('会话失效')
    }, undefined, options), ReadInterrupted)
    assert.deepEqual(launched, ['1', '2'])

    const requests = [], previews = []
    const ready = Promise.withResolvers(), release = Promise.withResolvers()
    await assert.rejects(run(nodes, async id => {
        requests.push(id)
        if (id === '1') return card([video], 1)
        if (requests.length === 4) ready.resolve()
        if (id === '2') {
            await ready.promise
            throw new ReadInterrupted('限流')
        }
        await release.promise
        return card([video], 2)
    }, (_, processed) => previews.push(processed), options), /限流/)
    release.resolve()
    await nextTurn()
    assert.deepEqual(requests, ['1', '2', '3', '4'])
    assert.deepEqual(previews, [1])
})

test('仅复用明确且未变的完整节，保留原时间；完成项一天，待完成和未知半小时，手工可强制刷新', async t => {
    let now = 1_800_000_000_000
    t.mock.method(Date, 'now', () => now)
    const blocked = '<span class="bntHoverTips">未开放</span>'
    const nodes = tree(section('1', done) + section('2', remaining) + section('3', done) + section('4') +
        section('5', blocked) + section('6', done))
    const reply = id => {
        if (id === '6') throw new Error('单节查询失败')
        return card([{...video, isPassed: id === '2' ? false : id === '3' ? undefined : true}], 1)
    }
    const requested = result => result.requests.map(url => new URL(url).searchParams.get('knowledgeid'))
    const baseline = await run(nodes, reply)
    assert.deepEqual(requested(baseline), ['1', '2', '3', '4', '6'])
    assert.deepEqual(baseline.sections.map(row => row.knowledgeId), ['1', '2', '3'])
    assert.equal(baseline.lockedCount, 1)
    assert.equal(baseline.warning, '1 个知识点数据不完整')
    assert.doesNotMatch(JSON.stringify(baseline.sections), /https?:|cpi|example|modern|legacy|student/)
    const opts = {previous: structuredClone(baseline.sections)}
    now += 29 * 60_000
    const cached = await run(nodes, reply, undefined, opts)
    assert.deepEqual(requested(cached), ['4', '6'])
    assert.deepEqual(cached.items, baseline.items)
    assert.deepEqual(cached.sections, baseline.sections)
    now += 60_000
    const renewed = await run(nodes, reply, undefined, {previous: cached.sections})
    assert.deepEqual(requested(renewed), ['2', '3', '4', '6'])
    assert.deepEqual(requested(await run(nodes, reply)), requested(baseline))
    now += (24 * 60 - 30) * 60_000
    assert.deepEqual(requested(await run(nodes, reply, undefined, opts)), requested(baseline))
    now = 1_700_000_000_000
    assert.deepEqual(requested(await run(nodes, reply, undefined, opts)), requested(baseline))
})

test('章节状态、目录名称、课程身份或开放状态改变时重读，不将附加字段写入复用结果', async () => {
    const locked = '<span class="bntHoverTips">未开放</span>'
    const nodes = tree(section('401', done) + section('402', locked))
    const reply = () => card([video], 1)
    const first = await run(nodes, reply)
    first.sections[0].items[0].extra = '不保留'
    const options = {previous: first.sections}
    const hit = await run(nodes, reply, undefined, options)
    assert.equal(hit.requests.length, 0)
    assert.equal(hit.sections[0].items[0].extra, undefined)
    assert.equal(hit.lockedCount, 1)
    for (const changed of [nodes.replace(done, remaining), nodes.replace('极限', '函数'), nodes.replace('基础', '入门'),
        nodes.replace(done, done + '<input class="knowledgeJobCount" value="2">'), nodes.replace(locked, done)]) {
        const next = await run(changed, reply, undefined, options)
        assert.equal(next.requests.length, 1)
        assert.equal(next.warning, undefined)
    }
    let reads = 0
    await readLearning(course, {url: finalCourseUrl, html: middle.replace('example', 'new-member') + nodes},
        async url => { reads++; return {url, html: reply()} }, () => {}, undefined, options)
    assert.equal(reads, 1)
})

test('任务点总数和开放日期取自最新目录，卡片复用不沿用旧目录元数据', async () => {
    const metadata = (n, day) => '<h2 class="xs_head_name">已完成任务点：<span>' + n + '</span>/42</h2>' +
        tree(section('401', done + '<span class="bntHoverTips">开放时间： 2026-11-08 23:00 至 2026-11-' +
            day + ' 23:00</span>'))
    const original = await run(metadata(15, 20), () => card([video, quiz], 1))
    assert.deepEqual(original.items[0].courseProgress,{completed:15,total:42})
    assert.equal(original.items[1].closesAt,'2026-11-20T15:00:00.000Z')
    const repeated = await run(metadata(18, 21), () => assert.fail(), undefined, {previous:original.sections})
    assert.equal(repeated.requests.length,0)
    assert.ok(repeated.items.every(row => row.opensAt === '2026-11-08T15:00:00.000Z' &&
        row.closesAt === '2026-11-21T15:00:00.000Z' && row.courseProgress.completed === 18))
    assert.ok(repeated.sections[0].items.every(row => !row.courseProgress && !row.opensAt && !row.closesAt))
    const removed = await run(tree(section('401',done)), () => assert.fail(), undefined, {previous:repeated.sections})
    assert.ok(removed.items.every(row => !row.courseProgress && !row.opensAt && !row.closesAt))
})

test('只按明确卡片总数停止，不依据任务数丢掉空卡后的可选视频；重复页忽略临时字段变化', async () => {
    const nodes = tree(section('401', done + '<input class="knowledgeJobCount" value="1">'))
    const result = await run(nodes, (_, n) => [
        '<input type="hidden" id="cardcount" value="3">' + card([video]),
        card([]),
        card([{...video, jobid: 'v2', job: false}])
    ][n])
    assert.equal(result.requests.length, 3)
    assert.deepEqual(result.items.map(row => row.id), ['v1', 'v2'])
    assert.equal(result.warning, undefined)
    const replay = await run(nodes, (_, n) => card([{...video, transient: n}]))
    assert.equal(replay.requests.length, 2)
    assert(replay.warning)
    assert.equal(replay.sections.length, 0)
})
