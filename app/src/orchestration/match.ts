/* Structural guard for MatchExpr documents. Pure and bounded: it reads own data
   properties only, rejects accessors and cycles without invoking getters, and
   keeps all counters local to a call. */
import type { MatchExpr } from './ir.ts'
import { ORCHESTRATION_GUARD_LIMITS } from './limits.ts'

interface OwnFields {
  readonly keys: readonly string[]
  readonly values: ReadonlyMap<string, unknown>
}

interface NodeCounter {
  nodes: number
}

/* Reads own data properties without invoking accessors; symbol keys and thrown
   proxy traps are treated as invalid. */
const readOwnFields = (value: object): OwnFields | undefined => {
  try {
    const keys: string[] = []
    const values = new Map<string, unknown>()
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') return undefined
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (descriptor === undefined || !('value' in descriptor)) return undefined
      keys.push(key)
      values.set(key, descriptor.value)
    }
    return { keys, values }
  } catch {
    return undefined
  }
}

/* Reads a dense array through own descriptors so index getters never run. */
const readList = (value: unknown, limit: number): unknown[] | undefined => {
  try {
    if (!Array.isArray(value)) return undefined
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length')
    if (lengthDescriptor === undefined || !('value' in lengthDescriptor)) return undefined
    const length = lengthDescriptor.value
    if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 || length > limit) return undefined
    const items: unknown[] = []
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (descriptor === undefined || !('value' in descriptor)) return undefined
      items.push(descriptor.value)
    }
    return items
  } catch {
    return undefined
  }
}

const onlyAllowedKeys = (fields: OwnFields, allowed: readonly string[]): boolean => {
  for (const key of fields.keys) {
    if (!allowed.includes(key)) return false
  }
  return true
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const isJsonScalar = (value: unknown): boolean => {
  if (value === null) return true
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return true
    case 'number':
      return Number.isFinite(value)
    default:
      return false
  }
}

const scalarKey = (value: unknown): string => {
  if (value === null) return 'null'
  return `${typeof value}:${String(value)}`
}

const readPath = (value: unknown): string[] | undefined => {
  const segments = readList(value, ORCHESTRATION_GUARD_LIMITS.maxPathSegments)
  if (segments === undefined || segments.length === 0) return undefined
  const path: string[] = []
  for (const segment of segments) {
    if (typeof segment !== 'string' || segment.length === 0) return undefined
    path.push(segment)
  }
  return path
}

const EQ_KEYS: readonly string[] = ['op', 'path', 'value']
const IN_KEYS: readonly string[] = ['op', 'path', 'values']
const RANGE_KEYS: readonly string[] = ['op', 'path', 'minimum', 'maximum']
const AND_KEYS: readonly string[] = ['op', 'terms']

const checkMatch = (
  value: unknown,
  depth: number,
  ancestors: Set<object>,
  counter: NodeCounter,
): boolean => {
  if (depth > ORCHESTRATION_GUARD_LIMITS.maxDepth) return false
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  if (ancestors.has(value)) return false
  counter.nodes += 1
  if (counter.nodes > ORCHESTRATION_GUARD_LIMITS.maxNodes) return false
  const fields = readOwnFields(value)
  if (fields === undefined) return false
  const op = fields.values.get('op')
  if (typeof op !== 'string') return false
  if (op === 'eq') {
    if (!onlyAllowedKeys(fields, EQ_KEYS)) return false
    if (readPath(fields.values.get('path')) === undefined) return false
    if (!fields.values.has('value')) return false
    return isJsonScalar(fields.values.get('value'))
  }
  if (op === 'in') {
    if (!onlyAllowedKeys(fields, IN_KEYS)) return false
    if (readPath(fields.values.get('path')) === undefined) return false
    const values = readList(fields.values.get('values'), ORCHESTRATION_GUARD_LIMITS.maxMatchTerms)
    if (values === undefined || values.length === 0) return false
    const seen = new Set<string>()
    for (const item of values) {
      if (!isJsonScalar(item)) return false
      const key = scalarKey(item)
      if (seen.has(key)) return false
      seen.add(key)
    }
    return true
  }
  if (op === 'range') {
    if (!onlyAllowedKeys(fields, RANGE_KEYS)) return false
    if (readPath(fields.values.get('path')) === undefined) return false
    const minimum = fields.values.get('minimum')
    const maximum = fields.values.get('maximum')
    if (!isFiniteNumber(minimum) || !isFiniteNumber(maximum)) return false
    return minimum <= maximum
  }
  if (op === 'and') {
    if (!onlyAllowedKeys(fields, AND_KEYS)) return false
    const terms = readList(fields.values.get('terms'), ORCHESTRATION_GUARD_LIMITS.maxMatchTerms)
    if (terms === undefined || terms.length === 0) return false
    ancestors.add(value)
    try {
      for (const term of terms) {
        if (!checkMatch(term, depth + 1, ancestors, counter)) return false
      }
      return true
    } finally {
      ancestors.delete(value)
    }
  }
  return false
}

export function isMatchExpr(value: unknown): value is MatchExpr {
  try {
    return checkMatch(value, 1, new Set<object>(), { nodes: 0 })
  } catch {
    return false
  }
}