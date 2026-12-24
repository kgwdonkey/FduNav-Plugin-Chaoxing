import {execFileSync} from 'node:child_process'
import {mkdtempSync, rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {build} from 'vite'

const tests = import.meta.dirname
const mode = process.argv[2] === '--login' ? 'login' : process.argv[2] === '--host' ? 'host' : 'session'
const host = resolve(process.env.FDUNAV_HOST || join(tests, '../../FduNav-Desktop-Chaoxing'))
const electron = createRequire(join(host, 'package.json'))('electron')
const temporary = mkdtempSync(join(tmpdir(), 'fdunav-session-'))
try {
    const outDir = join(temporary, 'build')
    const alias = {'@host': join(host, 'src/main')}
    if (mode !== 'login') alias['./network/service'] = join(tests, 'session-resolver.mjs')
    await build({
        configFile: false, envFile: false, logLevel: 'error',
        resolve: {alias},
        ssr: {noExternal: true},
        build: {
            ssr: join(tests, mode + '-electron.mjs'),
            target: 'node24', outDir, copyPublicDir: false,
            rolldownOptions: {external: ['electron', /^pdfjs-dist\//], output: {format: 'cjs', entryFileNames: 'fixture.cjs'}}
        }
    })
    if (mode === 'session') execFileSync('openssl', ['req', '-config', '-', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-subj', '/CN=*.fdunav.test', '-keyout', 'key.pem', '-out', 'cert.pem'], {
        cwd: temporary, input: '[req]\ndistinguished_name=dn\n[dn]\n', stdio: 'pipe', windowsHide: true, timeout: 15_000
    })
    const profile = join(temporary, 'profile')
    const env = {...process.env, FDUNAV_USER_DATA_DIR: profile, FDUNAV_HOST: host, FDUNAV_PLUGIN_ROOT: join(tests, '..')}
    delete env.ELECTRON_RUN_AS_NODE
    execFileSync(electron, [join(outDir, 'fixture.cjs'), '--user-data-dir=' + profile,
        '--disable-background-networking', '--disable-component-update'], {
        cwd: temporary, windowsHide: true, stdio: 'inherit', env, timeout: 60_000
    })
} finally {
    rmSync(temporary, {recursive: true, force: true, maxRetries: 10, retryDelay: 150})
}
