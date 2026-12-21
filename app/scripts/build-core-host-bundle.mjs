/* Packages the zero-external-import Amadeus core plugin into the standalone DSH bundle at ../bundles/amadeus-core-host. */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const appDir = resolve(__dirname, '..')
const srcLibDir = join(appDir, 'lib')
const bundleDir = resolve(appDir, '..', 'bundles', 'amadeus-core-host')
const outLibDir = join(bundleDir, 'lib')
const outOrchDir = join(outLibDir, 'orchestration')

const corePluginSrc = join(srcLibDir, 'orchestration', 'core-plugin.js')
const corePluginText = readFileSync(corePluginSrc, 'utf8')

/* Clean previous generated lib/ inside bundle and recreate. */
rmSync(outLibDir, { recursive: true, force: true })
mkdirSync(outOrchDir, { recursive: true })

/* Copy core-plugin.js and any local relative chunk(s) it imports from ../<chunk>.js. */
copyFileSync(corePluginSrc, join(outOrchDir, 'core-plugin.js'))
const relImportRe = /from\s+["']\.\.\/([^"']+\.js)["']/g
let match
let copiedChunks = 0
while ((match = relImportRe.exec(corePluginText)) !== null) {
  const chunkName = match[1]
  copyFileSync(join(srcLibDir, chunkName), join(outLibDir, chunkName))
  copiedChunks += 1
}

/* Also copy any transitive relative chunk imported by those chunks if present. */
for (const entry of readdirSync(outLibDir)) {
  if (!entry.endsWith('.js')) continue
  const chunkText = readFileSync(join(outLibDir, entry), 'utf8')
  const sameDirRe = /from\s+["']\.\/([^"']+\.js)["']/g
  let sub
  while ((sub = sameDirRe.exec(chunkText)) !== null) {
    const subName = sub[1]
    copyFileSync(join(srcLibDir, subName), join(outLibDir, subName))
    copiedChunks += 1
  }
}

writeFileSync(
  join(bundleDir, 'index.js'),
  "/* Standalone zero-external-import DSH Host plugin entry providing ctx.amadeus. */\nexport { name, apply, createAmadeusCoreInstance } from './lib/orchestration/core-plugin.js'\n",
  'utf8',
)

console.log(`build-core-host-bundle: ${bundleDir} (core-plugin.js + ${copiedChunks} chunk(s), zero external imports)`)
