import assert from 'node:assert/strict'
import {test} from 'node:test'
import {inboxPages, readInbox} from '../src/inbox.ts'
import {ReadInterrupted} from '../src/model.ts'

const inbox = 'https://notice.chaoxing.com/mobile/notice/getNoticeList'
const other = 'https://notice.chaoxing.com/apis/other/getNoticeList'
const first = inbox + '?type=2'
const fallback = other + '?type=2&crossOrigin=true&pageSize=50'
const entry = {idCode: 'fixture-01', title: '[课程通知] 调课', courseName: '复变函数', createrName: '测试教师',
    isread: 0, insertTime: '2027-01-03 08:30:00', content: '<p>请查看课程安排。</p>'}
const mobile = (list, options = {}) => ({status: true, notices: {list, ...options}})

async function collect(...pages) {
    const urls = []
    const progress = []
    const result = await readInbox(async url => {
        urls.push(url)
        const page = pages.shift()
        if (page instanceof Error) throw page
        return {url, html: JSON.stringify(page)}
    }, page => progress.push(page))
    return {...result, urls, progress}
}

test('收件箱只读列表合并置顶、紧急和普通通知，按 idCode 去重并保留原有阅读状态', async () => {
    assert.deepEqual(inboxPages, [inbox, other])
    const urgent = {id: 2, sourceType: 12, isread: '1', senderName: '教务', sourceName: '通知中心', content: '考试安排'}
    const result = await collect({
        ...mobile([entry, urgent, {uuid: 'c', title: '校园消息'}], {lastPage: 1, lastGetId: 'unused'}),
        topNotices: [entry], urgentNotices: [entry, urgent]
    })
    assert.deepEqual(result.urls, [first])
    assert.deepEqual(result.progress, [1])
    assert.equal(result.warning, undefined)
    assert.deepEqual(result.messages.map(item => item.id), ['fixture-01', '2', 'c'])
    assert.deepEqual(result.messages[0], {
        id: 'fixture-01', title: '[课程通知] 调课', sender: '测试教师', source: '复变函数', courseName: '复变函数',
        kind: 'course', sentAt: '2027-01-03T00:30:00.000Z', read: false, content: '请查看课程安排。', summary: false
    })
    assert.equal(result.messages[1].kind, 'exam')
    assert.equal(result.messages[1].read, true)
    assert.equal(result.messages[2].kind, 'other')
    assert.equal(result.messages[2].read, null)
    assert.equal(result.messages[2].sender, '')
})

test('只显示列表已有纯文本，不加载图片、附件、详情、跳转地址或可执行内容', async () => {
    const item = {
        ...entry, sourceUrl: 'https://secret.invalid/receipt', attachment: '[{"content":"secret"}]',
        title: '<b>课堂提醒</b><img src="https://secret.invalid">',
        content: '<p>请阅读<br>材料<a href="https://secret.invalid">说明</a>。</p>' +
            '<div>下周交。</div><script>secret</script><style>secret</style>' +
            '<iframe src="https://secret.invalid">secret</iframe><span hidden>secret</span>' +
            '&lt;script&gt;secret&lt;/script&gt;https://secret.invalid/notice?enc=secret，' +
            'chaoxing://notice?token=secret /notice?cpi=secret&amp;id=3 enc=secret'
    }
    const {messages, urls} = await collect(mobile([item, {id: 2, attachment: item.attachment}]))
    assert.deepEqual(urls, [first])
    assert.equal(messages[0].title, '课堂提醒')
    assert.match(messages[0].content, /请阅读\n材料说明。\n下周交。/)
    assert.equal(messages[1].content, '')
    assert.equal(messages[1].summary, true)
    assert.doesNotMatch(JSON.stringify(messages), /secret|<|>|chaoxing:|https:|enc=/)
})

test('置顶通知缺正文时从同一列表的重复项补全，不读取通知详情', async () => {
    const pinned = {...entry, content: null}
    const page = {status: 'true', topNotices: [pinned], notices: {lastPage: 0, lastGetId: 'page2'}}
    const result = await collect(page, mobile([entry, {id: 3, title: '其他'}], {lastPage: 1}))
    assert.equal(result.messages.length, 2)
    assert.equal(result.messages[0].content, '请查看课程安排。')
    assert.equal(result.messages[0].summary, false)
    assert.deepEqual(result.urls, [first, first + '&lastValue=page2&isProcess=&tag='])
    const onlyUrgent = await collect({status: true, urgentNotices: [entry]})
    assert.equal(onlyUrgent.messages[0].id, entry.idCode)
})

test('同一通知跨置顶、紧急和翻页重复时，任意一次已读优先于未读和未知', async () => {
    const result = await collect({
        topNotices: [entry, {id: 2, isread: '1'}, {uuid: 'third'}],
        urgentNotices: [{...entry, isread: true}, {id: 2, isread: false}],
        ...mobile([entry, {id: 2}, {uuid: 'third', isread: 0}, {id: 4, isread: false}], {lastGetId: 'more'})
    }, mobile([{id: 4, isread: 'true'}, {uuid: 'third'}, {id: 5}], {lastPage: 1}))
    assert.deepEqual(result.messages.map(item => [item.id, item.read]), [
        ['fixture-01', true], ['2', true], ['third', false], ['4', true], ['5', null]
    ])
    assert.deepEqual(result.urls, [first, first + '&lastValue=more&isProcess=&tag='])
})

test('翻页只使用本轮上页游标，兼容时间戳和布尔阅读状态，未知来源不猜作教师', async () => {
    const cursor = 'older+page=='
    const result = await collect(mobile([
        {id: 1, title: '活动', sourceType: '2', insertTime: 1704067200, isread: '0'},
        {id: 2, title: '作业', sourceType: 14, insertTime: '1704067200000', isread: true}
    ], {lastPage: 0, lastGetId: cursor}), mobile([
        {id: 2}, {id: 3, sourceType: '1000', noticeTitle: '信件', isread: false, insertTime: '2024-01-01T00:00:00Z',
            extendParam: {noticePropertyDictMap: {category: [{valueName: '教务通知'}]}}},
        {id: 4, title: '【课程通知】上课', groupName: '课程群', createTime: '2027-02-29 13:00'}
    ], {lastPage: '1', lastGetId: 'stop'}))
    assert.deepEqual(result.urls, [first, first + '&lastValue=older%2Bpage%3D%3D&isProcess=&tag='])
    assert.deepEqual(result.progress, [1, 2])
    assert.deepEqual(result.messages.map(m => m.kind), ['activity', 'homework', 'other', 'course'])
    assert.deepEqual(result.messages.map(m => m.read), [false, true, false, null])
    assert.deepEqual(result.messages.map(m => m.sentAt), [...Array(3).fill('2024-01-01T00:00:00.000Z'), null])
    assert.equal(result.messages[2].source, '教务通知')
    assert.deepEqual((await collect(mobile([]))).urls, [first])
})

test('仅首页非致命失败后读取有独立游标的通知摘要，不显示为全文', async () => {
    const result = await collect({status: false, msg: 'secret'},
        {result: '1', data: {notices: {list: [{id: 5, content: '已截断', sendTime: '2027-01-04 08:15'}], lastGetId: 8}}},
        {result: 1, data: {notices: {list: [{uuid: 'six', rtf_content: '<b>摘要</b>'}], lastPage: true}}})
    assert.deepEqual(result.urls, [first, fallback, fallback + '&lastGetId=8'])
    assert.deepEqual(result.progress, [1, 2])
    assert(result.messages.every(m => m.summary))
    assert.equal(result.messages[0].sentAt, '2027-01-04T00:15:00.000Z')
    assert.equal(result.messages[1].content, '摘要')
    assert.match(result.warning, /摘要/)
    assert.doesNotMatch(result.warning, /secret/)
})

test('分页重复、无效标识或后续失败时提示不完整并保留已取得的通知', async () => {
    const page = mobile([entry], {lastPage: 0, lastGetId: 'repeat'})
    const cycle = await collect(page, mobile([{id: 2}], {lastGetId: 'repeat'}))
    assert.equal(cycle.urls.length, 2)
    assert.match(cycle.warning, /翻页/)
    const partial = await collect(page, new Error('secret'))
    assert.deepEqual(partial.urls, [first, first + '&lastValue=repeat&isProcess=&tag='])
    assert.equal(partial.messages.length, 1)
    assert.match(partial.warning, /后续/)
    assert.doesNotMatch(partial.warning, /secret/)
    const bad = await collect(mobile([null, entry], {lastPage: 0, lastGetId: 'x&next=secret'}))
    assert.equal(bad.messages.length, 1)
    assert.match(bad.warning, /标识/)
    assert.match(bad.warning, /翻页/)
    assert.deepEqual(bad.urls, [first])
})

test('与官方翻页逻辑一致，后续页成功但无列表为自然末页，失败和格式异常仍提示', async () => {
    const previous = mobile([entry], {lastGetId: 'older'})
    for (const end of [{status: true}, {status: 1, notices: {}}, {status: true, notices: {list: null}}]) {
        const result = await collect(previous, end)
        assert.equal(result.messages.length, 1)
        assert.equal(result.urls.length, 2)
        assert.equal(result.warning, undefined)
    }
    for (const bad of [{status: false}, {status: true, notices: {list: 'invalid'}}, {status: true, notices: 'invalid'}]) {
        const result = await collect(previous, bad)
        assert.match(result.warning, /后续/)
    }
})

test('近期窗口限制请求和消息数，确实还有更早记录才提示截断', async () => {
    const pages = Array.from({length: 7}, (_, i) => mobile([{id: i + 1}], {lastPage: 0, lastGetId: i + 2}))
    const recent = await collect(...pages)
    assert.equal(recent.urls.length, 5)
    assert.equal(recent.messages.length, 5)
    assert.match(recent.warning, /更早/)
    const numerous = await collect(mobile(Array.from({length: 253}, (_, i) => ({id: i + 1})), {lastPage: 1}))
    assert.equal(numerous.messages.length, 250)
    assert.match(numerous.warning, /250/)
})

test('登录失效或主动取消立即终止，无效响应或跳转不泄露正文和地址', async () => {
    for (const fatal of [new ReadInterrupted('会话失效'), new DOMException('取消', 'AbortError')]) {
        await assert.rejects(collect(fatal, mobile([])), error => error === fatal)
        await assert.rejects(collect(mobile([entry], {lastGetId: 3}), fatal), error => error === fatal)
    }
    for (const html of ['<form>secret</form>', '{"status":true}', '{"status":true,"topNotices":"invalid"}',
        '{"result":0,"msg":"secret"}']) {
        await assert.rejects(readInbox(async url => ({url, html}), () => {}), {message: '暂时无法读取学习通收件箱。'})
    }
    await assert.rejects(readInbox(async () => ({url: 'https://secret.invalid', html: JSON.stringify(mobile([entry]))}),
        () => {}), {message: '暂时无法读取学习通收件箱。'})
})
