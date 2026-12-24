import {test} from 'node:test'
import assert from 'node:assert/strict'
import {applyQuizList, quizList, readQuizList} from '../src/quiz-statistics.ts'
import {scoreLabel} from '../src/scores.ts'
import {applyStatistics} from '../src/statistics.ts'

const course = {courseId:'101',classId:'201',courseName:'演示课'}
const context = {pEnc:'example',cpi:'test'}
const task = {...course, kind:'quiz', id:'work-200', knowledgeId:'301', title:'单元测验', status:'unknown', statusText:'状态未知'}
const item = {workId:200,chapterId:301,statusStr:'已完成',actualScore:36,fullScore:40}

function response(url, rows, totalPage = 1) {
    return {url, html: JSON.stringify({data:{results:rows,pageInfo:{totalPage}}})}
}

test('章节测验统计按课程、知识点和测验号匹配，跳过标题行，不以零分表示完成', async () => {
    const calls = []
    const list = await readQuizList(course, context, async url => {
        calls.push(url)
        const page = new URL(url).searchParams.get('page')
        return response(url, page === '1' ? [{title:'本章'}, item] :
            [{...item,workId:201,statusStr:'未完成',actualScore:0}], 2)
    })
    assert.equal(calls.length, 2)
    assert(calls.every(url => url.startsWith(quizList + '?')))
    const result = applyQuizList([task,{...task,id:'workid201'}, {...task,kind:'video'}, {...task,knowledgeId:'302'}],list)
    assert.deepEqual(result.map(row=>row.status), ['completed','incomplete','unknown','unknown'])
    assert.equal(scoreLabel(result[0]),'36分 / 40分')
    assert.equal(result[1].score,null)
    assert.equal(result[1].maxScore,'40')
})

test('大分页遵循服务端的页数、总记录数和隐式小页限制，空尾页正常结束', async () => {
    const rows = Array.from({length:180}, (_, i) => ({...item, workId:i+1, chapterId:i+300}))
    for (const [limit, meta, expected] of [
        [200, {total:180}, 1], [16, {total:180}, 12], [16, {pageInfo:{totalPage:12}}, 12],
        [16, {}, 12], [20, {}, 10], [200, {pageInfo:{totalPage:1}}, 1]
    ]) {
        let requests=0
        const stats = await readQuizList(course, context, async url => {
            const args = new URL(url).searchParams
            assert.equal(args.get('pageSize'),'200')
            assert.equal(args.get('page'),String(++requests))
            const results = rows.slice((requests-1)*limit, requests*limit)
            return {url, html:JSON.stringify({data:{...meta,results}})}
        },200)
        assert.equal(stats.size,180)
        assert.equal(requests,expected)
        assert.equal(stats.get('479:180').score, '36')
    }
    for (const meta of [{total:180},{pageInfo:{totalPage:3}}]) {
        await assert.rejects(readQuizList(course, context, async url => {
            const results = new URL(url).searchParams.get('page') === '1' ? rows.slice(0,16) : []
            return {url, html:JSON.stringify({data:{...meta,results}})}
        },200),/缺页/)
    }
})

test('隐藏成绩、未批阅、冲突状态和无关联标识均不猜测为已完成或泄露分数', async () => {
    for (const fields of [{statusStr:'待批阅'}, {statusStr:'已保存'}, {allowScore:0}, {scoreStr:'未公布'}]) {
        const stats = await readQuizList(course, context, async url => response(url,[{...item,...fields}]))
        const [result] = applyQuizList([task],stats)
        assert.equal(result.score ?? null,null)
    }
    const list = await readQuizList(course, context, async url => response(url,[item]))
    assert.equal(applyQuizList([{...task, status:'incomplete'}],list)[0].status,'unknown')
    assert.equal(applyQuizList([{...task, id:'work-201'}],list)[0].status,'unknown')
    assert.equal(applyQuizList([{...task,id:'card-0-1'},{...task,id:'card-0-2'}],list)[0].status,'unknown')
    await assert.rejects(readQuizList(course,context,async url => response(url,[item],2)), /分页重复/)
    await assert.rejects(readQuizList(course,context,async () => response(quizList + '/start',[item])), /不匹配/)
})

test('测验响应每一层的课程、班级、学生身份和题目标识需要一致', async () => {
    const parsed = row => readQuizList(course, context, async url => response(url,[{...item,...row}]))
    for (const fields of [{courseId: 102}, {courseid: '999'}, {classId: '999'}, {classid: 601},
        {clazzid: 601}, {clazzId: '201', classId: 601}, {cpi: 'another'}]) {
        const list = await parsed(fields)
        assert.equal(list.size, 0)
        for (const body of [{...fields, data: {results: [item]}}, {data: {...fields, results: [item]}}]) {
            await assert.rejects(readQuizList(course, context, async url =>
                ({url, html: JSON.stringify(body)})), /无法识别/)
        }
    }
    for (const fields of [{workid: 999}, {work_id: 999}, {knowledgeId: 999}, {chapterid: 999}]) {
        assert.equal((await parsed(fields)).size, 0)
    }
    const valid = await parsed({courseid: 101, classId: 201, cpi: 'test'})
    const rows = [{...task, courseId:'102'}, {...task, classId:'999'}]
    assert.deepEqual(applyQuizList(rows, valid), rows)
})

test('隐藏或待批阅的测验清除旧成绩，不可由卡片和统计相互重新填入', async () => {
    const prior = {...task, status: 'completed', score: '36', maxScore: '40'}
    for (const fields of [{allowScore: 0}, {allowScore: 'false'}, {scoreStr: '不公开'}, {statusStr: '待批阅'},
        {statusStr: '已提交'}, {statusStr: '已保存', allowScore: false}]) {
        const list = await readQuizList(course, context, async url => response(url,[{...item,...fields}]))
        const [row] = applyQuizList([prior], list)
        assert.equal(row.score, null)
        assert.equal(scoreLabel(row), '满分 40分')
    }
    const list = await readQuizList(course, context, async url => response(url, [item]))
    const hidden = applyQuizList([{...task, scoreHidden: true}], list)[0]
    assert.equal(hidden.score, null)
    assert.equal(scoreLabel({...prior, scoreHidden: true}), '满分 40分')
})

test('直接统计优先于目录推断，两份明确的状态冲突时不覆盖未知结论', async () => {
    const stats = {...course, tasks: [
        {kind: 'quiz', knowledgeId: '301', jobId: 'work-200', relation: '200', status: 'incomplete'}
    ]}
    const list = await readQuizList(course, context, async url => response(url, [{...item, statusStr:'未完成'}]))
    const inferred = {...task, status: 'completed', bySection: true, sectionComplete: true}
    for (const source of [[inferred], applyStatistics([inferred], stats)]) {
        const [row] = applyQuizList(source, list, stats)
        assert.equal(row.status, 'incomplete')
        assert.equal(row.maxScore, '40')
        assert(!row.bySection && !row.sectionComplete)
    }
    const conflicting = applyStatistics([{...task, status:'completed'}], stats)
    assert.equal(applyQuizList(conflicting, list, stats)[0].status, 'unknown')
    const opposite = await readQuizList(course, context, async url => response(url, [item]))
    assert.equal(applyQuizList(applyStatistics([inferred], stats), opposite, stats)[0].status, 'unknown')
})

test('原样匹配同一知识点的不透明任务编号，再按官方关联编号读取小测得分', async () => {
    const list = await readQuizList(course, context, async url => response(url, [
        item, {workid: 201, knowledgeId: 301, statusStr: '未提交', fullScore: 50}
    ]))
    const tasks = [
        {kind: 'quiz', knowledgeId: '301', jobId: 'work-abcdef', relation: '200'},
        {kind: 'quiz', knowledgeId: '301', jobId: 'work-dcba01', relation: '201'}
    ]
    const cards = tasks.map(row => ({...task, id: row.jobId}))
    const merged = applyQuizList(cards, list, {...course, tasks})
    assert.deepEqual(merged.map(item => item.status), ['completed', 'incomplete'])
    assert.equal(scoreLabel(merged[0]), '36分 / 40分')
    assert.deepEqual(applyQuizList(cards, list, {...course, classId: 'other', tasks}), cards)
    assert.deepEqual(applyQuizList(cards, list, {...course, tasks: [...tasks, ...tasks]}), cards)
})

test('明确的未完成词与草稿态逐字匹配，不靠零分或保存记录推测完成', async () => {
    const labels = ['草稿', '已保存', '已暂存', '未做', '待完成', '未交卷', '待提交', '待作答', '待重做', '未提交']
    for (const key of ['statusStr', 'scoreStr', 'status']) {
        const rows = labels.map((label, index) => ({
            ...item, workId: 200 + index, statusStr: null, status: 0, actualScore: 0, [key]: ' ' + label + ' '
        }))
        const list = await readQuizList(course, context, async url => response(url, rows))
        const quizzes = rows.map(row => ({...task, id: 'work-' + row.workId}))
        const result = applyQuizList(quizzes, list)
        assert.deepEqual(result.map(row => row.statusText), labels)
        assert(result.every(row => row.status === 'incomplete' && row.score === null && row.maxScore === '40'))
    }
})

test('仅在主状态缺失时采信完整成绩栏状态词，保留隐藏分和冲突保护', async () => {
    async function apply(fields, card = task) {
        const row = {...item, statusStr: '', ...fields}
        const list = await readQuizList(course, context, async url => response(url, [row]))
        return applyQuizList([card], list)[0]
    }
    assert.equal((await apply({scoreStr: '已完成'})).score, '36')
    assert.equal((await apply({statusStr: '—', scoreStr: '待批阅'})).status, 'completed')
    assert.equal((await apply({scoreStr: '待批改'})).score, null)
    assert.equal((await apply({scoreStr: '已批阅', allowScore: 0})).score, null)
    for (const fields of [{status: 0, scoreStr: '0'}, {status: 1, scoreStr: '36分'}, {scoreStr: '未公布'},
        {scoreStr: '未完成（审核中）'}, {scoreStr: '成绩已保存至本地'}, {statusStr: '未公布', scoreStr: '已完成'},
        {statusStr: '未开放', scoreStr: '未做'}, {statusStr: '已截止'}, {scoreStr: '已完成/待重做'}]) {
        const row = await apply(fields)
        assert.equal(row.status, 'unknown')
        assert.equal(row.score ?? null, null)
    }
    const prior = {...task, score: '36', status: 'completed'}
    const withheld = await apply({statusStr: '未公布'}, prior)
    assert.equal(withheld.score, null)
    assert.equal(withheld.scoreHidden, true)
    const conflict = await apply({statusStr: '已完成', scoreStr: '待重做'}, prior)
    assert.equal(conflict.status, 'unknown')
    assert.equal(conflict.score, null)
    assert.equal(conflict.statusConflict, true)
})

test('列表 work- 前缀仅允许正整数测验号，拒绝歧义或污染章节号', async () => {
    const list = await readQuizList(course, context, async url => response(url, [
        {...item, workId: 'work-200', workid: 200},
        {...item, workId: 'work-201', work_id: 202},
        {...item, workId: 'work-203-more'},
        {...item, workId: 'work-204', chapterId: 'work-301'},
        {...item, workId: 'work-abc'}
    ]))
    assert.deepEqual([...list.keys()], ['301:200'])
    assert.equal(applyQuizList([task], list)[0].status, 'completed')
})

test('仅累计同课同节已命中的未知条目，未知标签和明确冲突分别计数', async () => {
    const list = await readQuizList(course, context, async url => response(url, [
        item,
        {...item, workId: 201, statusStr: '未公布'},
        {...item, workId: 202, statusStr: '待做'},
        {...item, workId: 203, statusStr: '已保存'},
        {...item, workId: 204, scoreStr: '未做'}
    ]))
    const counters = {matched: 0, unrecognized: 0, conflicts: 0}
    const rows = [task, {...task, id: 'work-201'}, {...task, id: 'work-202', status: 'completed'},
        {...task, id: 'work-203', status: 'completed', bySection: true}, {...task, id: 'work-204'},
        {...task, id: 'work-205'}, {...task, kind: 'video'}, {...task, knowledgeId: '302'}, {...task, classId: '999'}]
    const result = applyQuizList(rows, list, null, counters)
    assert.deepEqual(result.slice(0, 5).map(row => row.status), ['completed', 'unknown', 'unknown', 'incomplete', 'unknown'])
    assert.deepEqual(counters, {matched: 3, unrecognized: 1, conflicts: 2})
    applyQuizList([{...task, statusConflict: true}], list, null, counters)
    assert.deepEqual(counters, {matched: 4, unrecognized: 1, conflicts: 3})
    applyQuizList([task], new Map(), null, counters)
    assert.deepEqual(counters, {matched: 4, unrecognized: 1, conflicts: 3})
})
