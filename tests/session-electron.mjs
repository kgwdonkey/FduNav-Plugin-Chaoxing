import assert from 'node:assert/strict'
import {X509Certificate} from 'node:crypto'
import {EventEmitter, once} from 'node:events'
import {readFileSync} from 'node:fs'
import {createServer} from 'node:https'
import {setTimeout as delay} from 'node:timers/promises'
import {gzipSync} from 'node:zlib'
import {app, BrowserWindow, screen} from 'electron'
import {browserPolicy, browserReadTarget} from '@host/network/browser-policy'
import {createPluginAccess} from '@access'
import {parsePluginManifest} from '@host/plugin-manifest'

const cert = readFileSync('cert.pem')
const fingerprint = new X509Certificate(cert).fingerprint256
app.setPath('userData', process.env.FDUNAV_USER_DATA_DIR)
app.on('session-created', session => {
    session.setCertificateVerifyProc(({hostname, certificate}, reply) => {
        const local = ['login.fdunav.test', 'portal.fdunav.test'].includes(hostname)
        reply(local && new X509Certificate(certificate.data).fingerprint256 === fingerprint ? 0 : -2)
    })
})
const events = new EventEmitter()
const shown = new WeakSet()
let created = 0
app.on('browser-window-created', (_event, window) => {
    created++
    window.show = () => shown.add(window)
    window.hide = () => shown.delete(window)
    window.once('closed', () => shown.delete(window))
    const contents = window.webContents
    contents.on('did-finish-load', () => {
        if (!contents.isDestroyed() && contents.getURL().endsWith('/login')) events.emit('loaded', window)
    })
})

async function shortTimer(duration, work, shortened = 150) {
    const original = globalThis.setTimeout
    globalThis.setTimeout = (run, delay, ...args) => original(run, delay === duration ? shortened : delay, ...args)
    try {
        await work()
    } finally {
        globalThis.setTimeout = original
    }
}

function verifyReadPolicy() {
    const login = 'https://login.example.org'
    const portal = 'https://portal.example.org'
    const other = 'https://other.example.org'
    const url = portal + '/list?page=1'
    const {origins} = browserPolicy({url: login, allowedOrigins: [login, portal]}, [login, portal, other])
    const read = options => browserReadTarget({url, ...options}, undefined, origins)
    assert.equal(read({}).href, url)
    assert.equal(read({method: 'GET', responseType: 'text', responseHeaders: ['Content-Type', 'Location']}).href, url)
    for (const target of [other, portal + ':444', 'http://portal.example.org', 'https://user@portal.example.org',
        'https://portal.example.org.invalid', 'blob:' + portal + '/id']) {
        assert.throws(() => read({url: target}), /超出插件授权范围|不在当前会话范围内/)
    }

    const site = 'https://elearning.fudan.edu.cn'
    const wildcard = 'https://*.fudan.edu.cn'
    const allowed = {url: site, allowedOrigins: [site, wildcard]}
    if (FDUNAV_LEGACY_BRIDGE) assert.throws(() => browserPolicy(allowed, [wildcard]), /不在当前会话范围内/)
    const explicit = browserPolicy(allowed, FDUNAV_LEGACY_BRIDGE ? [site, wildcard] : [wildcard])
    assert.equal(browserReadTarget({url: site}, undefined, explicit.origins).origin, site)
    for (const target of [wildcard, 'https://mail.fudan.edu.cn']) {
        assert.throws(() => browserReadTarget({url: target}, undefined, explicit.origins), /超出插件授权范围|不在当前会话范围内/)
    }
    const identity = browserPolicy({url: site, allowedOrigins: [site], auth: 'fudan-uis'}, [site])
    assert.throws(() => browserReadTarget({url: site}, 'fudan-uis', identity.origins), /宿主身份/)
    for (const auth of ['fudan-uis', 'campus-forum']) {
        assert.throws(() => read({auth}), /宿主身份/)
    }
    for (const options of [{method: 'POST'}, {method: 'HEAD'}, {body: ''}, {headers: {accept: 'text/html'}},
        {responseType: 'json'}, {responseType: 'dataUrl'}, {responseHeaders: ['Set-Cookie']},
        {responseHeaders: ['Access-Token']}, {responseHeaders: 'location'}]) {
        assert.throws(() => read(options), /GET 文本查询|响应头未获准/)
    }
    console.log('PASS browser-session origin, wildcard, identity, GET and header policy')
}

async function exercise() {
    await app.whenReady()
    verifyReadPolicy()
    const parent = new BrowserWindow({show: false})
    const secondParent = new BrowserWindow({show: false})
    let visits = 0
    const scope = '; Path=/; Domain=fdunav.test; HttpOnly; Secure; SameSite=None'
    const server = createServer({key: readFileSync('key.pem'), cert}, (request, response) => {
        const {url, headers} = request
        if (url === '/login') {
            response.writeHead(200, {'content-type': 'text/html', 'set-cookie': 'login=demo' + scope}).end('login')
        } else if (url === '/with-frame') {
            response.writeHead(200, {'content-type': 'text/html'}).end('<iframe src="' + portal + '/return?ok"></iframe>')
        } else if (url === '/jump') {
            response.writeHead(302, {location: portal + '/return?ok#ignored', 'set-cookie': 'step=2' + scope}).end()
        } else if (url === '/return?ok' || url === '/return/child') {
            response.writeHead(200, {'content-type': 'text/html'}).end('done')
        } else if (url === '/loading') {
            response.writeHead(200, {'content-type': 'text/html', 'set-cookie': 'step=2' + scope})
            response.write('<!doctype html><html><head><title>Loading</title></head><body><img src="/slow-image">')
        } else if (url === '/resource') {
            if (!headers.cookie?.includes('login=demo')) return response.writeHead(401).end()
            response.writeHead(200, {'content-type': 'text/html'}).end('<title>Resource</title>')
        } else if (url === '/broken-resource') {
            response.destroy()
        } else if (url === '/redirect') {
            if (!headers.cookie?.includes('login=demo')) return response.writeHead(401).end()
            response.writeHead(302, {location: portal + '/list', 'set-cookie': 'step=2' + scope}).end()
        } else if (url === '/list') {
            visits++
            if (!headers.cookie?.includes('login=demo') || !headers.cookie.includes('step=2')) {
                return response.writeHead(401).end()
            }
            response.writeHead(200, {'content-type': 'text/html;charset=UTF-8', 'access-token': 'demo',
                'set-cookie': 'step=3' + scope}).end('离线课程')
        } else if (url === '/outside') {
            response.writeHead(302, {location: outside + '/list'}).end()
        } else if (url === '/large') {
            response.writeHead(200, {'content-encoding': 'gzip'}).end(gzipSync(Buffer.alloc(8 * 1024 * 1024 + 1)))
        } else if (url === '/wait') {
            events.emit('waiting')
        } else {
            response.writeHead(404).end()
        }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = process.env.FDUNAV_FIXTURE_PORT = String(server.address().port)
    const login = 'https://login.fdunav.test:' + port
    const portal = 'https://portal.fdunav.test:' + port
    const outside = 'https://other.fdunav.test:' + port
    const manifest = parsePluginManifest({
        id: 'test.session', apiVersion: 1, version: '1', name: 'Session fixture', permissions: [],
        accessPermissions: ['browser', 'net', 'browser-session'], hostPermissions: [login, portal, outside],
        pages: [{id: 'test', title: 'Test', entry: 'index.html'}]
    })
    const legacy = {...manifest, id: 'test.legacy', accessPermissions: ['browser', 'net', 'capture']}
    const collector = {...manifest, id: 'test.capture', accessPermissions: [...manifest.accessPermissions, 'capture']}
    const other = {...manifest, id: 'test.other'}
    const state = {username: 'fixture', status: 'signed-in', lastLogin: 1}
    const accounts = {getState: () => state, sessionEvents: new EventEmitter()}
    const installed = new Map([manifest, legacy, other, collector].map(item => [item.id, item]))
    const access = createPluginAccess(accounts, {}, {}, id => {
        const active = installed.get(id)
        if (!active) throw new Error('插件未启用')
        return active
    })
    const invoke = (name, input, win = parent, id = manifest.id) => access.invoke(id, name, input, win)
    if (FDUNAV_LEGACY_BRIDGE) {
        const wildcard = {...manifest, id: 'test.wildcard', hostPermissions: ['https://*.fudan.edu.cn']}
        installed.set(wildcard.id, wildcard)
        const missing = url => invoke('browser.waitForReturn', {sessionId: 'missing', url}, parent, wildcard.id)
        await assert.rejects(missing('https://xk.fudan.edu.cn/return'), /窗口不存在/)
        await assert.rejects(missing('https://xk.fudan.edu.cn.invalid/return'), /不在当前会话范围内/)
    }
    let sessionId
    async function open() {
        const loaded = once(events, 'loaded')
        const result = await invoke('browser.open', {url: login + '/login', allowedOrigins: [login, portal]})
        sessionId = result.sessionId
        const [win] = await loaded
        assert.equal(win.isVisible(), false)
        assert.equal(win.webContents.session.isPersistent(), false)
        return win
    }
    const read = (path, extra = {}) => invoke('net.fetch', {sessionId, url: login + path, ...extra})
    const navigate = (url, extra = {}, win = parent) => invoke('browser.open', {sessionId, url, ...extra}, win)
    function noWindow(expected) {
        assert.equal(created, expected)
        assert.equal(BrowserWindow.getAllWindows().filter(win => win !== parent && win !== secondParent).length, 0)
        if (!parent.isDestroyed()) assert.equal(parent.getChildWindows().length, 0)
        assert.equal(secondParent.getChildWindows().length, 0)
    }
    async function returned(child, action) {
        const contents = child.webContents
        const before = created
        const destroyed = once(contents, 'destroyed')
        assert.equal(await action(), undefined)
        assert(child.isDestroyed())
        await Promise.race([destroyed, delay(2000)])
        assert(contents.isDestroyed())
        assert(!shown.has(child))
        noWindow(before)
    }
    async function reopen(session, url) {
        const before = created
        noWindow(before)
        assert.deepEqual(await navigate(url), {sessionId})
        assert.equal(created, before + 1)
        const windows = parent.getChildWindows()
        assert.equal(windows.length, 1)
        const [child] = windows
        assert(shown.has(child) && !child.isDestroyed())
        assert.equal(child.webContents.session, session)
        assert.equal(child.webContents.getURL(), url)
        const history = child.webContents.navigationHistory
        assert.deepEqual(history.getAllEntries().map(entry => entry.url), [url])
        assert.equal(history.canGoBack(), false)
        const bounds = child.getBounds()
        const area = screen.getDisplayMatching(bounds).workArea
        assert(bounds.width <= area.width && bounds.height <= area.height)
        return child
    }
    async function failedReopen(session) {
        const before = created
        noWindow(before)
        const opening = once(app, 'browser-window-created')
        const rejected = assert.rejects(navigate(portal + '/broken-resource'), /无法在交互窗口打开网页/)
        const [, child] = await opening
        assert.equal(child.webContents.session, session)
        await returned(child, () => rejected)
        noWindow(before + 1)
    }
    async function ended(session, before) {
        await assert.rejects(invoke('browser.close', sessionId), /窗口不存在/)
        const source = parent.isDestroyed() ? secondParent : parent
        await assert.rejects(navigate(portal + '/resource', {}, source), /窗口不存在/)
        await assert.rejects(invoke('net.fetch', {sessionId, url: login + '/list'}, source), /窗口不存在/)
        for (let i = 0; i < 40; i++) {
            if (!(await session.cookies.get({url: login})).length) break
            await delay(25)
        }
        assert.equal((await session.cookies.get({url: login})).length, 0)
        noWindow(before)
    }
    async function interrupt(cancel) {
        const waiting = once(events, 'waiting')
        const rejected = assert.rejects(read('/wait', {requestId: 'pending'}), /取消|超时|aborted|授权已变更/)
        await waiting
        await cancel()
        await rejected
    }
    try {
        const window = await open()
        const isolated = window.webContents.session
        const redirect = await read('/redirect', {responseHeaders: ['location']})
        assert.deepEqual(redirect, {status: 302, ok: false, headers: {location: portal + '/list'}, body: ''})
        assert.equal(visits, 0)
        const page = await invoke('net.fetch', {sessionId, url: redirect.headers.location})
        assert.deepEqual(page, {status: 200, ok: true, headers: {'content-type': 'text/html'}, body: '离线课程'})
        assert.equal(visits, 1)
        console.log('PASS Electron session cookies, manual 302 and filtered response headers')

        await assert.rejects(navigate(outside + '/list'), /超出插件授权范围|不在当前会话范围内/)
        await assert.rejects(navigate(portal + '/list', {allowedOrigins: [outside]}), /复用窗口/)
        await assert.rejects(navigate(portal + '/list', {auth: 'fudan-uis'}), /复用窗口/)
        await assert.rejects(navigate(portal + '/list', {}, secondParent), /窗口不存在/)
        assert.deepEqual(await navigate(portal + '/list'), {sessionId})
        assert.equal(window.webContents.getURL(), portal + '/list')
        assert.equal(visits, 2)
        console.log('PASS Same-window resource navigation without widening origins')

        const wait = (url = portal + '/return', win = parent, id = manifest.id) =>
            invoke('browser.waitForReturn', {sessionId, url}, win, id)
        await assert.rejects(wait(outside + '/return'), /超出插件授权范围|不在当前会话范围内/)
        await assert.rejects(wait(portal + '/return?ok'), /查询参数/)
        await assert.rejects(wait(portal + '/return#'), /片段/)
        await assert.rejects(wait(portal + '/return', secondParent), /窗口不存在/)
        await assert.rejects(wait(portal + '/return', parent, other.id), /窗口不存在/)
        await assert.rejects(wait(portal + '/return', parent, legacy.id), /缺少所需权限/)

        const returning = wait()
        const bounds = window.getBounds()
        const area = screen.getDisplayMatching(bounds).workArea
        assert(bounds.width <= area.width && bounds.height <= area.height)
        await assert.rejects(wait(), /正在等待/)
        await assert.rejects(navigate(portal + '/return'), /正在等待/)
        await window.webContents.loadURL(login + '/with-frame')
        assert(shown.has(window))
        await window.webContents.loadURL(login + '/return?ok')
        await window.webContents.loadURL(portal + '/return/child')
        await window.webContents.executeJavaScript("history.replaceState(null, '', '/return?ok')")
        assert(shown.has(window))
        await window.webContents.loadURL(portal + '/return')
        assert(shown.has(window))
        await returned(window, async () => {
            await window.webContents.executeJavaScript("location.assign('/jump')")
            return returning
        })
        const first = created
        assert.equal((await read('/list')).status, 200)
        await assert.rejects(wait(), /已收起/)
        await assert.rejects(navigate(outside + '/list'), /超出插件授权范围|不在当前会话范围内/)
        await assert.rejects(navigate(portal + '/resource', {}, secondParent), /窗口不存在/)
        await assert.rejects(invoke('browser.open', {sessionId, url: portal + '/resource'}, parent, other.id),
            /窗口不存在/)
        await assert.rejects(invoke('browser.open', {sessionId, url: portal + '/resource'}, parent, legacy.id),
            /缺少所需权限/)
        noWindow(first)
        const resource = await reopen(isolated, portal + '/resource')
        assert.notEqual(resource, window)
        assert.equal(resource.webContents.getTitle(), 'Resource')
        await navigate(portal + '/return?ok#ignored')
        assert.deepEqual(parent.getChildWindows(), [resource])
        await shortTimer(2 * 60 * 60_000, () => returned(resource, () => wait()))
        const active = await reopen(isolated, portal + '/return?ok')
        assert.notEqual(active, resource)
        await delay(250)
        assert(!active.isDestroyed() && shown.has(active))
        const loading = wait(portal + '/loading')
        await returned(active, async () => {
            await active.webContents.executeJavaScript("location.assign('/loading')")
            return loading
        })
        const afterLoading = created
        assert.equal((await read('/list')).status, 200)
        noWindow(afterLoading)
        const again = await reopen(isolated, portal + '/return?ok')
        await returned(again, () => wait())
        console.log('PASS 2xx return destroys the window, including in-flight documents, and only explicit opens recreate it')

        const query = {sessionId, url: login + '/redirect'}
        await assert.rejects(invoke('net.fetch', query, parent, legacy.id), /缺少所需权限/)
        await assert.rejects(invoke('net.fetch', query, parent, other.id), /窗口不存在/)
        await assert.rejects(invoke('net.fetch', query, secondParent), /窗口不存在/)
        await assert.rejects(read('/outside'), /超出插件授权范围/)
        await assert.rejects(read('/list', {url: outside + '/list'}), /超出插件授权范围|不在当前会话范围内/)
        await assert.rejects(read('/list', {auth: 'fudan-uis'}), FDUNAV_LEGACY_BRIDGE ? /缺少所需权限/ : /宿主身份/)
        await assert.rejects(read('/list', {method: 'POST'}), /GET 文本查询/)
        await assert.rejects(read('/list', {responseHeaders: ['set-cookie']}), /响应头未获准/)
        await assert.rejects(read('/large'), /8 MiB/)
        console.log('PASS permissions, plugin, parent, origin, read-only and decompressed size limits')

        await assert.rejects(read('/wait', {timeoutMs: 150}), /超时/)
        await interrupt(() => invoke('net.abort', 'pending'))
        noWindow(afterLoading + 1)
        const manuallyClosed = await reopen(isolated, portal + '/resource')
        await interrupt(() => manuallyClosed.close())
        assert(manuallyClosed.isDestroyed())
        await ended(isolated, afterLoading + 2)
        const separate = await open()
        assert.notEqual(separate.webContents.session, isolated)
        assert.equal((await read('/list')).status, 401)
        await interrupt(() => {
            state.lastLogin++
            accounts.sessionEvents.emit('change')
        })
        await assert.rejects(read('/list'), /窗口不存在/)
        await open()
        const cancelled = assert.rejects(wait(), /窗口已关闭/)
        await invoke('browser.close', sessionId)
        await cancelled
        await assert.rejects(read('/list'), /窗口不存在/)
        console.log('PASS timeout, cancellation, isolated windows, logout and explicit close')

        const expired = await open()
        await shortTimer(240_000, () => assert.rejects(wait(), /等待网页返回超时/))
        assert(expired.isDestroyed())
        const idle = await open()
        const idleSession = idle.webContents.session
        const beforeIdle = created
        await shortTimer(2 * 60 * 60_000, () => returned(idle, () => wait(login + '/login')), 1200)
        await delay(700)
        assert.equal((await read('/redirect')).status, 302)
        await delay(650)
        assert.equal((await read('/list')).status, 200)
        noWindow(beforeIdle)
        await delay(1350)
        await ended(idleSession, beforeIdle)
        console.log('PASS return wait, activity renewal and windowless session idle deadlines')

        const loginWindow = await open()
        const retrySession = loginWindow.webContents.session
        await returned(loginWindow, () => wait(login + '/login'))
        const beforeFailure = created
        await failedReopen(retrySession)
        assert.equal((await read('/redirect')).status, 302)
        noWindow(beforeFailure + 1)
        const retried = await reopen(retrySession, portal + '/resource')
        assert.equal(retried.webContents.getTitle(), 'Resource')
        await returned(retried, () => wait(portal + '/resource'))
        await shortTimer(2 * 60 * 60_000, () => failedReopen(retrySession), 300)
        await delay(500)
        await ended(retrySession, beforeFailure + 3)
        console.log('PASS failed resource opens release the new window, allow authenticated retry and restore idle expiry')

        async function revokeDormant(revoke) {
            const child = await open()
            const session = child.webContents.session
            const before = created
            await returned(child, () => wait(login + '/login'))
            access.cancelWindow(secondParent)
            assert.equal((await read('/redirect')).status, 302)
            await interrupt(revoke)
            installed.set(manifest.id, manifest)
            await ended(session, before)
        }
        await revokeDormant(() => {
            installed.set(manifest.id, {...manifest, accessPermissions: ['browser', 'net']})
            access.invalidate()
        })
        await revokeDormant(() => {
            installed.delete(manifest.id)
            access.invalidate()
        })
        await revokeDormant(() => access.cancelWindow(parent))
        await revokeDormant(() => {
            state.lastLogin++
            accounts.sessionEvents.emit('change')
        })
        console.log('PASS windowless session cancelled on permission revocation, disable, renderer teardown and account change')

        const original = await open()
        const priorSession = original.webContents.session
        await returned(original, () => wait(login + '/login'))
        const beforeRebuild = created
        const started = once(events, 'waiting')
        const interrupted = assert.rejects(navigate(portal + '/wait'))
        await started
        const [rebuilding] = parent.getChildWindows()
        assert.equal(rebuilding.webContents.session, priorSession)
        await assert.rejects(navigate(portal + '/resource'), /正在等待返回或打开网页/)
        await assert.rejects(wait(), /正在等待返回或已收起/)
        access.cancelWindow(parent)
        await interrupted
        assert(rebuilding.isDestroyed())
        await ended(priorSession, beforeRebuild + 1)
        console.log('PASS concurrent reopen denied and renderer cancellation cannot revive an in-flight window')

        const capture = {rules: [{name: 'page', urlPattern: login + '/login'}], timeoutMs: 5000}
        const old = (action, data) => invoke(action, data, parent, legacy.id)
        const opened = await old('browser.open', {url: login + '/login', allowedOrigins: [login], capture})
        const captured = await old('browser.capture', {...opened, options: capture})
        assert.equal(captured.page.body, 'login')
        assert.deepEqual(captured.page.headers, {'content-type': 'text/html'})
        await assert.rejects(old('net.fetch', {...opened, url: login + '/redirect'}), /缺少所需权限/)
        await assert.rejects(old('browser.open', {...opened, url: login + '/login'}), /缺少所需权限/)
        await assert.rejects(old('browser.waitForReturn', {...opened, url: login + '/login'}), /缺少所需权限/)
        await old('browser.close', opened.sessionId)
        console.log('PASS legacy browser.capture without new session permission')

        const client = (action, data) => invoke(action, data, parent, collector.id)
        const loginPage = {url: login + '/login', allowedOrigins: [login, portal]}
        const ready = once(events, 'loaded')
        const plain = await client('browser.open', loginPage)
        const [uncaptured] = await ready
        await returned(uncaptured, () => client('browser.waitForReturn', {...plain, url: loginPage.url}))
        const beforeCapture = created
        await assert.rejects(client('browser.capture', {...plain, options: capture}), /窗口已收起/)
        noWindow(beforeCapture)
        await client('browser.close', plain.sessionId)
        const startedCapture = once(events, 'loaded')
        const collecting = await client('browser.open', {...loginPage, capture})
        const [capturing] = await startedCapture
        assert.equal((await client('browser.capture', {...collecting, options: capture})).page.body, 'login')
        await client('browser.waitForReturn', {...collecting, url: loginPage.url})
        assert(!capturing.isDestroyed() && !shown.has(capturing))
        assert.equal(capturing.webContents.getURL(), 'about:blank')
        assert.equal(capturing.webContents.navigationHistory.length(), 1)
        async function failedCaptureReopen(child, opened) {
            const before = created
            await assert.rejects(client('browser.open', {...opened, url: portal + '/broken-resource'}),
                /无法在交互窗口打开网页/)
            assert.equal(created, before)
            assert(!child.isDestroyed() && !shown.has(child))
            assert.equal(child.webContents.getURL(), 'about:blank')
            assert.equal(child.webContents.navigationHistory.length(), 1)
        }
        await failedCaptureReopen(capturing, collecting)
        assert.equal((await client('net.fetch', {...collecting, url: login + '/redirect'})).status, 302)
        const resourceCapture = {rules: [{name: 'resource', urlPattern: portal + '/resource'}], timeoutMs: 5000}
        const [retriedCapture] = await Promise.all([
            client('browser.capture', {...collecting, options: resourceCapture}),
            client('browser.open', {...collecting, url: portal + '/resource'})
        ])
        assert.equal(retriedCapture.resource.body, '<title>Resource</title>')
        assert(shown.has(capturing))
        assert.equal(capturing.webContents.getTitle(), 'Resource')
        assert.equal(created, beforeCapture + 1)
        await client('browser.close', collecting.sessionId)
        assert(capturing.isDestroyed())
        console.log('PASS capture permission alone cannot revive a window, active capture retains its browser')

        const expiryReady = once(events, 'loaded')
        const expiring = await client('browser.open', {...loginPage, capture})
        const [expiryWindow] = await expiryReady
        await client('browser.waitForReturn', {...expiring, url: loginPage.url})
        const closed = once(expiryWindow, 'closed')
        await shortTimer(2 * 60 * 60_000, () => failedCaptureReopen(expiryWindow, expiring), 300)
        await Promise.race([closed, delay(1500)])
        assert(expiryWindow.isDestroyed())
        await assert.rejects(client('browser.open', {...expiring, url: portal + '/resource'}), /窗口不存在/)
        noWindow(beforeCapture + 2)
        console.log('PASS failed capture reopen restores the blank page, permits capture retry and restarts idle expiry')

        await revokeDormant(() => parent.destroy())
        assert(parent.isDestroyed() && !secondParent.isDestroyed())
        console.log('PASS parent destruction cancels pending reads and releases the windowless session')
    } finally {
        if (!parent.isDestroyed()) parent.destroy()
        secondParent.destroy()
        server.closeAllConnections()
        server.close()
    }
}

setTimeout(() => {
    console.error('Electron session fixture timed out')
    app.exit(1)
}, 40_000)
exercise().then(() => app.exit(0), error => {
    console.error(error)
    app.exit(1)
})
