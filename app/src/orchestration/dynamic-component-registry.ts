/* Host-resident Dynamic Component Registry: hot-registers & persists cli-json / js-module / mcp-tool AmadeusNodes
 * under R-5 secret & workspace-path guards and 2-tier DSH permission gate, with real child-process drain on stop/unregister. */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ComponentCategory, ComponentDecl, Id, JsonValue, Schema, SourceDecl } from './ir.ts'
import type { ComponentHandler } from './host-service.ts'

export type DynamicComponentRunner =
  | {
      readonly kind: 'cli-json'
      readonly command: string
      readonly args?: readonly string[]
      readonly cwd?: string
      readonly timeoutMs?: number
      readonly pollIntervalMs?: number
      readonly cursorFile?: string
    }
  | {
      readonly kind: 'js-module'
      readonly modulePath: string
      readonly exportName?: string
    }
  | {
      readonly kind: 'mcp-tool'
      readonly toolName: string
      readonly staticArgs?: Readonly<Record<string, JsonValue>>
    }

export interface DynamicComponentSpec {
  readonly componentId: Id
  readonly capabilityId: Id
  readonly version?: string
  readonly category: ComponentCategory
  readonly sourceId?: Id
  readonly audienceScope?: Id
  readonly maxInstances?: number
  readonly description?: string
  readonly runner: DynamicComponentRunner
  readonly createdAt?: number
}

export interface DynamicComponentRegistrationOptions {
  readonly permissionPreset?: string
  readonly createdBy?: 'model' | 'user' | 'config'
  readonly hostApprovalVerified?: boolean
  readonly allowedWorkspacePaths?: readonly string[]
  readonly defaultSchema: Schema
  readonly invokeMcpTool?: (
    toolName: string,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ) => Promise<unknown>
  readonly onInputEvent?: (sourceId: Id, payload: Readonly<Record<string, JsonValue>>, causationId?: Id) => void
}

const SECRET_KEY_RE = /^(secret|api[_-]?key|password|passwd|private[_-]?key|access[_-]?token|auth[_-]?token|credential)$/i

export function containsDynamicSecretField(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || value === undefined || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some((v) => containsDynamicSecretField(v, depth + 1))
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === 'secret' && v === true) return true
    if (SECRET_KEY_RE.test(k) && v !== false && v !== null && v !== undefined && v !== '') return true
    if (containsDynamicSecretField(v, depth + 1)) return true
  }
  return false
}

function isPathInsideAnyRoot(targetPath: string, allowedRoots: readonly string[]): boolean {
  if (allowedRoots.length === 0) return true
  const resolvedTarget = resolve(targetPath)
  for (const root of allowedRoots) {
    const resolvedRoot = resolve(root)
    const rel = relative(resolvedRoot, resolvedTarget)
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return true
  }
  return false
}

export function validateDynamicComponentRegistration(
  spec: DynamicComponentSpec,
  opts: {
    readonly permissionPreset?: string
    readonly createdBy?: 'model' | 'user' | 'config'
    readonly hostApprovalVerified?: boolean
    readonly allowedWorkspacePaths?: readonly string[]
  },
): { readonly ok: true } | { readonly ok: false; readonly code: string; readonly r5Blocked?: boolean; readonly message: string } {
  if (!spec || typeof spec !== 'object') {
    return { ok: false, code: 'invalid-spec', message: 'Dynamic component spec must be an object.' }
  }
  const capId = String(spec.capabilityId || '').trim()
  const compId = String(spec.componentId || '').trim()
  if (!capId || !compId) {
    return { ok: false, code: 'invalid-spec', message: 'componentId and capabilityId are required.' }
  }
  if (!['input-channel', 'processing', 'output-channel'].includes(spec.category)) {
    return { ok: false, code: 'invalid-spec', message: `invalid category: ${String(spec.category)}` }
  }
  if (!spec.runner || !['cli-json', 'js-module', 'mcp-tool'].includes(spec.runner.kind)) {
    return { ok: false, code: 'invalid-runner', message: 'runner.kind must be cli-json, js-module, or mcp-tool.' }
  }
  /* R-5 Mechanical Guard #1: secret:true or credential fields NEVER allowed in dynamic component declarations/runners. */
  if (containsDynamicSecretField(spec)) {
    return {
      ok: false,
      code: 'secret-crossing',
      r5Blocked: true,
      message: 'R-5 mechanical reject: secret:true or credential fields are forbidden in dynamic component definitions.',
    }
  }
  /* R-5 Mechanical Guard #2: path confinement when allowedWorkspacePaths is configured. */
  const allowedRoots = (opts.allowedWorkspacePaths ?? []).map((p) => String(p || '').trim()).filter(Boolean)
  if (allowedRoots.length > 0) {
    const pathsToCheck: string[] = []
    if (spec.runner.kind === 'cli-json') {
      if (spec.runner.cwd) pathsToCheck.push(spec.runner.cwd)
      if (spec.runner.cursorFile) pathsToCheck.push(spec.runner.cursorFile)
    } else if (spec.runner.kind === 'js-module') {
      if (spec.runner.modulePath) pathsToCheck.push(spec.runner.modulePath)
    }
    for (const p of pathsToCheck) {
      if (!isPathInsideAnyRoot(p, allowedRoots)) {
        return {
          ok: false,
          code: 'workspace-out-of-bounds',
          r5Blocked: true,
          message: `R-5 mechanical reject: path "${p}" is outside allowed workspace directories.`,
        }
      }
    }
  }
  /* Two-tier DSH permission gate:
   * - Tier 2 ('danger-full-access') or createdBy === 'config': auto-admits.
   * - Tier 1 ('read-only'/'workspace-write'/'auto'): requires host-verified human approval for cli-json/js-module runners. */
  const preset = String(opts.permissionPreset || 'auto').trim().toLowerCase()
  const createdBy = opts.createdBy ?? 'model'
  const isTier2 = preset === 'danger-full-access'
  const requiresApproval = !isTier2 && createdBy !== 'config' && (spec.runner.kind === 'cli-json' || spec.runner.kind === 'js-module')
  if (requiresApproval && opts.hostApprovalVerified !== true) {
    return {
      ok: false,
      code: 'approval-required',
      message: `Tier-1 (${preset}) requires host-verified human approval to register ${spec.runner.kind} component "${capId}".`,
    }
  }
  return { ok: true }
}

export function buildDynamicComponentArtifacts(
  spec: DynamicComponentSpec,
  opts: DynamicComponentRegistrationOptions,
): {
  readonly decl: ComponentDecl
  readonly sourceDecl: SourceDecl | null
  readonly handler: ComponentHandler
  readonly disposeRuntime: () => void
} {
  const version = String(spec.version || '1.0.0').trim()
  const maxInstances =
    typeof spec.maxInstances === 'number' && Number.isFinite(spec.maxInstances) && spec.maxInstances >= 1
      ? Math.min(16, Math.round(spec.maxInstances))
      : 8
  const farExpiry = Date.now() + 365 * 24 * 3600_000
  const envInPort = Object.freeze({
    name: 'input',
    direction: 'in' as const,
    eventType: 'amadeus.envelope',
    schema: opts.defaultSchema,
    classification: 'local-text',
    maxPayloadBytes: 16_384,
    required: false,
    purpose: 'consume' as const,
  })
  const envOutPort = Object.freeze({
    name: 'output',
    direction: 'out' as const,
    eventType: 'amadeus.envelope',
    schema: opts.defaultSchema,
    classification: 'local-text',
    maxPayloadBytes: 16_384,
  })

  const sourceId =
    spec.category === 'input-channel'
      ? String(spec.sourceId || `src.dynamic.${spec.capabilityId.replace(/[^A-Za-z0-9._-]/g, '-')}`)
      : null
  const pollIntervalMs =
    spec.runner.kind === 'cli-json' && typeof spec.runner.pollIntervalMs === 'number' && spec.runner.pollIntervalMs >= 100
      ? Math.min(300_000, Math.round(spec.runner.pollIntervalMs))
      : null

  const sourceDecl: SourceDecl | null = sourceId
    ? Object.freeze({
        sourceId,
        version,
        eventType: 'amadeus.envelope',
        schema: opts.defaultSchema,
        classification: 'local-text',
        maxPayloadBytes: 16_384,
        expiresAt: farExpiry,
        delivery:
          pollIntervalMs !== null
            ? Object.freeze({ kind: 'polling' as const, intervalMs: pollIntervalMs, durationMs: 604_800_000 })
            : Object.freeze({ kind: 'event' as const }),
      })
    : null

  const baseCommon = {
    componentId: spec.componentId,
    version,
    capabilityId: spec.capabilityId,
    maxInstances,
    classifications: Object.freeze(['local-text']),
    activations: Object.freeze(['finite' as const, 'event-driven' as const]),
    control: Object.freeze({ context: true as const, receipt: true as const, cancel: true, quiescent: true }),
    budget: Object.freeze({ maxSteps: 16, maxWallMs: 60_000, maxTokens: 16_384 }),
    expiresAt: farExpiry,
  }

  let decl: ComponentDecl
  if (spec.category === 'input-channel') {
    decl = Object.freeze({
      ...baseCommon,
      category: 'input-channel' as const,
      sourceId: sourceId!,
      inputs: Object.freeze([]),
      outputs: Object.freeze([envOutPort]),
    })
  } else if (spec.category === 'output-channel') {
    decl = Object.freeze({
      ...baseCommon,
      category: 'output-channel' as const,
      audienceScope: String(spec.audienceScope || 'local-workspace'),
      inputs: Object.freeze([envInPort]),
      outputs: Object.freeze([]),
    })
  } else {
    decl = Object.freeze({
      ...baseCommon,
      category: 'processing' as const,
      execution: 'native' as const,
      inputs: Object.freeze([envInPort]),
      outputs: Object.freeze([envOutPort]),
    })
  }

  const activeChildren = new Set<ChildProcess>()
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let disposed = false

  const killChild = (child: ChildProcess): void => {
    try {
      if (!child.killed) child.kill('SIGTERM')
    } catch {
      /* ignore */
    }
    setTimeout(() => {
      try {
        if (!child.killed && child.exitCode === null) child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
    }, 150).unref?.()
  }

  const runCliJsonOnce = (
    payloadObj: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, JsonValue>> =>
    new Promise((resolvePromise, rejectPromise) => {
      if (disposed || signal?.aborted) {
        rejectPromise(new Error('cli-json aborted before start'))
        return
      }
      if (spec.runner.kind !== 'cli-json') {
        rejectPromise(new Error('not cli-json runner'))
        return
      }
      const timeoutMs = Math.max(500, Math.min(60_000, Number(spec.runner.timeoutMs) || 15_000))
      const child = spawn(spec.runner.command, [...(spec.runner.args ?? [])], {
        cwd: spec.runner.cwd || undefined,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      activeChildren.add(child)
      let stdout = ''
      let stderr = ''
      let settled = false

      const finish = (err: Error | null, out?: Record<string, JsonValue>) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        activeChildren.delete(child)
        signal?.removeEventListener('abort', onAbort)
        if (err) rejectPromise(err)
        else resolvePromise(out ?? {})
      }

      const onAbort = () => {
        killChild(child)
        finish(new Error('cli-json aborted by signal'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      const timer = setTimeout(() => {
        killChild(child)
        finish(new Error(`cli-json timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      timer.unref?.()

      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        if (stdout.length < 65_536) stdout += chunk.slice(0, 65_536 - stdout.length)
      })
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (chunk: string) => {
        if (stderr.length < 4_096) stderr += chunk.slice(0, 4_096 - stderr.length)
      })
      child.on('error', (err) => finish(err))
      child.on('close', (code) => {
        if (code !== 0 && !stdout.trim()) {
          finish(new Error(`cli-json exited ${code}: ${stderr.trim() || 'no output'}`))
          return
        }
        const raw = stdout.trim()
        if (!raw) {
          finish(null, { text: '', summary: '' })
          return
        }
        try {
          const parsed = JSON.parse(raw) as unknown
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            finish(null, parsed as Record<string, JsonValue>)
            return
          }
          finish(null, { text: String(parsed).slice(0, 15_000), summary: String(parsed).slice(0, 240) })
        } catch {
          finish(null, { text: raw.slice(0, 15_000), summary: raw.slice(0, 240) })
        }
      })

      try {
        child.stdin?.write(JSON.stringify(payloadObj))
        child.stdin?.end()
      } catch (err) {
        killChild(child)
        finish(err instanceof Error ? err : new Error(String(err)))
      }
    })

  const readCursor = (): string | null => {
    if (spec.runner.kind !== 'cli-json' || !spec.runner.cursorFile) return null
    try {
      if (!existsSync(spec.runner.cursorFile)) return null
      const parsed = JSON.parse(readFileSync(spec.runner.cursorFile, 'utf8')) as { cursor?: unknown }
      return typeof parsed?.cursor === 'string' ? parsed.cursor : null
    } catch {
      return null
    }
  }
  const writeCursor = (cursor: string): void => {
    if (spec.runner.kind !== 'cli-json' || !spec.runner.cursorFile || !cursor) return
    try {
      mkdirSync(dirname(spec.runner.cursorFile), { recursive: true })
      writeFileSync(spec.runner.cursorFile, JSON.stringify({ cursor, updatedAt: Date.now() }), 'utf8')
    } catch {
      /* ignore */
    }
  }

  /* Optional declarative bounded polling for cli-json input-channel (waiting-external when idle, zero model polling). */
  if (spec.category === 'input-channel' && sourceId && pollIntervalMs !== null && typeof opts.onInputEvent === 'function') {
    let pollInFlight = false
    pollTimer = setInterval(() => {
      if (disposed || pollInFlight) return
      pollInFlight = true
      const cur = readCursor()
      void runCliJsonOnce({ mode: 'poll', cursor: cur, sourceId })
        .then((res) => {
          if (disposed) return
          const nextCursor = typeof res['nextCursor'] === 'string' ? res['nextCursor'] : typeof res['cursor'] === 'string' ? res['cursor'] : ''
          if (nextCursor && nextCursor === cur) return
          if (nextCursor) writeCursor(nextCursor)
          const txt = typeof res['text'] === 'string' ? res['text'].trim() : ''
          if (txt) {
            opts.onInputEvent!(
              sourceId,
              { text: txt.slice(0, 15_000), summary: String(res['summary'] || txt).slice(0, 240) },
              nextCursor ? `cursor:${sourceId}:${nextCursor}` : undefined,
            )
          }
        })
        .catch(() => {
          /* isolate polling error */
        })
        .finally(() => {
          pollInFlight = false
        })
    }, pollIntervalMs)
    pollTimer.unref?.()
  }

  const handler: ComponentHandler = async (inputs, exec) => {
    const primary = inputs['input'] ?? Object.values(inputs)[0] ?? {}
    const inputObj =
      primary && typeof primary === 'object' && !Array.isArray(primary)
        ? (primary as Record<string, JsonValue>)
        : { text: typeof primary === 'string' ? primary : '' }

    let outRecord: Record<string, JsonValue> = {}
    if (spec.runner.kind === 'cli-json') {
      outRecord = await runCliJsonOnce(
        {
          input: inputObj,
          config: exec.nodeConfig ?? {},
          targetBinding: exec.nodeTargetBinding ?? null,
          nodeId: exec.nodeId,
          topologyId: exec.topologyId ?? null,
          correlationId: exec.causationId ?? exec.runId,
          cursor: readCursor(),
        },
        exec.signal,
      )
      if (typeof outRecord['nextCursor'] === 'string' && outRecord['nextCursor']) {
        writeCursor(outRecord['nextCursor'])
      }
    } else if (spec.runner.kind === 'js-module') {
      const modUrl = pathToFileURL(resolve(spec.runner.modulePath)).href
      const mod = (await import(modUrl)) as Record<string, unknown>
      const fnName = spec.runner.exportName || 'default'
      const candidate = mod[fnName] ?? mod['execute'] ?? mod['run'] ?? mod['default']
      if (typeof candidate === 'function') {
        const res = await (candidate as (inp: unknown, ctx: unknown) => Promise<unknown> | unknown)(inputObj, {
          nodeId: exec.nodeId,
          topologyId: exec.topologyId,
          config: exec.nodeConfig ?? {},
          targetBinding: exec.nodeTargetBinding ?? null,
          signal: exec.signal,
        })
        outRecord =
          res && typeof res === 'object' && !Array.isArray(res)
            ? (res as Record<string, JsonValue>)
            : { text: String(res ?? '').slice(0, 15_000) }
      } else if (candidate && typeof candidate === 'object' && typeof (candidate as { execute?: unknown }).execute === 'function') {
        const res = await (candidate as { execute: (i: unknown, c: unknown) => Promise<unknown> }).execute(inputObj, exec)
        outRecord =
          res && typeof res === 'object' && !Array.isArray(res)
            ? (res as Record<string, JsonValue>)
            : { text: String(res ?? '').slice(0, 15_000) }
      } else {
        throw new Error(`js-module ${spec.runner.modulePath} does not export callable "${fnName}"`)
      }
    } else if (spec.runner.kind === 'mcp-tool') {
      if (typeof opts.invokeMcpTool !== 'function') {
        throw new Error(`mcp-tool runner requires host MCP tool executor for "${spec.runner.toolName}"`)
      }
      const res = await opts.invokeMcpTool(
        spec.runner.toolName,
        { ...(spec.runner.staticArgs ?? {}), ...inputObj },
        exec.signal,
      )
      outRecord =
        res && typeof res === 'object' && !Array.isArray(res)
          ? { text: JSON.stringify(res).slice(0, 15_000), summary: JSON.stringify(res).slice(0, 240) }
          : { text: String(res ?? '').slice(0, 15_000), summary: String(res ?? '').slice(0, 240) }
    }

    const normalized: Record<string, JsonValue> = {
      text: typeof outRecord['text'] === 'string' ? outRecord['text'].slice(0, 15_000) : JSON.stringify(outRecord).slice(0, 15_000),
      summary:
        typeof outRecord['summary'] === 'string'
          ? outRecord['summary'].slice(0, 240)
          : typeof outRecord['text'] === 'string'
            ? outRecord['text'].slice(0, 240)
            : '',
      upstreamNodeId: exec.nodeId,
      causationId: exec.causationId ?? exec.runId,
      ...(typeof outRecord['handleId'] === 'string' ? { handleId: outRecord['handleId'] } : {}),
      ...(typeof outRecord['kind'] === 'string' ? { kind: outRecord['kind'] } : {}),
    }
    const result: Record<string, JsonValue> =
      spec.category === 'output-channel' ? { delivered: normalized } : { output: normalized }
    return result
  }

  const disposeRuntime = (): void => {
    if (disposed) return
    disposed = true
    if (pollTimer !== null) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    for (const child of [...activeChildren]) {
      killChild(child)
    }
    activeChildren.clear()
  }

  return { decl, sourceDecl, handler, disposeRuntime }
}

export function loadPersistedDynamicSpecs(filePath: string | null): readonly DynamicComponentSpec[] {
  if (!filePath || !existsSync(filePath)) return []
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { components?: unknown[] }
    if (!Array.isArray(parsed?.components)) return []
    return parsed.components.filter(
      (c): c is DynamicComponentSpec =>
        Boolean(c && typeof c === 'object' && typeof (c as Record<string, unknown>)['capabilityId'] === 'string'),
    )
  } catch {
    return []
  }
}

export function savePersistedDynamicSpecs(filePath: string | null, specs: readonly DynamicComponentSpec[]): boolean {
  if (!filePath) return false
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
    writeFileSync(
      tmpPath,
      JSON.stringify({ schemaVersion: 1, updatedAt: Date.now(), components: [...specs] }, null, 2),
      'utf8',
    )
    renameSync(tmpPath, filePath)
    return true
  } catch {
    return false
  }
}
