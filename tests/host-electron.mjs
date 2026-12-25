import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {EventEmitter, once} from 'node:events'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {app, BrowserWindow} from 'electron'
import {AppDatabase} from '@host/database'
import {PluginStore} from '@host/plugin-store'
import {registerPluginHandlers, registerPluginScheme} from '@host/plugins'
import {createBusinessHandlers} from '@host/business-handlers'
import {registerTodoHandlers} from '@host/todos'
import {registerGeneralSettingsHandlers} from '@host/general-settings'
import {catalogUrl} from '../src/parser.ts'
import * as page from './fixtures.mjs'
import manifest from '../plugin.json'

const profile = process.env.FDUNAV_USER_DATA_DIR
const host = process.env.FDUNAV_HOST
const root = process.env.FDUNAV_PLUGIN_ROOT
const previousPackage = process.env.FDUNAV_TEST_PREVIOUS
const permissionShot = process.env.FDUNAV_PERMISSION_SHOT === '1' && !previousPackage
if (permissionShot) app.disableHardwareAcceleration()
app.setPath('userData', profile)
app.commandLine.appendSwitch('force-device-scale-factor', '1')
registerPluginScheme()

async function waitFor(check, label) {
    for (let attempt = 0; attempt < 240; attempt++) {
        const result = await check()
        if (result) return result
        await delay(60)
    }
    throw new Error('超时 ' + label)
}

async function exercise() {
    await app.whenReady()
    const store = new PluginStore(join(profile, 'plugins'))
    await store.load()
    let fromVersion
    if (previousPackage) {
        const sha = createHash('sha256').update(await readFile(previousPackage)).digest('hex')
        fromVersion = new Map([
            ['f162538b9362b4ddadb0bba9d4dae49c3905bf2a76174820dbbb427950f5bcb8', '0.5.3'],
            ['1fcfd64c3a84a2a700b200fbe8f84bfd8f1111382d71f5eed7ea0a195eedb15d', '0.5.4'],
            ['1d6139caaf2cc095391e8056d059c91255bd1fe601869ddd9c9bb3956b5a37c1', '0.5.5'],
            ['adb41d8870a66d5ca3c48d5250c2d20fe21d498aa137aa1520c8e9b36f401674', '0.5.6'],
            ['29012edb0ef8d309fe4ec50d3fae6ecf45f977bdc68c39b7d9eb4c1dabb25db1', '0.5.8']
        ]).get(sha)
        assert.ok(fromVersion)
    }
    const id = await store.installArchive(previousPackage || join(root, 'package.zip'))
    assert.equal(id, manifest.id)
    await store.setEnabled(id, true)
    assert.equal(store.snapshot(false).installed[0].enabled, true)
    console.log('PASS PluginStore.installArchive and enable')
    const win = new BrowserWindow({
        width: permissionShot ? 1100 : 1210, height: 770, show: false, frame: false,
        webPreferences: {preload: join(host, 'out/preload/index.js'), sandbox: true, contextIsolation: true,
            offscreen: true, backgroundThrottling: false}
    })
    const wc = win.webContents
    const db = new AppDatabase(join(profile, 'test.sqlite'))
    const account = previousPackage ? {status: 'signed-out', message: ''} :
        {username: 'demo', status: 'signed-in', lastLogin: 'demo', message: ''}
    const accounts = {getState: () => account, sessionEvents: new EventEmitter()}
    const {register, call} = createBusinessHandlers(event =>
        event.sender === wc && event.senderFrame === wc.mainFrame, () => win)
    const result = data => ({ok: true, data})
    register('account:state', () => result(account))
    register('preferences:get-theme', () => result('light'))
    register('preferences:get-messages', () => result({
        identity: 'student', gender: 'other', department: '数学科学学院',
        educationLevel: 'undergraduate', grade: 2026, major: '数学', campus: '邯郸校区'
    }))
    register('notices:unread-state', () => result({username: 'demo', unread: false}))
    register('window:is-maximized', () => false)
    for (const name of ['notices:summary-queue', 'mail:overview', 'campus-card:balance', 'library:crowding',
        'weather:forecast', 'notices:list', 'calendar:list', 'timetable:cached']) {
        register(name, () => ({ok: false, error: '离线测试'}))
    }
    registerTodoHandlers(db, accounts, register, () => {})
    const requests = []
    const deadline = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
    const term = 'https://fycourse.fanya.chaoxing.com/courselist/study?ctype=0&semesternum=20261&showContent=' +
        encodeURIComponent('2026-2027第一学期')
    const choices = '<a semesternum="20261">2026-2027第一学期</a>'
    const middle = 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=101&clazzid=201&cpi=example'
    const list = page.modernUrl.replace('/mooc2/', '/mooc-ans/mooc2/')
    const nodes = 'https://mooc1-api.chaoxing.com/gas/clazz?' + new URLSearchParams({
        id: '201', personid: 'example', fields: 'id,course.fields(id,knowledge.fields(id,finishcount,unfinishcount))', view: 'json'
    })
    const pages = new Map([
        [page.inboxUrl, page.inboxResult],
        [catalogUrl, '当前展示的是全部课程，可切换学期筛选课程' + choices +
            page.catalog.slice(page.catalog.indexOf('<div')).replace('复变函数', '大学生国家安全教育')
                .replace('courseId=101', 'courseId=803').replace('clazzId=201', 'clazzId=903')],
        [term, '当前展示的是2026-2027第一学期的课程' + choices + page.catalog],
        [middle, page.fullCourse.replace('/mooc2/', '/mooc-ans/mooc2/') + '<input id="userId" value="12345">'],
        [list, page.modern.replace(/<li data="\/mooc2[\s\S]+?<\/li>/, '') + '<ul id="page"><li>2</li></ul>'],
        [list + '&pageNum=2', page.modern],
        [page.legacyUrl, page.legacy.replace('2027-01-03', deadline)], ...page.studyPages,
        [nodes, JSON.stringify({result: 1, data: [{id: 201, course: {data: [{id: 101, knowledge: {data: [
            {id: 401, finishcount: 1, unfinishcount: 1},
            {id: 402, finishcount: 0, unfinishcount: 0}
        ]}}]}}]})]
    ])
    const legacyRequests = [page.inboxUrl, catalogUrl, term, page.courseUrl, middle, list, list + '&pageNum=2', page.legacyUrl,
        ...page.studyPages.keys()]
    const currentRequests = legacyRequests.flatMap(url => url === page.chaptersUrl ? [url, nodes] : [url])
    const expected = previousPackage ? legacyRequests : currentRequests
    let interactive
    let showing = false
    let arrived = false
    let logins = 0
    let opens = 0
    let loginSession
    let denyDetails = false
    const sites = new WeakSet()
    app.on('browser-window-created', (_event, child) => {
        assert.equal(child.getParentWindow(), win)
        assert(!interactive || interactive.isDestroyed())
        interactive = child
        opens++
        child.once('closed', () => { if (interactive === child) showing = false })
        child.show = () => {showing = true}
        child.hide = () => {showing = false}
        const site = child.webContents.session
        assert(!site.isPersistent())
        if (sites.has(site)) return
        sites.add(site)
        loginSession = site
        arrived = false
        const html = body => new Response(body, {headers: {'content-type': 'text/html;charset=utf-8'}})
        site.protocol.handle('https', request => {
            assert.equal(request.method, 'GET')
            const url = new URL(request.url)
            assert(manifest.hostPermissions.includes(url.origin))
            if (url.hostname === 'passport2.chaoxing.com') {
                logins++
                assert.equal(url.searchParams.get('refer'), catalogUrl)
                return html('<script>location.replace(' + JSON.stringify(catalogUrl) + ')</script>')
            }
            if (!arrived && url.href === catalogUrl) {
                arrived = true
                return html('登录返回页')
            }
            if (url.pathname === '/favicon.ico') return new Response(null, {status: 204})
            if (url.href === page.detail) return html('合成作业原页')
            requests.push(url.href)
            if (denyDetails && url.href === page.taskStatsUrl) return new Response(null,{status:403})
            if (url.href === page.courseUrl) return Response.redirect(middle, 302)
            assert(pages.has(url.href), url.pathname)
            return html(pages.get(url.href))
        })
    })
    const plugins = await registerPluginHandlers(register, accounts, {}, () => win,
        {db, llm: {}, mainWindow: () => win, prepareTray() {}, changed() {}})
    registerGeneralSettingsHandlers(db, register, () => plugins.pageIds())
    plugins.attach(win)
    assert(plugins.pageIds().includes('plugin.' + id + '/homework'))
    try {
        await win.loadFile(join(host, 'out/renderer/index.html'))
        if (permissionShot) {
            await waitFor(() => wc.executeJavaScript('!!document.querySelector(".app-rail button[title=学习通]")'), 'sidebar')
            const opened = await wc.executeJavaScript('window.plugins.openManager({tab:"local",host:true})')
            assert.equal(opened.ok, true)
            const label = '使用临时会话打开网页'
            await waitFor(() => wc.executeJavaScript(`document.querySelector('.plugins-grid .plugin-card.is-enabled')
                ?.innerText.includes(${JSON.stringify(label)})`), 'browser-session permission')
            await delay(350)
            const version = store.snapshot(false).installed[0].manifest.version
            const text = await wc.executeJavaScript('document.querySelector(".plugins-grid .plugin-card").innerText')
            assert(text.includes(manifest.name) && text.includes(version))
            assert(await wc.executeJavaScript(`(() => {
                const label = ${JSON.stringify(label)}
                const block = [...document.querySelectorAll('.plugins-grid .plugin-card-detail')]
                    .find(el => el.textContent.includes(label))
                const node = [...block.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.data.includes(label))
                const start = node.data.indexOf(label)
                const range = document.createRange()
                range.setStart(node, start)
                range.setEnd(node, start + label.length)
                const box = block.getBoundingClientRect()
                const rects = [...range.getClientRects()]
                return rects.length > 0 && rects.every(r => r.top >= box.top && r.bottom <= box.bottom &&
                    r.left >= box.left && r.right <= box.right && r.bottom <= innerHeight)
            })()`), 'browser-session permission text must be visible, not clamped')
            assert.equal(opens, 0)
            assert.equal(logins, 0)
            assert.deepEqual(requests, [])
            await mkdir(join(root, 'screenshots'), {recursive: true})
            const image = await wc.capturePage()
            assert(!image.isEmpty())
            await writeFile(join(root, 'screenshots/host-permissions.png'), image.toPNG())
            console.log('PASS Host plugin manager permission label', version, image.getSize())
            return
        }
        const findFrame = () => wc.mainFrame.frames.filter(f => f.url.startsWith('fdunav-plugin://' + id + '/'))[1]
        async function observeAlarm() {
            const frame = wc.mainFrame.frames.find(f => f.url.startsWith('fdunav-plugin://' + id + '/') && f !== findFrame())
            assert(frame)
            await frame.executeJavaScript(`(() => {
                const probe = window.__alarmProbe = {sent: 0, received: 0, errors: 0}
                const post = Worker.prototype.postMessage
                const pending = new WeakMap()
                Worker.prototype.postMessage = function (...args) {
                    const alarm = args[0]
                    if (Number.isSafeInteger(alarm?.id) && alarm.id > 0 && Number.isInteger(alarm.ms) && alarm.ms > 0) {
                        if (!pending.has(this)) {
                            const ids = new Set()
                            pending.set(this, ids)
                            this.addEventListener('message', event => {
                                if (event.isTrusted && ids.delete(event.data)) probe.received++
                                else probe.errors++
                            })
                            this.addEventListener('error', () => probe.errors++)
                            this.addEventListener('messageerror', () => probe.errors++)
                        }
                        pending.get(this).add(alarm.id)
                        probe.sent++
                    }
                    return Reflect.apply(post, this, args)
                }
            })()`)
            return async () => {
                const probe = await frame.executeJavaScript('window.__alarmProbe')
                assert(probe.sent > 0 && probe.received > 0 && probe.received <= probe.sent, JSON.stringify(probe))
                assert.equal(probe.errors, 0)
                console.log('PASS Production request-alarm Worker replied to queued requests', probe)
            }
        }
        async function navigate(connected = false) {
            await waitFor(() => wc.executeJavaScript('!!document.querySelector(".app-rail button[title=学习通]")'), 'sidebar')
            await wc.executeJavaScript('document.querySelector(".app-rail button[title=学习通]").click()')
            const frame = await waitFor(findFrame, 'plugin frame')
            await waitFor(() => frame.executeJavaScript(connected
                ? 'document.querySelector("#read")?.disabled === false && !document.querySelector("#read").hidden'
                : 'document.querySelector("#login")?.disabled === false && !document.querySelector("#login").hidden'), 'plugin ready')
            return code => frame.executeJavaScript(code)
        }
        let run = await navigate()
        const click = selector => run('document.querySelector(' + JSON.stringify(selector) + ').click()')
        const verifyAlarm = previousPackage ? undefined : await observeAlarm()
        await click('#login')
        await waitFor(() => requests.length > 0, 'start sync')
        await wc.executeJavaScript('document.querySelector(".app-rail button[title=仪表盘]").click()')
        await waitFor(() => !findFrame(), 'leave plugin')
        await waitFor(() => requests.length === expected.length, 'background sync')
        run = await navigate(true)
        await waitFor(() => run('document.querySelectorAll("#list button").length === 2'), 'return to results')
        assert.deepEqual(requests, expected)
        await verifyAlarm?.()
        assert(arrived && !showing)
        assert(interactive.isDestroyed())
        assert.deepEqual(win.getChildWindows(), [])
        assert.equal(BrowserWindow.getAllWindows().length, 1)
        assert.equal(opens, 1)
        assert.equal(logins, 1)
        assert.equal(await run('document.querySelector("#title").textContent'), '第六章 · 留数')
        assert.equal(db.getTodos('demo').length, 0)
        console.log('PASS Renderer, preload, SDK, isolated window, return, selected semester and paginated homework')
        await delay(350)
        if (!previousPackage && process.env.FDUNAV_SCREENSHOT) {
            await mkdir(join(root, 'screenshots'), {recursive: true})
            await writeFile(join(root, 'screenshots/host.png'), (await wc.capturePage()).toPNG())
        }
        async function verifyStudyTabs() {
            for (const [tab, expected, text] of [
                ['exam', '1', ['综合测评', '未开始']],
                ['video', '2', ['复数的几何表示', '已完成', '极限概念']],
                ['quiz', '1', ['复平面单元测验', '未完成', '满分 40分']]
            ]) {
                await click('#tab-' + tab)
                assert.equal(await run('document.querySelector("#tab-' + tab + ' span").textContent'), expected)
                const actual = await run('document.querySelector("#learningList").innerText')
                for (const label of text) assert(actual.includes(label), label + ' ' + actual)
                if (!previousPackage && tab === 'video') assert(actual.includes('本节任务点 1 / 2'))
                assert(await run('document.querySelector("#sync").hidden && document.querySelector("#warning").hidden'))
            }
            await click('#tab-homework')
            assert.equal(db.getTodos('demo').length, 0)
        }
        await verifyStudyTabs()
        console.log('PASS Exam list, knowledge points, multiple video and quiz cards without starting activities')
        await click('#tab-inbox')
        assert.equal(await run('document.querySelector("#inboxStatus").value'), 'unread')
        assert.equal(await run('document.querySelector("#inboxBadge").textContent'), '1')
        assert.equal(await run('document.querySelector("#inboxContent").textContent'), '')
        await run('document.querySelector("#inboxCourse").value="101:201";document.querySelector("#inboxCourse").dispatchEvent(new Event("change"))')
        assert.equal(await run('document.querySelector("#inboxCourse").value'), '101:201')
        if (!previousPackage && process.env.FDUNAV_SCREENSHOT) {
            await delay(250)
            await writeFile(join(root, 'screenshots/host-inbox.png'), (await wc.capturePage()).toPNG())
        }
        await click('#inboxToggleCourse')
        await waitFor(() => run('document.querySelector("#inboxBadge").hidden && !document.querySelector("#inboxToggleCourse").disabled'), 'mute course')
        assert.equal(await run('document.querySelectorAll("#inboxList button").length'), 0)
        await click('#inboxManage')
        assert(await run('document.querySelector("#inboxCourseList").innerText.includes("大学生国家安全教育")'))
        if (!previousPackage && process.env.FDUNAV_SCREENSHOT) {
            await delay(250)
            await writeFile(join(root, 'screenshots/host-inbox-manager.png'), (await wc.capturePage()).toPNG())
        }
        await click('#inboxCourseList button[data-course="101:201"]')
        await waitFor(() => run('document.querySelector("#inboxBadge").textContent === "1" && !document.querySelector("#inboxCourseList button").disabled'), 'unmute course')
        await click('#inboxManagerClose')
        assert.equal(await run('document.querySelectorAll("#inboxList button").length'), 1)
        console.log('PASS Per-course filter, local refusal, restore and live unread count')
        await click('#inboxList button')
        await waitFor(() => run('document.querySelector("#inboxBadge").hidden && document.querySelector("#inboxRead").textContent.includes("本地已读")'), 'read receipt stored locally')
        assert.equal(await run('document.querySelector("#inboxTitle").textContent'), '课程通知')
        assert.match(await run('document.querySelector("#inboxContent").innerText'), /请查看课程安排/)
        assert.match(await run('document.querySelector("#inboxRead").innerText'), /本地已读/)
        assert.equal(await run('document.querySelector("#inboxBadge").textContent'), '')
        assert.equal(await run('document.querySelectorAll("#inboxList button").length'), 0)
        if (previousPackage) {
            const historical = '#inboxCourseList button[data-course="803:903"]'
            await click('#inboxManage')
            await click(historical)
            await waitFor(() => run(`document.querySelector('${historical}')?.textContent === '恢复接收' &&
                !document.querySelector('${historical}').disabled`), 'old course muted')
            await click('#inboxManagerClose')
            const old = interactive
            const before = store.snapshot(false).installed[0].manifest
            assert.equal(before.version, fromVersion)
            const reloaded = once(wc, 'did-finish-load')
            const update = await call('plugins:install-archive', join(root, 'package.zip'))
            assert.equal(update.ok, true)
            const current = update.data.installed.find(plugin => plugin.manifest.id === id)
            assert.equal(current.manifest.version, manifest.version)
            const unchanged = fromVersion === '0.5.8'
            assert.equal(current.enabled, unchanged)
            for (const field of ['permissions','accessPermissions']) {
                assert.deepEqual(current.manifest[field], before[field])
            }
            const extra = 'https://mooc1-api.chaoxing.com'
            const hosts = unchanged ? before.hostPermissions : [...before.hostPermissions, extra]
            assert.deepEqual([...current.manifest.hostPermissions].sort(), [...hosts].sort())
            assert.equal(before.hostPermissions.includes(extra), unchanged)
            await reloaded
            await waitFor(() => old.isDestroyed(), 'previous session released')
            await waitFor(() => wc.executeJavaScript('!!document.querySelector("button[aria-label=关闭文档]")'), 'updated readme')
            await wc.executeJavaScript('document.querySelector("button[aria-label=关闭文档]").click()')
            if (!unchanged) {
                const enabled = once(wc, 'did-finish-load')
                const activation = await call('plugins:set-enabled',{id,enabled:true})
                assert.ok(activation.ok && activation.data.installed.find(plugin => plugin.manifest.id === id).enabled)
                await enabled
            }
            run = await navigate()
            assert.equal(requests.length, expected.length)
            assert(await run('document.querySelector("#welcome").checkVisibility() && !document.body.innerText.includes("请查看课程安排")'))
            const notices = JSON.parse(page.inboxResult)
            notices.notices.list.push({idCode:'fixture-history', courseId:'803', clazzId:'903', title:'历史课程通知', isread:0})
            pages.set(page.inboxUrl, JSON.stringify(notices))
            pages.set(page.quizStatsUrl, pages.get(page.quizStatsUrl).replace('未完成', '已保存'))
            denyDetails = true
            const jobPages = ['jobfinishedList', 'jobunfinishedList'].map(name => extra + '/api/phone/' + name +
                '?courseid=101&clazzid=201&knowledgeid=&jobid=&page=1&pageSize=20&view=json')
            pages.set(jobPages[0],JSON.stringify({data:{list:[{chapterId:402,jobid:'503'}]}}))
            pages.set(jobPages[1],JSON.stringify({data:[]}))
            const verifyUpdatedAlarm = await observeAlarm()
            await click('#login')
            await waitFor(() => run('!document.querySelector("#read").hidden && !document.querySelector("#read").disabled'), 'updated login')
            assert.notEqual(interactive, old)
            assert.equal(showing, false)
            assert(interactive.isDestroyed())
            assert.deepEqual(win.getChildWindows(), [])
            assert.equal(logins, 2)
            assert.equal(opens, 2)
            assert.deepEqual(requests.slice(expected.length), [...currentRequests, ...jobPages])
            await verifyUpdatedAlarm()
            await click('#tab-video')
            assert(await run('document.querySelector("#learningList").innerText.includes("来自平台任务点记录")'))
            assert(await run('document.querySelector("#learningList").innerText.includes("本节任务点 1 / 2")'))
            await click('#tab-quiz')
            assert(await run('document.querySelector("#learningList").innerText.includes("已保存")'))
            await click('#tab-inbox')
            assert(await run('document.querySelector("#inboxBadge").hidden && !document.querySelector("#inboxList").childElementCount'))
            assert.equal(await run('document.querySelector("#inboxStatus").value'), 'unread')
            await click('#inboxManage')
            assert.equal(await run(`document.querySelector('${historical}').textContent`), '恢复接收')
            await click(historical)
            await waitFor(() => run(`!document.querySelector('${historical}').disabled &&
                document.querySelector('#inboxBadge').textContent === '1'`), 'restore only historical notification')
            await click('#inboxManagerClose')
            assert.equal(await run('document.querySelectorAll("#inboxList button").length'), 1)
            assert(await run('document.querySelector("#inboxList").textContent.includes("历史课程通知")'))
            notices.notices.list.shift()
            pages.set(page.inboxUrl, JSON.stringify(notices))
            const previousRequests = requests.length
            await click('#read')
            await waitFor(() => requests.length > previousRequests &&
                run('!document.querySelector("#read").hidden && !document.querySelector("#read").disabled'), 'remote message retired')
            const cached = new Set([page.taskStatsUrl, ...[0, 1, 2].map(index => page.cardUrl(401, index))])
            assert.deepEqual(requests.slice(previousRequests), [...currentRequests.filter(url => !cached.has(url)), ...jobPages])
            assert.equal(requests.filter(url => url === page.taskStatsUrl).length, 2)
            await run('document.querySelector("#inboxStatus").value="read";document.querySelector("#inboxStatus").dispatchEvent(new Event("change"))')
            assert.equal(await run('document.querySelectorAll("#inboxList button").length'), 1)
            await click('#inboxList button')
            assert.equal(await run('document.querySelector("#inboxRead").textContent'), '本地留存')
            assert.match(await run('document.querySelector("#inboxContent").innerText'), /请查看课程安排/)
            assert.equal(await run('document.querySelector("#inboxBadge").textContent'), '1')
            assert.equal(opens, 2)
            assert.deepEqual(win.getChildWindows(), [])
            assert.equal(db.getTodos('demo').length, 0)
            console.log('PASS guest upgrade from ' + before.version + ' to ' + manifest.version +
                (unchanged ? ', unchanged permissions retain consent' : ', extra host requires consent') +
                ', prior window closed, batch nodes, quiz labels and exact task fallback')
            console.log('PASS persisted refusal, local read and archived text after remote removal, stable unread count')
            return
        }
        await click('#tab-homework')
        assert.equal(await run('document.querySelector("#inboxContent").textContent'), '')
        assert.deepEqual(requests, expected)
        assert.equal(db.getTodos('demo').length, 0)
        console.log('PASS Unread badge, plain text, no message detail call or remote read receipt, no todo writes')
        const signedInSession = loginSession
        assert.deepEqual(win.getChildWindows(), [])
        assert.equal(opens, 1)
        await click('#open')
        await waitFor(() => run('document.querySelector("#message").textContent.includes("打开原页")'), 'open resource')
        assert(showing)
        assert.equal(opens, 2)
        assert.equal(logins, 1)
        assert.equal(interactive.webContents.session, signedInSession)
        assert.deepEqual(win.getChildWindows(), [interactive])
        assert.equal(interactive.webContents.getURL(), page.detail)
        console.log('PASS no window during sync, explicit resource opens one new child in the original session')
        await click('#single')
        await waitFor(() => run('document.querySelector("#message").textContent.includes("已添加 1 项")'), 'save')
        await click('#sync')
        await click('#confirm')
        await waitFor(() => run('document.querySelector("#message").textContent.includes("跳过已有的 1 项")'), 'duplicate')
        const todos = db.getTodos('demo')
        assert.equal(todos.length, 1)
        assert.equal(todos[0].completed, false)
        assert.equal(todos[0].reminderMinutes, -1)
        assert(!todos[0].elearning)
        assert(!todos[0].notes.includes('http'))
        await click('#handled')
        await waitFor(() => run('document.querySelector("#handled").ariaPressed === "true"'), 'mark')
        await win.loadFile(join(host, 'out/renderer/index.html'))
        run = await navigate()
        await waitFor(() => run('document.querySelector("#list button") && document.querySelector("#open").hidden'), 'cache')
        for (const [tab, expected] of [['exam', '1'], ['video', '2'], ['quiz', '1']]) {
            assert.equal(await run('document.querySelector("#tab-' + tab + ' span").textContent'), expected)
        }
        assert.equal(await run('document.querySelectorAll("#inboxList button").length'), 0)
        assert(!await run('document.body.textContent.includes("请查看课程安排")'))
        await run('[...document.querySelectorAll("#list button")].find(button => button.textContent.includes("留数")).click()')
        assert.equal(await run('document.querySelector("#handled").ariaPressed'), 'true')
        assert.equal(requests.length, expected.length)
        assert(interactive.isDestroyed())
        await click('#login')
        await waitFor(() => run('!document.querySelector("#read").hidden && !document.querySelector("#read").disabled'), 'login again')
        await click('#tab-inbox')
        assert(await run('document.querySelector("#inboxBadge").hidden'))
        assert.equal(await run('document.querySelectorAll("#inboxList button").length'), 0)
        await run('document.querySelector("#inboxStatus").value="read";document.querySelector("#inboxStatus").dispatchEvent(new Event("change"))')
        assert.equal(await run('document.querySelectorAll("#inboxList button").length'), 1)
        console.log('PASS Local read survives app reload and remote unread state')
        await click('#settings')
        await click('#clear')
        await click('#confirm')
        await waitFor(() => run('!document.querySelector("#welcome").hidden'), 'clear cache')
        assert.equal(db.getTodos('demo').length, 1)
        console.log('PASS Real SQLite todo creation, duplicate prevention, local marks, reload and cache clearing')
    } catch (error) {
        console.error(await wc.executeJavaScript('document.body.innerText.slice(0, 300)'))
        for (const frame of wc.mainFrame.frames) console.error(await frame.executeJavaScript('document.body.innerText.slice(0, 300)'))
        throw error
    } finally {
        win.destroy()
        plugins.dispose()
        db.close()
    }
}

exercise().then(() => app.exit(0), error => {
    console.error(error)
    app.exit(1)
})
