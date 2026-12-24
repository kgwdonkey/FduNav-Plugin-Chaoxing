import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createRequestAlarm} from '../src/request-alarm.ts'

function replace(t, name, value) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, {value, configurable: true})
    t.after(() => {
        if (original) Object.defineProperty(globalThis, name, original)
        else delete globalThis[name]
    })
}

function fixture(t, failure) {
    const timers = new Map()
    const workers = []
    t.mock.method(globalThis, 'setTimeout', (run, ms) => {
        timers.set(run, ms)
        return run
    })
    t.mock.method(globalThis, 'clearTimeout', handle => timers.delete(handle))
    function tick(ms) {
        for (const [callback, remaining] of timers) {
            if (remaining <= ms) {
                timers.delete(callback)
                callback()
            } else timers.set(callback, remaining - ms)
        }
    }
    class MockWorker {
        messages = []
        closed = 0
        constructor(url, options) {
            this.url = url
            this.options = options
            workers.push(this)
            if (failure === 'constructor') throw new Error('blocked')
        }
        postMessage(value) {
            if (failure === 'send') throw new Error('send failed')
            this.messages.push(value)
        }
        terminate() { this.closed++ }
    }
    replace(t, 'Worker', failure === 'missing' ? undefined : MockWorker)
    const controller = new AbortController()
    return {wait: createRequestAlarm(controller.signal), controller, workers, timers, tick}
}

test('首次正时长等待才启动模块 Worker，只传序号和时长，乱序与迟到回包互不干扰', async t => {
    const {wait, controller, workers, timers, tick} = fixture(t)
    await wait(0)
    await assert.rejects(wait(NaN), RangeError)
    assert.equal(workers.length, 0)
    const first = wait(20.2), second = wait(45)
    assert.equal(workers.length, 1)
    const [worker] = workers
    assert.match(worker.url.pathname, /\/request-alarm\.worker\.ts$/)
    assert.deepEqual(worker.options, {type: 'module'})
    assert.deepEqual(worker.messages, [{id: 1, ms: 21}, {id: 2, ms: 45}])
    worker.onmessage({data: 2})
    await second
    assert.deepEqual([...timers.values()], [21])
    tick(21)
    await first
    const third = wait(10)
    worker.onmessage({data: 1})
    assert.equal(timers.size, 1)
    worker.onmessage({data: 3})
    await third
    assert.equal(timers.size, 0)
    controller.abort()
    assert.equal(worker.closed, 1)
})

for (const failure of ['missing', 'constructor', 'send', 'error', 'messageerror', 'invalid', 'silent']) {
    test('Worker 不可用时按原定时器继续等待：' + failure, async t => {
        const {wait, controller, workers, timers, tick} = fixture(t, failure)
        const first = wait(20), second = wait(30)
        tick(10)
        const [worker] = workers
        if (failure === 'error') {
            const event = new Event('error', {cancelable: true})
            worker.onerror(event)
            assert(event.defaultPrevented)
        } else if (failure === 'messageerror') worker.onmessageerror()
        else if (failure === 'invalid') worker.onmessage({data: {id: 1}})
        assert.deepEqual([...timers.values()], [10, 20])
        tick(10)
        await first
        assert.equal(timers.size, 1)
        const third = wait(2)
        tick(10)
        await Promise.all([second, third])
        assert.equal(timers.size, 0)
        assert.equal(workers.length, failure === 'missing' ? 0 : 1)
        if (worker && !['constructor', 'silent'].includes(failure)) assert.equal(worker.closed, 1)
        controller.abort()
    })
}

test('取消拒绝所有未完成的等待并终止 Worker，后续等待不复活', async t => {
    const {wait, controller, workers, timers} = fixture(t)
    const pending = Promise.allSettled([wait(50), wait(100), wait(200)])
    const reason = new DOMException('取消查询', 'AbortError')
    controller.abort(reason)
    const results = await pending
    assert(results.every(r => r.status === 'rejected' && r.reason === reason))
    assert.equal(timers.size, 0)
    assert.equal(workers[0].closed, 1)
    assert.equal(workers[0].onmessage, null)
    await assert.rejects(wait(1), reason)
    await assert.rejects(createRequestAlarm(controller.signal)(1), reason)
    assert.equal(workers.length, 1)
    assert.equal(timers.size, 0)
})

test('Worker 脚本只返回序号，不回显其他字段', async t => {
    const {tick, timers} = fixture(t)
    const replies = []
    replace(t, 'self', {postMessage: value => replies.push(value)})
    await import('../src/request-alarm.worker.ts')
    self.onmessage({data: {id: 0, ms: 12}})
    self.onmessage({data: {id: 3, ms: -2}})
    assert.equal(timers.size, 0)
    self.onmessage({data: {id: 9, ms: 40, extra: 'unused'}})
    tick(39)
    assert.deepEqual(replies, [])
    tick(1)
    assert.deepEqual(replies, [9])
})
