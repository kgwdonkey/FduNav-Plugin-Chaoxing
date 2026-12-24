import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readSemester} from '../src/reader.ts'
import {studyCache} from '../src/study-cache.ts'
import {catalogUrl} from '../src/parser.ts'
import * as fixture from './fixtures.mjs'

const quizId = n => 'work-a' + n.toString(16).padStart(31, '0')
const sectionId = n => 1000 + n
const relation = n => 9000 + n

function paginate(pages, first, rows, limit = 16) {
    const count = Math.ceil(rows.length / limit)
    for (let n = 1; n <= count; n++) {
        const url = new URL(first)
        if (first === fixture.quizStatsUrl) url.searchParams.set('pageSize','200')
        url.searchParams.set('page', String(n))
        const results = rows.slice((n - 1) * limit, n * limit)
        pages.set(url.href, JSON.stringify({data: {results, pageInfo: {totalPage: count}}}))
    }
}

function largeCourse(refreshed, limit) {
    const pages = new Map([
        [catalogUrl, fixture.catalog], [fixture.courseUrl, null],
        [fixture.finalCourseUrl, fixture.fullCourse + '<input id="userId" value="12345">'],
        [fixture.modernUrl, fixture.empty], [fixture.examUrl, fixture.examList],
        [fixture.statsUrl, fixture.studyPages.get(fixture.statsUrl)]
    ])
    const directory = []
    const tasks = []
    const quizzes = []
    for (let n = 1; n <= 340; n++) {
        const chapterId = sectionId(n)
        const cards = []
        if (n <= 201) {
            const jobId = 'video-' + n
            cards.push({type: 'video', job: true, jobid: jobId, property: {name: '视频 ' + n},
                ...(n === 1 ? {} : {isPassed: n !== 17})})
            tasks.push({chapterId, jobId, type: '视频', status0: n === 17 ? -1 : 1})
        }
        if (n >= 162) {
            const jobId = quizId(n)
            cards.push({type: 'workid', jobid: n % 2 ? jobId : '', property: {_jobid: jobId, title: '小测 ' + n},
                isPassed: false, ...(n >= 163 && n <= 165 ? {job: true} : {})})
            if (n >= 164) {
                const done = n !== 164 && (n !== 340 || refreshed)
                const workId = relation(n)
                tasks.push({type: '章节测验', chapterId, jobId, workRelationId: workId,
                    status0: done ? 1 : -1, status: done ? '已完成' : '未完成',
                    ...(n === 166 ? {workScore: {score: 35, fullScore: 40, status: 1, allowScore: 1}} : {})})
                quizzes.push({chapterId, workId, statusStr: done ? '已完成' : '待重做', fullScore: 40,
                    actualScore: done ? n === 165 ? 36 : n === 166 ? 35 : n === 167 ? 0 : n % 41 : 0,
                    ...(n === 166 ? {allowScore: 0, scoreStr: '不公开'} : {})})
            }
        }
        const badge = [17, 163, 165].includes(n) ? '<span class="bntHoverTips">1个待完成任务点</span>' :
            n === 162 ? '<span class="bntHoverTips">已完成</span>' : '<i class="catalog_state icon_yiwanc"></i>'
        const count = n <= 165 ? '<input class="knowledgeJobCount" value="' + cards.length + '">' : ''
        directory.push('<div class="chapter_item" id="cur' + chapterId + '"><a class="clicktitle">知识点 ' +
            n + '</a>' + count + '<span class="catalog_task">' + badge + '</span></div>')
        if (!refreshed) cards.forEach((card, index) => {
            pages.set(fixture.cardUrl(chapterId, index), '<input id="cardcount" value="' + cards.length + '">' +
                fixture.cards([card]))
        })
    }
    directory.splice(200, 0, '<div class="chapter_item locked" id="cur1341"><span class="bntHoverTips">未开放</span></div>')
    pages.set(fixture.chaptersUrl, '<div class="chapter_unit"><h2>大课</h2>' + directory.join('') + '</div>')
    paginate(pages, fixture.taskStatsUrl, tasks.reverse().map(row => ({id: row.chapterId, list: [row]})))
    paginate(pages, fixture.quizStatsUrl, [{title: '章节分组'}, ...quizzes], limit)
    return pages
}

async function sync(storage, refreshed, limit = 16) {
    const pages = largeCourse(refreshed, limit)
    const cache = studyCache(storage, 'same-student')
    const calls = []
    const batches = []
    let preview
    let rawRows
    let confirmedBeforeEnd = false
    let previewCount = 0
    let active = 0
    let peak = 0
    const net = {async fetch(request) {
        calls.push(request)
        peak = Math.max(peak, ++active)
        await new Promise(resolve => setImmediate(resolve))
        active--
        if (request.url === fixture.courseUrl) {
            return {ok: false, status: 302, headers: {location: fixture.finalCourseUrl}, body: ''}
        }
        return {ok: true, status: 200, headers: {}, body: pages.get(request.url)}
    }}
    const options = {
        delay: async () => {},
        previous: async (course, semester) => {
            const saved = await cache.previous(course, semester)
            assert.equal(saved.length, refreshed ? 340 : 0)
            return saved
        },
        async save(course, semester, sections) {
            rawRows = sections.flatMap(section => section.items)
            await cache.save(course, semester, sections)
        },
        preview(items, count) {
            previewCount++
            if (count < 341 && items.some(item => item.kind === 'quiz' && !item.bySection && item.status !== 'unknown')) {
                confirmedBeforeEnd = true
            }
            if (count === 341) preview = items
        }
    }
    for await (const batch of readSemester(net, 'synthetic', new AbortController().signal, () => {}, options)) {
        batches.push(batch)
    }
    assert.deepEqual(batches.map(row => row.kind), ['homework', 'exam', 'learning'])
    assert.equal(batches.find(batch => batch.warning)?.warning, undefined)
    assert.equal(calls.length, (refreshed ? 43 : 423) - (limit === 200 ? 11 : 0))
    assert(peak <= 6)
    assert(calls.every(req => req.sessionId === 'synthetic' && req.method === 'GET' && !req.body && !req.headers))
    assert.deepEqual(calls.map(req => req.url).sort(), [...pages.keys()].sort())
    const learning = batches[2]
    assert.equal(learning.knowledgeCount, 341)
    assert.equal(learning.cardQueries,refreshed ? 0 : 380)
    assert.equal(learning.reusedCount,refreshed ? 340 : 0)
    assert.equal(learning.lockedCount, 1)
    assert.equal(learning.learning.length, 380)
    assert.equal(preview.length, 380)
    if (refreshed) assert.equal(previewCount, 2)
    else {
        assert.equal(confirmedBeforeEnd, true)
        assert.equal(preview.find(item => item.id === quizId(164)).status, 'incomplete')
        assert.equal(preview.find(item => item.id === quizId(165)).status, 'completed')
        assert.equal(preview.find(item => item.id === quizId(166)).score ?? null, null)
    }
    assert.match(learning.statsSummary, /^任务点明细 378 条 · 测验统计 177 条 · 补全 176 项状态$/)
    return {rows: learning.learning, rawRows}
}

test('341 个知识点的首次及缓存刷新，平台将测验限制为每页 16 条仍可完整核对状态和成绩', async () => {
    const data = new Map()
    const storage = {
        async get(key) { return structuredClone(data.get(key) ?? null) },
        async set(key, value) { data.set(key, structuredClone(value)) }
    }
    for (const refreshed of [false, true]) {
        const {rows, rawRows} = await sync(storage, refreshed)
        const videos = rows.filter(row => row.kind === 'video')
        const quizzes = rows.filter(row => row.kind === 'quiz')
        assert.equal(videos.length, 201)
        assert.equal(quizzes.length, 179)
        for (const n of [162, 163, 164, 165]) {
            const before = rawRows.find(item => item.id === quizId(n))
            assert.equal(before.bySection, true)
            assert.equal(before.status, n % 2 ? 'incomplete' : 'completed')
        }
        for (const [i, video] of videos.entries()) {
            assert.equal(video.id, 'video-' + (i + 1))
            assert.equal(video.knowledgeId, String(sectionId(i + 1)))
            assert.equal(video.status, i === 16 ? 'incomplete' : 'completed')
        }
        for (const [i, quiz] of quizzes.entries()) {
            const n = 162 + i
            const incomplete = n === 163 || n === 164 || (!refreshed && n === 340)
            assert.equal(quiz.id, quizId(n))
            assert.equal(quiz.knowledgeId, String(sectionId(n)))
            assert.equal(quiz.status, incomplete ? 'incomplete' : 'completed', '小测 ' + n)
            assert.equal(!!quiz.bySection, n <= 163)
            if (incomplete) assert(!quiz.sectionComplete)
            assert.equal(quiz.maxScore ?? null, n <= 163 ? null : '40')
            const score = n <= 164 || n === 166 || incomplete ? null : n === 165 ? '36' : n === 167 ? '0' : String(n % 41)
            assert.equal(quiz.score ?? null, score, '小测 ' + n)
        }
        assert.equal(quizzes.find(row => row.id === quizId(166)).scoreHidden, true)
    }
})

test('大课测验支持 200 条一页时，首次少 11 次请求，二次刷新结果与 16 条分页逐项相同', async () => {
    const storage = () => {
        const data = new Map()
        return {
            async get(key) {return structuredClone(data.get(key) ?? null)},
            async set(key, value) {data.set(key, structuredClone(value))}
        }
    }
    const small = storage(), large = storage()
    for (const refreshed of [false, true]) {
        const baseline = await sync(small, refreshed)
        const batch = await sync(large, refreshed, 200)
        assert.deepEqual(batch.rows, baseline.rows)
        assert.deepEqual(batch.rawRows, baseline.rawRows)
    }
})
