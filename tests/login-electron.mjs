import assert from 'node:assert/strict'
import {EventEmitter, once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {app, BrowserWindow} from 'electron'
import {createPluginAccess} from '@host/plugin-access'
import {parsePluginManifest} from '@host/plugin-manifest'
import plugin from '../plugin.json' with {type: 'json'}
import {catalogUrl} from '../src/parser.ts'

app.setPath('userData', process.env.FDUNAV_USER_DATA_DIR)
const failures = new Set()
const scripts = new Set()
let mainStatus
let pageErrors = 0

function observe(win) {
    win.show = () => {}
    const contents = win.webContents
    assert.equal(contents.session.isPersistent(), false)
    contents.on('console-message', details => {
        if (details.level === 'error') pageErrors++
    })
    contents.session.webRequest.onErrorOccurred(({url, resourceType, error}) => {
        if (url.startsWith('https://')) failures.add([new URL(url).hostname, resourceType, error].join(' '))
    })
    contents.session.webRequest.onCompleted(({url, resourceType, statusCode}) => {
        if (!url.startsWith('https://')) return
        const hostname = new URL(url).hostname
        if (resourceType === 'mainFrame') mainStatus = statusCode
        if (statusCode >= 400) failures.add([hostname, resourceType, statusCode].join(' '))
        else if (resourceType === 'script') scripts.add(hostname)
    })
}

async function inspect() {
    await app.whenReady()
    const parent = new BrowserWindow({show: false})
    const manifest = parsePluginManifest(plugin)
    const accounts = {getState: () => ({status: 'signed-out'}), sessionEvents: new EventEmitter()}
    const access = createPluginAccess(accounts, {}, {}, () => manifest)
    let child
    const page = new Promise(resolve => {
        app.once('browser-window-created', (_event, win) => {
            child = win
            observe(win)
            const contents = win.webContents
            contents.on('did-finish-load', () => {
                if (!contents.isDestroyed() && contents.getURL().startsWith('https://')) resolve(win)
            })
            contents.on('did-fail-load', (_ev, code, _reason, _url, main) => {
                if (main && code !== -3) resolve(null)
            })
        })
    })
    const url = 'https://passport2.chaoxing.com/login?refer=' + encodeURIComponent(catalogUrl)
    const {sessionId} = await access.invoke(manifest.id, 'browser.open', {
        url, allowedOrigins: manifest.hostPermissions
    }, parent)
    try {
        if (process.env.FDUNAV_PROBE_RETURN) {
            assert(child && !child.isDestroyed())
            const contents = child.webContents
            const destroyed = once(contents, 'destroyed')
            await access.invoke(manifest.id, 'browser.waitForReturn', {
                sessionId, url: 'https://passport2.chaoxing.com/login'
            }, parent)
            assert(child.isDestroyed())
            await Promise.race([destroyed, delay(2000)])
            assert(contents.isDestroyed())
            assert.equal(parent.getChildWindows().length, 0)
            assert.equal(BrowserWindow.getAllWindows().length, 1)
            console.log('PASS anonymous login return releases window and renderer')
            return
        }
        const win = await Promise.race([page, delay(30_000, null)])
        assert(win && !win.isVisible(), '学习通匿名登录页未在隔离窗口完成加载')
        await delay(2500)
        const summary = await win.webContents.executeJavaScript(`(() => {
            const visible = selector => Array.from(document.querySelectorAll(selector)).filter(el => el.getClientRects().length)
            return {
                title: document.title.replace(/[^\\u3400-\\u9fff ·-]/g, '').slice(0, 24),
                password: visible('input[type=password]').length,
                fields: visible('input[type=text],input[type=tel]').length,
                action: visible('a,button,input[type=submit]').some(el => /登\\s*录/.test(el.innerText || el.value || '')),
                jquery: typeof window.jQuery === 'function',
                stylesheets: document.styleSheets.length
            }
        })()`)
        console.log('Anonymous login', {mainStatus, ...summary})
        assert.equal(mainStatus, 200)
        assert(summary.fields && summary.password && summary.action && scripts.size && summary.stylesheets,
            '匿名登录页缺少必要控件、脚本或样式')
    } finally {
        if (!process.env.FDUNAV_PROBE_RETURN) {
            console.log('Scripts', [...scripts], 'page errors', pageErrors, 'failed resources', [...failures])
        }
        await access.invoke(manifest.id, 'browser.close', sessionId, parent).catch(() => {})
        parent.destroy()
    }
}

inspect().then(() => app.exit(0), error => {
    console.error(error.name === 'AssertionError' || /^[\u3400-\u9fff]+$/.test(error.message) ? error.message : '匿名登录检查失败')
    app.exit(1)
})
