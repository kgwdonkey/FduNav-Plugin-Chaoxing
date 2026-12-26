import {execFileSync} from 'node:child_process'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {root, sdk} from './sdk.mjs'

const temp = mkdtempSync(join(root, 'node_modules', '.chaoxing-ts-'))
try {
    const file = join(temp, 'tsconfig.json')
    writeFileSync(file, JSON.stringify({
        extends: join(root, 'tsconfig.json'),
        ...(process.argv.includes('--native') ? {include: [join(root, 'src/native.ts'), join(root, 'src/backend.ts')]} : {}),
        compilerOptions: {paths: {'@host/*': [join(sdk, 'src/*')]}}
    }))
    execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', file],
        {stdio: 'inherit', windowsHide: true})
} finally {
    rmSync(temp, {recursive: true, force: true})
}
