import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parseScore, scoreLabel} from '../src/scores.ts'
import {gradeMaximum, gradeUrl} from '../src/parser.ts'
import {readSemester} from '../src/reader.ts'
import * as page from './fixtures.mjs'

test('得分和满分合并，保留真实的零分、小数，单独显示未知，不补 100', () => {
    for (const text of ['36分/40分', '得分：36.00 ／ 40', '36分（满分40分）', '成绩 36分，总分 40 分']) {
        assert.equal(scoreLabel({score: text}), '36分 / 40分')
    }
    assert.equal(scoreLabel({score: '0.0分', maxScore: '40'}), '0分 / 40分')
    assert.equal(scoreLabel({score: '8.25分'}), '8.25分 / 满分未知')
    assert.equal(scoreLabel({maxScore: '满分：40'}), '满分 40分')
    assert.equal(scoreLabel({score: '优秀'}), '优秀')
    for (const unrelated of ['共 40 题', '共 40 分钟', '剩余 10 分钟', '总分 80%', '作答于2026/12/24', '第36次']) {
        assert.deepEqual(parseScore(unrelated), {score: null, maxScore: null})
    }
})

const result = {id: '302', status: 'completed', courseId: '101', classId: '201'}
const address = 'https://mooc1.chaoxing.com/mooc2/work/task?workId=302'

test('已批阅作业概览只读取本次作业满分，不把题量或题内分值当作满分', () => {
    assert.equal(gradeMaximum('<div class="hpInfo">共20题，满分 40.00 分</div>', result), '40')
    assert.equal(gradeMaximum('<div class="hpInfo">共20题</div><div>分值：4分</div>', result), null)
    assert.equal(gradeMaximum('<input id="workId" value="301"><div class="hpInfo">满分40</div>', result), null)
    assert.equal(gradeUrl(address, result), address)
    assert.throws(() => gradeUrl(address, {...result, status: 'pending'}))
    for (const url of [page.detail, address + '&classId=202', address + '&redo=1', address.replace('/task', '/submit')]) {
        assert.throws(() => gradeUrl(url, result))
    }
})

test('仅为缺少满分的已评分作业补查概览，不跟随跨作业或答题跳转', async () => {
    async function check(details) {
        const calls = []
        const net = {async fetch({url, method}) {
            assert.equal(method, 'GET')
            calls.push(url)
            if (url === address) return details
            const pages = new Map([
                ['https://fycourse.fanya.chaoxing.com/courselist/study?v=1', page.catalog],
                [page.courseUrl, page.course],
                [page.modernUrl, page.modern],
                [page.legacyUrl, page.legacy.replace('<span class="maxScore">100</span>', '').replace('>92<', '>36分<')]
            ])
            assert(pages.has(url))
            return {ok: true, status: 200, body: pages.get(url)}
        }}
        const flow = readSemester(net, 'isolated', new AbortController().signal, () => {}, {delay: async () => {}})
        const {value} = await flow.next()
        assert.deepEqual(calls.slice(4), [address])
        assert(!calls.includes(page.detail))
        return scoreLabel(value.items[1])
    }
    assert.equal(await check({ok: true, status: 200, body: '<div class="hpInfo">满分：40</div>'}), '36分 / 40分')
    for (const location of [page.detail, address.replace('task', 'answer')]) {
        assert.equal(await check({status: 302, headers: {location}}), '36分 / 满分未知')
    }
    assert.equal(await check({status: 404}), '36分 / 满分未知')
})
