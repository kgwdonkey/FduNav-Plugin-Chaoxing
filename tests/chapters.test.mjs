import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readSections} from '../src/chapters.ts'
import {readLearning} from '../src/learning.ts'
import {course as middle, courseUrl, finalCourseUrl, chaptersUrl} from './fixtures.mjs'

const course = {courseId: '101', classId: '201', courseName: '课程', url: courseUrl}
const header = (done, total) => '<div class="chapter_head"><h2 class="xs_head_name fl">' +
    '<i class="catalog_points_yi"></i>已完成任务点: <span>' + done + '</span>/' + total +
    '<div class="catalog_jindu"><div class="catalog_ressbar"></div></div></h2></div>'
const entry = (id, extra = '') => '<div class="chapter_item" id="cur' + id + '">' +
    '<div class="catalog_name"><a class="clicktitle">知识点</a></div>' + extra + '</div>'
const tip = label => '<div class="catalog_task"><div class="catalog_state">' +
    '<span class="bntHoverTips"><em>' + label + '</em><i></i></span></div></div>'
const windowText = '开放时间： 2026-12-31 23:30 至 2027-01-01 07:59'
const resultWindow = ['2026-12-31T15:30:00.000Z', '2026-12-31T23:59:00.000Z']
const times = section => [section.opensAt, section.closesAt]
const missing = [undefined, undefined]
const embedded = html => readSections(course, {url: finalCourseUrl, html: middle + html},
    async () => assert.fail('内嵌目录不应发起额外请求'))

test('同一份学生目录读取课程完成总数及北京时间开放区间，不改变任务状态', async () => {
    const html = header(0, 2) +
        entry(1, '<input class="knowledgeJobCount" value="2">' + tip('本章节暂未开放，不能查看。' + windowText)) +
        entry(2, '<span class="catalog_points_yi">1</span>') +
        entry(3, '<i class="icon_yiwanc"></i>' + tip(windowText))
    const calls = []
    const result = await readSections(course, {url: finalCourseUrl, html: middle}, async url => {
        calls.push(url)
        return {url, html}
    })
    assert.deepEqual(calls, [chaptersUrl])
    assert.deepEqual(result.courseProgress, {completed: 0, total: 2})
    assert.deepEqual(result.sections.map(times), [resultWindow, missing, resultWindow])
    assert.deepEqual(result.sections.map(row => [row.locked, row.pending, row.allCompleted, row.minimumJobs]),
        [[true, null, false, 2], [false, 1, false, 0], [false, null, true, 0]])
    assert.deepEqual(await embedded(html), result)
    assert.doesNotMatch(JSON.stringify(result), /开放时间|本章节暂未开放|<span|https:/)
})

test('只有明确且一致的课程汇总才返回进度，零任务与未给出统计分开', async () => {
    const progress = async text => (await embedded(text + entry(1))).courseProgress
    assert.deepEqual(await progress(header(0, 0)), {completed: 0, total: 0})
    assert.deepEqual(await progress(header(12, 30) + '<h2 class="xs_head_name"> 已完成任务点：12 / 30 </h2>'),
        {completed: 12, total: 30})
    for (const text of ['', header(5, 4), header(1, -1), header(-1, 10), header('1.5', 2),
        header(1, '9007199254740992'), header(1, '2人'), header(1, 3) + header(2, 3),
        header(1, 3) + header(1, 4), header(1, 3) + header('未知', 3)]) {
        assert.equal(await progress(text), undefined)
    }
})

test('不把脚本、隐藏模板、章节标题或链接中的数字当作课程总数或开放时间', async () => {
    const spoof = header(99, 100)
    const html = '<script>' + spoof + '</script><template>' + spoof + '</template>' +
        '<div hidden>' + spoof + '</div><div class="chapter_unit">' + spoof + '</div>' +
        '<h2 class="xs_head_name"><a>已完成任务点：7/8</a></h2>' +
        header('<script>5</script>', 10) +
        entry(1, '<script>' + tip(windowText) + '</script>' +
            '<span class="bntHoverTips" title="' + windowText + '">课程信息</span>' +
            '<div class="catalog_name">' + tip(windowText) + '</div>' +
            '<a class="clicktitle">' + tip(windowText) + '</a>' +
            '<template>' + tip(windowText) + '</template>' +
            '<div class="chapter_item">' + tip(windowText) + '</div>' +
            '<div class="catalog_task"><script>' + windowText + '</script></div>')
    const result = await embedded(html)
    assert.equal(result.courseProgress, undefined)
    assert.deepEqual(result.sections.map(times), [missing])
    assert.deepEqual((await embedded(html + header(1, 2))).courseProgress, {completed: 1, total: 2})
})

test('开放窗口只属于对应知识点，嵌套目录、并列节点与重复入口不串节', async () => {
    const different = windowText.replace('23:30', '23:31')
    const sibling = '<li><div class="catalog_name"><a class="clicktitle" knowledgeid="4">第四节</a></div>' +
        tip(windowText) + '</li>'
    const result = await embedded(entry(1, entry(2, tip(windowText))) + entry(3) + sibling +
        entry(5, tip(windowText)) + entry(5, tip(windowText)) +
        entry(6, tip(windowText)) + entry(6, tip(different)) + entry(6, tip(windowText)) +
        entry(7, tip(windowText) + tip(different)) + entry(8, entry(9) + tip(windowText)))
    assert.deepEqual(result.sections.map(row => row.knowledgeId), ['1', '2', '3', '4', '5', '6', '7', '8', '9'])
    assert.deepEqual(result.sections.map(times),
        [missing, resultWindow, missing, resultWindow, resultWindow, missing, missing, resultWindow, missing])
})

test('开放时间要求完整年份、有效日历和递增区间，不据无年份提示、其他日期或截止字样推算', async () => {
    const rows = [
        '2027-02-29 00:00 至 2027-03-01 09:00', '2028-02-29 24:00 至 2028-03-02 10:00',
        '2026-12-31 23:60 至 2027-01-01 12:00', '2026-13-01 00:00 至 2027-01-01 00:00',
        '2026-01-01 00:00 至 2026-01-01 00:00', '2026-01-02 00:00 至 2026-01-01 00:00',
        '2026-01-01 00:00', '12-01 10:00 至 12-21 10:00', '2026-01-01 00:00 至 2026-01-02 00:00:01'
    ].map(value => '开放时间：' + value)
    rows.push('定时开放：12-01 10:00 至 12-21 10:00', windowText.replace('开放', '截止'),
        '标题' + windowText, windowText + '。' + windowText.replace('23:30', '23:31'))
    const invalid = rows.map((text, index) => entry(index + 1, tip(text))).join('')
    const valid = entry(101, tip('开放时间: 2028-02-29 00:00 至 2028-03-01 08:01'))
    const result = await embedded(invalid + valid)
    assert.equal(result.sections.length, rows.length + 1)
    for (const row of result.sections.slice(0, -1)) assert.deepEqual(times(row), missing)
    assert.deepEqual(times(result.sections.at(-1)), ['2028-02-28T16:00:00.000Z', '2028-03-01T00:01:00.000Z'])
})

const siblingName = id => '<div class="catalog_name"><a class="clicktitle" knowledgeid="' + id + '">小节 ' + id + '</a></div>'
const jobs = n => '<input class="knowledgeJobCount" type="hidden" value="' + n + '">'
const points = n => '<span class="catalog_points_yi">' + n + '</span>'

test('五个同级未开放知识点直接按目录计数，不发起卡片请求或误报缺页', async () => {
    const nodes = Array.from({length: 5}, (_, n) => '<li>' + siblingName(n + 1) +
        '<div class="catalog_task">' + jobs(2) + points(1) +
        '<span class="bntHoverTips">本章节暂未开放，不能查看。' + windowText + '</span></div></li>').join('')
    const {sections} = await embedded(nodes)
    assert.equal(sections.length, 5)
    for (const section of sections) {
        assert(section.locked && !section.allCompleted)
        assert.equal(section.minimumJobs, 2)
        assert.equal(section.pending, 1)
        assert.deepEqual(times(section), resultWindow)
    }
    let calls = 0
    const result = await readLearning(course, {url: finalCourseUrl, html: middle + nodes},
        async () => { calls++; throw new Error('未开放') }, () => {})
    assert.equal(calls, 0)
    assert.equal(result.knowledgeCount, 5)
    assert.equal(result.lockedCount, 5)
    assert.equal(result.warning, undefined)
    assert.deepEqual(result.incomplete, [])
})

test('连续的相邻任务标记仅属于前一小节，不跨越其他标题、子节或并列条目', async () => {
    const branch = '<li>' + siblingName(2) + jobs(4) + tip('2个待完成任务点') + '</li>'
    const nodes = entry(1, jobs(3) + points(1) + '<ul>' + branch + '</ul>') +
        '<li>' + siblingName(3) + siblingName(4) + tip('已完成所有任务点') + jobs(5) + '</li>' +
        '<li>' + siblingName(5) + '<div class="catalog_task" knowledgeid="6">' + jobs(7) +
        '<i class="icon_lock"></i></div></li>' +
        entry(7, '<div class="chapter_item">' + jobs(8) + points(6) + tip('未开放') + '</div>')
    const {sections} = await embedded(nodes)
    assert.deepEqual(sections.map(s => [s.knowledgeId, s.minimumJobs, s.pending, s.allCompleted, s.locked]), [
        ['1', 3, 1, false, false], ['2', 4, 2, false, false],
        ['3', 0, null, false, false], ['4', 5, null, true, false],
        ['5', 0, null, false, false], ['6', 7, null, false, true], ['7', 0, null, false, false]
    ])
})

test('只移除无独立入口的分组容器，保留可访问的父小节和样式折叠的真实条目', async () => {
    const nodes = '<li chapterid="9"><span>分组</span><ul><li>' + entry(10) + '</li></ul></li>' +
        '<li chapterid="11"><a class="clicktitle" href="#chapter">父节</a>' + jobs(1) +
        '<ul><li>' + siblingName(12) + tip('未开放') + '</li></ul></li>' +
        '<div style="display:none" aria-hidden="true">' + entry(13, entry(14)) + '</div>' +
        '<li chapterid="15"></li>'
    const {sections} = await embedded(nodes)
    assert.deepEqual(sections.map(s => s.knowledgeId), ['10', '11', '12', '13', '14', '15'])
    assert.equal(sections[1].knowledgeName, '父节')
    assert.equal(sections[1].minimumJobs, 1)
    assert(!sections[1].locked && sections[2].locked)
})

test('模板、脚本、样式和 noscript 不产生目录项、不覆盖真实状态，也不阻断目录请求', async () => {
    const inactive = ['template', 'script', 'style', 'noscript'].map(tag =>
        '<' + tag + '>' + entry(5) + '<span chapterid="9"></span><a onclick="toOld(\'999\',\'8\')"></a>' +
        '<div class="nodata">暂无章节</div>' + tip('未开放') + '</' + tag + '>').join('')
    const visible = await embedded(entry(1, inactive + jobs(2) + tip('已完成')))
    assert.deepEqual(visible.sections.map(s => [s.knowledgeId, s.minimumJobs, s.locked, s.allCompleted]),
        [['1', 2, false, true]])
    const requests = []
    const restored = await readSections(course, {url: finalCourseUrl, html: middle + inactive}, async url => {
        requests.push(url)
        return {url, html: inactive + entry(2)}
    })
    assert.deepEqual(requests, [chaptersUrl])
    assert.deepEqual(restored.sections.map(s => s.knowledgeId), ['2'])
})

test('分组外壳内的同级任务归到实际入口，父节自己的任务不被子节截走', async () => {
    const nodes = '<li chapterid="1">' + siblingName(2) + jobs(2) + tip('未开放') + '</li>' +
        '<li chapterid="3"><div class="chapter_item"><a class="clicktitle">父节</a>' + jobs(3) +
        '</div><ul><li>' + siblingName(4) + jobs(4) + '</li></ul></li>' +
        entry(5, entry(6) + jobs(5) + points(1) + tip('未开放')) +
        '<div hidden><span chapterid="7"></span></div>'
    const {sections} = await embedded(nodes)
    assert.deepEqual(sections.map(row => [row.knowledgeId, row.minimumJobs, row.pending, row.locked]),
        [['2', 2, null, true], ['3', 3, null, false], ['4', 4, null, false], ['5', 5, 1, true], ['6', 0, null, false]])
    assert.equal(sections[1].knowledgeName, '父节')
})
