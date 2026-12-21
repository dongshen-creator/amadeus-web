/**
 * Compiles the fixed Windows bridge source with the in-box .NET Framework compiler.
 *
 * The plugin ships one native PE for the operations Node cannot do unprivileged: file identity and a protected
 * DACL on the plugin's own state directory. The source and the compiler path are fixed here; nothing is fetched,
 * installed, or read from the network. On other platforms this script does nothing, because the bridge is a
 * Windows-only artifact.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'scripts', 'windows', 'superagent-bridge.cs')
const output = join(root, 'lib', 'windows', 'superagent-bridge.exe')

/** The in-box compiler, which needs no SDK or package restore. */
const COMPILER = join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')

if (process.platform !== 'win32') {
  console.log('build-windows-bridge: not Windows, so no bridge is built')
} else {
  if (!existsSync(COMPILER)) throw new Error(`build-windows-bridge: the .NET Framework compiler is missing at ${COMPILER}`)
  if (!existsSync(source)) throw new Error(`build-windows-bridge: the bridge source is missing at ${source}`)
  mkdirSync(dirname(output), { recursive: true })
  // A fixed argument list, passed as an array so no shell parses any part of a path.
  const temporary = `${output}.${process.pid}.tmp.exe`
  try {
    execFileSync(COMPILER, ['-nologo', '-target:exe', '-optimize+', '-warnaserror+', `-out:${temporary}`, source], { stdio: 'inherit' })
    renameSync(temporary, output)
  } finally {
    rmSync(temporary, { force: true })
  }
  const size = statSync(output).size
  if (size === 0) throw new Error(`build-windows-bridge: ${output} is empty`)
  const header = readFileSync(output).subarray(0, 2)
  if (header[0] !== 0x4d || header[1] !== 0x5a) throw new Error(`build-windows-bridge: ${output} is not a PE image`)
  console.log(`build-windows-bridge: ${output} (${size} bytes)`)
}
