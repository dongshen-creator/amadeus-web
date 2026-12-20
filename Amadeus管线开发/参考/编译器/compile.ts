/* Pure synchronous eight-check compile for orchestration IR: no I/O, no clock, no host, and no mutation of input or context. */
import type {
  CheckName,
  CompileContext,
  CompileResult,
  OrchestrationIR,
  RejectCode,
  RejectReason,
} from './ir.ts'
import { CHECK_ORDER } from './limits.ts'
import { isSchema, isSubSchema } from './schema.ts'
import { isMatchExpr } from './match.ts'

type Report = (check: CheckName, code: RejectCode, path: string, customMessage?: string) => void

const messageFor = (code: RejectCode): string => 'compile rejected: ' + code

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const getField = (value: unknown, key: string): unknown => {
  const rec = record(value)
  if (rec === undefined) return undefined
  const descriptor = Object.getOwnPropertyDescriptor(rec, key)
  if (descriptor === undefined) return undefined
  const raw: unknown = descriptor.value
  return raw
}

const list = (value: unknown): readonly unknown[] | undefined =>
  Array.isArray(value) ? (value as readonly unknown[]) : undefined

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

const pointer = (...segments: readonly (string | number)[]): string =>
  '/' + segments.map((segment) => String(segment).replace(/~/g, '~0').replace(/\//g, '~1')).join('/')

const pathOf = (base: string, ...segments: readonly (string | number)[]): string => base + pointer(...segments)

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const isId = (value: unknown): value is string => typeof value === 'string' && ID_PATTERN.test(value)
const isValidVersion = (value: unknown): value is string => isId(value) && value !== 'latest'
const isPortPurpose = (value: unknown): boolean => value === 'observe' || value === 'dispatch' || value === 'consume'
const isActivationKind = (value: unknown): boolean => value === 'finite' || value === 'event-driven'
const isSessionDelivery = (value: unknown): boolean => value === 'inject' || value === 'steer' || value === 'followup'
const SECRET_FIELD_NAME_PATTERN = /(secret|password|passwd|apikey|api_key|privatekey|private_key|credential|access_token|auth_token)/i

const codePointLength = (value: string): number => {
  let count = 0
  for (const _char of value) count += 1
  return count
}

const hasCycle = (value: unknown, ancestors: Set<object> = new Set()): boolean => {
  if (value === null || typeof value !== 'object') return false
  if (ancestors.has(value)) return true
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
        if (descriptor !== undefined && 'value' in descriptor && hasCycle(descriptor.value, ancestors)) return true
      }
      return false
    }
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (descriptor !== undefined && 'value' in descriptor && hasCycle(descriptor.value, ancestors)) return true
    }
    return false
  } finally {
    ancestors.delete(value)
  }
}

const checkFieldPaths = (value: unknown): 'ok' | 'invalid-shape' | 'invalid-value' => {
  const paths = list(value)
  if (paths === undefined) return 'invalid-shape'
  if (paths.length === 0) return 'invalid-value'
  for (const entry of paths) {
    const segments = list(entry)
    if (segments === undefined) return 'invalid-shape'
    if (segments.length === 0 || segments.length > 16) return 'invalid-value'
    for (const segment of segments) {
      if (typeof segment !== 'string') return 'invalid-shape'
      if (segment.length === 0) return 'invalid-value'
    }
  }
  return 'ok'
}

const isScalarSchema = (schema: unknown): boolean => {
  const type = getField(schema, 'type')
  return type === 'string' || type === 'number' || type === 'integer' || type === 'boolean' || type === 'null'
}

const dedupPathValid = (schema: unknown, path: readonly string[]): boolean => {
  let current: unknown = schema
  for (const segment of path) {
    const rec = record(current)
    if (rec === undefined || getField(rec, 'type') !== 'object') return false
    const required = list(getField(rec, 'required'))
    if (required === undefined || !required.some((entry) => entry === segment)) return false
    const properties = record(getField(rec, 'properties'))
    if (properties === undefined) return false
    current = getField(properties, segment)
    if (current === undefined) return false
  }
  return isScalarSchema(current)
}

type Range = 'pos' | 'nonneg'
type NumParse =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly reason: 'invalid-shape' | 'invalid-value' }

const parseNum = (value: unknown, range: Range): NumParse => {
  if (typeof value !== 'number') return { ok: false, reason: 'invalid-shape' }
  if (!Number.isSafeInteger(value)) return { ok: false, reason: 'invalid-value' }
  if (range === 'pos' ? value <= 0 : value < 0) return { ok: false, reason: 'invalid-value' }
  return { ok: true, value }
}

const parseWindow = (value: unknown): NumParse => {
  if (typeof value !== 'number') return { ok: false, reason: 'invalid-shape' }
  if (!Number.isSafeInteger(value) || value < 1) return { ok: false, reason: 'invalid-value' }
  return { ok: true, value }
}

interface ParsedBudget {
  readonly steps: NumParse
  readonly wall: NumParse
  readonly tokens: NumParse
}

interface ParsedLineage extends ParsedBudget {
  readonly depth: NumParse
  readonly runs: NumParse
  readonly external: NumParse
}

interface ParsedNetwork extends ParsedBudget {
  readonly activeRuns: NumParse
  readonly activeLineages: NumParse
  readonly external: NumParse
}

const readBudget = (value: unknown): ParsedBudget => ({
  steps: parseNum(getField(value, 'maxSteps'), 'pos'),
  wall: parseNum(getField(value, 'maxWallMs'), 'pos'),
  tokens: parseNum(getField(value, 'maxTokens'), 'nonneg'),
})

const readLineage = (value: unknown): ParsedLineage => ({
  ...readBudget(value),
  depth: parseNum(getField(value, 'maxDepth'), 'nonneg'),
  runs: parseNum(getField(value, 'maxRuns'), 'pos'),
  external: parseNum(getField(value, 'maxExternalJobs'), 'nonneg'),
})

const readNetwork = (value: unknown): ParsedNetwork => ({
  ...readBudget(value),
  activeRuns: parseNum(getField(value, 'maxActiveRuns'), 'pos'),
  activeLineages: parseNum(getField(value, 'maxActiveLineages'), 'pos'),
  external: parseNum(getField(value, 'maxExternalJobs'), 'nonneg'),
})

const safeSum = (values: readonly number[]): number | undefined => {
  let total = 0
  for (const value of values) {
    total += value
    if (!Number.isSafeInteger(total)) return undefined
  }
  return total
}

const deepEqual = (
  a: unknown,
  b: unknown,
  seenA: Set<object> = new Set(),
  seenB: Set<object> = new Set(),
): boolean => {
  if (a === b) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (seenA.has(a) || seenB.has(b)) return false
  seenA.add(a)
  seenB.add(b)
  try {
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b)) return false
      if (a.length !== b.length) return false
      return a.every((item, index) => deepEqual(item, b[index], seenA, seenB))
    }
    const recA = record(a)
    const recB = record(b)
    if (recA !== undefined && recB !== undefined) {
      const keysA = Object.keys(recA)
      if (keysA.length !== Object.keys(recB).length) return false
      return keysA.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(recB, key) &&
          deepEqual(getField(recA, key), getField(recB, key), seenA, seenB),
      )
    }
    return false
  } finally {
    seenA.delete(a)
    seenB.delete(b)
  }
}

const hasSecret = (value: unknown, seen: Set<object> = new Set()): boolean => {
  if (value === null || typeof value !== 'object') return false
  if (seen.has(value)) return false
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.some((item) => hasSecret(item, seen))
    const rec = record(value)
    if (rec === undefined) return false
    if (getField(rec, 'secret') === true) return true
    return Object.keys(rec).some((key) => hasSecret(getField(rec, key), seen))
  } finally {
    seen.delete(value)
  }
}

const portByName = (
  ports: readonly unknown[],
  name: string | undefined,
): { readonly index: number; readonly port: unknown } | undefined => {
  if (name === undefined) return undefined
  for (let index = 0; index < ports.length; index += 1) {
    if (text(getField(ports[index], 'name')) === name) return { index, port: ports[index] }
  }
  return undefined
}

const nodeIndexById = (nodes: readonly unknown[]): Map<string, number> => {
  const map = new Map<string, number>()
  for (let index = 0; index < nodes.length; index += 1) {
    const id = text(getField(nodes[index], 'nodeId'))
    if (id !== undefined && !map.has(id)) map.set(id, index)
  }
  return map
}

const pipelineIndices = (pipelines: readonly unknown[], id: string | undefined, version: string | undefined): number[] => {
  if (id === undefined || version === undefined) return []
  const out: number[] = []
  for (let index = 0; index < pipelines.length; index += 1) {
    const pipeline = pipelines[index]
    if (text(getField(pipeline, 'id')) === id && text(getField(pipeline, 'version')) === version) out.push(index)
  }
  return out
}

const componentIndices = (components: readonly unknown[], node: unknown): number[] => {
  const capabilityId = text(getField(node, 'capabilityId'))
  const capabilityVersion = text(getField(node, 'capabilityVersion'))
  if (capabilityId === undefined || capabilityVersion === undefined) return []
  const out: number[] = []
  for (let index = 0; index < components.length; index += 1) {
    const component = components[index]
    if (
      text(getField(component, 'capabilityId')) === capabilityId &&
      text(getField(component, 'version')) === capabilityVersion
    ) {
      out.push(index)
    }
  }
  return out
}

const componentFor = (components: readonly unknown[], node: unknown): unknown | undefined => {
  const indices = componentIndices(components, node)
  if (indices.length !== 1) return undefined
  const index = indices[0]
  return index === undefined ? undefined : components[index]
}

const resolveSchemaPath = (schema: unknown, path: readonly string[]): unknown | undefined => {
  let current: unknown = schema
  for (const segment of path) {
    const rec = record(current)
    if (rec === undefined || getField(rec, 'type') !== 'object') return undefined
    const properties = record(getField(rec, 'properties'))
    if (properties === undefined) return undefined
    current = getField(properties, segment)
    if (current === undefined) return undefined
  }
  return current
}

const scalarFits = (schema: unknown, literal: unknown): boolean => {
  const rec = record(schema)
  if (rec === undefined) return false
  if (Object.prototype.hasOwnProperty.call(rec, 'const') && getField(rec, 'const') !== literal) return false
  const enumValues = list(getField(rec, 'enum'))
  if (enumValues !== undefined && !enumValues.some((item) => item === literal)) return false
  const type = getField(rec, 'type')
  switch (type) {
    case 'string': {
      if (typeof literal !== 'string') return false
      const length = codePointLength(literal)
      const minLength = getField(rec, 'minLength')
      const maxLength = getField(rec, 'maxLength')
      if (typeof minLength === 'number' && length < minLength) return false
      if (typeof maxLength === 'number' && length > maxLength) return false
      return true
    }
    case 'number':
    case 'integer': {
      if (typeof literal !== 'number' || !Number.isFinite(literal)) return false
      if (type === 'integer' && !Number.isSafeInteger(literal)) return false
      const minimum = getField(rec, 'minimum')
      const maximum = getField(rec, 'maximum')
      if (typeof minimum === 'number' && literal < minimum) return false
      if (typeof maximum === 'number' && literal > maximum) return false
      return true
    }
    case 'boolean':
      return typeof literal === 'boolean'
    case 'null':
      return literal === null
    default:
      return false
  }
}

const matchTermValid = (match: unknown, schema: unknown): boolean => {
  const op = getField(match, 'op')
  if (op === 'and') {
    const terms = list(getField(match, 'terms')) ?? []
    return terms.length > 0 && terms.every((term) => matchTermValid(term, schema))
  }
  const rawPath = list(getField(match, 'path')) ?? []
  const segments: string[] = []
  for (const segment of rawPath) {
    const value = text(segment)
    if (value === undefined) return false
    segments.push(value)
  }
  const field = resolveSchemaPath(schema, segments)
  if (field === undefined) return false
  if (op === 'eq') return scalarFits(field, getField(match, 'value'))
  if (op === 'in') {
    const values = list(getField(match, 'values')) ?? []
    return values.length > 0 && values.every((value) => scalarFits(field, value))
  }
  if (op === 'range') {
    const type = getField(record(field), 'type')
    if (type !== 'number' && type !== 'integer') return false
    const minimum = getField(match, 'minimum')
    const maximum = getField(match, 'maximum')
    return typeof minimum === 'number' && typeof maximum === 'number' && minimum <= maximum
  }
  return false
}

const matchValid = (match: unknown, schema: unknown): boolean => isMatchExpr(match) && matchTermValid(match, schema)

interface SourceMatch {
  readonly index: number
  readonly source: unknown
}

const sourceMatches = (sources: readonly unknown[], sourceId: string | undefined): SourceMatch[] => {
  if (sourceId === undefined) return []
  const out: SourceMatch[] = []
  for (let index = 0; index < sources.length; index += 1) {
    if (text(getField(sources[index], 'sourceId')) === sourceId) out.push({ index, source: sources[index] })
  }
  return out
}

const uniqueSource = (sources: readonly unknown[], sourceId: string | undefined): SourceMatch | undefined => {
  const matches = sourceMatches(sources, sourceId)
  return matches.length === 1 ? matches[0] : undefined
}

const resolveInstance = (instances: readonly unknown[], instanceId: string | undefined): unknown | undefined => {
  if (instanceId === undefined) return undefined
  let found: unknown | undefined
  let count = 0
  for (const instance of instances) {
    if (text(getField(instance, 'instanceId')) === instanceId) {
      found = instance
      count += 1
    }
  }
  return count === 1 ? found : undefined
}

const pipelineForInstance = (pipelines: readonly unknown[], instance: unknown): unknown | undefined => {
  const ref = getField(instance, 'pipelineRef')
  const indices = pipelineIndices(pipelines, text(getField(ref, 'id')), text(getField(ref, 'version')))
  if (indices.length !== 1) return undefined
  const index = indices[0]
  return index === undefined ? undefined : pipelines[index]
}

const pipelineForInstanceId = (
  instances: readonly unknown[],
  pipelines: readonly unknown[],
  instanceId: string | undefined,
): unknown | undefined => {
  const instance = resolveInstance(instances, instanceId)
  return instance === undefined ? undefined : pipelineForInstance(pipelines, instance)
}

const freezeDeep = (value: unknown, seen: Set<object> = new Set()): void => {
  if (value === null || typeof value !== 'object') return
  if (seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) freezeDeep(item, seen)
    Object.freeze(value)
    return
  }
  Object.freeze(value)
  const rec = value as Record<string, unknown>
  for (const key of Object.keys(rec)) freezeDeep(rec[key], seen)
}


const LIMIT_FIELDS: readonly string[] = [
  'maxAtomicNodes',
  'maxCompositeDepth',
  'maxFanOut',
  'maxInputQueue',
  'maxForegroundPending',
  'maxConcurrent',
  'maxCandidates',
  'maxFocusItems',
  'maxFocusBytes',
  'maxFrameBytes',
  'maxPeripheralItems',
  'maxEnvelopeBytes',
  'maxControlPending',
  'maxLineageDepth',
  'maxRunsPerLineage',
  'maxActiveRuns',
  'maxActiveLineages',
  'maxNetworkInstances',
  'maxNetworkBindings',
  'maxDedupKeysPerBinding',
  'maxExternalJobs',
]

const cloneValue = (value: unknown, seen: Set<object> = new Set()): unknown => {
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return undefined
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map((item) => cloneValue(item, seen))
    const rec = record(value)
    if (rec !== undefined) {
      const out: Record<string, unknown> = {}
      for (const key of Object.keys(rec)) out[key] = cloneValue(getField(rec, key), seen)
      return out
    }
    return value
  } finally {
    seen.delete(value)
  }
}

export function compile(input: unknown, context: CompileContext): CompileResult {
  const reasons: RejectReason[] = []
  const checksRun: CheckName[] = []
  const report: Report = (check, code, path, customMessage) => {
    reasons.push({
      check,
      code,
      path,
      message: customMessage ?? messageFor(code),
      retryable: code === 'grant-revision-mismatch',
    })
  }

  const root = record(input)
  const kind = getField(root, 'kind')
  const isPipeline = kind === 'pipeline'
  const isNetwork = kind === 'network'
  const catalog = getField(context, 'catalog')
  const components = list(getField(catalog, 'components')) ?? []
  const pipelines = list(getField(catalog, 'pipelines')) ?? []
  const sources = list(getField(catalog, 'sources')) ?? []
  const classificationIds = list(getField(context, 'classificationIds')) ?? []
  const classificationSet = new Set<string>()
  for (const id of classificationIds) {
    const value = text(id)
    if (value !== undefined) classificationSet.add(value)
  }
  const limits = getField(context, 'limits')
  const budgetCaps = getField(context, 'budgetCaps')
  const runCapValue = getField(budgetCaps, 'run')
  const lineageCapValue = getField(budgetCaps, 'lineage')
  const networkCapValue = getField(budgetCaps, 'network')
  const grants = getField(context, 'grants')
  const baseline = getField(context, 'baseline')
  const nowMs = getField(context, 'nowMs')
  const nowMsParsed = parseNum(nowMs, 'nonneg')
  const expectedGrantRevision = getField(context, 'expectedGrantRevision')
  void runCapValue

  const limitOf = (key: string): number | undefined => {
    const parsed = parseNum(getField(limits, key), 'pos')
    return parsed.ok ? parsed.value : undefined
  }

  interface CheckedPipeline {
    readonly pipeline: unknown
    readonly base: string
  }

  const checkedPipelines: CheckedPipeline[] = []
  if (isPipeline) checkedPipelines.push({ pipeline: root, base: '/input' })
  if (isNetwork) {
    const seen = new Set<number>()
    for (const instance of instancesOf()) {
      const ref = getField(instance, 'pipelineRef')
      const indices = pipelineIndices(pipelines, text(getField(ref, 'id')), text(getField(ref, 'version')))
      const index = indices.length === 1 ? indices[0] : undefined
      if (index !== undefined && !seen.has(index)) {
        seen.add(index)
        checkedPipelines.push({ pipeline: pipelines[index], base: '/context/catalog/pipelines/' + index })
      }
    }
  }

  function instancesOf(): readonly unknown[] {
    return list(getField(root, 'instances')) ?? []
  }
  function bindingsOf(): readonly unknown[] {
    return list(getField(root, 'bindings')) ?? []
  }
  function ingressesOf(): readonly unknown[] {
    return list(getField(root, 'sourceIngresses')) ?? []
  }

  const referencedComponents = (): readonly { readonly index: number; readonly component: unknown }[] => {
    const out: { readonly index: number; readonly component: unknown }[] = []
    const seen = new Set<number>()
    for (const checked of checkedPipelines) {
      for (const node of list(getField(checked.pipeline, 'nodes')) ?? []) {
        if (getField(node, 'kind') !== 'atomic') continue
        const indices = componentIndices(components, node)
        const index = indices.length === 1 ? indices[0] : undefined
        if (index === undefined || seen.has(index)) continue
        seen.add(index)
        out.push({ index, component: components[index] })
      }
    }
    return out
  }

  const sourceReferences = (): readonly string[] => {
    const out: string[] = []
    for (const checked of checkedPipelines) {
      for (const node of list(getField(checked.pipeline, 'nodes')) ?? []) {
        const sourceBinding = record(getField(node, 'sourceBinding'))
        const value = sourceBinding === undefined ? undefined : text(getField(sourceBinding, 'sourceId'))
        if (value !== undefined) out.push(value)
      }
    }
    for (const ingress of ingressesOf()) {
      const value = text(getField(ingress, 'sourceId'))
      if (value !== undefined) out.push(value)
    }
    for (const referenced of referencedComponents()) {
      if (getField(referenced.component, 'category') !== 'input-channel') continue
      const value = text(getField(referenced.component, 'sourceId'))
      if (value !== undefined) out.push(value)
    }
    return out
  }

  const resolvedSources = (): readonly SourceMatch[] => {
    const out: SourceMatch[] = []
    const seen = new Set<number>()
    for (const sourceId of sourceReferences()) {
      const match = uniqueSource(sources, sourceId)
      if (match !== undefined && !seen.has(match.index)) {
        seen.add(match.index)
        out.push(match)
      }
    }
    return out
  }

  const reportPortClassifications = (owner: unknown, direction: 'inputs' | 'outputs' | 'portsIn' | 'portsOut', base: string): void => {
    const ports = list(getField(owner, direction))
    if (ports === undefined) return
    for (let index = 0; index < ports.length; index += 1) {
      const classification = text(getField(ports[index], 'classification'))
      if (classification !== undefined && !classificationSet.has(classification)) {
        report('existence', 'missing-reference', pathOf(base, index, 'classification'))
      }
    }
  }

  const checkInstanceRef = (container: unknown, key: 'from' | 'to', base: string): void => {
    const instanceId = text(getField(getField(container, key), 'instanceId'))
    if (instanceId !== undefined && resolveInstance(instancesOf(), instanceId) === undefined) {
      report('existence', 'missing-reference', base)
    }
  }

  const existence = (): void => {
    const seenClassifications = new Set<string>()
    for (let index = 0; index < classificationIds.length; index += 1) {
      const value = text(classificationIds[index])
      if (value === undefined) continue
      if (seenClassifications.has(value)) {
        report('existence', 'duplicate-id', '/context/classificationIds/' + index)
      } else {
        seenClassifications.add(value)
      }
    }
    for (const checked of checkedPipelines) {
      const nodes = list(getField(checked.pipeline, 'nodes'))
      const byId = nodes === undefined ? new Map<string, number>() : nodeIndexById(nodes)
      if (nodes !== undefined) {
        const seen = new Set<string>()
        for (let index = 0; index < nodes.length; index += 1) {
          const node = nodes[index]
          const base = pathOf(checked.base, 'nodes', index)
          if (getField(node, 'kind') === 'atomic') {
            const resolved = componentIndices(components, node)
            if (resolved.length === 0) report('existence', 'missing-reference', base + '/capabilityId')
            else if (resolved.length > 1) report('existence', 'ambiguous-reference', base + '/capabilityId')
          }
          const nodeId = text(getField(node, 'nodeId'))
          if (nodeId !== undefined) {
            if (seen.has(nodeId)) report('existence', 'duplicate-id', base + '/nodeId')
            else seen.add(nodeId)
          }
          reportPortClassifications(node, 'inputs', base + '/inputs')
          reportPortClassifications(node, 'outputs', base + '/outputs')
          const sourceBinding = record(getField(node, 'sourceBinding'))
          if (sourceBinding !== undefined) {
            const sourceId = text(getField(sourceBinding, 'sourceId'))
            if (sourceId !== undefined) {
              const refPath = base + '/sourceBinding/sourceId'
              const count = sourceMatches(sources, sourceId).length
              if (count === 0) report('existence', 'missing-reference', refPath)
              else if (count > 1) report('existence', 'ambiguous-reference', refPath)
            }
            const sbPort = text(getField(sourceBinding, 'port'))
            if (sbPort !== undefined && portByName(list(getField(node, 'inputs')) ?? [], sbPort) === undefined) {
              report('existence', 'missing-reference', base + '/sourceBinding/port')
            }
          }
        }
        const edges = list(getField(checked.pipeline, 'edges')) ?? []
        for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
          const edge = edges[edgeIndex]
          const edgeBase = pathOf(checked.base, 'edges', edgeIndex)
          const from = getField(edge, 'from')
          const to = getField(edge, 'to')
          const fromId = text(getField(from, 'nodeId'))
          const fromPort = text(getField(from, 'port'))
          if (fromId !== undefined) {
            const fromIndex = byId.get(fromId)
            if (fromIndex === undefined) {
              report('existence', 'missing-reference', edgeBase + '/from/nodeId')
            } else if (fromPort !== undefined && portByName(list(getField(nodes[fromIndex], 'outputs')) ?? [], fromPort) === undefined) {
              report('existence', 'missing-reference', edgeBase + '/from/port')
            }
          }
          const toId = text(getField(to, 'nodeId'))
          const toPort = text(getField(to, 'port'))
          if (toId !== undefined) {
            const toIndex = byId.get(toId)
            if (toIndex === undefined) {
              report('existence', 'missing-reference', edgeBase + '/to/nodeId')
            } else if (toPort !== undefined && portByName(list(getField(nodes[toIndex], 'inputs')) ?? [], toPort) === undefined) {
              report('existence', 'missing-reference', edgeBase + '/to/port')
            }
          }
        }
      }
      reportPortClassifications(checked.pipeline, 'portsIn', checked.base + '/portsIn')
      reportPortClassifications(checked.pipeline, 'portsOut', checked.base + '/portsOut')
      const relById = nodeIndexById(list(getField(checked.pipeline, 'nodes')) ?? [])
      const wsRels = list(getField(checked.pipeline, 'workspaceRelations')) ?? []
      const seenWsRelIds = new Set<string>()
      for (let relIdx = 0; relIdx < wsRels.length; relIdx += 1) {
        const rel = wsRels[relIdx]
        if (getField(rel, 'relation') !== 'workspace') continue
        const relBase = pathOf(checked.base, 'workspaceRelations', relIdx)
        const relId = text(getField(rel, 'relationId'))
        if (relId !== undefined) {
          if (seenWsRelIds.has(relId)) report('existence', 'duplicate-id', relBase + '/relationId')
          else seenWsRelIds.add(relId)
        }
        const nodePath = text(getField(getField(rel, 'node'), 'nodePath'))
        if (nodePath !== undefined && !relById.has(nodePath)) {
          report('existence', 'missing-reference', relBase + '/node/nodePath')
        }
      }
      const sessRels = list(getField(checked.pipeline, 'sessionRelations')) ?? []
      const seenSessRelIds = new Set<string>()
      for (let relIdx = 0; relIdx < sessRels.length; relIdx += 1) {
        const rel = sessRels[relIdx]
        if (getField(rel, 'relation') !== 'session') continue
        const relBase = pathOf(checked.base, 'sessionRelations', relIdx)
        const relId = text(getField(rel, 'relationId'))
        if (relId !== undefined) {
          if (seenSessRelIds.has(relId)) report('existence', 'duplicate-id', relBase + '/relationId')
          else seenSessRelIds.add(relId)
        }
        const fromPath = text(getField(getField(rel, 'from'), 'nodePath'))
        if (fromPath !== undefined && !relById.has(fromPath)) {
          report('existence', 'missing-reference', relBase + '/from/nodePath')
        }
        const toRec = record(getField(rel, 'to'))
        if (toRec !== undefined) {
          const toPath = text(getField(toRec, 'nodePath'))
          const toSess = text(getField(toRec, 'sessionId'))
          if (toPath !== undefined) {
            if (!relById.has(toPath)) report('existence', 'missing-reference', relBase + '/to/nodePath')
          } else if (toSess !== undefined) {
            if (!isId(toSess)) report('existence', 'missing-reference', relBase + '/to/sessionId')
          } else {
            report('existence', 'missing-reference', relBase + '/to')
          }
        }
      }
    }
    if (isNetwork) {
      const instances = instancesOf()
      const seen = new Set<string>()
      for (let index = 0; index < instances.length; index += 1) {
        const instance = instances[index]
        const base = pathOf('/input', 'instances', index)
        const instanceId = text(getField(instance, 'instanceId'))
        if (instanceId !== undefined) {
          if (seen.has(instanceId)) report('existence', 'duplicate-id', base + '/instanceId')
          else seen.add(instanceId)
        }
        const ref = getField(instance, 'pipelineRef')
        const resolved = pipelineIndices(pipelines, text(getField(ref, 'id')), text(getField(ref, 'version')))
        if (resolved.length === 0) report('existence', 'missing-reference', base + '/pipelineRef')
        else if (resolved.length > 1) report('existence', 'ambiguous-reference', base + '/pipelineRef')
      }
      const bindings = bindingsOf()
      for (let index = 0; index < bindings.length; index += 1) {
        const binding = bindings[index]
        const base = pathOf('/input', 'bindings', index)
        checkInstanceRef(binding, 'from', base + '/from')
        checkInstanceRef(binding, 'to', base + '/to')
        const fromPipe = pipelineForInstanceId(instances, pipelines, text(getField(getField(binding, 'from'), 'instanceId')))
        const fromPort = text(getField(getField(binding, 'from'), 'port'))
        if (fromPipe !== undefined && fromPort !== undefined && portByName(list(getField(fromPipe, 'portsOut')) ?? [], fromPort) === undefined) {
          report('existence', 'missing-reference', base + '/from/port')
        }
        const toPipe = pipelineForInstanceId(instances, pipelines, text(getField(getField(binding, 'to'), 'instanceId')))
        const toPort = text(getField(getField(binding, 'to'), 'port'))
        if (toPipe !== undefined && toPort !== undefined && portByName(list(getField(toPipe, 'portsIn')) ?? [], toPort) === undefined) {
          report('existence', 'missing-reference', base + '/to/port')
        }
      }
      const ingresses = ingressesOf()
      for (let index = 0; index < ingresses.length; index += 1) {
        const ingress = ingresses[index]
        const base = pathOf('/input', 'sourceIngresses', index)
        checkInstanceRef(ingress, 'to', base + '/to')
        const toPipe = pipelineForInstanceId(instances, pipelines, text(getField(getField(ingress, 'to'), 'instanceId')))
        const toPort = text(getField(getField(ingress, 'to'), 'port'))
        if (toPipe !== undefined && toPort !== undefined && portByName(list(getField(toPipe, 'portsIn')) ?? [], toPort) === undefined) {
          report('existence', 'missing-reference', base + '/to/port')
        }
        const sourceId = text(getField(ingress, 'sourceId'))
        if (sourceId !== undefined) {
          const refPath = base + '/sourceId'
          const count = sourceMatches(sources, sourceId).length
          if (count === 0) report('existence', 'missing-reference', refPath)
          else if (count > 1) report('existence', 'ambiguous-reference', refPath)
        }
      }
    }
    for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
      const entries = list(getField(components[componentIndex], 'classifications')) ?? []
      const seen = new Set<string>()
      for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
        const value = text(entries[entryIndex])
        if (value === undefined) continue
        if (seen.has(value)) report('existence', 'duplicate-id', '/context/catalog/components/' + componentIndex + '/classifications/' + entryIndex)
        else seen.add(value)
      }
    }
    for (const referenced of referencedComponents()) {
      if (getField(referenced.component, 'category') !== 'input-channel') continue
      const sourceId = text(getField(referenced.component, 'sourceId'))
      if (sourceId !== undefined) {
        const refPath = '/context/catalog/components/' + referenced.index + '/sourceId'
        const count = sourceMatches(sources, sourceId).length
        if (count === 0) report('existence', 'missing-reference', refPath)
        else if (count > 1) report('existence', 'ambiguous-reference', refPath)
      }
    }
  }

  const topology = (): void => {
    for (const checked of checkedPipelines) {
      const nodes = list(getField(checked.pipeline, 'nodes'))
      if (nodes === undefined) continue
      const edges = list(getField(checked.pipeline, 'edges')) ?? []
      const adjacency = new Map<string, { readonly to: string; readonly edge: number }[]>()
      const seenEdges = new Set<string>()
      const producers = new Map<string, number>()
      for (let index = 0; index < edges.length; index += 1) {
        const edge = edges[index]
        const from = getField(edge, 'from')
        const to = getField(edge, 'to')
        const fromId = text(getField(from, 'nodeId'))
        const fromPort = text(getField(from, 'port'))
        const toId = text(getField(to, 'nodeId'))
        const toPort = text(getField(to, 'port'))
        if (fromId === undefined || toId === undefined || fromPort === undefined || toPort === undefined) continue
        const key = fromId + '\u0000' + fromPort + '\u0000' + toId + '\u0000' + toPort
        if (seenEdges.has(key)) report('topology', 'duplicate-edge', pathOf(checked.base, 'edges', index))
        else seenEdges.add(key)
        const links = adjacency.get(fromId)
        if (links === undefined) adjacency.set(fromId, [{ to: toId, edge: index }])
        else links.push({ to: toId, edge: index })
        const producerKey = toId + '\u0000' + toPort
        producers.set(producerKey, (producers.get(producerKey) ?? 0) + 1)
      }
      const color = new Map<string, number>()
      const visit = (current: string): void => {
        color.set(current, 1)
        for (const link of adjacency.get(current) ?? []) {
          if (link.to === current) {
            report('topology', 'cycle', pathOf(checked.base, 'edges', link.edge))
            continue
          }
          const state = color.get(link.to) ?? 0
          if (state === 1) report('topology', 'cycle', pathOf(checked.base, 'edges', link.edge))
          else if (state === 0) visit(link.to)
        }
        color.set(current, 2)
      }
      for (const nodeId of nodeIndexById(nodes).keys()) if ((color.get(nodeId) ?? 0) === 0) visit(nodeId)
      const exportEntries = list(getField(checked.pipeline, 'exports')) ?? []
      for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index]
        const nodeId = text(getField(node, 'nodeId'))
        if (nodeId === undefined) continue
        const inputs = list(getField(node, 'inputs')) ?? []
        for (let portIndex = 0; portIndex < inputs.length; portIndex += 1) {
          const portName = text(getField(inputs[portIndex], 'name'))
          if (portName === undefined) continue
          let count = producers.get(nodeId + '\u0000' + portName) ?? 0
          const sourceBinding = record(getField(node, 'sourceBinding'))
          if (sourceBinding !== undefined && text(getField(sourceBinding, 'port')) === portName) count += 1
          for (const exported of exportEntries) {
            if (
              getField(exported, 'direction') === 'in' &&
              text(getField(exported, 'nodeId')) === nodeId &&
              text(getField(exported, 'nodePort')) === portName
            ) {
              count += 1
            }
          }
          if (count > 1) report('topology', 'multiple-producers', pathOf(checked.base, 'nodes', index, 'inputs', portIndex))
          if (count === 0 && getField(inputs[portIndex], 'required') === true) {
            report('topology', 'missing-reference', pathOf(checked.base, 'nodes', index, 'inputs', portIndex))
          }
        }
      }
      const sessRels = list(getField(checked.pipeline, 'sessionRelations')) ?? []
      for (let relIdx = 0; relIdx < sessRels.length; relIdx += 1) {
        const rel = sessRels[relIdx]
        if (getField(rel, 'relation') !== 'session') continue
        const fromPath = text(getField(getField(rel, 'from'), 'nodePath'))
        const toPath = text(getField(getField(rel, 'to'), 'nodePath'))
        if (fromPath !== undefined && toPath !== undefined && fromPath === toPath) {
          report('topology', 'cycle', pathOf(checked.base, 'sessionRelations', relIdx))
        }
      }
      /* D2 Mandatory GW Bidirectional Control Reachability Guard:
       * Continuous topologies MUST connect to GW uplink (state ingress) & downlink (context/control readScope)
       * and every node MUST declare full bidirectional control (context/receipt/cancel/quiescent).
       * External output-channels MUST declare bidirectional control (context/receipt/cancel). */
      const isContinuous = getField(checked.pipeline, 'runMode') === 'continuous'
      const byNodeId = nodeIndexById(nodes)
      if (isContinuous) {
        const wsRels = list(getField(checked.pipeline, 'workspaceRelations')) ?? []
        let hasStateIngress = false
        let hasControlDownlink = false
        for (const rel of wsRels) {
          if (getField(rel, 'relation') !== 'workspace') continue
          const nodePath = text(getField(getField(rel, 'node'), 'nodePath'))
          if (nodePath === undefined || !byNodeId.has(nodePath)) continue
          const writeCand = record(getField(rel, 'writeCandidate'))
          const wKinds = list(getField(writeCand, 'kinds')) ?? []
          const wFields = list(getField(writeCand, 'fields')) ?? []
          if (wKinds.length > 0 && wFields.length > 0) hasStateIngress = true
          const readScope = record(getField(rel, 'readScope'))
          const rFields = list(getField(readScope, 'fields')) ?? []
          if (rFields.length > 0) hasControlDownlink = true
        }
        if (!hasStateIngress) {
          report(
            'topology',
            'missing-gw-state-ingress',
            pathOf(checked.base, 'workspaceRelations'),
            'continuous topology requires GW state ingress via workspaceRelations.writeCandidate',
          )
        }
        if (!hasControlDownlink) {
          report(
            'topology',
            'missing-gw-control-reachability',
            pathOf(checked.base, 'workspaceRelations'),
            'continuous topology requires GW downlink context/control via workspaceRelations.readScope',
          )
        }
      }
      for (let nodeIdx = 0; nodeIdx < nodes.length; nodeIdx += 1) {
        const node = nodes[nodeIdx]
        if (getField(node, 'kind') !== 'atomic') continue
        const comp = componentFor(components, node)
        if (comp === undefined) continue
        const nodeIdText = text(getField(node, 'nodeId')) ?? String(nodeIdx)
        const trustTier = text(getField(comp, 'trustTier'))
        const isExternalOutput =
          getField(comp, 'category') === 'output-channel' &&
          (trustTier === 'external-public' || trustTier === 'external-trusted')
        if (!isContinuous && !isExternalOutput) continue
        const ctrl = record(getField(comp, 'control'))
        const hasBasicCtrl =
          ctrl !== undefined &&
          getField(ctrl, 'context') === true &&
          getField(ctrl, 'receipt') === true &&
          getField(ctrl, 'cancel') === true
        const hasQuiescent = ctrl !== undefined && getField(ctrl, 'quiescent') === true
        if (!hasBasicCtrl || (isContinuous && !hasQuiescent)) {
          report(
            'topology',
            'missing-gw-control-reachability',
            pathOf(checked.base, 'nodes', nodeIdx, 'control'),
            `node "${nodeIdText}" lacks required GW bidirectional control (context/receipt/cancel${isContinuous ? '/quiescent' : ''})`,
          )
        }
      }
    }
  }

  const compareMirror = (node: unknown, base: string, component: unknown): void => {
    for (const direction of ['inputs', 'outputs'] as const) {
      const ports = list(getField(node, direction)) ?? []
      const mirrors = list(getField(component, direction)) ?? []
      for (let index = 0; index < ports.length; index += 1) {
        const port = ports[index]
        const portName = text(getField(port, 'name'))
        const mirror = portByName(mirrors, portName)
        if (mirror === undefined) {
          if (portName !== undefined) report('typing', 'incompatible-schema', pathOf(base, direction, index, 'name'))
          continue
        }
        const schema = getField(port, 'schema')
        const mirrorSchema = getField(mirror.port, 'schema')
        if (isSchema(schema) && isSchema(mirrorSchema) && !deepEqual(schema, mirrorSchema)) {
          report('typing', 'incompatible-schema', pathOf(base, direction, index, 'schema'))
        }
        const classification = text(getField(port, 'classification'))
        const mirrorClassification = text(getField(mirror.port, 'classification'))
        if (classification !== undefined && mirrorClassification !== undefined && classification !== mirrorClassification) {
          report('typing', 'classification-mismatch', pathOf(base, direction, index, 'classification'))
        }
        const payload = getField(port, 'maxPayloadBytes')
        const mirrorPayload = getField(mirror.port, 'maxPayloadBytes')
        if (payload !== undefined && mirrorPayload !== undefined && !deepEqual(payload, mirrorPayload)) {
          report('typing', 'incompatible-schema', pathOf(base, direction, index, 'maxPayloadBytes'))
        }
        const eventType = text(getField(port, 'eventType'))
        const mirrorEventType = text(getField(mirror.port, 'eventType'))
        if (eventType !== undefined && mirrorEventType !== undefined && isId(eventType) && isId(mirrorEventType) && eventType !== mirrorEventType) {
          report('typing', 'incompatible-schema', pathOf(base, direction, index, 'eventType'))
        }
        if (direction === 'inputs') {
          if (getField(port, 'required') !== getField(mirror.port, 'required')) {
            report('typing', 'incompatible-schema', pathOf(base, 'inputs', index, 'required'))
          }
          if (getField(port, 'purpose') !== getField(mirror.port, 'purpose')) {
            report('typing', 'incompatible-schema', pathOf(base, 'inputs', index, 'purpose'))
          }
        }
      }
      for (const mirrorPort of mirrors) {
        const mirrorName = text(getField(mirrorPort, 'name'))
        if (mirrorName !== undefined && portByName(ports, mirrorName) === undefined) {
          report('typing', 'incompatible-schema', pathOf(base, direction))
        }
      }
    }
  }

  interface ValidExport {
    readonly direction: 'in' | 'out'
    readonly port: string
    readonly nodeIndex: number
    readonly portIndex: number
  }

  const typingPipeline = (checked: CheckedPipeline): void => {
    const nodes = list(getField(checked.pipeline, 'nodes')) ?? []
    const byId = nodeIndexById(nodes)
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index]
      const base = pathOf(checked.base, 'nodes', index)
      for (const direction of ['inputs', 'outputs'] as const) {
        const ports = list(getField(node, direction)) ?? []
        for (let portIndex = 0; portIndex < ports.length; portIndex += 1) {
          if (!isSchema(getField(ports[portIndex], 'schema'))) {
            report('typing', 'invalid-schema', pathOf(base, direction, portIndex, 'schema'))
          }
        }
      }
      if (getField(node, 'kind') === 'atomic') {
        const resolved = componentIndices(components, node)
        const componentIndex = resolved.length === 1 ? resolved[0] : undefined
        if (componentIndex !== undefined) {
          const component = components[componentIndex]
          if (component !== undefined) compareMirror(node, base, component)
        }
      }
    }
    const edges = list(getField(checked.pipeline, 'edges')) ?? []
    for (let index = 0; index < edges.length; index += 1) {
      const edge = edges[index]
      const from = getField(edge, 'from')
      const to = getField(edge, 'to')
      const fromIndex = byId.get(text(getField(from, 'nodeId')) ?? '')
      const toIndex = byId.get(text(getField(to, 'nodeId')) ?? '')
      if (fromIndex === undefined || toIndex === undefined) continue
      const fromPort = portByName(list(getField(nodes[fromIndex], 'outputs')) ?? [], text(getField(from, 'port')))
      const toPort = portByName(list(getField(nodes[toIndex], 'inputs')) ?? [], text(getField(to, 'port')))
      if (fromPort === undefined || toPort === undefined) continue
      const fromSchema = getField(fromPort.port, 'schema')
      const toSchema = getField(toPort.port, 'schema')
      if (isSchema(fromSchema) && isSchema(toSchema) && !isSubSchema(fromSchema, toSchema)) {
        report('typing', 'incompatible-schema', pathOf(checked.base, 'edges', index, 'to'))
      }
      const fromClassification = text(getField(fromPort.port, 'classification'))
      const toClassification = text(getField(toPort.port, 'classification'))
      if (fromClassification !== undefined && toClassification !== undefined && fromClassification !== toClassification) {
        report('typing', 'classification-mismatch', pathOf(checked.base, 'nodes', toIndex, 'inputs', toPort.index, 'classification'))
      }
      const fromEventType = text(getField(fromPort.port, 'eventType'))
      const toEventType = text(getField(toPort.port, 'eventType'))
      if (fromEventType !== undefined && toEventType !== undefined && isId(fromEventType) && isId(toEventType) && fromEventType !== toEventType) {
        report('typing', 'incompatible-schema', pathOf(checked.base, 'nodes', toIndex, 'inputs', toPort.index, 'eventType'))
      }
    }
    const portsIn = list(getField(checked.pipeline, 'portsIn')) ?? []
    const portsOut = list(getField(checked.pipeline, 'portsOut')) ?? []
    const exportsList = list(getField(checked.pipeline, 'exports')) ?? []
    const exportSeen = new Set<string>()
    const validExports: ValidExport[] = []
    for (let index = 0; index < exportsList.length; index += 1) {
      const exported = exportsList[index]
      const direction = getField(exported, 'direction')
      const port = text(getField(exported, 'port'))
      const nodeId = text(getField(exported, 'nodeId'))
      const nodePort = text(getField(exported, 'nodePort'))
      if (direction !== 'in' && direction !== 'out') {
        report('typing', 'invalid-export', pathOf(checked.base, 'exports', index))
        continue
      }
      if (port === undefined || nodeId === undefined || nodePort === undefined) {
        report('typing', 'invalid-export', pathOf(checked.base, 'exports', index))
        continue
      }
      const key = direction + '\u0000' + port
      if (exportSeen.has(key)) {
        report('typing', 'invalid-export', pathOf(checked.base, 'exports', index))
        continue
      }
      exportSeen.add(key)
      const nodeIndex = byId.get(nodeId)
      const internal =
        nodeIndex === undefined
          ? undefined
          : portByName(list(getField(nodes[nodeIndex], direction === 'in' ? 'inputs' : 'outputs')) ?? [], nodePort)
      if (nodeIndex === undefined || internal === undefined) {
        report('typing', 'invalid-export', pathOf(checked.base, 'exports', index))
        continue
      }
      validExports.push({ direction, port, nodeIndex, portIndex: internal.index })
    }
    const checkPublic = (ports: readonly unknown[], direction: 'in' | 'out', field: 'portsIn' | 'portsOut'): void => {
      for (let index = 0; index < ports.length; index += 1) {
        const name = text(getField(ports[index], 'name'))
        const matched = validExports.filter((entry) => entry.direction === direction && entry.port === name)
        const first = matched[0]
        if (first === undefined) {
          report('typing', 'invalid-export', pathOf(checked.base, field, index))
          continue
        }
        const internal = (list(getField(nodes[first.nodeIndex], direction === 'in' ? 'inputs' : 'outputs')) ?? [])[first.portIndex]
        const publicClassification = text(getField(ports[index], 'classification'))
        const internalClassification = text(getField(internal, 'classification'))
        if (publicClassification !== undefined && internalClassification !== undefined && publicClassification !== internalClassification) {
          report('typing', 'classification-mismatch', pathOf(checked.base, field, index, 'classification'))
        }
        const publicSchema = getField(ports[index], 'schema')
        const internalSchema = getField(internal, 'schema')
        if (isSchema(publicSchema) && isSchema(internalSchema) && !deepEqual(publicSchema, internalSchema)) {
          report('typing', 'incompatible-schema', pathOf(checked.base, field, index, 'schema'))
        }
      }
    }
    checkPublic(portsIn, 'in', 'portsIn')
    checkPublic(portsOut, 'out', 'portsOut')
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index]
      const sourceBinding = record(getField(node, 'sourceBinding'))
      if (sourceBinding === undefined) continue
      const match = uniqueSource(sources, text(getField(sourceBinding, 'sourceId')))
      if (match === undefined) continue
      const source = match.source
      const port = portByName(list(getField(node, 'inputs')) ?? [], text(getField(sourceBinding, 'port')))
      if (port === undefined) continue
      const sourceClassification = text(getField(source, 'classification'))
      const inputClassification = text(getField(port.port, 'classification'))
      if (sourceClassification !== undefined && inputClassification !== undefined && sourceClassification !== inputClassification) {
        report('typing', 'classification-mismatch', pathOf(checked.base, 'nodes', index, 'inputs', port.index, 'classification'))
      }
      const sourceEventType = text(getField(source, 'eventType'))
      const inputEventType = text(getField(port.port, 'eventType'))
      if (sourceEventType !== undefined && inputEventType !== undefined && isId(sourceEventType) && isId(inputEventType) && sourceEventType !== inputEventType) {
        report('typing', 'incompatible-schema', pathOf(checked.base, 'nodes', index, 'inputs', port.index, 'eventType'))
      }
    }
  }

  interface ResolvedPort {
    readonly schema: unknown
    readonly classification: string | undefined
    readonly eventType: string | undefined
    readonly purpose: string | undefined
    readonly path: string
  }

  const resolveInstancePort = (
    instanceId: string | undefined,
    direction: 'in' | 'out',
    portName: string | undefined,
  ): ResolvedPort | undefined => {
    const instance = resolveInstance(instancesOf(), instanceId)
    if (instance === undefined) return undefined
    const ref = getField(instance, 'pipelineRef')
    const indices = pipelineIndices(pipelines, text(getField(ref, 'id')), text(getField(ref, 'version')))
    const pipelineIndex = indices.length === 1 ? indices[0] : undefined
    if (pipelineIndex === undefined) return undefined
    const field = direction === 'in' ? 'portsIn' : 'portsOut'
    const port = portByName(list(getField(pipelines[pipelineIndex], field)) ?? [], portName)
    if (port === undefined) return undefined
    return {
      schema: getField(port.port, 'schema'),
      classification: text(getField(port.port, 'classification')),
      eventType: text(getField(port.port, 'eventType')),
      purpose: text(getField(port.port, 'purpose')),
      path: '/context/catalog/pipelines/' + pipelineIndex + '/' + field + '/' + port.index,
    }
  }

  const validateMatch = (match: unknown, schema: unknown, base: string): void => {
    if (match === null || match === undefined) return
    if (!matchValid(match, schema)) report('typing', 'invalid-match', base + '/match')
  }

  const validateDedupPaths = (dedupKey: unknown, schema: unknown, base: string): void => {
    if (checkFieldPaths(dedupKey) !== 'ok' || !isSchema(schema)) return
    const paths = dedupKey as readonly (readonly string[])[]
    for (const path of paths) {
      if (!dedupPathValid(schema, path)) {
        report('typing', 'incompatible-schema', base + '/dedupKey')
        return
      }
    }
  }

  const typingNetwork = (): void => {
    const bindings = bindingsOf()
    for (let index = 0; index < bindings.length; index += 1) {
      const binding = bindings[index]
      const base = pathOf('/input', 'bindings', index)
      const from = getField(binding, 'from')
      const to = getField(binding, 'to')
      const fromPort = resolveInstancePort(text(getField(from, 'instanceId')), 'out', text(getField(from, 'port')))
      const toPort = resolveInstancePort(text(getField(to, 'instanceId')), 'in', text(getField(to, 'port')))
      if (fromPort === undefined || toPort === undefined) continue
      if (isSchema(fromPort.schema) && isSchema(toPort.schema) && !isSubSchema(fromPort.schema, toPort.schema)) {
        report('typing', 'incompatible-schema', base + '/to')
      }
      if (fromPort.classification !== undefined && toPort.classification !== undefined && fromPort.classification !== toPort.classification) {
        report('typing', 'classification-mismatch', toPort.path + '/classification')
      }
      if (fromPort.eventType !== undefined && toPort.eventType !== undefined && isId(fromPort.eventType) && isId(toPort.eventType) && fromPort.eventType !== toPort.eventType) {
        report('typing', 'incompatible-schema', toPort.path + '/eventType')
      }
      const bindingPurpose = text(getField(binding, 'purpose'))
      if (bindingPurpose !== undefined && isPortPurpose(bindingPurpose) && toPort.purpose !== undefined && bindingPurpose !== toPort.purpose) {
        report('typing', 'incompatible-schema', base + '/purpose')
      }
      validateMatch(getField(binding, 'match'), fromPort.schema, base)
      validateDedupPaths(getField(binding, 'dedupKey'), fromPort.schema, base)
    }
    const ingresses = ingressesOf()
    for (let index = 0; index < ingresses.length; index += 1) {
      const ingress = ingresses[index]
      const base = pathOf('/input', 'sourceIngresses', index)
      const match = uniqueSource(sources, text(getField(ingress, 'sourceId')))
      const to = getField(ingress, 'to')
      const toPort = resolveInstancePort(text(getField(to, 'instanceId')), 'in', text(getField(to, 'port')))
      if (match === undefined || toPort === undefined) continue
      const source = match.source
      const sourceSchema = getField(source, 'schema')
      if (isSchema(sourceSchema) && isSchema(toPort.schema) && !isSubSchema(sourceSchema, toPort.schema)) {
        report('typing', 'incompatible-schema', base + '/to')
      }
      const sourceClassification = text(getField(source, 'classification'))
      if (sourceClassification !== undefined && toPort.classification !== undefined && sourceClassification !== toPort.classification) {
        report('typing', 'classification-mismatch', toPort.path + '/classification')
      }
      const sourceEventType = text(getField(source, 'eventType'))
      if (sourceEventType !== undefined && toPort.eventType !== undefined && isId(sourceEventType) && isId(toPort.eventType) && sourceEventType !== toPort.eventType) {
        report('typing', 'incompatible-schema', toPort.path + '/eventType')
      }
      validateMatch(getField(ingress, 'match'), sourceSchema, base)
      validateDedupPaths(getField(ingress, 'dedupKey'), sourceSchema, base)
    }
  }

  const catalogTyping = (): void => {
    const referenced = new Set(referencedComponents().map((entry) => entry.index))
    for (let index = 0; index < components.length; index += 1) {
      const component = components[index]
      const summary = new Set<string>()
      for (const entry of list(getField(component, 'classifications')) ?? []) {
        const value = text(entry)
        if (value !== undefined) summary.add(value)
      }
      const declared = new Set<string>()
      for (const direction of ['inputs', 'outputs'] as const) {
        for (const port of list(getField(component, direction)) ?? []) {
          const value = text(getField(port, 'classification'))
          if (value !== undefined) declared.add(value)
        }
      }
      let consistent = summary.size === declared.size
      if (consistent) {
        for (const value of declared) if (!summary.has(value)) consistent = false
      }
      if (!consistent) report('typing', 'classification-mismatch', '/context/catalog/components/' + index + '/classifications')
      if (getField(component, 'category') !== 'input-channel') continue
      if (!referenced.has(index)) continue
      const match = uniqueSource(sources, text(getField(component, 'sourceId')))
      if (match === undefined) continue
      const source = match.source
      const sourceEventType = text(getField(source, 'eventType'))
      if (sourceEventType === undefined || !isId(sourceEventType)) continue
      const outputs = list(getField(component, 'outputs')) ?? []
      let declaresSourceEventType = false
      for (let portIndex = 0; portIndex < outputs.length; portIndex += 1) {
        const port = outputs[portIndex]
        if (text(getField(port, 'eventType')) !== sourceEventType) continue
        declaresSourceEventType = true
        const base = '/context/catalog/components/' + index + '/outputs/' + portIndex
        const schema = getField(port, 'schema')
        const sourceSchema = getField(source, 'schema')
        if (isSchema(schema) && isSchema(sourceSchema) && !deepEqual(schema, sourceSchema)) {
          report('typing', 'incompatible-schema', base + '/schema')
        }
        const classification = text(getField(port, 'classification'))
        const sourceClassification = text(getField(source, 'classification'))
        if (classification !== undefined && sourceClassification !== undefined && classification !== sourceClassification) {
          report('typing', 'classification-mismatch', base + '/classification')
        }
        const payload = getField(port, 'maxPayloadBytes')
        const sourcePayload = getField(source, 'maxPayloadBytes')
        if (payload !== undefined && sourcePayload !== undefined && !deepEqual(payload, sourcePayload)) {
          report('typing', 'incompatible-schema', base + '/maxPayloadBytes')
        }
      }
      if (!declaresSourceEventType) {
        report('typing', 'incompatible-schema', '/context/catalog/components/' + index + '/outputs')
      }
    }
  }

  const typing = (): void => {
    for (const checked of checkedPipelines) typingPipeline(checked)
    if (isNetwork) typingNetwork()
    catalogTyping()
  }

  const reportBudgetFields = (value: unknown, base: string): void => {
    const parsed = readBudget(value)
    for (const [field, result] of [
      ['maxSteps', parsed.steps],
      ['maxWallMs', parsed.wall],
      ['maxTokens', parsed.tokens],
    ] as const) {
      if (!result.ok) report('bounds', result.reason, base + '/' + field)
    }
  }

  const reportLineageFields = (value: unknown, base: string): void => {
    const parsed = readLineage(value)
    for (const [field, result] of [
      ['maxSteps', parsed.steps],
      ['maxWallMs', parsed.wall],
      ['maxTokens', parsed.tokens],
      ['maxDepth', parsed.depth],
      ['maxRuns', parsed.runs],
      ['maxExternalJobs', parsed.external],
    ] as const) {
      if (!result.ok) report('bounds', result.reason, base + '/' + field)
    }
  }

  const reportNetworkFields = (value: unknown, base: string): void => {
    const parsed = readNetwork(value)
    for (const [field, result] of [
      ['maxSteps', parsed.steps],
      ['maxWallMs', parsed.wall],
      ['maxTokens', parsed.tokens],
      ['maxActiveRuns', parsed.activeRuns],
      ['maxActiveLineages', parsed.activeLineages],
      ['maxExternalJobs', parsed.external],
    ] as const) {
      if (!result.ok) report('bounds', result.reason, base + '/' + field)
    }
  }

  const reportEventTypeBounds = (eventType: unknown, path: string): void => {
    if (typeof eventType !== 'string') report('bounds', 'invalid-shape', path)
    else if (!isId(eventType)) report('bounds', 'invalid-value', path)
  }

  const reportPortBounds = (port: unknown, base: string): void => {
    reportEventTypeBounds(getField(port, 'eventType'), base + '/eventType')
    const classification = getField(port, 'classification')
    if (typeof classification !== 'string') report('bounds', 'invalid-shape', base + '/classification')
    else if (!isId(classification)) report('bounds', 'invalid-value', base + '/classification')
    const payload = parseNum(getField(port, 'maxPayloadBytes'), 'pos')
    if (!payload.ok) report('bounds', payload.reason, base + '/maxPayloadBytes')
    else {
      const envelope = limitOf('maxEnvelopeBytes')
      if (envelope !== undefined && payload.value > envelope) report('bounds', 'limit-exceeded', base + '/maxPayloadBytes')
    }
  }

  const reportWindow = (value: unknown, base: string): void => {
    const window = parseWindow(value)
    if (!window.ok) {
      report('bounds', window.reason, base)
      return
    }
    const maxInputQueue = limitOf('maxInputQueue')
    if (maxInputQueue !== undefined && window.value > maxInputQueue) report('bounds', 'limit-exceeded', base)
  }

  const reportDedupWindow = (value: unknown, base: string): void => {
    const window = parseWindow(value)
    if (!window.ok) report('bounds', window.reason, base)
  }

  const reportLineageLimitCounts = (value: unknown, base: string): void => {
    const parsed = readLineage(value)
    const depth = limitOf('maxLineageDepth')
    if (parsed.depth.ok && depth !== undefined && parsed.depth.value > depth) report('bounds', 'limit-exceeded', base + '/maxDepth')
    const runs = limitOf('maxRunsPerLineage')
    if (parsed.runs.ok && runs !== undefined && parsed.runs.value > runs) report('bounds', 'limit-exceeded', base + '/maxRuns')
    const external = limitOf('maxExternalJobs')
    if (parsed.external.ok && external !== undefined && parsed.external.value > external) {
      report('bounds', 'limit-exceeded', base + '/maxExternalJobs')
    }
  }

  const reportNetworkLimitCounts = (value: unknown, base: string): void => {
    const parsed = readNetwork(value)
    const activeRuns = limitOf('maxActiveRuns')
    if (parsed.activeRuns.ok && activeRuns !== undefined && parsed.activeRuns.value > activeRuns) {
      report('bounds', 'limit-exceeded', base + '/maxActiveRuns')
    }
    const activeLineages = limitOf('maxActiveLineages')
    if (parsed.activeLineages.ok && activeLineages !== undefined && parsed.activeLineages.value > activeLineages) {
      report('bounds', 'limit-exceeded', base + '/maxActiveLineages')
    }
    const external = limitOf('maxExternalJobs')
    if (parsed.external.ok && external !== undefined && parsed.external.value > external) {
      report('bounds', 'limit-exceeded', base + '/maxExternalJobs')
    }
  }

  const reportLineageCapLimits = (): void => {
    const lineageCap = readLineage(lineageCapValue)
    const depth = limitOf('maxLineageDepth')
    if (lineageCap.depth.ok && depth !== undefined && lineageCap.depth.value > depth) {
      report('bounds', 'limit-exceeded', '/context/budgetCaps/lineage/maxDepth')
    }
    const runs = limitOf('maxRunsPerLineage')
    if (lineageCap.runs.ok && runs !== undefined && lineageCap.runs.value > runs) {
      report('bounds', 'limit-exceeded', '/context/budgetCaps/lineage/maxRuns')
    }
    const external = limitOf('maxExternalJobs')
    if (lineageCap.external.ok && external !== undefined && lineageCap.external.value > external) {
      report('bounds', 'limit-exceeded', '/context/budgetCaps/lineage/maxExternalJobs')
    }
  }

  const reportNetworkCapLimits = (): void => {
    const networkCap = readNetwork(networkCapValue)
    const activeRuns = limitOf('maxActiveRuns')
    if (networkCap.activeRuns.ok && activeRuns !== undefined && networkCap.activeRuns.value > activeRuns) {
      report('bounds', 'limit-exceeded', '/context/budgetCaps/network/maxActiveRuns')
    }
    const activeLineages = limitOf('maxActiveLineages')
    if (networkCap.activeLineages.ok && activeLineages !== undefined && networkCap.activeLineages.value > activeLineages) {
      report('bounds', 'limit-exceeded', '/context/budgetCaps/network/maxActiveLineages')
    }
    const external = limitOf('maxExternalJobs')
    if (networkCap.external.ok && external !== undefined && networkCap.external.value > external) {
      report('bounds', 'limit-exceeded', '/context/budgetCaps/network/maxExternalJobs')
    }
  }

  const boundsPipeline = (checked: CheckedPipeline): void => {
    const nodesRaw = list(getField(checked.pipeline, 'nodes'))
    if (nodesRaw === undefined) report('bounds', 'invalid-shape', checked.base + '/nodes')
    const nodes = nodesRaw ?? []
    const maxAtomic = limitOf('maxAtomicNodes')
    if (nodesRaw !== undefined && maxAtomic !== undefined && nodes.length > maxAtomic) {
      report('bounds', 'limit-exceeded', checked.base + '/nodes')
    }
    const validateRelationArrayBounds = (
      container: unknown,
      basePath: string,
      maxFrameBytes: number | undefined,
      maxEnvBytes: number | undefined,
    ): void => {
      const wsEntries = list(getField(container, 'workspaceRelations'))
      if (wsEntries !== undefined && wsEntries.length > 0) {
        if (wsEntries.some((entry) => getField(entry, 'relation') !== 'workspace')) {
          report('bounds', 'unsupported-feature', basePath + '/workspaceRelations')
        } else {
          for (let i = 0; i < wsEntries.length; i += 1) {
            const rel = wsEntries[i]
            const relBase = pathOf(basePath, 'workspaceRelations', i)
            const relId = getField(rel, 'relationId')
            if (typeof relId !== 'string') report('bounds', 'invalid-shape', relBase + '/relationId')
            else if (!isId(relId)) report('bounds', 'invalid-value', relBase + '/relationId')
            const readScope = record(getField(rel, 'readScope'))
            if (readScope === undefined) {
              report('bounds', 'invalid-shape', relBase + '/readScope')
            } else {
              const rMax = parseNum(getField(readScope, 'maxBytes'), 'pos')
              if (!rMax.ok) report('bounds', rMax.reason, relBase + '/readScope/maxBytes')
              else if (maxFrameBytes !== undefined && rMax.value > maxFrameBytes) {
                report('bounds', 'limit-exceeded', relBase + '/readScope/maxBytes')
              }
              const rFields = list(getField(readScope, 'fields'))
              if (rFields === undefined || rFields.length === 0 || !rFields.every((f) => isId(f))) {
                report('bounds', 'invalid-value', relBase + '/readScope/fields')
              }
            }
            const writeCand = record(getField(rel, 'writeCandidate'))
            if (writeCand === undefined) {
              report('bounds', 'invalid-shape', relBase + '/writeCandidate')
            } else {
              const wMax = parseNum(getField(writeCand, 'maxBytes'), 'pos')
              if (!wMax.ok) report('bounds', wMax.reason, relBase + '/writeCandidate/maxBytes')
              else if (maxEnvBytes !== undefined && wMax.value > maxEnvBytes) {
                report('bounds', 'limit-exceeded', relBase + '/writeCandidate/maxBytes')
              }
              const wKinds = list(getField(writeCand, 'kinds'))
              if (wKinds === undefined || wKinds.length === 0 || !wKinds.every((k) => isId(k))) {
                report('bounds', 'invalid-value', relBase + '/writeCandidate/kinds')
              }
              const wFields = list(getField(writeCand, 'fields'))
              if (wFields === undefined || wFields.length === 0 || !wFields.every((f) => isId(f))) {
                report('bounds', 'invalid-value', relBase + '/writeCandidate/fields')
              }
            }
          }
        }
      }
      const sessEntries = list(getField(container, 'sessionRelations'))
      if (sessEntries !== undefined && sessEntries.length > 0) {
        if (sessEntries.some((entry) => getField(entry, 'relation') !== 'session')) {
          report('bounds', 'unsupported-feature', basePath + '/sessionRelations')
        } else {
          for (let i = 0; i < sessEntries.length; i += 1) {
            const rel = sessEntries[i]
            const relBase = pathOf(basePath, 'sessionRelations', i)
            const relId = getField(rel, 'relationId')
            if (typeof relId !== 'string') report('bounds', 'invalid-shape', relBase + '/relationId')
            else if (!isId(relId)) report('bounds', 'invalid-value', relBase + '/relationId')
            const delivery = getField(rel, 'delivery')
            if (!isSessionDelivery(delivery)) report('bounds', 'invalid-value', relBase + '/delivery')
            const maxPay = parseNum(getField(rel, 'maxPayloadBytes'), 'pos')
            if (!maxPay.ok) report('bounds', maxPay.reason, relBase + '/maxPayloadBytes')
            else if (maxEnvBytes !== undefined && maxPay.value > maxEnvBytes) {
              report('bounds', 'limit-exceeded', relBase + '/maxPayloadBytes')
            }
            const maxMsgs = parseNum(getField(rel, 'maxMessages'), 'pos')
            if (!maxMsgs.ok) report('bounds', maxMsgs.reason, relBase + '/maxMessages')
            const maxHops = parseNum(getField(rel, 'maxHops'), 'pos')
            if (!maxHops.ok) report('bounds', maxHops.reason, relBase + '/maxHops')
            const ttlMs = parseNum(getField(rel, 'ttlMs'), 'pos')
            if (!ttlMs.ok) report('bounds', ttlMs.reason, relBase + '/ttlMs')
            const mKinds = list(getField(rel, 'messageKinds'))
            if (mKinds === undefined || mKinds.length === 0 || !mKinds.every((k) => isId(k))) {
              report('bounds', 'invalid-value', relBase + '/messageKinds')
            }
            const sFields = list(getField(rel, 'fields'))
            if (sFields === undefined || sFields.length === 0 || !sFields.every((f) => isId(f))) {
              report('bounds', 'invalid-value', relBase + '/fields')
            }
            const toRec = record(getField(rel, 'to'))
            if (toRec !== undefined && getField(toRec, 'sessionId') !== undefined) {
              const gen = parseNum(getField(toRec, 'generation'), 'nonneg')
              if (!gen.ok) report('bounds', gen.reason, relBase + '/to/generation')
            }
          }
        }
      }
    }
    validateRelationArrayBounds(checked.pipeline, checked.base, limitOf('maxFrameBytes'), limitOf('maxEnvelopeBytes'))
    const byId = nodeIndexById(nodes)
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index]
      const base = pathOf(checked.base, 'nodes', index)
      if (getField(node, 'kind') === 'pipeline') report('bounds', 'unsupported-feature', base + '/kind')
      const nodeId = getField(node, 'nodeId')
      if (typeof nodeId !== 'string') report('bounds', 'invalid-shape', base + '/nodeId')
      else if (!isId(nodeId)) report('bounds', 'invalid-value', base + '/nodeId')
      const activation = getField(node, 'activation')
      if (typeof activation !== 'string') {
        report('bounds', 'invalid-shape', base + '/activation')
      } else if (!isActivationKind(activation)) {
        report('bounds', 'invalid-value', base + '/activation')
      } else if (getField(node, 'kind') === 'atomic') {
        const component = componentFor(components, node)
        const allowedActivations = component === undefined ? undefined : list(getField(component, 'activations'))
        if (allowedActivations !== undefined && !allowedActivations.some((entry) => entry === activation)) {
          report('bounds', 'invalid-value', base + '/activation')
        }
      }
      const rawSourceBinding = getField(node, 'sourceBinding')
      if (rawSourceBinding !== null && rawSourceBinding !== undefined) {
        const sb = record(rawSourceBinding)
        if (sb === undefined) {
          report('bounds', 'invalid-shape', base + '/sourceBinding')
        } else {
          if (activation !== 'event-driven') report('bounds', 'invalid-value', base + '/sourceBinding')
          const ttl = parseNum(getField(sb, 'ttlMs'), 'pos')
          if (!ttl.ok) report('bounds', ttl.reason, base + '/sourceBinding/ttlMs')
          const mode = getField(sb, 'mode')
          if (typeof mode !== 'string') report('bounds', 'invalid-shape', base + '/sourceBinding/mode')
          else if (mode !== 'resume') report('bounds', 'invalid-value', base + '/sourceBinding/mode')
          const keyFieldsResult = checkFieldPaths(getField(sb, 'keyFields'))
          if (keyFieldsResult !== 'ok') report('bounds', keyFieldsResult, base + '/sourceBinding/keyFields')
        }
      }
      const rawRetry = getField(node, 'retry')
      if (rawRetry !== null && rawRetry !== undefined) {
        const retry = record(rawRetry)
        if (retry === undefined) {
          report('bounds', 'invalid-shape', base + '/retry')
        } else {
          const attempts = parseNum(getField(retry, 'maxAttempts'), 'pos')
          if (!attempts.ok) report('bounds', attempts.reason, base + '/retry/maxAttempts')
          const backoff = parseNum(getField(retry, 'backoffMs'), 'nonneg')
          if (!backoff.ok) report('bounds', backoff.reason, base + '/retry/backoffMs')
        }
      }
      reportBudgetFields(getField(node, 'budget'), base + '/budget')
      for (const direction of ['inputs', 'outputs'] as const) {
        const ports = list(getField(node, direction)) ?? []
        for (let portIndex = 0; portIndex < ports.length; portIndex += 1) {
          reportPortBounds(ports[portIndex], pathOf(base, direction, portIndex))
        }
      }
    }
    const edges = list(getField(checked.pipeline, 'edges')) ?? []
    const fanOutCounts = new Map<string, number>()
    for (let index = 0; index < edges.length; index += 1) {
      reportWindow(getField(edges[index], 'window'), pathOf(checked.base, 'edges', index, 'window'))
      const fromId = text(getField(getField(edges[index], 'from'), 'nodeId'))
      if (fromId !== undefined) fanOutCounts.set(fromId, (fanOutCounts.get(fromId) ?? 0) + 1)
    }
    const maxFanOut = limitOf('maxFanOut')
    if (maxFanOut !== undefined) {
      for (const [fromId, count] of fanOutCounts) {
        const fromIndex = byId.get(fromId)
        if (fromIndex !== undefined && count > maxFanOut) {
          report('bounds', 'limit-exceeded', pathOf(checked.base, 'nodes', fromIndex))
        }
      }
    }
    const portsIn = list(getField(checked.pipeline, 'portsIn')) ?? []
    for (let index = 0; index < portsIn.length; index += 1) reportPortBounds(portsIn[index], pathOf(checked.base, 'portsIn', index))
    const portsOut = list(getField(checked.pipeline, 'portsOut')) ?? []
    for (let index = 0; index < portsOut.length; index += 1) reportPortBounds(portsOut[index], pathOf(checked.base, 'portsOut', index))
    reportBudgetFields(getField(checked.pipeline, 'budget'), checked.base + '/budget')
  }

  const boundsNetwork = (): void => {
    const netWs = list(getField(root, 'workspaceRelations'))
    if (netWs !== undefined && netWs.length > 0 && netWs.some((e) => getField(e, 'relation') !== 'workspace')) {
      report('bounds', 'unsupported-feature', '/input/workspaceRelations')
    }
    const netSess = list(getField(root, 'sessionRelations'))
    if (netSess !== undefined && netSess.length > 0 && netSess.some((e) => getField(e, 'relation') !== 'session')) {
      report('bounds', 'unsupported-feature', '/input/sessionRelations')
    }
    const instances = instancesOf()
    const maxInstances = limitOf('maxNetworkInstances')
    if (maxInstances !== undefined && instances.length > maxInstances) report('bounds', 'limit-exceeded', '/input/instances')
    const bindings = bindingsOf()
    const ingresses = ingressesOf()
    const maxBindings = limitOf('maxNetworkBindings')
    if (maxBindings !== undefined && bindings.length > maxBindings) report('bounds', 'limit-exceeded', '/input/bindings')
    if (maxBindings !== undefined && ingresses.length > maxBindings) report('bounds', 'limit-exceeded', '/input/sourceIngresses')
    reportNetworkFields(getField(root, 'budget'), '/input/budget')
    reportNetworkLimitCounts(getField(root, 'budget'), '/input/budget')
    const instanceIndexById = new Map<string, number>()
    for (let index = 0; index < instances.length; index += 1) {
      const instance = instances[index]
      const base = pathOf('/input', 'instances', index)
      const instanceId = getField(instance, 'instanceId')
      if (typeof instanceId !== 'string') report('bounds', 'invalid-shape', base + '/instanceId')
      else if (!isId(instanceId)) report('bounds', 'invalid-value', base + '/instanceId')
      else if (!instanceIndexById.has(instanceId)) instanceIndexById.set(instanceId, index)
      const entry = getField(instance, 'entryPolicy')
      const pending = parseNum(getField(entry, 'maxPendingRuns'), 'pos')
      if (!pending.ok) report('bounds', pending.reason, base + '/entryPolicy/maxPendingRuns')
      else {
        const activeRuns = limitOf('maxActiveRuns')
        if (activeRuns !== undefined && pending.value > activeRuns) report('bounds', 'limit-exceeded', base + '/entryPolicy/maxPendingRuns')
      }
      const concurrent = parseNum(getField(entry, 'maxConcurrentRuns'), 'pos')
      if (!concurrent.ok) report('bounds', concurrent.reason, base + '/entryPolicy/maxConcurrentRuns')
      else {
        const maxConcurrent = limitOf('maxConcurrent')
        if (maxConcurrent !== undefined && concurrent.value > maxConcurrent) {
          report('bounds', 'limit-exceeded', base + '/entryPolicy/maxConcurrentRuns')
        }
      }
    }
    const bindingFanOut = new Map<string, number>()
    for (let index = 0; index < bindings.length; index += 1) {
      const binding = bindings[index]
      const base = pathOf('/input', 'bindings', index)
      const relation = getField(binding, 'relation')
      if (typeof relation !== 'string') report('bounds', 'invalid-shape', base + '/relation')
      else if (relation !== 'channel') report('bounds', 'invalid-value', base + '/relation')
      const purpose = getField(binding, 'purpose')
      if (typeof purpose !== 'string') report('bounds', 'invalid-shape', base + '/purpose')
      else if (!isPortPurpose(purpose)) report('bounds', 'invalid-value', base + '/purpose')
      const dedupResult = checkFieldPaths(getField(binding, 'dedupKey'))
      if (dedupResult !== 'ok') report('bounds', dedupResult, base + '/dedupKey')
      reportWindow(getField(binding, 'window'), base + '/window')
      reportDedupWindow(getField(binding, 'dedupWindowMs'), base + '/dedupWindowMs')
      const lb = getField(binding, 'lineageBudget')
      reportLineageFields(lb, base + '/lineageBudget')
      const depth = parseNum(getField(lb, 'maxDepth'), 'pos')
      if (!depth.ok && depth.reason === 'invalid-value') {
        report('bounds', 'invalid-value', base + '/lineageBudget/maxDepth')
      }
      reportLineageLimitCounts(lb, base + '/lineageBudget')
      const fromInst = text(getField(getField(binding, 'from'), 'instanceId'))
      if (fromInst !== undefined) bindingFanOut.set(fromInst, (bindingFanOut.get(fromInst) ?? 0) + 1)
    }
    const maxFanOut = limitOf('maxFanOut')
    if (maxFanOut !== undefined) {
      for (const [instId, count] of bindingFanOut) {
        const instIndex = instanceIndexById.get(instId)
        if (instIndex !== undefined && count > maxFanOut) {
          report('bounds', 'limit-exceeded', pathOf('/input', 'instances', instIndex))
        }
      }
    }
    for (let index = 0; index < ingresses.length; index += 1) {
      const ingress = ingresses[index]
      const base = pathOf('/input', 'sourceIngresses', index)
      const dedupResult = checkFieldPaths(getField(ingress, 'dedupKey'))
      if (dedupResult !== 'ok') report('bounds', dedupResult, base + '/dedupKey')
      reportWindow(getField(ingress, 'window'), base + '/window')
      reportDedupWindow(getField(ingress, 'dedupWindowMs'), base + '/dedupWindowMs')
      reportLineageFields(getField(ingress, 'lineageBudget'), base + '/lineageBudget')
      reportLineageLimitCounts(getField(ingress, 'lineageBudget'), base + '/lineageBudget')
    }
  }

  const bounds = (): void => {
    if (hasCycle(input)) report('bounds', 'invalid-shape', '/input')
    if (!isPipeline && !isNetwork) report('bounds', 'invalid-value', '/input/kind')
    const rootId = getField(root, 'id')
    if (typeof rootId !== 'string') report('bounds', 'invalid-shape', '/input/id')
    else if (!isId(rootId)) report('bounds', 'invalid-value', '/input/id')
    const rootVersion = getField(root, 'version')
    if (typeof rootVersion !== 'string') report('bounds', 'invalid-shape', '/input/version')
    else if (!isValidVersion(rootVersion)) report('bounds', 'invalid-value', '/input/version')
    if (!nowMsParsed.ok) report('bounds', nowMsParsed.reason, '/context/nowMs')
    for (const key of LIMIT_FIELDS) {
      const parsed = parseNum(getField(limits, key), 'pos')
      if (!parsed.ok) report('bounds', parsed.reason, '/context/limits/' + key)
    }
    reportLineageCapLimits()
    reportNetworkCapLimits()
    for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
      const component = components[componentIndex]
      for (const direction of ['inputs', 'outputs'] as const) {
        const ports = list(getField(component, direction)) ?? []
        for (let index = 0; index < ports.length; index += 1) {
          reportEventTypeBounds(
            getField(ports[index], 'eventType'),
            '/context/catalog/components/' + componentIndex + '/' + direction + '/' + index + '/eventType',
          )
        }
      }
    }
    for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex += 1) {
      const source = sources[sourceIndex]
      const sourceBase = '/context/catalog/sources/' + sourceIndex
      reportEventTypeBounds(getField(source, 'eventType'), sourceBase + '/eventType')
      const delivery = record(getField(source, 'delivery'))
      if (delivery === undefined) {
        report('bounds', 'invalid-shape', sourceBase + '/delivery')
      } else {
        const deliveryKind = getField(delivery, 'kind')
        if (deliveryKind === 'polling') {
          const interval = parseNum(getField(delivery, 'intervalMs'), 'pos')
          if (!interval.ok) report('bounds', interval.reason, sourceBase + '/delivery/intervalMs')
          const duration = parseNum(getField(delivery, 'durationMs'), 'pos')
          if (!duration.ok) report('bounds', duration.reason, sourceBase + '/delivery/durationMs')
        } else if (deliveryKind !== 'event') {
          report('bounds', 'invalid-value', sourceBase + '/delivery/kind')
        }
      }
    }
    for (const checked of checkedPipelines) boundsPipeline(checked)
    if (isNetwork) boundsNetwork()
  }

  type Axis = 'steps' | 'wall' | 'tokens'

  const axisOf = (parsed: ParsedBudget, axis: Axis): NumParse =>
    axis === 'steps' ? parsed.steps : axis === 'wall' ? parsed.wall : parsed.tokens

  const reportBudgetAxis = (left: NumParse, right: NumParse, path: string): void => {
    if (left.ok && right.ok && left.value > right.value) report('budget', 'budget-exceeded', path)
  }

  const compareLineageBudgetToCap = (declaration: unknown, base: string): void => {
    const decl = readLineage(declaration)
    const cap = readLineage(lineageCapValue)
    reportBudgetAxis(decl.steps, cap.steps, base + '/maxSteps')
    reportBudgetAxis(decl.wall, cap.wall, base + '/maxWallMs')
    reportBudgetAxis(decl.tokens, cap.tokens, base + '/maxTokens')
    reportBudgetAxis(decl.depth, cap.depth, base + '/maxDepth')
    reportBudgetAxis(decl.runs, cap.runs, base + '/maxRuns')
    reportBudgetAxis(decl.external, cap.external, base + '/maxExternalJobs')
  }

  const compareNetworkBudgetToCap = (declaration: unknown, base: string): void => {
    const decl = readNetwork(declaration)
    const cap = readNetwork(networkCapValue)
    reportBudgetAxis(decl.steps, cap.steps, base + '/maxSteps')
    reportBudgetAxis(decl.wall, cap.wall, base + '/maxWallMs')
    reportBudgetAxis(decl.tokens, cap.tokens, base + '/maxTokens')
    reportBudgetAxis(decl.activeRuns, cap.activeRuns, base + '/maxActiveRuns')
    reportBudgetAxis(decl.activeLineages, cap.activeLineages, base + '/maxActiveLineages')
    reportBudgetAxis(decl.external, cap.external, base + '/maxExternalJobs')
  }

  const checkPipelineBudget = (checked: CheckedPipeline): void => {
    const nodes = list(getField(checked.pipeline, 'nodes')) ?? []
    const pipelineBudget = readBudget(getField(checked.pipeline, 'budget'))
    const runCap = readBudget(runCapValue)
    for (const axis of ['steps', 'wall', 'tokens'] as const) {
      const nodeParsed: NumParse[] = []
      let allValid = true
      for (const node of nodes) {
        const parsed = axisOf(readBudget(getField(node, 'budget')), axis)
        nodeParsed.push(parsed)
        if (!parsed.ok) allValid = false
      }
      if (allValid) {
        const sum = safeSum(nodeParsed.map((parsed) => (parsed.ok ? parsed.value : 0)))
        const limit = axisOf(pipelineBudget, axis)
        if (limit.ok) {
          if (sum === undefined) report('budget', 'budget-exceeded', checked.base + '/budget/' + (axis === 'wall' ? 'maxWallMs' : axis === 'steps' ? 'maxSteps' : 'maxTokens'))
          else if (sum > limit.value) report('budget', 'budget-exceeded', checked.base + '/budget/' + (axis === 'steps' ? 'maxSteps' : axis === 'wall' ? 'maxWallMs' : 'maxTokens'))
        }
      }
      reportBudgetAxis(pipelineBudget[axis], runCap[axis], checked.base + '/budget/' + (axis === 'steps' ? 'maxSteps' : axis === 'wall' ? 'maxWallMs' : 'maxTokens'))
    }
    const componentsList = components
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index]
      if (getField(node, 'kind') !== 'atomic') continue
      const resolved = componentIndices(componentsList, node)
      const componentIndex = resolved.length === 1 ? resolved[0] : undefined
      if (componentIndex === undefined) continue
      const component = componentsList[componentIndex]
      if (component === undefined) continue
      const nodeBudget = readBudget(getField(node, 'budget'))
      const componentBudget = readBudget(getField(component, 'budget'))
      reportBudgetAxis(nodeBudget.steps, componentBudget.steps, pathOf(checked.base, 'nodes', index, 'budget', 'maxSteps'))
      reportBudgetAxis(nodeBudget.wall, componentBudget.wall, pathOf(checked.base, 'nodes', index, 'budget', 'maxWallMs'))
      reportBudgetAxis(nodeBudget.tokens, componentBudget.tokens, pathOf(checked.base, 'nodes', index, 'budget', 'maxTokens'))
    }
  }

  const checkTargetContainment = (
    target: unknown,
    declaration: ParsedBudget,
    base: string,
  ): void => {
    const targetBudget = readBudget(getField(target, 'budget'))
    reportBudgetAxis(targetBudget.steps, declaration.steps, base + '/maxSteps')
    reportBudgetAxis(targetBudget.wall, declaration.wall, base + '/maxWallMs')
    reportBudgetAxis(targetBudget.tokens, declaration.tokens, base + '/maxTokens')
  }

  const budget = (): void => {
    for (const checked of checkedPipelines) checkPipelineBudget(checked)
    if (!isNetwork) return
    const bindings = bindingsOf()
    for (let index = 0; index < bindings.length; index += 1) {
      const binding = bindings[index]
      const base = pathOf('/input', 'bindings', index, 'lineageBudget')
      const target = pipelineForInstanceId(instancesOf(), pipelines, text(getField(getField(binding, 'to'), 'instanceId')))
      const declaration = readLineage(getField(binding, 'lineageBudget'))
      compareLineageBudgetToCap(getField(binding, 'lineageBudget'), base)
      if (target !== undefined) checkTargetContainment(target, declaration, base)
    }
    const ingresses = ingressesOf()
    for (let index = 0; index < ingresses.length; index += 1) {
      const ingress = ingresses[index]
      const base = pathOf('/input', 'sourceIngresses', index, 'lineageBudget')
      const target = pipelineForInstanceId(instancesOf(), pipelines, text(getField(getField(ingress, 'to'), 'instanceId')))
      const declaration = readLineage(getField(ingress, 'lineageBudget'))
      compareLineageBudgetToCap(getField(ingress, 'lineageBudget'), base)
      if (target !== undefined) checkTargetContainment(target, declaration, base)
    }
    const networkBudget = readNetwork(getField(root, 'budget'))
    compareNetworkBudgetToCap(getField(root, 'budget'), '/input/budget')
    for (const instance of instancesOf()) {
      const target = pipelineForInstance(pipelines, instance)
      if (target === undefined) continue
      const targetBudget = readBudget(getField(target, 'budget'))
      reportBudgetAxis(targetBudget.steps, networkBudget.steps, '/input/budget/maxSteps')
      reportBudgetAxis(targetBudget.wall, networkBudget.wall, '/input/budget/maxWallMs')
      reportBudgetAxis(targetBudget.tokens, networkBudget.tokens, '/input/budget/maxTokens')
    }
  }

  const grant = (): void => {
    const grantedCapability = (node: unknown): boolean => {
      const id = text(getField(node, 'capabilityId'))
      const version = text(getField(node, 'capabilityVersion'))
      const refs = list(getField(grants, 'capabilityRefs')) ?? []
      return refs.some((ref) => text(getField(ref, 'id')) === id && text(getField(ref, 'version')) === version)
    }
    const grantedSource = (sourceId: string | undefined): boolean =>
      sourceId !== undefined && (list(getField(grants, 'sourceIds')) ?? []).some((value) => text(value) === sourceId)
    const grantedPipeline = (pipelineId: string | undefined): boolean =>
      pipelineId !== undefined && (list(getField(grants, 'pipelineIds')) ?? []).some((value) => text(value) === pipelineId)
    const grantedNetwork = (networkId: string | undefined): boolean =>
      networkId !== undefined && (list(getField(grants, 'networkIds')) ?? []).some((value) => text(value) === networkId)
    const grantedScope = (scope: string | undefined): boolean =>
      scope !== undefined && (list(getField(grants, 'outputScopes')) ?? []).some((value) => text(value) === scope)

    for (const checked of checkedPipelines) {
      const nodes = list(getField(checked.pipeline, 'nodes')) ?? []
      for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index]
        const base = pathOf(checked.base, 'nodes', index)
        if (getField(node, 'kind') === 'atomic' && !grantedCapability(node)) {
          report('grant', 'denied', base + '/capabilityId')
        }
        const sourceBinding = record(getField(node, 'sourceBinding'))
        if (sourceBinding !== undefined) {
          const sourceId = text(getField(sourceBinding, 'sourceId'))
          if (uniqueSource(sources, sourceId) !== undefined && !grantedSource(sourceId)) {
            report('grant', 'denied', base + '/sourceBinding/sourceId')
          }
        }
      }
      const principalId = text(getField(grants, 'principalId'))
      const wsRels = list(getField(checked.pipeline, 'workspaceRelations')) ?? []
      for (let relIdx = 0; relIdx < wsRels.length; relIdx += 1) {
        const rel = wsRels[relIdx]
        if (getField(rel, 'relation') !== 'workspace') continue
        const subjectId = text(getField(getField(rel, 'readScope'), 'subjectId'))
        if (principalId !== undefined && subjectId !== undefined && subjectId !== principalId) {
          report('grant', 'denied', pathOf(checked.base, 'workspaceRelations', relIdx, 'readScope', 'subjectId'))
        }
      }
    }
    if (isPipeline) {
      if (!grantedPipeline(text(getField(root, 'id')))) report('grant', 'denied', '/input/id')
    }
    if (isNetwork) {
      if (!grantedNetwork(text(getField(root, 'id')))) report('grant', 'denied', '/input/id')
      const instances = instancesOf()
      for (let index = 0; index < instances.length; index += 1) {
        const ref = getField(instances[index], 'pipelineRef')
        if (!grantedPipeline(text(getField(ref, 'id')))) report('grant', 'denied', pathOf('/input', 'instances', index, 'pipelineRef', 'id'))
      }
      const ingresses = ingressesOf()
      for (let index = 0; index < ingresses.length; index += 1) {
        const sourceId = text(getField(ingresses[index], 'sourceId'))
        if (uniqueSource(sources, sourceId) !== undefined && !grantedSource(sourceId)) {
          report('grant', 'denied', pathOf('/input', 'sourceIngresses', index, 'sourceId'))
        }
      }
    }
    for (const referenced of referencedComponents()) {
      if (getField(referenced.component, 'category') !== 'input-channel') continue
      const sourceId = text(getField(referenced.component, 'sourceId'))
      if (uniqueSource(sources, sourceId) !== undefined && !grantedSource(sourceId)) {
        report('grant', 'denied', '/context/catalog/components/' + referenced.index + '/sourceId')
      }
    }
    for (const referenced of referencedComponents()) {
      if (getField(referenced.component, 'category') !== 'output-channel') continue
      const scope = text(getField(referenced.component, 'audienceScope'))
      if (!grantedScope(scope)) {
        const scopePath = '/context/catalog/components/' + referenced.index + '/audienceScope'
        report('grant', 'denied', scopePath)
        const trustTier = text(getField(referenced.component, 'trustTier'))
        if (trustTier === 'external-public' || trustTier === 'external-trusted') {
          report(
            'grant',
            'unauthorized-outbound-audience',
            scopePath,
            `unauthorized external outbound audience: ${scope ?? 'unknown'}`,
          )
        }
      }
    }
    const revision = getField(grants, 'revision')
    if (typeof revision !== 'number' || revision !== expectedGrantRevision) {
      report('grant', 'grant-revision-mismatch', '/context/grants/revision')
    }
    const expiresAt = getField(grants, 'expiresAt')
    if (nowMsParsed.ok && (typeof expiresAt !== 'number' || expiresAt <= nowMsParsed.value)) {
      report('grant', 'grant-expired', '/context/grants/expiresAt')
    }
  }

  const secret = (): void => {
    for (const checked of checkedPipelines) {
      const nodes = list(getField(checked.pipeline, 'nodes')) ?? []
      const byId = nodeIndexById(nodes)
      const edges = list(getField(checked.pipeline, 'edges')) ?? []
      for (let index = 0; index < edges.length; index += 1) {
        const edge = edges[index]
        const from = getField(edge, 'from')
        const to = getField(edge, 'to')
        const fromIndex = byId.get(text(getField(from, 'nodeId')) ?? '')
        const toIndex = byId.get(text(getField(to, 'nodeId')) ?? '')
        if (fromIndex === undefined || toIndex === undefined) continue
        const fromPort = portByName(list(getField(nodes[fromIndex], 'outputs')) ?? [], text(getField(from, 'port')))
        const toPort = portByName(list(getField(nodes[toIndex], 'inputs')) ?? [], text(getField(to, 'port')))
        if (fromPort === undefined || toPort === undefined) continue
        if (hasSecret(getField(fromPort.port, 'schema')) || hasSecret(getField(toPort.port, 'schema'))) {
          report('secret', 'secret-crossing', pathOf(checked.base, 'edges', index))
        }
      }
      const exportsList = list(getField(checked.pipeline, 'exports')) ?? []
      for (let index = 0; index < exportsList.length; index += 1) {
        const exported = exportsList[index]
        const direction = getField(exported, 'direction')
        if (direction !== 'in' && direction !== 'out') continue
        const nodeIndex = byId.get(text(getField(exported, 'nodeId')) ?? '')
        if (nodeIndex === undefined) continue
        const port = portByName(
          list(getField(nodes[nodeIndex], direction === 'in' ? 'inputs' : 'outputs')) ?? [],
          text(getField(exported, 'nodePort')),
        )
        if (port === undefined) continue
        const field = direction === 'in' ? 'portsIn' : 'portsOut'
        const publicPort = portByName(list(getField(checked.pipeline, field)) ?? [], text(getField(exported, 'port')))
        const publicSecret = publicPort === undefined ? false : hasSecret(getField(publicPort.port, 'schema'))
        if (hasSecret(getField(port.port, 'schema')) || publicSecret) {
          report('secret', 'secret-crossing', pathOf(checked.base, 'exports', index))
        }
      }
      for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index]
        const sourceBinding = record(getField(node, 'sourceBinding'))
        if (sourceBinding === undefined) continue
        const match = uniqueSource(sources, text(getField(sourceBinding, 'sourceId')))
        const port = portByName(list(getField(node, 'inputs')) ?? [], text(getField(sourceBinding, 'port')))
        const sourceSecret = match === undefined ? false : hasSecret(getField(match.source, 'schema'))
        const portSecret = port === undefined ? false : hasSecret(getField(port.port, 'schema'))
        if (sourceSecret || portSecret) report('secret', 'secret-crossing', pathOf(checked.base, 'nodes', index, 'sourceBinding'))
      }
      const wsRels = list(getField(checked.pipeline, 'workspaceRelations')) ?? []
      for (let relIdx = 0; relIdx < wsRels.length; relIdx += 1) {
        const rel = wsRels[relIdx]
        if (getField(rel, 'relation') !== 'workspace') continue
        const rFields = (list(getField(getField(rel, 'readScope'), 'fields')) ?? []).map(text)
        const wFields = (list(getField(getField(rel, 'writeCandidate'), 'fields')) ?? []).map(text)
        const hasSecretField = [...rFields, ...wFields].some((f) => f !== undefined && SECRET_FIELD_NAME_PATTERN.test(f))
        if (hasSecret(rel) || hasSecretField) {
          report('secret', 'secret-crossing', pathOf(checked.base, 'workspaceRelations', relIdx))
        }
      }
      const sessRels = list(getField(checked.pipeline, 'sessionRelations')) ?? []
      for (let relIdx = 0; relIdx < sessRels.length; relIdx += 1) {
        const rel = sessRels[relIdx]
        if (getField(rel, 'relation') !== 'session') continue
        const sFields = (list(getField(rel, 'fields')) ?? []).map(text)
        const hasSecretField = sFields.some((f) => f !== undefined && SECRET_FIELD_NAME_PATTERN.test(f))
        if (hasSecret(rel) || hasSecretField) {
          report('secret', 'secret-crossing', pathOf(checked.base, 'sessionRelations', relIdx))
        }
      }
    }
    if (isNetwork) {
      const bindings = bindingsOf()
      for (let index = 0; index < bindings.length; index += 1) {
        const binding = bindings[index]
        const from = getField(binding, 'from')
        const to = getField(binding, 'to')
        const fromPort = resolveInstancePort(text(getField(from, 'instanceId')), 'out', text(getField(from, 'port')))
        const toPort = resolveInstancePort(text(getField(to, 'instanceId')), 'in', text(getField(to, 'port')))
        const fromSecret = fromPort === undefined ? false : hasSecret(fromPort.schema)
        const toSecret = toPort === undefined ? false : hasSecret(toPort.schema)
        if (fromSecret || toSecret) report('secret', 'secret-crossing', pathOf('/input', 'bindings', index))
      }
      const ingresses = ingressesOf()
      for (let index = 0; index < ingresses.length; index += 1) {
        const ingress = ingresses[index]
        const match = uniqueSource(sources, text(getField(ingress, 'sourceId')))
        const to = getField(ingress, 'to')
        const toPort = resolveInstancePort(text(getField(to, 'instanceId')), 'in', text(getField(to, 'port')))
        const sourceSecret = match === undefined ? false : hasSecret(getField(match.source, 'schema'))
        const toSecret = toPort === undefined ? false : hasSecret(toPort.schema)
        if (sourceSecret || toSecret) report('secret', 'secret-crossing', pathOf('/input', 'sourceIngresses', index))
      }
    }
    /* K7 three-port secret ban: policyModulation and situationSummary schemas must never cross secret:true. */
    for (const referenced of referencedComponents()) {
      const compBase = '/context/catalog/components/' + referenced.index
      const control = record(getField(referenced.component, 'control'))
      const policyMod = record(getField(control, 'policyModulation'))
      if (policyMod !== undefined) {
        const modSchema = getField(policyMod, 'schema')
        if (hasSecret(modSchema)) {
          report('secret', 'secret-crossing', compBase + '/control/policyModulation/schema')
        }
      }
      const sitSum = record(getField(referenced.component, 'situationSummary'))
      if (sitSum !== undefined) {
        const sumSchema = getField(sitSum, 'schema')
        if (hasSecret(sumSchema)) {
          report('secret', 'secret-crossing', compBase + '/situationSummary/schema')
        }
      }
    }
  }

  const freshness = (): void => {
    const rootExpiresAt = getField(root, 'expiresAt')
    if (nowMsParsed.ok && (typeof rootExpiresAt !== 'number' || !Number.isSafeInteger(rootExpiresAt) || rootExpiresAt <= nowMsParsed.value)) {
      report('freshness', 'expired', '/input/expiresAt')
    }
    const baselineKind = getField(baseline, 'kind')
    if ((isPipeline || isNetwork) && baselineKind !== kind) {
      report('freshness', 'revision-mismatch', '/context/baseline/kind')
    }
    const rootIdText = text(getField(root, 'id'))
    const baselineIdText = text(getField(baseline, 'id'))
    if (rootIdText !== undefined && baselineIdText !== rootIdText) {
      report('freshness', 'revision-mismatch', '/context/baseline/id')
    }
    const rootRevision = getField(root, 'revision')
    const baselineRevision = getField(baseline, 'revision')
    const expected = typeof baselineRevision === 'number' ? baselineRevision + 1 : undefined
    if (typeof rootRevision !== 'number' || expected === undefined || rootRevision !== expected) {
      report('freshness', 'revision-mismatch', '/input/revision')
    }
    const rawBaselineVersion = getField(baseline, 'version')
    if (baselineRevision === 0 && rawBaselineVersion !== null) {
      report('freshness', 'revision-mismatch', '/context/baseline/version')
    } else if (typeof baselineRevision === 'number' && baselineRevision >= 1 && text(rawBaselineVersion) === undefined) {
      report('freshness', 'revision-mismatch', '/context/baseline/version')
    }
    const baselineVersion = text(rawBaselineVersion)
    const rootVersion = text(getField(root, 'version'))
    if (baselineVersion !== undefined && rootVersion === baselineVersion) {
      report('freshness', 'version-reused', '/input/version')
    }
    const bound = (value: unknown, path: string): void => {
      if (!nowMsParsed.ok) return
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= nowMsParsed.value) {
        report('freshness', 'expired', path)
      }
    }
    for (const checked of checkedPipelines) {
      bound(getField(checked.pipeline, 'expiresAt'), checked.base + '/expiresAt')
      const wsRels = list(getField(checked.pipeline, 'workspaceRelations')) ?? []
      for (let relIdx = 0; relIdx < wsRels.length; relIdx += 1) {
        const rel = wsRels[relIdx]
        if (getField(rel, 'relation') !== 'workspace') continue
        bound(getField(rel, 'expiresAt'), pathOf(checked.base, 'workspaceRelations', relIdx, 'expiresAt'))
      }
    }
    for (const referenced of referencedComponents()) {
      bound(getField(referenced.component, 'expiresAt'), '/context/catalog/components/' + referenced.index + '/expiresAt')
    }
    for (let index = 0; index < bindingsOf().length; index += 1) {
      bound(getField(bindingsOf()[index], 'expiresAt'), pathOf('/input', 'bindings', index, 'expiresAt'))
    }
    for (let index = 0; index < ingressesOf().length; index += 1) {
      bound(getField(ingressesOf()[index], 'expiresAt'), pathOf('/input', 'sourceIngresses', index, 'expiresAt'))
    }
    for (const match of resolvedSources()) {
      bound(getField(match.source, 'expiresAt'), '/context/catalog/sources/' + match.index + '/expiresAt')
    }
  }

  const checks: readonly (readonly [CheckName, () => void])[] = [
    ['existence', existence],
    ['topology', topology],
    ['typing', typing],
    ['bounds', bounds],
    ['budget', budget],
    ['grant', grant],
    ['secret', secret],
    ['freshness', freshness],
  ]
  for (const [name, run] of checks) {
    checksRun.push(name)
    run()
  }

  const unique = new Map<string, RejectReason>()
  for (const reason of reasons) {
    const key = reason.check + '\u0000' + reason.code + '\u0000' + reason.path
    if (!unique.has(key)) unique.set(key, reason)
  }
  const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
  const sorted = [...unique.values()].sort(
    (a, b) =>
      CHECK_ORDER.indexOf(a.check) - CHECK_ORDER.indexOf(b.check) ||
      compareStrings(a.path, b.path) ||
      compareStrings(a.code, b.code) ||
      compareStrings(a.message, b.message),
  )
  if (sorted.length > 0) return { ok: false, reasons: sorted, checksRun }

  const copy = cloneValue(input)
  freezeDeep(copy)
  const revisionValue = getField(grants, 'revision')
  return {
    ok: true,
    input: copy as OrchestrationIR,
    grantRevision: typeof revisionValue === 'number' ? revisionValue : 0,
    checksRun,
  }
}
