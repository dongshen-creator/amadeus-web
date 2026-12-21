/* Group 2 RED: exact default limits and the fixed eight-check order must be frozen. */
import { expect, it } from 'vitest'
import { CHECK_ORDER, ORCHESTRATION_DEFAULT_LIMITS } from '../../src/orchestration/index.ts'

const expectedLimits = {
  maxAtomicNodes: 8,
  maxCompositeDepth: 2,
  maxFanOut: 8,
  maxInputQueue: 32,
  maxForegroundPending: 8,
  maxConcurrent: 4,
  maxCandidates: 64,
  maxFocusItems: 4,
  maxFocusBytes: 4096,
  maxFrameBytes: 16384,
  maxPeripheralItems: 8,
  maxEnvelopeBytes: 16384,
  maxControlPending: 8,
  maxLineageDepth: 8,
  maxRunsPerLineage: 32,
  maxActiveRuns: 32,
  maxActiveLineages: 32,
  maxNetworkInstances: 16,
  maxNetworkBindings: 64,
  maxDedupKeysPerBinding: 1024,
  maxExternalJobs: 4,
}

const expectedCheckOrder = [
  'existence',
  'topology',
  'typing',
  'bounds',
  'budget',
  'grant',
  'secret',
  'freshness',
]

it('G2-L01/default limits expose exactly the 21 specified values and are frozen', () => {
  expect(ORCHESTRATION_DEFAULT_LIMITS).toEqual(expectedLimits)
  expect(Object.keys(ORCHESTRATION_DEFAULT_LIMITS).sort()).toEqual(Object.keys(expectedLimits).sort())
  expect(Object.keys(ORCHESTRATION_DEFAULT_LIMITS)).toHaveLength(21)
  expect(Object.isFrozen(ORCHESTRATION_DEFAULT_LIMITS)).toBe(true)
})

it('G2-L02/check order is the fixed eight-step sequence without duplicates and is frozen', () => {
  expect(CHECK_ORDER).toEqual(expectedCheckOrder)
  expect(CHECK_ORDER).toHaveLength(8)
  expect(new Set(CHECK_ORDER).size).toBe(CHECK_ORDER.length)
  expect(Object.isFrozen(CHECK_ORDER)).toBe(true)
})
