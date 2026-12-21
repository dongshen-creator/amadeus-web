/** Loads packaged built-in skill definitions and prompt templates from disk. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { insideRoot, nativeAbsolute } from '../infra/platform.ts'
import { packagePath } from '../infra/paths.ts'
/**
 * Reads a text file with normalized Unix line endings.
 * @throws Naming the file when it is missing or whitespace-only, because `dsh-superagent` cannot load without it.
 */
function text(file: string): string {
  let value: string
  try { value = readFileSync(file, 'utf8').replaceAll('\r\n', '\n') }
  catch (error) {
    throw (error as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(`Missing packaged file: ${file}`, { cause: error }) : error
  }
  if (!value.trim()) throw new Error(`Empty packaged file: ${file}`)
  return value
}
function load(name: string) {
  const path = packagePath('skills', `dsh-superagent-${name}`, 'SKILL.md'), body = text(path)
  const match = /^---\nname: ([^\n]+)\ndescription: ([^\n]+)\n---\n\n([\s\S]*)$/.exec(body)
  if (!match) throw new Error(`Invalid packaged skill: ${path}`)
  return { name: match[1]!, description: match[2]!, content: match[3]!, path }
}
export const bundledSkills = { feishu: load('feishu'), github: load('github') }
/**
 * Loads a built-in prompt file (`prompts/<name>.md`). Source `.md` files are written one sentence per line for
 * readable diffs; `promptFile` joins lines within each paragraph with spaces while keeping blank-line paragraph breaks.
 * @param name - the prompt's path below the root, without the `.md` suffix, such as `team/communication`.
 * @param root - the directory the name is resolved in: the package's `prompts/` unless a caller names another one,
 * as a test does for a file it wrote in its own temporary directory.
 */
export function promptFile(name: string, root: string = packagePath('prompts')): string {
  // A name addresses a file below the root and nothing else. An absolute or drive-relative name is
  // checked before joining, because joining one onto the root would swallow its drive; a name that
  // climbs out with `..` is caught by the containment check below. Both are refused by name.
  if (nativeAbsolute(name) || /^[A-Za-z]:/.test(name) || /^[\\/]/.test(name)) {
    throw new Error(`Prompt name must be relative to ${root}: ${name}`)
  }
  const file = join(root, `${name}.md`)
  if (!insideRoot(root, file)) throw new Error(`Prompt name must stay inside ${root}: ${name}`)
  const paragraphs = text(file).trim().split(/\n(?:[ \t]*\n)+/)
  return paragraphs.map(paragraph => paragraph.split('\n').map(line => line.trim()).join(' ')).join('\n')
}
