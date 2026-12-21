/* Group 1 RED: structural Schema guard behaviour and its frozen bounds. */
import { expect, it } from 'vitest'
import { isSchema, ORCHESTRATION_GUARD_LIMITS } from '../../src/orchestration/index.ts'

const leaf = () => ({ type: 'string', maxLength: 4 })

// Counting convention fixed by these guards: every Schema object is one node, the root is
// depth 1 and node 1, and both bounds are inclusive.
const nestedSchema = (levels: number): unknown => {
  let node: unknown = leaf()
  for (let level = 1; level < levels; level += 1) node = { type: 'array', items: node, maxItems: 1 }
  return node
}
const wideObject = (leaves: number): unknown => {
  const properties: Record<string, unknown> = {}
  for (let index = 0; index < leaves; index += 1) properties['k' + index] = leaf()
  return { type: 'object', properties, required: [], additionalProperties: false }
}

it('G1-S01/seven legal Schema kinds are accepted', () => {
  expect(isSchema({ type: 'string', maxLength: 8 })).toBe(true)
  expect(isSchema({ type: 'string', minLength: 2, maxLength: 8 })).toBe(true)
  expect(isSchema({ type: 'number', minimum: 0, maximum: 10 })).toBe(true)
  expect(isSchema({ type: 'integer', minimum: -4, maximum: 4 })).toBe(true)
  expect(isSchema({ type: 'boolean' })).toBe(true)
  expect(isSchema({ type: 'null' })).toBe(true)
  expect(isSchema({ type: 'array', items: leaf(), maxItems: 3 })).toBe(true)
  expect(isSchema({ type: 'object', properties: { a: leaf() }, required: ['a'], additionalProperties: false })).toBe(true)
})

it('G1-S02/const-enum conflicts, empty or duplicate enum, wrong const or enum scalar types and out-of-bound enum values are rejected', () => {
  expect(isSchema({ type: 'string', maxLength: 4, const: 'a', enum: ['a'] })).toBe(false)
  expect(isSchema({ type: 'string', maxLength: 4, enum: [] })).toBe(false)
  expect(isSchema({ type: 'string', maxLength: 4, enum: ['a', 'a'] })).toBe(false)
  expect(isSchema({ type: 'number', enum: [1, 'two'] })).toBe(false)
  expect(isSchema({ type: 'number', const: 'one' })).toBe(false)
  expect(isSchema({ type: 'boolean', enum: [true, 0] })).toBe(false)
  expect(isSchema({ type: 'null', const: 0 })).toBe(false)
  expect(isSchema({ type: 'integer', enum: [1, 1.5] })).toBe(false)
  expect(isSchema({ type: 'string', maxLength: 4, const: 7 })).toBe(false)
  expect(isSchema({ type: 'string', maxLength: 2, const: 'abc' })).toBe(false)
  expect(isSchema({ type: 'string', maxLength: 2, enum: ['ok', 'abc'] })).toBe(false)
  expect(isSchema({ type: 'integer', minimum: 0, maximum: 5, enum: [6] })).toBe(false)
  // One code point though two UTF-16 units, so a code-point length of 1 satisfies maxLength 1.
  expect(isSchema({ type: 'string', maxLength: 1, enum: ['\u{1F600}'] })).toBe(true)
  const enumAtLimit = Array.from({ length: ORCHESTRATION_GUARD_LIMITS.maxEnumValues }, (_, index) => index)
  expect(isSchema({ type: 'integer', enum: enumAtLimit })).toBe(true)
  expect(isSchema({ type: 'integer', enum: [...enumAtLimit, enumAtLimit.length] })).toBe(false)
})

it('G1-S03/unsupported keywords and unknown keys are rejected', () => {
  expect(isSchema({ type: 'string', maxLength: 4, pattern: '^a' })).toBe(false)
  expect(isSchema({ type: 'string', maxLength: 4, extra: 1 })).toBe(false)
  expect(isSchema({ type: 'object', properties: {}, required: [], additionalProperties: true })).toBe(false)
  expect(isSchema({ type: 'array', items: leaf(), maxItems: 2, prefixItems: [] })).toBe(false)
  expect(isSchema({ $ref: '#/definitions/a' })).toBe(false)
  expect(isSchema({ type: 'tuple', items: [] })).toBe(false)
  expect(isSchema({ type: 'string' })).toBe(false)
  expect(isSchema({ type: 'array', items: leaf(), maxItems: 2, uniqueItems: true })).toBe(false)
})

it('G1-S04/non-finite numbers, fractional integer bounds or values and inverted ranges are rejected', () => {
  expect(isSchema({ type: 'number', minimum: Number.NaN })).toBe(false)
  expect(isSchema({ type: 'number', maximum: Number.POSITIVE_INFINITY })).toBe(false)
  expect(isSchema({ type: 'number', enum: [Number.NEGATIVE_INFINITY] })).toBe(false)
  expect(isSchema({ type: 'integer', minimum: 1.5 })).toBe(false)
  expect(isSchema({ type: 'integer', const: 2.25 })).toBe(false)
  expect(isSchema({ type: 'integer', maximum: Number.MAX_SAFE_INTEGER + 1 })).toBe(false)
  expect(isSchema({ type: 'number', minimum: 10, maximum: 5 })).toBe(false)
  expect(isSchema({ type: 'integer', minimum: 4, maximum: 4 })).toBe(true)
})

it('G1-S05/string and array bounds are mandatory and required must be a unique own-key subset', () => {
  expect(isSchema({ type: 'string' })).toBe(false)
  expect(isSchema({ type: 'string', minLength: 2 })).toBe(false)
  expect(isSchema({ type: 'string', maxLength: -1 })).toBe(false)
  expect(isSchema({ type: 'string', maxLength: 1.5 })).toBe(false)
  expect(isSchema({ type: 'string', minLength: 9, maxLength: 3 })).toBe(false)
  expect(isSchema({ type: 'array', maxItems: 2 })).toBe(false)
  expect(isSchema({ type: 'array', items: leaf() })).toBe(false)
  expect(isSchema({ type: 'array', items: leaf(), maxItems: -2 })).toBe(false)
  expect(isSchema({ type: 'array', items: leaf(), maxItems: 2, minItems: 5 })).toBe(false)
  expect(isSchema({ type: 'object', properties: { a: leaf() } })).toBe(false)
  expect(isSchema({ type: 'object', properties: { a: leaf() }, required: ['b'], additionalProperties: false })).toBe(false)
  expect(isSchema({ type: 'object', properties: { a: leaf() }, required: ['a', 'a'], additionalProperties: false })).toBe(false)
  expect(isSchema({ type: 'object', properties: { a: leaf() }, required: ['toString'], additionalProperties: false })).toBe(false)
  expect(isSchema({ type: 'object', properties: { a: leaf() }, required: [], additionalProperties: false })).toBe(true)
})

it('G1-S06/nested secret:true is retained and accepted', () => {
  const secretDoc = { type: 'object', properties: { pw: { type: 'string', maxLength: 12, secret: true } }, required: ['pw'], additionalProperties: false }
  expect(isSchema(secretDoc)).toBe(true)
  expect(secretDoc.properties.pw.secret).toBe(true)
  expect(isSchema({ type: 'object', properties: { pw: { type: 'string', maxLength: 12, secret: true } }, required: ['pw'], additionalProperties: false })).toBe(true)
  expect(isSchema({ type: 'array', items: { type: 'string', maxLength: 4, secret: true }, maxItems: 2 })).toBe(true)
  expect(isSchema({ type: 'object', properties: { a: leaf() }, required: ['a'], additionalProperties: false, secret: false })).toBe(true)
  expect(isSchema({ type: 'object', properties: { a: { type: 'string', maxLength: 4, secret: 'yes' } }, required: [], additionalProperties: false })).toBe(false)
})

it('G1-S07/cycles, over-deep or over-large trees and accessors are rejected without invoking getters', () => {
  const cyclic: Record<string, unknown> = { type: 'array', maxItems: 1 }
  cyclic.items = cyclic
  expect(isSchema(cyclic)).toBe(false)

  expect(isSchema(nestedSchema(ORCHESTRATION_GUARD_LIMITS.maxDepth))).toBe(true)
  expect(isSchema(nestedSchema(ORCHESTRATION_GUARD_LIMITS.maxDepth + 1))).toBe(false)

  expect(isSchema(wideObject(ORCHESTRATION_GUARD_LIMITS.maxNodes - 1))).toBe(true)
  expect(isSchema(wideObject(ORCHESTRATION_GUARD_LIMITS.maxNodes))).toBe(false)

  let calls = 0
  const accessorTop: Record<string, unknown> = { type: 'string' }
  Object.defineProperty(accessorTop, 'maxLength', { enumerable: true, configurable: true, get() { calls += 1; return 4 } })
  expect(isSchema(accessorTop)).toBe(false)
  const accessorExtra: Record<string, unknown> = { type: 'string', maxLength: 4 }
  Object.defineProperty(accessorExtra, 'extra', { enumerable: true, configurable: true, get() { calls += 1; return 1 } })
  expect(isSchema(accessorExtra)).toBe(false)
  const accessorProps: Record<string, unknown> = {}
  Object.defineProperty(accessorProps, 'a', { enumerable: true, configurable: true, get() { calls += 1; return leaf() } })
  expect(isSchema({ type: 'object', properties: accessorProps, required: ['a'], additionalProperties: false })).toBe(false)
  expect(calls).toBe(0)
  const hostile = new Proxy({}, { ownKeys() { throw new Error('ownKeys exploded') } })
  expect(() => isSchema(hostile)).not.toThrow()
  expect(isSchema(hostile)).toBe(false)
})

it('G1-S08/a non-cyclic shared sub-schema is accepted', () => {
  const shared = leaf()
  expect(isSchema({ type: 'object', properties: { a: shared, b: shared }, required: ['a', 'b'], additionalProperties: false })).toBe(true)
  expect(isSchema({ type: 'array', items: shared, maxItems: 2 })).toBe(true)
})

it('G1-P01/schema calls are repeatable and never mutate the input', () => {
  const legal = { type: 'object', properties: { a: leaf() }, required: ['a'], additionalProperties: false }
  const illegal = { type: 'string', maxLength: 4, enum: ['a', 'a'] }
  const legalBefore = structuredClone(legal)
  const illegalBefore = structuredClone(illegal)
  const first = isSchema(legal)
  const second = isSchema(legal)
  expect(first).toBe(true)
  expect(second).toBe(first)
  expect(isSchema(illegal)).toBe(isSchema(illegal))
  expect(isSchema(legal)).toBe(true)
  expect(legal).toEqual(legalBefore)
  expect(illegal).toEqual(illegalBefore)
})

it('G1-P01/control/schema guard wiring and frozen bounds hold', () => {
  expect(typeof isSchema).toBe('function')
  expect(ORCHESTRATION_GUARD_LIMITS).toEqual({ maxDepth: 16, maxNodes: 4096, maxEnumValues: 64, maxMatchTerms: 64, maxPathSegments: 16 })
  expect(Object.isFrozen(ORCHESTRATION_GUARD_LIMITS)).toBe(true)
  expect(isSchema(undefined)).toBe(false)
  expect(isSchema(null)).toBe(false)
  expect(isSchema(42)).toBe(false)
  expect(isSchema('string')).toBe(false)
  expect(isSchema([])).toBe(false)
  expect(isSchema({ type: 'not-a-kind' })).toBe(false)
})

