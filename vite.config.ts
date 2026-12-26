import {resolve} from 'node:path'
import {defineConfig} from 'vite'
import {sdk} from './scripts/sdk.mjs'

export default defineConfig(({mode}) => ({
    base: './',
    resolve: {alias: {'@host': resolve(sdk, 'src')}},
    plugins: mode === 'native' ? [{
        name: 'chaoxing-api2',
        transformIndexHtml: {order: 'pre', handler: html => html.replace('/src/main.ts', '/src/native.ts')}
    }] : [],
    ssr: {noExternal: true},
    build: mode === 'backend' ? {
        target: 'node24', ssr: 'src/backend.ts', outDir: 'dist-api2', emptyOutDir: false,
        license: {fileName: 'BACKEND-LICENSES.md'},
        rolldownOptions: {output: {format: 'es', entryFileNames: 'backend.mjs'}}
    } : {
        target: 'es2022', outDir: mode === 'native' ? 'dist-api2' : 'dist',
        license: {fileName: 'THIRD-PARTY-LICENSES.md'}
    }
}))
