/* M2-G1 Unified Workspace File Viewport-Window AmadeusNode.
 * Enforces R-5 workspace root confinement & R-6 secret-file blocklist, and supports exact cursor-based sliding
 * windows (sentence/line/char) for both side-by-side Q&A and streaming long-document read-aloud with mid-read
 * barge-in pause & lossless cursor resume (zero hardcoded single-purpose read-aloud pipeline). */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import type {
  AmadeusNode,
  AmadeusNodeControlCommand,
  AmadeusNodeControlResult,
  AmadeusNodeInspectQuery,
  AmadeusNodeInspectResult,
} from './amadeus-node.ts'
import { createStandardPortDecl, makeNodeReceipt, redactInspectPayload } from './amadeus-node.ts'

export interface WorkspaceFileViewportNodeOptions {
  readonly nodeId?: string
  readonly allowedRoots: readonly string[]
  readonly defaultPath?: string
  readonly defaultWindowSegments?: number
  readonly defaultWindowChars?: number
  readonly maxFileBytes?: number
}

const SECRET_FILE_BASENAME_RE =
  /(?:^\.env(?:\..+)?$|secret|credential|id_rsa|id_ed25519|\.pem$|\.key$|\.p12$|\.pfx$|\.npmrc$|amadeus-local-secrets\.json)/i

const isPathWithinRoots = (candidatePath: string, roots: readonly string[]): boolean => {
  const normCandidate = resolve(candidatePath)
  for (const r of roots) {
    if (!r || !r.trim()) continue
    const normRoot = resolve(r)
    const rel = relative(normRoot, normCandidate)
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
      return true
    }
  }
  return false
}

const splitIntoSentences = (raw: string): readonly string[] => {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    /* Keep natural sentence boundaries across ZH/JP/EN without breaking markdown headings or short bullet lines. */
    const parts = trimmed.match(/[^。！？!?]+[。！？!?]*|[。！？!?]+/g)
    if (!parts) {
      out.push(trimmed)
      continue
    }
    for (const p of parts) {
      const s = p.trim()
      if (s) out.push(s)
    }
  }
  return out
}

export function createWorkspaceFileViewportNode(opts: WorkspaceFileViewportNodeOptions): AmadeusNode {
  const nodeId = opts.nodeId?.trim() || 'node.workspace.viewport'
  const allowedRoots = opts.allowedRoots.map((r) => resolve(r))
  const maxFileBytes = Math.max(4096, Math.min(8 * 1024 * 1024, opts.maxFileBytes ?? 2 * 1024 * 1024))
  let activePath = opts.defaultPath ? resolve(opts.defaultPath) : ''
  let windowSegments = Math.max(1, Math.min(32, opts.defaultWindowSegments ?? 4))
  let windowChars = Math.max(128, Math.min(8192, opts.defaultWindowChars ?? 1600))
  let currentCursor = 0
  let paused = false
  let pausedCursor: number | null = null

  const resolveSafeTargetPath = (rawPath: unknown): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly error: string } => {
    const candidate = typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : activePath
    if (!candidate) {
      return { ok: false, error: 'path-required' }
    }
    const resolved = isAbsolute(candidate)
      ? resolve(candidate)
      : allowedRoots.length > 0
        ? resolve(allowedRoots[0]!, candidate)
        : resolve(candidate)
    if (allowedRoots.length === 0 || !isPathWithinRoots(resolved, allowedRoots)) {
      return { ok: false, error: 'path-outside-allowed-workspace' }
    }
    if (SECRET_FILE_BASENAME_RE.test(basename(resolved))) {
      return { ok: false, error: 'secret-file-prohibited' }
    }
    if (!existsSync(resolved)) {
      return { ok: false, error: 'file-not-found' }
    }
    const st = statSync(resolved)
    if (!st.isFile()) {
      return { ok: false, error: 'not-a-file' }
    }
    if (st.size > maxFileBytes) {
      return { ok: false, error: `file-too-large:${st.size}` }
    }
    return { ok: true, path: resolved }
  }

  return {
    nodeId,
    category: 'input-channel',
    label: 'Workspace File Viewport',
    ports: Object.freeze({
      channels: Object.freeze(['viewport-window'] as const),
      inputs: Object.freeze([]),
      outputs: Object.freeze([
        createStandardPortDecl('viewport-window', 'out') as Extract<ReturnType<typeof createStandardPortDecl>, { direction: 'out' }>,
      ]),
    }),
    inspect: (query: AmadeusNodeInspectQuery): AmadeusNodeInspectResult => {
      const now = Date.now()
      const filter = query.filter ?? {}
      const target = resolveSafeTargetPath(filter['path'])
      if (!target.ok) {
        return {
          ok: false,
          nodeId,
          observedAt: now,
          evidenceDepth: 'pointer-only',
          cursor: null,
          hasMore: false,
          slice: null,
          error: target.error,
        }
      }
      if (target.path !== activePath) {
        activePath = target.path
        if (query.cursor === undefined) {
          currentCursor = 0
          pausedCursor = null
        }
      }
      const rawText = readFileSync(target.path, 'utf8')
      const sanitized = redactInspectPayload(rawText)
      const safeText = String(sanitized.value)
      const unit = filter['unit'] === 'line' || filter['unit'] === 'char' ? filter['unit'] : 'sentence'
      const peek = filter['peek'] === true
      const requestedCursor =
        typeof query.cursor === 'number' && Number.isFinite(query.cursor) && query.cursor >= 0
          ? Math.floor(query.cursor)
          : paused && pausedCursor !== null
            ? pausedCursor
            : currentCursor

      if (unit === 'char') {
        const span = Math.max(64, Math.min(windowChars, Number(query.maxBytes) || windowChars))
        const start = Math.min(safeText.length, requestedCursor)
        const end = Math.min(safeText.length, start + span)
        const chunkText = safeText.slice(start, end)
        const hasMore = end < safeText.length
        if (!peek) currentCursor = end
        return {
          ok: true,
          nodeId,
          observedAt: now,
          evidenceDepth: 'content-verified',
          cursor: hasMore ? end : null,
          hasMore,
          ...(sanitized.redacted ? { redacted: true } : {}),
          slice: {
            path: target.path,
            unit: 'char',
            startCursor: start,
            endCursor: end,
            totalLength: safeText.length,
            paused,
            pausedCursor,
            text: chunkText,
          },
        }
      }

      const items =
        unit === 'line'
          ? safeText.replace(/\r\n/g, '\n').split('\n')
          : splitIntoSentences(safeText)
      const count = Math.max(1, Math.min(32, Number(query.maxItems) || windowSegments))
      const start = Math.min(items.length, requestedCursor)
      const end = Math.min(items.length, start + count)
      const segments = items.slice(start, end).map((text, offset) => ({
        index: start + offset,
        text,
      }))
      const hasMore = end < items.length
      if (!peek) currentCursor = end
      return {
        ok: true,
        nodeId,
        observedAt: now,
        evidenceDepth: 'content-verified',
        cursor: hasMore ? end : null,
        hasMore,
        ...(sanitized.redacted ? { redacted: true } : {}),
        slice: {
          path: target.path,
          unit,
          startCursor: start,
          endCursor: end,
          totalSegments: items.length,
          paused,
          pausedCursor,
          segments,
          text: segments.map((s) => s.text).join('\n'),
        },
      }
    },
    control: (cmd: AmadeusNodeControlCommand): AmadeusNodeControlResult => {
      const now = Date.now()
      const reqId = cmd.requestMessageId
      if (cmd.action === 'seek') {
        const nextCur =
          typeof cmd.cursor === 'number' && Number.isFinite(cmd.cursor) && cmd.cursor >= 0
            ? Math.floor(cmd.cursor)
            : 0
        currentCursor = nextCur
        if (paused) pausedCursor = nextCur
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'pause') {
        paused = true
        if (typeof cmd.cursor === 'number' && Number.isFinite(cmd.cursor) && cmd.cursor >= 0) {
          pausedCursor = Math.floor(cmd.cursor)
          currentCursor = pausedCursor
        } else {
          pausedCursor = currentCursor
        }
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
            makeNodeReceipt('quiescent', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'resume' || cmd.action === 'start') {
        paused = false
        if (typeof cmd.cursor === 'number' && Number.isFinite(cmd.cursor) && cmd.cursor >= 0) {
          currentCursor = Math.floor(cmd.cursor)
        } else if (pausedCursor !== null) {
          currentCursor = pausedCursor
        }
        pausedCursor = null
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'cancelAndDrain') {
        paused = true
        pausedCursor = currentCursor
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
            makeNodeReceipt('quiescent', reqId, nodeId, Date.now()),
          ],
        }
      }
      if (cmd.action === 'modulatePolicy') {
        const policy = cmd.policy ?? {}
        if (typeof policy['windowSegments'] === 'number' && Number.isFinite(policy['windowSegments'])) {
          windowSegments = Math.max(1, Math.min(32, Math.floor(policy['windowSegments'])))
        }
        if (typeof policy['windowChars'] === 'number' && Number.isFinite(policy['windowChars'])) {
          windowChars = Math.max(128, Math.min(8192, Math.floor(policy['windowChars'])))
        }
        if (typeof policy['path'] === 'string' && policy['path'].trim()) {
          const check = resolveSafeTargetPath(policy['path'])
          if (!check.ok) {
            return {
              ok: false,
              receipts: [makeNodeReceipt('receive', reqId, nodeId, now, 'rejected', check.error)],
              error: check.error,
            }
          }
          activePath = check.path
        }
        return {
          ok: true,
          receipts: [
            makeNodeReceipt('receive', reqId, nodeId, now, 'accepted'),
            makeNodeReceipt('control-applied', reqId, nodeId, Date.now()),
          ],
        }
      }
      return {
        ok: false,
        receipts: [makeNodeReceipt('unsupported', reqId, nodeId, now, undefined, `unsupported action ${cmd.action}`)],
        error: `unsupported:${cmd.action}`,
      }
    },
  }
}
