const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync, readFileSync, rmSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join, resolve} = require('node:path')
const {createRequire} = require('node:module')
const {setTimeout: delay} = require('node:timers/promises')

if (!process.versions.electron) {
    const root = process.env.FDUNAV_HOST || process.env.FDUNAV_SDK
    assert.ok(root, '请指定 FDUNAV_HOST 或 FDUNAV_SDK')
    const electron = createRequire(resolve(root, 'package.json'))('electron')
    const dir = mkdtempSync(join(tmpdir(), 'fdunav-chaoxing-boot-'))
    const env = {...process.env, FDUNAV_USER_DATA_DIR: dir}
    delete env.ELECTRON_RUN_AS_NODE
    try {
        execFileSync(electron, [__filename, '--user-data-dir=' + dir], {
            env, windowsHide: true, stdio: 'inherit', timeout: 75000
        })
    } finally {
        rmSync(dir, {recursive: true, force: true, maxRetries: 10, retryDelay: 150})
    }
    return
}

const {app, BrowserWindow, protocol} = require('electron')
const {unzipSync} = require('fflate')
const archive = readFileSync(process.env.CHAOXING_BOOT_ZIP || join(__dirname, '../package-api2.zip'))
const files = unzipSync(archive)
const manifest = JSON.parse(Buffer.from(files['plugin.json']).toString())
assert.equal(manifest.apiVersion, 2)
const profile = process.env.FDUNAV_USER_DATA_DIR
assert.ok(profile?.startsWith(join(tmpdir(), 'fdunav-chaoxing-boot-')))
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
protocol.registerSchemesAsPrivileged([{scheme: 'fdunav-plugin', privileges: {standard:true,secure:true,supportFetchAPI:true}}])
app.on('window-all-closed', () => {})

function embed(info, fault) {
    const base = 'fdunav-plugin://' + info.id
    const frame = document.createElement('iframe')
    const state = {
        items:[],exams:[],learning:[],messages:[],inboxCourses:[],knowledgeCount:0,lockedCount:0,
        syncedAt:null,examSyncedAt:null,learningSyncedAt:null,inboxSyncedAt:null,semester:'',courseCount:0,
        handled:[],urgentDays:3,connected:false,busy:null,message:'',error:false
    }
    const probe = window.probe = {loads:0,ready:0,calls:[],held:false}
    let paused = false
    function respond(method, send) {
        if (!paused && method === fault) {
            paused = true
            probe.held = true
            window.release = send
        } else send()
    }
    frame.onload = () => {
        probe.loads++
        if (fault === 'no-handshake' || fault === 'handshake' && probe.loads === 1) return
        const {port1, port2} = new MessageChannel()
        window.changeAccount = () => port1.postMessage({type:'signal',name:'host:account.changed',value:{status:'signed-out'}})
        window.announce = () => port1.postMessage({type:'signal',name:'host:backend.ready'})
        port1.onmessage = ({data}) => {
            if (data.type === 'signal' && data.name === 'ready') probe.ready++
            if (data.type !== 'request') return
            const reply = value => port1.postMessage({type:'result', id:data.id, ok:true, value:{ok:true, data:value}})
            const [kind, , input] = data.args
            if (data.method === 'ui' && kind === 'route') {
                respond('route', () => reply({path:input, search:'', canGoBack:false, canGoForward:false}))
            } else if (data.method === 'emit') {
                respond(probe.calls.length ? 'action' : 'credential', () => reply(undefined))
            } else if (data.method === 'call') {
                const name = input[1]
                probe.calls.push(name)
                const stale = fault === 'resume' && !paused
                respond('resume', () => reply(stale ? {revision:999,state:{...state,message:'旧回执'}} : {revision:1,state}))
            } else reply(undefined)
        }
        frame.contentWindow.postMessage({
            type:'fdunav:connect', apiVersion:2, manifest:info, surface:'plugin.homework',
            state:{}, theme:'light', tokens:'', icons:{}, location:{path:'/',search:'',canGoBack:false,canGoForward:false}
        }, base, [port2])
    }
    frame.src = base + '/index.html'
    document.body.append(frame)
}

async function until(check, timeout = 5200) {
    const end = performance.now()+timeout
    do {
        try {
            if (await Promise.race([Promise.resolve().then(check), delay(500, false)])) return true
        } catch (error) {
            if (!/detached|disposed|destroyed/i.test(error.message)) throw error
        }
        await delay(40)
    } while (performance.now() < end)
    return false
}

async function run(fault) {
    const win = new BrowserWindow({show:false,webPreferences:{offscreen:true,sandbox:true,backgroundThrottling:false}})
    const wc = win.webContents
    const outside = code => wc.executeJavaScript(code)
    const inside = code => wc.mainFrame.frames[0]?.executeJavaScript(code)
    const ready = () => inside('Boolean(document.querySelector("#login:enabled")?.checkVisibility())')
    try {
        await win.loadURL('fdunav-plugin://fixture.test/')
        const start = performance.now()
        await outside('(' + embed.toString() + ')(' + JSON.stringify(manifest) + ',' + JSON.stringify(fault) + ')')
        if (fault === 'no-handshake') {
            const stopped = await until(() => inside('document.querySelector("#message")?.textContent.includes("无法连接")'), 6600)
            const probe = await outside('probe')
            const valid = stopped && probe.loads === 2 && !probe.ready && !probe.calls.length
            console.log(valid ? 'PASS' : 'FAIL', fault, JSON.stringify(probe))
            return valid
        }
        const loaded = await until(ready)
        let protectedState = true
        if (loaded && fault === 'action') {
            await inside('document.querySelector("#login").click()')
            assert.ok(await until(() => outside('probe.held')))
            await outside('changeAccount()')
            await delay(60)
            protectedState = !await ready()
            await outside('release()')
            await until(() => outside('probe.calls.length > 1'))
        } else if (loaded && await outside('probe.held')) {
            await outside('release()')
            await delay(100)
            protectedState = !await inside('document.querySelector("#message")?.textContent.includes("旧回执")')
        }
        const probe = await outside('probe')
        const elapsed = Math.round(performance.now() - start)
        const valid = loaded && protectedState && !probe.calls.includes('login') &&
            (fault !== 'action' || probe.calls.length > 1) && await ready()
        console.log(valid ? 'PASS' : 'FAIL', fault, elapsed+'ms', JSON.stringify({...probe,protectedState}))
        return valid
    } finally {
        win.destroy()
    }
}

app.whenReady().then(async () => {
    protocol.handle('fdunav-plugin', req => {
        const url = new URL(req.url)
        if (url.hostname === 'fixture.test') return new Response('<body></body>', {headers:{'content-type':'text/html'}})
        const file = url.pathname.slice(1)
        if (url.hostname !== manifest.id || !Object.hasOwn(files, file)) return new Response(null, {status:404})
        const mime = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'
        return new Response(files[file], {headers:{'content-type':mime+';charset=utf-8'}})
    })
    console.log('Chaoxing API 2', manifest.version)
    const results = []
    for (const fault of ['none','handshake','route','credential','resume','action','no-handshake']) results.push(await run(fault))
    app.exit(results.every(Boolean) ? 0 : 1)
}).catch(error => { console.error(error); app.exit(1) })
