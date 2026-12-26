import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {activate} from '../src/backend.ts'
import {updates} from '../src/updates.ts'
import {commands} from '../src/commands.ts'
import {bounded, services} from '../src/services.ts'
import {controller} from '../src/controller.ts'
import {authorize, consume} from '../src/tickets.ts'

function pending(t) {
    const timers = new Map()
    const calls = [], states = [], errors = []
    t.mock.method(globalThis, 'setTimeout', (run, ms) => {
        timers.set(run, ms)
        return run
    })
    t.mock.method(globalThis, 'clearTimeout', handle => timers.delete(handle))
    const ui = updates((name, value) => {
        const call = Promise.withResolvers()
        calls.push({name, value, ...call})
        return call.promise
    }, state => states.push(state), () => errors.push('offline'))
    function tick() {
        const run = timers.keys().next().value
        assert.ok(timers.delete(run))
        run()
    }
    return {ui, timers, calls, states, errors, tick}
}

test('前台合并连续焦点事件，迟到的错误不能清除新任务的轮询', async t => {
    const {ui, timers, calls, states, errors, tick} = pending(t)
    ui.resume()
    ui.resume()
    assert.equal(calls.length, 1)
    const login = ui.send('login')
    calls[1].resolve({revision:2,state:{busy:'login'}})
    await login
    calls[0].reject(Error('late'))
    await nextTurn()
    assert.equal(errors.length, 0)
    assert.deepEqual([...timers.values()], [250])
    tick()
    assert.equal(calls[2].name, 'poll')
    assert.equal(calls[2].value, 2)
    calls[2].resolve({revision:3,state:{busy:null}})
    await nextTurn()
    assert.deepEqual(states.map(state => state.busy), ['login', null])
    assert.equal(timers.size, 0)
})

test('写操作失联只重读状态，三次重试后停止，关闭页面丢弃在途返回', async t => {
    const {ui, timers, calls, states, errors, tick} = pending(t)
    const task = ui.send('syncTodos')
    calls[0].reject(Error('offline'))
    await task
    for (let i = 1; i <= 3; i++) {
        assert.deepEqual([...timers.values()], [1000 * i])
        tick()
        assert.equal(calls[i].name, 'poll')
        assert.equal(calls[i].value, -1)
        calls[i].reject(Error('offline'))
        await nextTurn()
    }
    assert.equal(timers.size, 0)
    assert.equal(errors.length, 4)
    ui.resume()
    ui.stop()
    calls[4].resolve({revision:2,state:{busy:'read'}})
    await nextTurn()
    assert.deepEqual(states, [])
    assert.equal(timers.size, 0)
})

test('后台重建后的完整轮询先恢复账号，再按新修订号返回', async () => {
    let reads = 0
    const client = {call:async () => {
        reads++
        return {ok:true,data:{username:null,status:'signed-out'}}
    }}
    const app = commands(client)
    const state = await app.invoke('poll', -1)
    assert.ok(reads >= 2)
    assert.equal(state.state.connected, false)
    assert.equal(await app.invoke('poll', state.revision), null)
    app.dispose()
})

test('API 1 同源页面凭据一次有效，超时、伪造和传输失败后均不可重用', async t => {
    let now = 0
    t.mock.method(Date, 'now', () => now)
    const keys = new Map()
    const store = {getItem:key=>keys.get(key), setItem:(key,value)=>keys.set(key,value), removeItem:key=>keys.delete(key)}
    assert.equal(consume(store, crypto.randomUUID()), false)
    await authorize(store, async ticket=>{
        assert.equal(consume(store,ticket), true)
        assert.equal(consume(store,ticket), false)
    })
    await authorize(store, async ticket=>{
        now += 10001
        assert.equal(consume(store,ticket), false)
    })
    await assert.rejects(authorize(store, async ()=>{ throw Error('offline') }))
    assert.equal(keys.size, 0)
})

test('API 2 拒绝未获页面授权、过期、重复和其他窗口的读写命令', async t => {
    let now = 0, reads = 0
    t.mock.method(performance, 'now', () => now)
    const controller = new AbortController()
    let grant, request, changeAccount
    const dispose = activate({
        plugin:{signal:controller.signal},
        sessions:{}, storage:{secrets:{}},
        host:{accounts:{async getState() {
            reads++
            return {ok:true,data:{username:null,status:'signed-out'}}
        }},todos:{}},
        events:{on(name,callback) {
            if (name === 'host:account.changed') {
                changeAccount = callback
                return () => { changeAccount = null }
            }
            assert.equal(name, 'chaoxing.authorize')
            grant = callback
            return () => { grant = null }
        }},
        services:{expose:api=>{ request=api.homework }}
    })
    const windowId = crypto.randomUUID()
    const issue = (owner=windowId) => {
        const ticket = crypto.randomUUID()
        grant({windowId:owner,ticket})
        return ticket
    }
    for (const action of ['resume','clear','syncTodos','login','markRead','poll']) {
        assert.equal((await request(crypto.randomUUID(), action)).ok, false)
    }
    const expired = issue()
    now += 10001
    assert.equal((await request(expired,'resume')).ok, false)
    assert.equal(reads, 0)
    const issued = issue()
    assert.equal((await request(issued,'resume')).ok, true)
    assert.equal((await request(issued,'poll')).ok, false)
    assert.equal((await request(issue(crypto.randomUUID()), 'clear')).ok, false)
    const stale = issue()
    changeAccount()
    assert.equal((await request(stale, 'resume')).ok, false)
    assert.equal((await request(issue(), 'resume', undefined, {signal: AbortSignal.abort()})).ok, false)
    assert.equal((await request(issue(), 'resume')).ok, true)
    const final = issue()
    controller.abort()
    dispose()
    assert.equal((await request(final,'resume')).ok, false)
    assert.equal(grant, null)
    assert.equal(changeAccount, null)
})

test('API 2 关闭页面时使尚未完成授权的回调失效，授权迟到也不发命令', async () => {
    const gate = Promise.withResolvers()
    const sent = []
    const ui = updates(async (name, value, signal) => {
        await bounded(signal, () => gate.promise)
        signal.throwIfAborted()
        sent.push(name)
        return null
    }, () => assert.fail('旧页面不应更新'), () => assert.fail('旧页面不应提示失败'))
    const request = ui.send('syncTodos')
    ui.stop()
    gate.resolve()
    await request
    assert.deepEqual(sent, [])
})

test('API 2 已经取消的读请求不启动宿主调用', async () => {
    let reads = 0
    await assert.rejects(bounded(AbortSignal.abort(), async () => { reads++ }), {name:'AbortError'})
    assert.equal(reads, 0)
})

function loginFixture() {
    const first = Promise.withResolvers()
    const returning = Promise.withResolvers()
    const opened = [], waits = [], closed = []
    const success = data => ({ok:true, data})
    const ctx = {
        host:{accounts:{getState:async () => success({username:null,status:'signed-out'})},todos:{}},
        storage:{secrets:{}},
        sessions:{
            async open() {
                opened.push('open')
                return opened.length === 1 ? first.promise : success({sessionId:'new'})
            },
            async waitForReturn(id) {
                waits.push(id)
                return returning.promise
            },
            async close(id) {
                closed.push(id)
                return success()
            }
        }
    }
    const app = controller(services(ctx), () => {})
    return {app, first, returning, opened, waits, closed, success}
}

test('API 2 创建登录窗口的回包挂起时可立即取消并重新登录，只关闭迟到的旧会话', async () => {
    const {app, first, returning, opened, waits, closed, success} = loginFixture()
    await app.resume()
    const pending = app.actions.login()
    await nextTurn()
    assert.equal(opened.length, 1)
    app.actions.cancel()
    await nextTurn()
    assert.equal(app.state.busy, null)
    assert.match(app.state.message, /取消/)
    await pending
    const retry = app.actions.login()
    await nextTurn()
    assert.equal(opened.length, 2)
    assert.deepEqual(waits, ['new'])
    first.resolve(success({sessionId:'old'}))
    await nextTurn()
    assert.deepEqual(closed, ['old'])
    assert.deepEqual(waits, ['new'])
    assert.equal(app.state.busy, 'login')
    app.actions.cancel()
    returning.resolve(success())
    await retry
    assert.deepEqual(closed, ['old','new'])
    app.dispose()
})

test('API 2 等待网页登录返回时取消不依赖关闭回包，迟到的成功不会触发同步', async () => {
    const {app, first, returning, waits, closed, success} = loginFixture()
    await app.resume()
    first.resolve(success({sessionId:'pending'}))
    const login = app.actions.login()
    await nextTurn()
    assert.deepEqual(waits, ['pending'])
    app.actions.cancel()
    await nextTurn()
    assert.equal(app.state.busy, null)
    assert.deepEqual(closed, ['pending'])
    await login
    returning.resolve(success())
    await nextTurn()
    assert.equal(app.state.connected, false)
    assert.equal(app.state.error, false)
    assert.match(app.state.message, /取消/)
    app.dispose()
})
