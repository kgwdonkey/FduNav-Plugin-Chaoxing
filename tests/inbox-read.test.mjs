import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createInboxReadStore} from '../src/inbox-read.ts'
import {isInboxRead} from '../src/model.ts'

function notice(id, read = false) {
    return {
        id, title: '同名通知', sender: '测试发件人', source: '课程名称', kind: 'course',
        sentAt: '2026-12-24T08:00:00.000Z', read, content: '测试正文', summary: false
    }
}

function memory() {
    const data = new Map()
    const calls = []
    const storage = {
        async get(key) {
            calls.push(['get', key])
            return structuredClone(data.get(key) ?? null)
        },
        async set(key, value) {
            calls.push(['set', key])
            await new Promise(resolve => setImmediate(resolve))
            data.set(key, structuredClone(value))
        },
        async delete(key) {
            calls.push(['delete', key])
            data.delete(key)
        }
    }
    return {storage, calls, data}
}

test('平台已读进入本地并集，列表刷新和重新登录保留读态，不篡改平台状态', async () => {
    const {storage, data, calls} = memory()
    const store = createInboxReadStore(storage, 'guest.example')
    const fresh = [notice('first', true), notice('second'), notice('third', null)]
    const before = structuredClone(fresh)
    const initial = await store.merge(fresh)
    assert.deepEqual(initial.map(isInboxRead), [true, false, false])
    assert.equal(initial[0].localRead, false)
    assert.deepEqual(fresh, before)
    await store.mark(initial[1])
    await store.mark(initial[1])
    await store.merge([])
    await store.merge([notice('second', true)])
    assert.equal(data.size, 1)
    assert.equal(calls.filter(([operation]) => operation === 'set').length, 2)
    const restored = createInboxReadStore(storage, 'guest.example')
    const messages = await restored.merge([notice('first', null), notice('second'), notice('third')])
    assert.deepEqual(messages.map(item => item.read), [null, false, false])
    assert.deepEqual(messages.map(item => item.localRead), [true, true, false])
    const [updated] = await restored.merge([{...notice('first', true), title: '更新后的标题'}])
    assert.equal(updated.read, true)
    assert.equal(updated.localRead, false)
})

test('只保存隔离后的 SHA-256 摘要，不持久化原文、时间、姓名、账号作用域和通知标识', async () => {
    const {storage, data} = memory()
    const item = notice('fixture-id-001')
    const a = 'guest.' + 'account-example-'.repeat(12)
    const b = 'signed-in.example'
    await createInboxReadStore(storage, a).mark(item)
    await createInboxReadStore(storage, b).mark(item)
    assert.equal(data.size, 2)
    for (const [key, hashes] of data) {
        assert.match(key, /^inbox\.read\.v1\.[0-9a-f]{64}$/)
        assert.equal(hashes.length, 1)
        assert.match(hashes[0], /^[0-9a-f]{64}$/)
    }
    const [one, two] = [...data.values()]
    assert.notEqual(one[0], two[0])
    const serialized = JSON.stringify([...data])
    for (const text of [a, b, item.title, item.id, item.sender, item.source, item.sentAt, item.content]) {
        assert.equal(serialized.includes(text), false)
    }
})

test('不同宿主及学习通账号按作用域隔离，不借用其他账号传入的本地读态', async () => {
    const {storage, data, calls} = memory()
    const first = createInboxReadStore(storage, 'guest.one')
    await first.mark(notice('shared'))
    const [old] = await first.merge([notice('shared')])
    const [previousKey] = data.keys()
    calls.length = 0
    for (const scope of ['guest.two', 'user.one']) {
        const other = createInboxReadStore(storage, scope)
        const [same] = await other.merge([old])
        assert.equal(isInboxRead(same), false)
        await other.mark(same)
        await other.clear()
    }
    assert(calls.every(([, key]) => key !== previousKey))
    const [restored] = await createInboxReadStore(storage, 'guest.one').merge([notice('shared')])
    assert(isInboxRead(restored))
})

test('没有账号依据时仅读写本次实例的内存，重复登录不共享', async () => {
    const {storage, calls} = memory()
    const temp = createInboxReadStore(storage, '')
    await temp.mark(notice('a'))
    await temp.merge([notice('b', true)])
    const items = [notice('a'), notice('b')]
    assert.deepEqual((await temp.merge(items)).map(isInboxRead), [true, true])
    assert.deepEqual((await createInboxReadStore(storage, '').merge(items)).map(isInboxRead), [false, false])
    await temp.clear()
    assert.deepEqual((await temp.merge(items)).map(isInboxRead), [false, false])
    assert.deepEqual(calls, [])
})

test('快速标记与刷新按发起顺序合并，排队中的清除操作不被较早的写入覆盖', async () => {
    const {storage, data, calls} = memory()
    const store = createInboxReadStore(storage, 'owner')
    const local = Array.from({length: 30}, (_, i) => notice('item-' + i))
    const remote = notice('only-remote')
    const pending = local.map(item => store.mark(item))
    pending.push(store.merge([{...remote, read: true}]), store.mark(local[0]))
    const all = [...local, remote]
    const refreshed = store.merge(all)
    await Promise.all(pending)
    assert((await refreshed).every(isInboxRead))
    assert.equal(calls.filter(([operation]) => operation === 'get').length, 1)
    assert((await createInboxReadStore(storage, 'owner').merge(all)).every(isInboxRead))
    await Promise.all([store.mark(notice('last')), store.clear(), store.mark(notice('next'))])
    assert.equal([...data.values()][0].length, 1)
    const result = await createInboxReadStore(storage, 'owner').merge([notice('last'), notice('next')])
    assert.deepEqual(result.map(isInboxRead), [false, true])
})

test('失败写入可以重试，清空失败不丢原读态，损坏的存储无需先读取即可清除', async () => {
    const {storage, data} = memory()
    const store = createInboxReadStore(storage, 'reader')
    const item = notice('test')
    const original = {...storage}
    storage.set = async () => { throw new Error('存储已满') }
    await assert.rejects(store.mark(item), /存储已满/)
    assert.equal((await store.merge([item]))[0].localRead, false)
    storage.set = original.set
    await store.mark(item)
    storage.delete = async () => { throw new Error('删除失败') }
    await assert.rejects(store.clear(), /删除失败/)
    assert.equal((await store.merge([item]))[0].localRead, true)
    storage.delete = original.delete
    const [key] = data.keys()
    data.set(key, ['not-a-hash'])
    const corrupt = createInboxReadStore(storage, 'reader')
    await assert.rejects(corrupt.merge([item]), /损坏/)
    assert.deepEqual(data.get(key), ['not-a-hash'])
    await corrupt.clear()
    assert.equal(data.size, 0)
    await assert.rejects(corrupt.mark(notice('')), /缺少通知标识/)
})
