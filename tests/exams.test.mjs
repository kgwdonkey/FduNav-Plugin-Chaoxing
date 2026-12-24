import {test} from 'node:test'
import assert from 'node:assert/strict'
import {examPages, readExams} from '../src/exams.ts'
import {course, courseUrl, finalCourseUrl} from './fixtures.mjs'

const subject = {courseId: '101', classId: '201', courseName: '复变函数', url: courseUrl}
const page = {url: finalCourseUrl, html: course + '<input id="examEnc" value="exam">'}
const endpoint = 'https://mooc1.chaoxing.com/exam-ans/mooc2/exam/exam-list'
const first = endpoint + '?courseid=101&clazzid=201&cpi=example&ut=s&t=1&stuenc=student&enc=exam&openc=open'
const pending = `<li>
    <div onclick="goTest('101',401,0,'2027-01-04 11:00:00.0',999,false,'private-test-only','0');">
        <p class="overHidden2 fl">综合测评</p><p class="status fl">未开始</p>
    </div>
    <div class="time">剩余 6 天</div>
</li>`
const graded = `<li onclick="viewExamAnswer('402','123456')">
    <div class="right-content"><p title="期中">期中…</p><p class="status">已完成</p></div>
    <p class="date">2026-12-04 09:10 至 10:50</p>
    <span class="score">93</span>
</li>`
const list = rows => '<div class="bottomList"><ul>' + rows + '</ul></div>'
const read = html => readExams(subject, page, async url => ({url, html}))

test('只访问考试列表，静态读取考试编号和时段，不回传签名、关系编号或页面代码', async () => {
    const calls = []
    assert.deepEqual(examPages, [endpoint])
    const items = await readExams(subject, page, async url => {
        calls.push(url)
        return {url, html: list(pending + graded)}
    })
    assert.deepEqual(calls, [first])
    const identity = {courseId: '101', classId: '201', courseName: '复变函数'}
    assert.deepEqual(items, [
        {...identity, id: '401', title: '综合测评', statusText: '未开始', status: 'pending',
            startAt: null, endAt: '2027-01-04T03:00:00.000Z', score: null, maxScore: null},
        {...identity, id: '402', title: '期中', statusText: '已完成', status: 'completed',
            startAt: '2026-12-04T01:10:00.000Z', endAt: '2026-12-04T02:50:00.000Z', score: '93', maxScore: null}
    ])
})

test('考试列表中的复合成绩、独立满分和明确标签拆为数值，不请求考试详情', async () => {
    const examples = [
        ['<span class="score">36分/40分</span>', '36', '40'],
        ['<span>36 分 / 40 分</span>', '36', '40'],
        ['<span class="score">36分/<strong class="totalScore">40分</strong></span>', '36', '40'],
        ['<span class="exam-score">36.5/40</span>', '36.5', '40'],
        ['<span class="score">0分</span><span class="full-score">40</span>', '0', '40'],
        ['<span class="score" data-max-score="40">36</span>', '36', '40'],
        ['<div>得分：<strong>36</strong>分</div><div>总分：<span>40</span>分</div>', '36', '40'],
        ['<span class="score">36分</span><span>满分：40分</span>', '36', '40'],
        ['<span class="score">36</span><span>共计40分</span>', '36', '40'],
        ['<span>满分 40 分</span>', null, '40']
    ]
    const rows = examples.map(([html], i) => graded.replace('402', String(600 + i))
        .replace('<span class="score">93</span>', html))
    const urls = []
    const items = await readExams(subject, page, async url => {
        urls.push(url)
        return {url, html: list(rows.join(''))}
    })
    assert.deepEqual(urls, [first])
    assert.deepEqual(items.map(item => [item.score, item.maxScore]), examples.map(([, score, max]) => [score, max]))
})

test('不把题量、时长、倒计时、标题或不明属性推算成考试分数', async () => {
    const noise = '<span class="time">剩余 36 分钟</span><p data-value="40">题量 36/40</p><p>限时 40 分钟</p>' +
        '<span>共40题，成绩 85%</span>'
    const row = graded.replace('<span class="score">93</span>', noise).replace('期中…', '满分40分模拟考')
    const [item] = await read(list(row))
    assert.equal(item.score, null)
    assert.equal(item.maxScore, null)
})

test('只用考试入口字段，编码查询参数并忽略网页提供的任意其他地址', async () => {
    const html = page.html.replace('value="exam"', 'value="a+b&amp;next=9"').replace('id="openc"', '') +
        '<a title="考试" data-url="https://other.invalid/anything">考试</a>'
    const result = await readExams(subject, {...page, html}, async url => {
        const parsed = new URL(url)
        assert.equal(parsed.origin + parsed.pathname, endpoint)
        assert.deepEqual(Object.fromEntries(parsed.searchParams), {
            courseid: '101', clazzid: '201', cpi: 'example', ut: 's', t: '1', stuenc: 'student', enc: 'a+b&next=9'
        })
        return {url, html: '<div class="null-data">暂无考试</div>'}
    })
    assert.deepEqual(result, [])
})

test('不将失效登录页、错误页、未知列表或缺失入口当作没有考试', async () => {
    for (const html of [course, page.html.replace('id="cpi"', ''), page.html.replace('value="201"', 'value="203"')]) {
        await assert.rejects(readExams(subject, {...page, html}, () => assert.fail('课程入口无效仍然发出请求')), /未提供|不匹配/)
    }
    assert.deepEqual(await read('<div class="has-content"><p>暂无考试</p></div>'), [])
    for (const html of ['<form>登录</form>', '<p>拒绝访问</p>', list(''), '<div class="no-data"><script>暂无考试</script></div>']) {
        await assert.rejects(read(html), /无法识别/)
    }
    await assert.rejects(read('<input id="courseId" value="901">' + list(pending)), /不匹配/)
})

test('状态由平台文字确定，时间仅使用可核实的绝对时刻', async () => {
    const rows = ['待做', '考试中', '已交卷', '已过期', '需线下确认'].map((status, i) =>
        '<li data-examid="' + (410 + i) + '"><p class="overHidden2">考试</p><span class="status">' +
        status + '</span><span class="time">剩余 3 小时</span></li>').join('')
    const items = await read(list(rows))
    assert.deepEqual(items.map(item => item.status), ['pending', 'active', 'completed', 'expired', 'unknown'])
    assert(items.every(item => !item.startAt && !item.endAt))
    assert.equal(items.at(-1).statusText, '需线下确认')
    const [item] = await read(`<div class="exam-list-item" examid="501">
        <p class="exam-name">测试</p><span class="exam-status">进行中</span>
        <span class="exam-deadline">2026-12-31 23:59 至 2027-01-01 2:16:13</span>
    </div>`)
    assert.equal(item.startAt, '2026-12-31T15:59:00.000Z')
    assert.equal(item.endAt, '2026-12-31T18:16:13.000Z')
    const [deadline] = await read(list(graded.replace('2026-12-04 09:10 至 10:50', '截止时间：2027-01-05 08:00')))
    assert.equal(deadline.startAt, null)
    assert.equal(deadline.endAt, '2027-01-05T00:00:00.000Z')
    await assert.rejects(read(list(pending.replace('2027-01-04', '2027-02-29'))), /考试时间无效/)
})

test('分页沿用同一只读查询，去重并限制异常页数，绝不跟随其他链接', async () => {
    const calls = []
    const exams = await readExams(subject, page, async url => {
        calls.push(url)
        const nav = '<ul id="page"><li>1</li><li><a href="https://other.invalid">2</a></li><li>下一页</li></ul>'
        return {url, html: calls.length === 1 ? list(pending) + nav : list(pending + graded)}
    })
    assert.deepEqual(calls, [first, first + '&pageNum=2'])
    assert.deepEqual(exams.map(e => e.id), ['401', '402'])
    await assert.rejects(read(list(pending) + '<script>const x={pageNum:2}</script>'), /分页/)
    await assert.rejects(read(list(pending) + '<script>const x={pageNum:501}</script>'), /页数异常/)
})

test('无法确认考试归属或标识时安全报错，保留读取层的取消与登录异常', async () => {
    for (const row of [pending.replace("'101'", "'202'"), pending.replace('401', 'bad'),
        pending.replace('goTest', 'unknown'), pending.replace('未开始', ''), pending.replace('综合测评', '')]) {
        await assert.rejects(read(list(row)), error => {
            assert.match(error.message, /不匹配|不完整/)
            assert.doesNotMatch(error.message, /private-test-only|综合测评|复变函数|https|example|401/)
            return true
        })
    }
    for (const url of ['invalid', 'https://other.invalid', endpoint.replace('https://', 'https://name@'), endpoint + '/extra']) {
        await assert.rejects(readExams(subject, page, async () => ({url, html: list(pending)})), /考试列表地址无效/)
    }
    for (const url of [first + '&courseid=888', first.replace('ut=s', 'ut=t'), first.replace('clazzid=201', 'clazzid=203')]) {
        await assert.rejects(readExams(subject, page, async () => ({url, html: list(pending)})), /身份不匹配/)
    }
    const abort = new DOMException('取消同步', 'AbortError')
    await assert.rejects(readExams(subject, page, async () => { throw abort }), error => error === abort)
})
