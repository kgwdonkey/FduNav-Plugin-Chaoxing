import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync, lstatSync, readFileSync, readdirSync, realpathSync} from 'node:fs'
import {basename, dirname, join, resolve, sep} from 'node:path'
import {build} from 'vite'

const host = process.env.FDUNAV_HOST ? resolve(process.env.FDUNAV_HOST) : (await import('../scripts/sdk.mjs')).sdk
const inputs = process.argv.slice(2)
assert(inputs.length, '请传入解压后的插件目录、源码目录、plugin.json 或存放这些插件的目录')

async function compile(root) {
    const customServices = existsSync(join(root, 'src/main/plugin-services.ts'))
    const {output} = await build({
        root, configFile: false, envFile: false, logLevel: 'error',
        ssr: {noExternal: ['semver']},
        plugins: [{
            name: 'compat', enforce: 'pre',
            resolveId(id) {
                if (id === 'virtual:compat' || id === 'electron') return '\0' + id
            },
            load(id) {
                if (id === '\0electron') return 'export const dialog = {}'
                if (id === '\0virtual:compat') return `
                    export {parsePluginManifest, pluginEntries} from '/src/main/plugin-manifest.ts'
                    ${customServices ? "export {resolveService} from '/src/main/plugin-services.ts'" : ''}
                    export {browserPolicy} from '/src/main/network/browser-policy.ts'
                    export {captureRules} from '/src/main/plugin-capture.ts'
                `
            }
        }],
        build: {
            ssr: true, target: 'node24', write: false, copyPublicDir: false,
            rolldownOptions: {input: 'virtual:compat', output: {format: 'es', paths: {cheerio: import.meta.resolve('cheerio')}}}
        }
    })
    const {code} = output.find(chunk => chunk.isEntry)
    return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}

function packages(input) {
    const path = resolve(input)
    if (basename(path) === 'plugin.json') return [dirname(path)]
    if (existsSync(join(path, 'plugin.json'))) return [path]
    const paths = readdirSync(path, {withFileTypes: true}).filter(file => file.isDirectory())
        .map(file => join(path, file.name)).filter(dir => existsSync(join(dir, 'plugin.json')))
    assert(paths.length, '找不到插件清单 ' + input)
    return paths
}

async function elearning({resolveService}, manifest) {
    assert.equal(typeof resolveService, 'function', '当前宿主不提供旧版教学服务路由')
    const actions = {
        assignments: 'net.request', submission: 'net.request', submitText: 'net.request',
        submitFiles: 'transfer.upload', attachments: 'net.request', attachment: 'transfer.download',
        assignment: 'browser.openResource'
    }
    for (const [operation, action] of Object.entries(actions)) {
        const request = {operation, service: 'elearning', requestId: 'fixture'}
        const route = resolveService(action, request, manifest)
        assert.equal(typeof route.run, 'function')
        assert.throws(() => resolveService(action, request, {...manifest, accessPermissions: []}))
        assert.throws(() => resolveService(action, request, {...manifest, hostPermissions: []}))
        if (operation !== 'assignments') continue
        const pages = new Map([
            ['/dash', null],
            ['/api/v1/courses', [{id: 5, name: '测试课程'}]],
            ['/api/v1/courses/5/assignments', [{id: 9, name: '测试作业',
                submission: {assignment_id: 9, workflow_state: 'unsubmitted'}}]]
        ])
        const rows = await route.run({
            username: 'fixture', signal: new AbortController().signal, check() {},
            db: {getTodos: () => [], hasElearningImport: () => false},
            accounts: {withServiceSession: read => read(async (input, parse) => {
                const url = new URL(input)
                assert.equal(url.origin, 'https://elearning.fudan.edu.cn')
                assert(pages.has(url.pathname))
                return parse(JSON.stringify(pages.get(url.pathname)))
            })}
        })
        assert.deepEqual(rows.map(row => [row.courseId, row.assignmentId, row.title, row.state]),
            [['5', '9', '测试作业', 'unsubmitted']])
    }
}

function planner({browserPolicy, captureRules}, manifest) {
    const origin = 'https://xk.fudan.edu.cn'
    const {captureOrigins} = browserPolicy({url: origin, allowedOrigins: [origin], auth: 'fudan-uis'}, manifest.hostPermissions)
    const [rule] = captureRules({rules: [{name: 'lessons', urlPattern: origin + '/lessons*'}]}, captureOrigins)
    assert(rule.match(origin + '/lessons?page=2'))
    assert(!rule.match('https://other.fudan.edu.cn/lessons'))
    assert.throws(() => captureRules({rules: [{name: 'other', urlPattern: 'https://unlisted.test/*'}]}, captureOrigins))
}

const api = await compile(host)
const roots = [...new Set(inputs.flatMap(packages).map(path => realpathSync(path)))].sort()
const digest = createHash('sha256')
let passed = 0
for (const root of roots) {
    try {
        const source = JSON.parse(readFileSync(join(root, 'plugin.json'), 'utf8').replace(/^\uFEFF/, ''))
        const manifest = api.parsePluginManifest(source)
        const entries = new Set(api.pluginEntries(manifest))
        if (manifest.nativeHelper) {
            assert.deepEqual(manifest.nativeHelper, source.nativeHelper)
            entries.add(manifest.nativeHelper.entry)
        }
        for (const entry of entries) {
            const path = join(root, entry)
            assert(lstatSync(path).isFile() && realpathSync(path).startsWith(root + sep), '入口无效 ' + entry)
        }
        const notes = []
        if (source.nativeHelper) notes.push(manifest.nativeHelper ? '识别 nativeHelper' : '宿主忽略 nativeHelper')
        if (manifest.id === 'com.github.narcissus.elearning') {
            await elearning(api, manifest)
            notes.push('7 条服务路由、权限拒绝及模拟作业查询')
        }
        if (manifest.id === 'com.github.avenirlogos.course-planner') {
            planner(api, manifest)
            notes.push('复旦身份网页及响应采集规则')
        }
        digest.update(JSON.stringify(manifest))
        console.log('PASS', basename(root), manifest.name, manifest.version, ...notes)
        passed++
    } catch (error) {
        process.exitCode = 1
        console.error('FAIL', basename(root), error.message)
    }
}
const checksum = digest.digest('hex')
console.log(basename(host), passed + '/' + roots.length, '清单解析结果 SHA-256', checksum)
if (process.env.FDUNAV_EXPECTED) assert.equal(checksum, process.env.FDUNAV_EXPECTED, '清单解析结果与基线不同')
