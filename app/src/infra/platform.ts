/**
 * Platform-native path and text facts the plugin reads on every host.
 *
 * On Windows a path is accepted when it is drive-absolute (`D:\dir`) or a POSIX absolute path
 * (`/srv/state`), which existing configuration files and tests already use. Drive-relative
 * (`D:dir`), root-relative (`\dir`, which depends on the current drive) and UNC paths are refused:
 * a share names another machine's directory, which no deployment setting here identifies.
 * On POSIX the rule is unchanged: an absolute path starts with `/`.
 *
 * Documentation comparisons always use forward slashes, so a Windows checkout lists the same
 * repo-relative names as a POSIX one. Nothing here touches the filesystem.
 */
import { isAbsolute, relative, sep } from 'node:path'

/** Whether `value` is a native absolute path this plugin accepts on `platform`. */
export function nativeAbsolute(value: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return isAbsolute(value) && value.startsWith('/')
  // UNC (`\\server\share`, `//server/share`) identifies another machine, and a rooted path without a
  // drive (`\dir`) resolves against whatever drive the process happens to use: neither is accepted.
  if (/^[\\/]{2}/.test(value) || value.startsWith('\\')) return false
  // What remains is a POSIX absolute path, or a drive-absolute one with a separator after the colon.
  if (value.startsWith('/')) return !value.startsWith('//')
  return /^[A-Za-z]:[\\/]/.test(value)
}

/** A path relative to `root`, in the forward-slash form documents use. */
export function repoRelative(root: string, path: string): string {
  return relative(root, path).split(sep).join('/')
}

/**
 * Whether `path` is inside `root`, after both are made relative from the same base.
 * `path` itself counts as inside. A `..` result is outside on every platform.
 */
export function insideRoot(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
