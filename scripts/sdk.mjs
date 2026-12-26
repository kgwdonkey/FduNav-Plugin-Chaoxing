import {existsSync} from 'node:fs'
import {join, resolve} from 'node:path'
import config from '../tsconfig.json' with {type:'json'}

export const root = resolve(import.meta.dirname, '..')
const candidates = config.compilerOptions.paths['@host/*'].map(pattern => resolve(root, pattern.replace(/\/src\/\*$/, '')))
const supportsBoth = dir => existsSync(join(dir, 'src/plugin-sdk/legacy-api.ts'))
const preferred = process.env.FDUNAV_SDK || process.env.FDUNAV_HOST
export const sdk = preferred ? resolve(preferred) : candidates.find(supportsBoth)
if (!sdk || !supportsBoth(sdk)) throw Error('请将 FDUNAV_SDK 指向同时提供 API 2 与 API 1 兼容层的桌面主程序源码。')
