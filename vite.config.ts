import {resolve} from 'node:path'
import {defineConfig} from 'vite'

export default defineConfig({
    base: './',
    resolve: {alias: {'@host': resolve(import.meta.dirname, '../FduNav-Desktop-Chaoxing/src')}},
    build: {target: 'es2022', license: {fileName: 'THIRD-PARTY-LICENSES.md'}}
})
