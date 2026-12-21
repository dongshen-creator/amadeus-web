/* Group 1 RED: structural MatchExpr guard behaviour and its frozen bounds. */
import { expect, it } from 'vitest'
import { isMatchExpr, ORCHESTRATION_GUARD_LIMITS } from '../../src/orchestration/index.ts'

const eq = (value: unknown = 1) => ({ op: 'eq', path: ['a'], value })

// Counting convention fixed by these guards: every MatchExpr object is one node, arrays are not
// counted, the root is depth 1 and node 1, and both bounds are inclusive.
const nestedMatch = (levels: number): unknown => {
  let node: unknown = eq()
  for (let level = 1; level < levels; level += 1) node = { op: 'and', terms: [node] }
  return node
}

it('G1-M01/legal eq, in, range and and forms are accepted', () => {
  expect(isMatchExpr({ op: 'eq', path: ['a'], value: 'x' })).toBe(true)
  expect(isMatchExpr({ op: 'eq', path: ['a.b', '*'], value: 1 })).toBe(true)
  expect(isMatchExpr({ op: 'eq', path: ['items', '[0]'], value: null })).toBe(true)
  expect(isMatchExpr({ op: 'eq', path: ['a'], value: false })).toBe(true)
  expect(isMatchExpr({ op: 'in', path: ['a'], values: ['x', 'y', 3, null] })).toBe(true)
  expect(isMatchExpr({ op: 'in', path: ['a'], values: [null, false, 0, '', '0'] })).toBe(true)
  expect(isMatchExpr({ op: 'range', path: ['n'], minimum: 0, maximum: 10 })).toBe(true)
  expect(isMatchExpr({ op: 'range', path: ['n'], minimum: 2.5, maximum: 2.5 })).toBe(true)
  expect(isMatchExpr({ op: 'and', terms: [eq(1), { op: 'range', path: ['n'], minimum: 0, maximum: 3 }] })).toBe(true)
  expect(isMatchExpr({ op: 'and', terms: [{ op: 'and', terms: [eq('x')] }] })).toBe(true)
})

it('G1-M02/empty path, in or and and illegal ranges are rejected', () => {
  expect(isMatchExpr({ op: 'eq', path: [], value: 1 })).toBe(false)
  expect(isMatchExpr({ op: 'eq', path: ['a', ''], value: 1 })).toBe(false)
  expect(isMatchExpr({ op: 'eq', path: 'a', value: 1 })).toBe(false)
  expect(isMatchExpr({ op: 'eq', path: ['a', 1], value: 1 })).toBe(false)
  expect(isMatchExpr({ op: 'in', path: ['a'], values: [] })).toBe(false)
  expect(isMatchExpr({ op: 'and', terms: [] })).toBe(false)
  expect(isMatchExpr({ op: 'range', path: ['n'], minimum: 5, maximum: 1 })).toBe(false)
  expect(isMatchExpr({ op: 'range', path: ['n'], minimum: Number.NaN, maximum: 1 })).toBe(false)
  expect(isMatchExpr({ op: 'range', path: ['n'], minimum: 0, maximum: Number.POSITIVE_INFINITY })).toBe(false)
})

it('G1-M03/or, not, regex, unknown keys and illegal scalar values are rejected', () => {
  expect(isMatchExpr({ op: 'or', terms: [eq()] })).toBe(false)
  expect(isMatchExpr({ op: 'not', terms: [eq()] })).toBe(false)
  expect(isMatchExpr({ op: 'regex', path: ['a'], pattern: '^a' })).toBe(false)
  expect(isMatchExpr({ op: 'eq', path: ['a'], value: 1, extra: true })).toBe(false)
  expect(isMatchExpr({ op: 'range', path: ['n'], minimum: 0, maximum: 1, minimumExclusive: 0 })).toBe(false)
  expect(isMatchExpr({ op: 'in', path: ['a'], values: [1, 1] })).toBe(false)
  expect(isMatchExpr({ op: 'in', path: ['a'], values: [{ a: 1 }] })).toBe(false)
  expect(isMatchExpr({ op: 'eq', path: ['a'], value: { a: 1 } })).toBe(false)
  expect(isMatchExpr({ op: 'eq', path: ['a'], value: undefined })).toBe(false)
  expect(isMatchExpr({ op: 'eq', path: ['a'], value: Number.NaN })).toBe(false)
  expect(isMatchExpr(null)).toBe(false)
  expect(isMatchExpr({ op: 'eq', path: ['a'] })).toBe(false)
})

it('G1-M04/cycles and every documented match bound are rejected beyond the limit', () => {
  const terms: unknown[] = []
  const cyclic: Record<string, unknown> = { op: 'and', terms }
  terms.push(cyclic)
  expect(isMatchExpr(cyclic)).toBe(false)

  const inAtLimit = Array.from({ length: ORCHESTRATION_GUARD_LIMITS.maxMatchTerms }, (_, index) => index)
  expect(isMatchExpr({ op: 'in', path: ['a'], values: inAtLimit })).toBe(true)
  expect(isMatchExpr({ op: 'in', path: ['a'], values: [...inAtLimit, inAtLimit.length] })).toBe(false)

  const termsAtLimit = Array.from({ length: ORCHESTRATION_GUARD_LIMITS.maxMatchTerms }, (_, index) => eq(index))
  expect(isMatchExpr({ op: 'and', terms: termsAtLimit })).toBe(true)
  expect(isMatchExpr({ op: 'and', terms: [...termsAtLimit, eq(termsAtLimit.length)] })).toBe(false)

  const pathAtLimit = Array.from({ length: ORCHESTRATION_GUARD_LIMITS.maxPathSegments }, (_, index) => 's' + index)
  expect(isMatchExpr({ op: 'eq', path: pathAtLimit, value: 1 })).toBe(true)
  expect(isMatchExpr({ op: 'eq', path: [...pathAtLimit, 'overflow'], value: 1 })).toBe(false)

  expect(isMatchExpr(nestedMatch(ORCHESTRATION_GUARD_LIMITS.maxDepth))).toBe(true)
  expect(isMatchExpr(nestedMatch(ORCHESTRATION_GUARD_LIMITS.maxDepth + 1))).toBe(false)

  // Node bound: root 1 + N and-children + N*64 leaves. 1 + 63 + 4032 is exactly 4096 and passes;
  // 1 + 64 + 4096 is 4161 and is refused, while every and-group stays at the 64-term limit.
  const tree = (children: number) => ({
    op: 'and',
    terms: Array.from({ length: children }, () => ({
      op: 'and',
      terms: Array.from({ length: ORCHESTRATION_GUARD_LIMITS.maxMatchTerms }, (_, index) => eq(index)),
    })),
  })
  expect(isMatchExpr(tree(63))).toBe(true)
  expect(isMatchExpr(tree(64))).toBe(false)

  let calls = 0
  const accessor: Record<string, unknown> = { path: ['a'], value: 1 }
  Object.defineProperty(accessor, 'op', { enumerable: true, configurable: true, get() { calls += 1; return 'eq' } })
  expect(isMatchExpr(accessor)).toBe(false)
  expect(calls).toBe(0)
  const hostile = new Proxy({}, { ownKeys() { throw new Error('ownKeys exploded') } })
  expect(() => isMatchExpr(hostile)).not.toThrow()
  expect(isMatchExpr(hostile)).toBe(false)
})

it('G1-P01/match calls are repeatable and never mutate the input', () => {
  const legal = { op: 'and', terms: [{ op: 'eq', path: ['a'], value: 1 }, { op: 'range', path: ['n'], minimum: 0, maximum: 2 }] }
  const illegal = { op: 'in', path: ['a'], values: ['x', 'x'] }
  const legalBefore = structuredClone(legal)
  const illegalBefore = structuredClone(illegal)
  const first = isMatchExpr(legal)
  const second = isMatchExpr(legal)
  expect(first).toBe(true)
  expect(second).toBe(first)
  expect(isMatchExpr(illegal)).toBe(isMatchExpr(illegal))
  expect(isMatchExpr(legal)).toBe(true)
  expect(legal).toEqual(legalBefore)
  expect(illegal).toEqual(illegalBefore)
})

it('G1-P01/control/match guard wiring and frozen bounds hold', () => {
  expect(typeof isMatchExpr).toBe('function')
  expect(ORCHESTRATION_GUARD_LIMITS).toEqual({ maxDepth: 16, maxNodes: 4096, maxEnumValues: 64, maxMatchTerms: 64, maxPathSegments: 16 })
  expect(Object.isFrozen(ORCHESTRATION_GUARD_LIMITS)).toBe(true)
  expect(isMatchExpr(undefined)).toBe(false)
  expect(isMatchExpr(null)).toBe(false)
  expect(isMatchExpr({ op: 'regex', path: ['a'], pattern: '^a' })).toBe(false)
})

