/* Group 3 RED: restriction of Schema containment, isSubSchema.
   Real ledger inputs (not new implementation). Every composite schema keeps
   additionalProperties:false, arrays declare maxItems and strings declare maxLength.
   The temporary constant-false isSubSchema makes every true expectation fail; the
   negative cases pass only because the stub is false, not because containment holds. */
import { expect, it } from 'vitest'
import { isSubSchema } from '../../src/orchestration/index.ts'

const nestedArray = (levels: number): unknown => {
  let node: unknown = { type: 'string', maxLength: 4 }
  for (let level = 1; level < levels; level += 1) node = { type: 'array', items: node, maxItems: 1 }
  return node
}

it('G3-01/an illegal sub (string without maxLength) and an illegal sup (open object) are false without throwing', () => {
  const validSup = { type: 'string', maxLength: 16 }
  expect(() => isSubSchema({ type: 'string' }, validSup)).not.toThrow()
  expect(isSubSchema({ type: 'string' }, validSup)).toBe(false)

  const openObjectSup = { type: 'object', properties: {}, required: [], additionalProperties: true }
  expect(() => isSubSchema({ type: 'string', maxLength: 16 }, openObjectSup)).not.toThrow()
  expect(isSubSchema({ type: 'string', maxLength: 16 }, openObjectSup)).toBe(false)
})

it('G3-02/identical legal schemas are contained', () => {
  expect(isSubSchema({ type: 'string', maxLength: 16 }, { type: 'string', maxLength: 16 })).toBe(true)
  const shared = { type: 'string', maxLength: 16 }
  expect(isSubSchema(shared, shared)).toBe(true)
})

it('G3-03/number range containment succeeds one way and fails the other', () => {
  const narrow = { type: 'number', minimum: 2, maximum: 8 }
  const wide = { type: 'number', minimum: 0, maximum: 10 }
  expect(isSubSchema(narrow, wide)).toBe(true)
  expect(isSubSchema(wide, narrow)).toBe(false)
})

it('G3-04/integer to number is provable and number to integer is not', () => {
  const ints = { type: 'integer', minimum: 0, maximum: 10 }
  const nums = { type: 'number', minimum: 0, maximum: 10 }
  expect(isSubSchema(ints, nums)).toBe(true)
  expect(isSubSchema(nums, ints)).toBe(false)
})

it('G3-05/const into enum holds, a wider enum into a narrower one does not', () => {
  expect(isSubSchema(
    { type: 'string', maxLength: 16, const: 'a' },
    { type: 'string', maxLength: 16, enum: ['a', 'b'] },
  )).toBe(true)
  expect(isSubSchema(
    { type: 'string', maxLength: 16, enum: ['a', 'b'] },
    { type: 'string', maxLength: 16, enum: ['a'] },
  )).toBe(false)
})

it('G3-06/a general string set cannot prove containment into a singleton const', () => {
  expect(isSubSchema(
    { type: 'string', maxLength: 16 },
    { type: 'string', maxLength: 16, const: 'a' },
  )).toBe(false)
})

it('G3-07/boolean and null finite-set containment', () => {
  expect(isSubSchema({ type: 'boolean' }, { type: 'boolean', const: true })).toBe(false)
  expect(isSubSchema({ type: 'boolean', const: true }, { type: 'boolean' })).toBe(true)
  expect(isSubSchema({ type: 'null' }, { type: 'null' })).toBe(true)
})

it('G3-08/string length intervals and code-point length are respected', () => {
  const narrow = { type: 'string', minLength: 2, maxLength: 8 }
  const wide = { type: 'string', minLength: 0, maxLength: 16 }
  expect(isSubSchema(narrow, wide)).toBe(true)
  expect(isSubSchema(wide, narrow)).toBe(false)
  // One code point (two UTF-16 units) satisfies maxLength 1, so the singleton is contained.
  expect(isSubSchema(
    { type: 'string', maxLength: 1, const: '\u{1F600}' },
    { type: 'string', maxLength: 1 },
  )).toBe(true)
})

it('G3-09/array item schema and length bounds must both be contained', () => {
  const supArray = {
    type: 'array',
    minItems: 0,
    maxItems: 4,
    items: { type: 'number', minimum: 0, maximum: 10 },
  }
  const subArray = {
    type: 'array',
    minItems: 1,
    maxItems: 2,
    items: { type: 'integer', minimum: 0, maximum: 5 },
  }
  expect(isSubSchema(subArray, supArray)).toBe(true)
  expect(isSubSchema({ ...subArray, items: { type: 'string', maxLength: 8 } }, supArray)).toBe(false)
})

it('G3-10/a required sup field cannot be satisfied by an optional or missing sub field', () => {
  const supX = {
    type: 'object',
    properties: { x: { type: 'string', maxLength: 8 } },
    required: ['x'],
    additionalProperties: false,
  }
  expect(isSubSchema({
    type: 'object',
    properties: { x: { type: 'string', maxLength: 8 } },
    required: [],
    additionalProperties: false,
  }, supX)).toBe(false)
  expect(isSubSchema({
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  }, supX)).toBe(false)
})

it('G3-11/an extra optional sub field is still out of bounds when sup forbids it', () => {
  const subObj = {
    type: 'object',
    properties: {
      x: { type: 'string', maxLength: 16 },
      y: { type: 'string', maxLength: 16 },
    },
    required: ['x'],
    additionalProperties: false,
  }
  const supObj = {
    type: 'object',
    properties: { x: { type: 'string', maxLength: 16 } },
    required: ['x'],
    additionalProperties: false,
  }
  expect(isSubSchema(subObj, supObj)).toBe(false)
})

it('G3-12/sup extra optional fields may be omitted by sub', () => {
  const subObj = {
    type: 'object',
    properties: { x: { type: 'string', maxLength: 16 } },
    required: ['x'],
    additionalProperties: false,
  }
  const supObj = {
    type: 'object',
    properties: {
      x: { type: 'string', maxLength: 16 },
      y: { type: 'string', maxLength: 16 },
    },
    required: ['x'],
    additionalProperties: false,
  }
  expect(isSubSchema(subObj, supObj)).toBe(true)
})

it('G3-13/nested containment failure propagates from a required child field', () => {
  const build = (enumValue: string) => ({
    type: 'object',
    properties: {
      z: {
        type: 'object',
        properties: { x: { type: 'string', maxLength: 16, enum: [enumValue] } },
        required: ['x'],
        additionalProperties: false,
      },
    },
    required: ['z'],
    additionalProperties: false,
  })
  expect(isSubSchema(build('bad'), build('ok'))).toBe(false)
})

it('G3-14/secret annotation does not participate in structural containment', () => {
  expect(isSubSchema(
    { type: 'string', maxLength: 16, secret: true },
    { type: 'string', maxLength: 16, secret: false },
  )).toBe(true)
  expect(isSubSchema(
    { type: 'string', maxLength: 16, secret: false },
    { type: 'string', maxLength: 16, secret: true },
  )).toBe(true)
})

it('G3-15/repeated calls are stable and never mutate the inputs', () => {
  const sub = { type: 'string', maxLength: 8 }
  const sup = { type: 'string', maxLength: 16 }
  const subBefore = structuredClone(sub)
  const supBefore = structuredClone(sup)
  expect(isSubSchema(sub, sup)).toBe(true)
  expect(isSubSchema(sub, sup)).toBe(true)
  expect(sub).toEqual(subBefore)
  expect(sup).toEqual(supBefore)
})

it('G3-16/cyclic and over-deep schemas are false without throwing', () => {
  const cyclic: Record<string, unknown> = { type: 'array', maxItems: 1 }
  cyclic.items = cyclic
  const validArraySup = { type: 'array', maxItems: 1, items: { type: 'string', maxLength: 4 } }
  expect(() => isSubSchema(cyclic, validArraySup)).not.toThrow()
  expect(isSubSchema(cyclic, validArraySup)).toBe(false)

  const deepSub = nestedArray(17)
  const validSup = { type: 'string', maxLength: 4 }
  expect(() => isSubSchema(deepSub, validSup)).not.toThrow()
  expect(isSubSchema(deepSub, validSup)).toBe(false)
})
