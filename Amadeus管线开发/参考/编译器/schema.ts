/* Structural guard for Schema documents. Pure and bounded: it reads own data
   properties only, rejects accessors and cycles without invoking getters, and
   keeps all counters local to a call. */
import type { Schema } from './ir.ts'
import { ORCHESTRATION_GUARD_LIMITS } from './limits.ts'

interface OwnFields {
  readonly keys: readonly string[]
  readonly values: ReadonlyMap<string, unknown>
}

interface NodeCounter {
  nodes: number
}

type ScalarKind = 'string' | 'number' | 'integer' | 'boolean' | 'null'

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

const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isAcceptedBound = (value: unknown, integer: boolean): value is number =>
  typeof value === 'number' && Number.isFinite(value) && (!integer || Number.isSafeInteger(value))

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const codePointLength = (text: string): number => {
  let length = 0
  for (const _character of text) length += 1
  return length
}

const scalarMatchesKind = (value: unknown, kind: ScalarKind): boolean => {
  switch (kind) {
    case 'string':
      return typeof value === 'string'
    case 'number':
      return isFiniteNumber(value)
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
  }
}

const scalarKey = (value: unknown): string => {
  if (value === null) return 'null'
  return `${typeof value}:${String(value)}`
}

const withinScalarBounds = (
  value: unknown,
  kind: ScalarKind,
  minimum: number | undefined,
  maximum: number | undefined,
  lengthMinimum: number | undefined,
  lengthMaximum: number | undefined,
): boolean => {
  if (kind === 'string') {
    if (typeof value !== 'string') return false
    const length = codePointLength(value)
    if (lengthMinimum !== undefined && length < lengthMinimum) return false
    if (lengthMaximum !== undefined && length > lengthMaximum) return false
    return true
  }
  if (kind === 'number' || kind === 'integer') {
    if (typeof value !== 'number') return false
    if (minimum !== undefined && value < minimum) return false
    if (maximum !== undefined && value > maximum) return false
    return true
  }
  return true
}

const checkScalarChoices = (
  fields: OwnFields,
  kind: ScalarKind,
  minimum: number | undefined,
  maximum: number | undefined,
  lengthMinimum: number | undefined,
  lengthMaximum: number | undefined,
): boolean => {
  const hasConst = fields.values.has('const')
  const hasEnum = fields.values.has('enum')
  if (hasConst && hasEnum) return false
  if (hasConst) {
    const constant = fields.values.get('const')
    return scalarMatchesKind(constant, kind)
      && withinScalarBounds(constant, kind, minimum, maximum, lengthMinimum, lengthMaximum)
  }
  if (hasEnum) {
    const list = readList(fields.values.get('enum'), ORCHESTRATION_GUARD_LIMITS.maxEnumValues)
    if (list === undefined || list.length === 0) return false
    const seen = new Set<string>()
    for (const item of list) {
      if (!scalarMatchesKind(item, kind)) return false
      if (!withinScalarBounds(item, kind, minimum, maximum, lengthMinimum, lengthMaximum)) return false
      const key = scalarKey(item)
      if (seen.has(key)) return false
      seen.add(key)
    }
  }
  return true
}

const STRING_KEYS: readonly string[] = ['type', 'secret', 'minLength', 'maxLength', 'const', 'enum']
const NUMBER_KEYS: readonly string[] = ['type', 'secret', 'minimum', 'maximum', 'const', 'enum']
const BOOLEAN_KEYS: readonly string[] = ['type', 'secret', 'const', 'enum']
const NULL_KEYS: readonly string[] = ['type', 'secret', 'const', 'enum']
const ARRAY_KEYS: readonly string[] = ['type', 'secret', 'items', 'minItems', 'maxItems']
const OBJECT_KEYS: readonly string[] = ['type', 'secret', 'properties', 'required', 'additionalProperties']

const checkTypedSchema = (
  type: string,
  fields: OwnFields,
  depth: number,
  ancestors: Set<object>,
  counter: NodeCounter,
): boolean => {
  switch (type) {
    case 'string': {
      if (!onlyAllowedKeys(fields, STRING_KEYS)) return false
      const maximum = fields.values.get('maxLength')
      if (!isNonNegativeInteger(maximum)) return false
      let minimum: number | undefined
      if (fields.values.has('minLength')) {
        const raw = fields.values.get('minLength')
        if (!isNonNegativeInteger(raw)) return false
        minimum = raw
      }
      if (minimum !== undefined && minimum > maximum) return false
      return checkScalarChoices(fields, 'string', undefined, undefined, minimum, maximum)
    }
    case 'number':
    case 'integer': {
      if (!onlyAllowedKeys(fields, NUMBER_KEYS)) return false
      const integer = type === 'integer'
      let minimum: number | undefined
      if (fields.values.has('minimum')) {
        const raw = fields.values.get('minimum')
        if (!isAcceptedBound(raw, integer)) return false
        minimum = raw
      }
      let maximum: number | undefined
      if (fields.values.has('maximum')) {
        const raw = fields.values.get('maximum')
        if (!isAcceptedBound(raw, integer)) return false
        maximum = raw
      }
      if (minimum !== undefined && maximum !== undefined && minimum > maximum) return false
      return checkScalarChoices(fields, integer ? 'integer' : 'number', minimum, maximum, undefined, undefined)
    }
    case 'boolean':
      if (!onlyAllowedKeys(fields, BOOLEAN_KEYS)) return false
      return checkScalarChoices(fields, 'boolean', undefined, undefined, undefined, undefined)
    case 'null':
      if (!onlyAllowedKeys(fields, NULL_KEYS)) return false
      return checkScalarChoices(fields, 'null', undefined, undefined, undefined, undefined)
    case 'array': {
      if (!onlyAllowedKeys(fields, ARRAY_KEYS)) return false
      if (!fields.values.has('items')) return false
      const maximum = fields.values.get('maxItems')
      if (!isNonNegativeInteger(maximum)) return false
      let minimum: number | undefined
      if (fields.values.has('minItems')) {
        const raw = fields.values.get('minItems')
        if (!isNonNegativeInteger(raw)) return false
        minimum = raw
      }
      if (minimum !== undefined && minimum > maximum) return false
      return checkSchema(fields.values.get('items'), depth + 1, ancestors, counter)
    }
    case 'object': {
      if (!onlyAllowedKeys(fields, OBJECT_KEYS)) return false
      if (!fields.values.has('properties')) return false
      if (!fields.values.has('required')) return false
      if (!fields.values.has('additionalProperties')) return false
      if (fields.values.get('additionalProperties') !== false) return false
      const properties = fields.values.get('properties')
      if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) return false
      const propertyFields = readOwnFields(properties)
      if (propertyFields === undefined) return false
      const required = readList(fields.values.get('required'), ORCHESTRATION_GUARD_LIMITS.maxNodes)
      if (required === undefined) return false
      const seen = new Set<string>()
      for (const name of required) {
        if (typeof name !== 'string') return false
        if (!propertyFields.values.has(name)) return false
        if (seen.has(name)) return false
        seen.add(name)
      }
      for (const name of propertyFields.keys) {
        if (!checkSchema(propertyFields.values.get(name), depth + 1, ancestors, counter)) return false
      }
      return true
    }
    default:
      return false
  }
}

const checkSchema = (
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
  if (fields.values.has('secret')) {
    if (typeof fields.values.get('secret') !== 'boolean') return false
  }
  const type = fields.values.get('type')
  if (typeof type !== 'string') return false
  ancestors.add(value)
  try {
    return checkTypedSchema(type, fields, depth, ancestors, counter)
  } finally {
    ancestors.delete(value)
  }
}

export function isSchema(value: unknown): value is Schema {
  try {
    return checkSchema(value, 1, new Set<object>(), { nodes: 0 })
  } catch {
    return false
  }
}

/* Restricted Schema containment. Every helper is pure: it reads the already
   validated documents through own data properties, keeps nothing between calls
   and never executes, compiles or reaches a host. isSchema validates both inputs
   before any of this runs. */
interface ContainChoiceNone { readonly kind: 'none' }
interface ContainChoiceConst { readonly kind: 'const'; readonly value: unknown }
interface ContainChoiceEnum { readonly kind: 'enum'; readonly values: readonly unknown[] }
type ContainChoice = ContainChoiceNone | ContainChoiceConst | ContainChoiceEnum

interface ContainNode {
  readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'array' | 'object'
  readonly choice: ContainChoice
  readonly minLength?: number
  readonly maxLength?: number
  readonly minimum?: number
  readonly maximum?: number
  readonly minItems?: number
  readonly maxItems?: number
  readonly items?: ContainNode
  readonly properties?: ReadonlyMap<string, ContainNode>
  readonly required?: ReadonlySet<string>
}

/* Rebuilds a scalar-and-structure view of an already validated Schema. The
   secret annotation is deliberately dropped so it never enters containment. */
const parseContainNode = (value: unknown): ContainNode | undefined => {
  const fields = readOwnFields(value as object)
  if (fields === undefined) return undefined
  let choice: ContainChoice = { kind: 'none' }
  if (fields.values.has('const')) {
    choice = { kind: 'const', value: fields.values.get('const') }
  } else if (fields.values.has('enum')) {
    const values = readList(fields.values.get('enum'), ORCHESTRATION_GUARD_LIMITS.maxEnumValues)
    if (values === undefined) return undefined
    choice = { kind: 'enum', values }
  }
  const type = fields.values.get('type')
  switch (type) {
    case 'string':
      return {
        type,
        choice,
        minLength: (fields.values.get('minLength') as number | undefined) ?? 0,
        maxLength: fields.values.get('maxLength') as number,
      }
    case 'number':
    case 'integer':
      return {
        type,
        choice,
        minimum: fields.values.get('minimum') as number | undefined,
        maximum: fields.values.get('maximum') as number | undefined,
      }
    case 'boolean':
    case 'null':
      return { type, choice }
    case 'array': {
      const items = parseContainNode(fields.values.get('items'))
      if (items === undefined) return undefined
      return {
        type,
        choice,
        minItems: (fields.values.get('minItems') as number | undefined) ?? 0,
        maxItems: fields.values.get('maxItems') as number,
        items,
      }
    }
    case 'object': {
      const propertyFields = readOwnFields(fields.values.get('properties') as object)
      if (propertyFields === undefined) return undefined
      const properties = new Map<string, ContainNode>()
      for (const name of propertyFields.keys) {
        const child = parseContainNode(propertyFields.values.get(name))
        if (child === undefined) return undefined
        properties.set(name, child)
      }
      const required = readList(fields.values.get('required'), ORCHESTRATION_GUARD_LIMITS.maxNodes)
      if (required === undefined) return undefined
      return { type, choice, properties, required: new Set(required as readonly string[]) }
    }
    default:
      return undefined
  }
}

const choiceContains = (choice: ContainChoice, value: unknown): boolean => {
  if (choice.kind === 'none') return true
  if (choice.kind === 'const') return scalarKey(value) === scalarKey(choice.value)
  const key = scalarKey(value)
  return choice.values.some((candidate) => scalarKey(candidate) === key)
}

/* Enumerates the whole value set of a sub schema only for the finite shapes the
   requirement allows: const/enum, boolean, null, a single-point number, a finite
   integer interval of at most 64 values, or a string restricted to the empty
   string. Anything else returns undefined so containment falls back to ranges. */
const enumerateContainNode = (node: ContainNode): readonly unknown[] | undefined => {
  if (node.choice.kind === 'const') return [node.choice.value]
  if (node.choice.kind === 'enum') return node.choice.values
  switch (node.type) {
    case 'boolean':
      return [true, false]
    case 'null':
      return [null]
    case 'number':
      if (node.minimum !== undefined && node.maximum !== undefined && node.minimum === node.maximum) {
        return [node.minimum]
      }
      return undefined
    case 'integer': {
      if (node.minimum === undefined || node.maximum === undefined) return undefined
      if (node.maximum < node.minimum) return undefined
      if (node.maximum - node.minimum + 1 > ORCHESTRATION_GUARD_LIMITS.maxEnumValues) return undefined
      const values: number[] = []
      for (let value = node.minimum; value <= node.maximum; value += 1) values.push(value)
      return values
    }
    case 'string':
      return node.maxLength === 0 ? [''] : undefined
    default:
      return undefined
  }
}

/* Whether one concrete scalar value satisfies the whole sup schema. */
const containsScalar = (value: unknown, sup: ContainNode): boolean => {
  switch (sup.type) {
    case 'string': {
      if (typeof value !== 'string') return false
      if (!choiceContains(sup.choice, value)) return false
      const length = codePointLength(value)
      if (length < (sup.minLength ?? 0)) return false
      if (length > (sup.maxLength as number)) return false
      return true
    }
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return false
      if (sup.type === 'integer' && !Number.isSafeInteger(value)) return false
      if (sup.minimum !== undefined && value < sup.minimum) return false
      if (sup.maximum !== undefined && value > sup.maximum) return false
      return choiceContains(sup.choice, value)
    }
    case 'boolean':
      return typeof value === 'boolean' && choiceContains(sup.choice, value)
    case 'null':
      return value === null && choiceContains(sup.choice, value)
    default:
      return false
  }
}

/* Proves sub's value set fits sup's. A finite sub is checked value by value so
   even a finite sup const/enum is handled mechanically; otherwise a finite sup
   cannot be proved and the ranges, array items or object fields are compared. */
const containsContainNode = (sub: ContainNode, sup: ContainNode): boolean => {
  const values = enumerateContainNode(sub)
  if (values !== undefined) {
    return values.every((value) => containsScalar(value, sup))
  }
  if (sup.choice.kind !== 'none') return false
  switch (sub.type) {
    case 'string': {
      if (sup.type !== 'string') return false
      if ((sub.minLength ?? 0) < (sup.minLength ?? 0)) return false
      if ((sub.maxLength as number) > (sup.maxLength as number)) return false
      return true
    }
    case 'number':
    case 'integer': {
      if (sup.type !== 'number' && sup.type !== 'integer') return false
      if (sub.type === 'number' && sup.type === 'integer') return false
      const subMinimum = sub.minimum ?? Number.NEGATIVE_INFINITY
      const supMinimum = sup.minimum ?? Number.NEGATIVE_INFINITY
      const subMaximum = sub.maximum ?? Number.POSITIVE_INFINITY
      const supMaximum = sup.maximum ?? Number.POSITIVE_INFINITY
      return subMinimum >= supMinimum && subMaximum <= supMaximum
    }
    case 'boolean':
      return sup.type === 'boolean'
    case 'null':
      return sup.type === 'null'
    case 'array': {
      if (sup.type !== 'array') return false
      if (sub.items === undefined || sup.items === undefined) return false
      if ((sub.minItems ?? 0) < (sup.minItems ?? 0)) return false
      if ((sub.maxItems as number) > (sup.maxItems as number)) return false
      return containsContainNode(sub.items, sup.items)
    }
    case 'object': {
      if (sup.type !== 'object') return false
      if (sub.properties === undefined || sup.properties === undefined) return false
      if (sub.required === undefined || sup.required === undefined) return false
      for (const name of sub.properties.keys()) {
        if (!sup.properties.has(name)) return false
      }
      for (const name of sup.required) {
        if (!sub.required.has(name)) return false
      }
      for (const [name, subChild] of sub.properties) {
        const supChild = sup.properties.get(name)
        if (supChild === undefined) return false
        if (!containsContainNode(subChild, supChild)) return false
      }
      return true
    }
    default:
      return false
  }
}

/* Restricted Schema containment. Both documents are validated first; an illegal,
   cyclic or over-bound document is refused. It only proves, never executes. */
export function isSubSchema(sub: unknown, sup: unknown): boolean {
  try {
    if (!isSchema(sub) || !isSchema(sup)) return false
    const subNode = parseContainNode(sub)
    const supNode = parseContainNode(sup)
    if (subNode === undefined || supNode === undefined) return false
    return containsContainNode(subNode, supNode)
  } catch {
    return false
  }
}

/* Pure runtime value validator for restricted Schema (used by component policyModulation ports). */
export function matchesSchema(value: unknown, schema: unknown, depth = 0): boolean {
  if (depth > 16 || !isSchema(schema)) return false
  const s = schema as unknown as Record<string, unknown>
  if (Object.prototype.hasOwnProperty.call(s, 'const')) {
    return value === s['const']
  }
  if (Array.isArray(s['enum']) && !s['enum'].includes(value)) {
    return false
  }
  switch (s['type']) {
    case 'null':
      return value === null
    case 'boolean':
      return typeof value === 'boolean'
    case 'string': {
      if (typeof value !== 'string') return false
      if (typeof s['minLength'] === 'number' && value.length < s['minLength']) return false
      if (typeof s['maxLength'] === 'number' && value.length > s['maxLength']) return false
      return true
    }
    case 'integer':
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return false
      if (s['type'] === 'integer' && !Number.isSafeInteger(value)) return false
      if (typeof s['minimum'] === 'number' && value < s['minimum']) return false
      if (typeof s['maximum'] === 'number' && value > s['maximum']) return false
      return true
    }
    case 'array': {
      if (!Array.isArray(value)) return false
      if (typeof s['minItems'] === 'number' && value.length < s['minItems']) return false
      if (typeof s['maxItems'] === 'number' && value.length > s['maxItems']) return false
      return value.every((item) => matchesSchema(item, s['items'], depth + 1))
    }
    case 'object': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
      const rec = value as Record<string, unknown>
      const props = (s['properties'] ?? {}) as Record<string, unknown>
      const required = Array.isArray(s['required']) ? (s['required'] as readonly string[]) : []
      for (const reqKey of required) {
        if (!Object.prototype.hasOwnProperty.call(rec, reqKey)) return false
      }
      for (const key of Object.keys(rec)) {
        if (!Object.prototype.hasOwnProperty.call(props, key)) return false
        if (!matchesSchema(rec[key], props[key], depth + 1)) return false
      }
      return true
    }
    default:
      return false
  }
}
