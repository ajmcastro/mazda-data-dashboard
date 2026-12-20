/** Bundles entry.ts into the one script the native apps run (`make ios-engine`): node native/build.mjs <out> */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const here = dirname(fileURLToPath(import.meta.url))
const out = process.argv[2]
if (!out) throw new Error('usage: node native/build.mjs <out.js>')

const native = {
  name: 'native',
  resolveId(id, importer) {
    // rows arrive from native DuckDB, not as Arrow tables
    if (id === './convert' && importer?.endsWith('/engine/db.ts')) return resolve(here, 'rows.ts')
    // the Node build of fflate asks for worker_threads
    if (id === 'fflate') return resolve(here, '../node_modules/fflate/esm/browser.js')
    // the shared modules are outside this folder: their packages are this one's
    if (id === 'three') return this.resolve('three', resolve(here, 'entry.ts'))
    if (id === 'react') return resolve(here, 'react.ts')
    if (id.startsWith('@frontend/')) return this.resolve(resolve(here, '../../frontend/src', id.slice('@frontend/'.length)), importer)
    if (id.endsWith('?raw')) return `\0raw:${resolve(dirname(importer), id.slice(0, -4))}`
    return null
  },
  load(id) {
    if (!id.startsWith('\0raw:')) return null
    return { code: `export default ${JSON.stringify(readFileSync(id.slice(5), 'utf8'))}`, moduleType: 'js' }
  },
}

const bundle = await rolldown({ input: resolve(here, 'entry.ts'), plugins: [native] })
const { output } = await bundle.write({ file: resolve(out), format: 'iife', minify: true })
console.log(`${out}: ${Math.round(output[0].code.length / 1024)} KB`)
