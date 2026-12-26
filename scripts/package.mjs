import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {copyFile, mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {join, relative, sep} from 'node:path'
import {zipSync} from 'fflate'
import source from '../plugin.json' with {type: 'json'}
import pkg from '../package.json' with {type: 'json'}
import {root, sdk} from './sdk.mjs'

if (source.apiVersion !== 1 || pkg.version !== source.version) throw Error('API 1 清单版本与包版本不一致。')
const {id, name, description, pages} = source
const native = {apiVersion: 2, id, name, version: pkg.api2Version, description, pages, main: 'backend.mjs'}
const digest = data => createHash('sha256').update(data).digest('hex')

async function archive(dir, file, manifest) {
    for (const item of ['LICENSE', 'README.md']) await copyFile(join(root, item), join(dir, item))
    await writeFile(join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n')
    const contents = Object.create(null)
    const files = await readdir(dir, {recursive: true, withFileTypes: true})
    for (const item of files.filter(entry => entry.isFile()).sort((a,b) =>
        Buffer.compare(Buffer.from(join(a.parentPath, a.name)), Buffer.from(join(b.parentPath, b.name))))) {
        const path = join(item.parentPath, item.name)
        contents[relative(dir, path).split(sep).join('/')] = await readFile(path)
    }
    if (!contents['index.html'] || manifest.main && !contents[manifest.main]) throw Error('构建缺少入口文件。')
    const bytes = zipSync(contents, {level: 6, mtime: new Date(2020, 0, 1)})
    await writeFile(join(root, file), bytes)
    return {file, version: manifest.version, apiVersion: manifest.apiVersion, sha256: digest(bytes)}
}

function revision(cwd) {
    const git = (...args) => execFileSync('git', args, {cwd, windowsHide: true, encoding: 'utf8', stdio: 'pipe'}).trim()
    try {
        return {commit: git('rev-parse','HEAD'), modified: !!git('status','--porcelain')}
    } catch {
        return {commit: null, modified: null}
    }
}

const nativeOnly = process.argv.includes('--native')
const packages = []
if (!nativeOnly) packages.push(await archive(join(root, 'dist'), 'package.zip', source))
packages.push(await archive(join(root, 'dist-api2'), 'package-api2.zip', native))
const receipt = {node: process.version, source: revision(root), sdk: revision(sdk),
    lock: digest(await readFile(join(root, 'package-lock.json'))), packages}
await mkdir(join(root, 'deliveries'), {recursive: true})
await writeFile(join(root, 'deliveries', nativeOnly ? 'build-api2.json' : 'build.json'), JSON.stringify(receipt, null, 2) + '\n')
console.log(receipt)
