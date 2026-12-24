import {copyFile, readFile, readdir, writeFile} from 'node:fs/promises'
import {join, relative, sep} from 'node:path'
import {zipSync} from 'fflate'

const root = join(import.meta.dirname, '..')
const dir = join(root, 'dist')
const contents = Object.create(null)
for (const file of ['plugin.json', 'LICENSE', 'README.md']) {
    await copyFile(join(root, file), join(dir, file))
}
for (const item of await readdir(dir, {recursive: true, withFileTypes: true})) {
    if (!item.isFile()) continue
    const path = join(item.parentPath, item.name)
    contents[relative(dir, path).split(sep).join('/')] = await readFile(path)
}
await writeFile(join(root, 'package.zip'), zipSync(contents, {level: 6, mtime: new Date(2020, 0, 1)}))
