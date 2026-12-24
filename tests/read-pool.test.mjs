import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {createReadPool} from '../src/read-pool.ts'

test('不等待前一个请求返回，六个名额填满后排队，取消和异常均不阻塞后续请求', async () => {
    const lifetime = new AbortController()
    const nested = new AbortController()
    const run = createReadPool(lifetime.signal, async () => {})
    const started = []
    const sends = Array.from({length: 10}, () => Promise.withResolvers())
    const results = Promise.allSettled(sends.map((entry, n) => run(n === 6 ? nested.signal : lifetime.signal, () => {
        started.push(n)
        return entry.promise
    })))
    await nextTurn()
    assert.deepEqual(started, [0, 1, 2, 3, 4, 5])
    nested.abort()
    sends[4].reject(new Error('合成异常'))
    sends[2].resolve()
    await nextTurn()
    assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 7, 8])
    lifetime.abort()
    for (const entry of sends) entry.resolve()
    const list = await results
    assert.equal(list[4].reason.message, '合成异常')
    assert.equal(list[6].reason, nested.signal.reason)
    assert.equal(list[9].reason, lifetime.signal.reason)
    assert(!started.includes(9))
})

test('任意滚动一秒内最多启动六次，后台唤醒后不追补错过的名额', async t => {
    let now = 0
    const timers = new Map()
    t.mock.method(performance, 'now', () => now)
    t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
        timers.set(callback, now + ms)
        return callback
    })
    t.mock.method(globalThis, 'clearTimeout', key => timers.delete(key))
    async function advance(time) {
        now = time
        for (const [key, due] of timers) if (due <= time) key()
        await nextTurn()
    }
    const lifetime = new AbortController()
    const run = createReadPool(lifetime.signal)
    const starts = []
    const read = () => run(lifetime.signal, async () => starts.push(now))
    await Promise.all(Array.from({length: 3}, read))
    await advance(100)
    const results = Promise.allSettled(Array.from({length: 16}, read))
    await advance(999)
    assert.deepEqual(starts, [0, 0, 0, 100, 100, 100])
    await advance(1000)
    assert.deepEqual(starts.slice(6), [1000, 1000, 1000])
    await advance(5000)
    assert.deepEqual(starts.slice(9), [5000, 5000, 5000, 5000, 5000, 5000])
    lifetime.abort()
    assert.equal((await results).filter(item => item.status === 'rejected').length, 4)
    assert.equal(timers.size, 0)
})
