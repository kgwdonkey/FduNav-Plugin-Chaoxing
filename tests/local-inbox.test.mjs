import assert from 'node:assert/strict'
import {test} from 'node:test'
import {localInbox} from '../src/local-inbox.ts'
import {isInboxRead, isInboxMuted} from '../src/model.ts'
import {matchCourses} from '../src/inbox-courses.ts'

const roster = [{courseId: '501', classId: '901', courseName: '大学生国家安全教育'}]
const message = {id: 'test-notice-1', title: '课程通知', sender: '测试教师', source: '大学生国家安全教育',
    courseName: '大学生国家安全教育', kind: 'course', sentAt: '2026-12-20T08:00:00Z',
    read: false, content: '请在周五前完成本章学习', summary: false}
const other = {...message, id: 'other', title: '校运动会', source: '体育教学部', courseName: undefined, kind: 'other'}

function store() {
    const regular = new Map(), vault = new Map()
    function access(map) {
        return {
            async get(key) {return structuredClone(map.get(key) ?? null)},
            async set(key, value) {map.set(key, structuredClone(value))},
            async delete(key) {map.delete(key)},
            async keys() {return [...map.keys()]}
        }
    }
    return {regular, vault, client: {storage: access(regular), secrets: access(vault)}}
}

test('拒收立即改变角标，重启后保留，恢复后未读状态不变', async () => {
    const {regular, vault, client} = store()
    const first = localInbox(client, 'profile-A')
    const {messages, courses} = matchCourses([message, other], roster)
    const count = async local => {
        const prefs = await local.preferences(courses)
        return messages.filter(item => !isInboxMuted(item, prefs) && !isInboxRead(item)).length
    }
    assert.equal(await count(first), 2)
    assert(await first.toggle(courses[0]))
    assert.equal(await count(first), 1)
    assert.equal(vault.size, 0)
    const raw = JSON.stringify([...regular])
    assert(!/安全教育|501:901|test-notice/.test(raw))
    const same = localInbox(client, 'profile-A')
    assert.equal(await count(same), 1)
    assert.equal(await count(localInbox(client, 'profile-B')), 2)
    assert.equal(await same.toggle(courses[0]), false)
    assert.equal(await count(same), 2)
})

test('只为主动点开的通知留存副本，普通缓存不含正文，平台已读不会退回', async () => {
    const {regular, vault, client} = store()
    const first = localInbox(client, 'profile-A')
    const initial = await first.merge([message, {...other, read: true}])
    assert.equal(vault.size, 0)
    assert.deepEqual(initial.map(isInboxRead), [false, true])
    await first.mark(message)
    await first.mark(message)
    assert.equal(vault.size, 1)
    assert(!/测试教师|周五|安全教育|test-notice/.test(JSON.stringify([...regular])))
    const same = localInbox(client, 'profile-A')
    const again = await same.merge([message, other])
    assert.deepEqual(again.map(isInboxRead), [true, true])
    assert.equal(again[0].read, false)
    const saved = await same.merge([])
    assert.equal(saved.length, 1)
    assert.equal(saved[0].localOnly, true)
    assert.equal(saved[0].content, message.content)
    assert.equal(saved[0].courseName, message.courseName)
    assert.deepEqual(await localInbox(client, 'profile-B').merge([]), [])
    await same.clear()
    assert.equal(regular.size, 0)
    assert.equal(vault.size, 0)
})

test('主动打开全文后升级本机摘要，平台后续仅返回摘要时仍留存全文', async () => {
    const {client, regular, vault} = store()
    const summary = {...message, content: '请在周五…', summary: true}
    const saved = localInbox(client, 'profile-A')
    await saved.mark(summary)
    await saved.merge([message])
    assert.equal((await saved.merge([]))[0].content, summary.content)
    await saved.mark(message)
    await saved.mark(summary)
    const [copy] = await localInbox(client, 'profile-A').merge([])
    assert.equal(copy.content, message.content)
    assert.equal(copy.summary, false)
    assert.equal(vault.size, 1)
    assert(!JSON.stringify([...regular]).includes('请在周五'))
})

test('缺少稳定账号时只在内存标记，不能借用别人的历史', async () => {
    const {regular, vault, client} = store()
    const guest = localInbox(client, '')
    await guest.mark(message)
    assert(isInboxRead((await guest.merge([message]))[0]))
    assert(!isInboxRead((await localInbox(client, '').merge([message]))[0]))
    assert.equal(regular.size + vault.size, 0)
})

test('安全存储不可用时仍持久保留已读状态，绝不转存明文', async () => {
    const {client, regular, vault} = store()
    client.secrets.set = async () => { throw new Error('offline') }
    const first = localInbox(client, 'profile-A')
    await first.mark(message)
    assert.equal(first.archiveFailed, true)
    assert.equal(vault.size, 0)
    assert(!JSON.stringify([...regular]).includes(message.content))
    assert(isInboxRead((await localInbox(client, 'profile-A').merge([message]))[0]))
})

test('枚举故障和单条解密故障可恢复，加载过的有效副本不重复解密', async () => {
    const {client, vault} = store()
    const first = localInbox(client, 'profile-A')
    await first.mark(message)
    await first.mark(other)
    const again = localInbox(client, 'profile-A')
    const {keys, get} = client.secrets
    client.secrets.keys = async () => { throw Error('locked') }
    assert.deepEqual(await again.merge([]), [])
    assert.equal(again.archiveFailed, true)
    client.secrets.keys = keys
    const [bad] = vault.keys()
    const requests = []
    client.secrets.get = async key => {
        requests.push(key)
        if (key===bad && requests.length===1) throw Error('locked')
        return get(key)
    }
    assert.equal((await again.merge([])).length, 1)
    assert.equal(again.archiveFailed, true)
    assert.equal((await again.merge([])).length, 2)
    assert.equal(again.archiveFailed, false)
    assert.equal(requests.length, 3)
    assert.equal(requests.at(-1), bad)
})
