/* Frozen parse-safety bounds shared by the Schema and Match structural guards. */
export const ORCHESTRATION_GUARD_LIMITS = Object.freeze({
  maxDepth: 16,
  maxNodes: 4096,
  maxEnumValues: 64,
  maxMatchTerms: 64,
  maxPathSegments: 16,
} as const)

/* S1 default resource envelope. Frozen for GREEN so callers cannot mutate the shipped limits. */
export const ORCHESTRATION_DEFAULT_LIMITS = Object.freeze({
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
} as const)

/* EAW-1 (2026-12-19 owner ruling): Configurable Elastic Attention Window defaults replacing permanent fixed 16KB/4KB caps.
 * NOTE: maxEnvelopeBytes (16384), media frame caps, and per-audience model projections remain independently bounded. */
export interface ElasticAttentionWindowConfig {
  readonly softTargetBytes: number
  readonly burstMaxBytes: number
  readonly hardCeilingBytes: number
  readonly softFocusBytes: number
  readonly burstFocusBytes: number
  readonly shrinkGraceMs: number
  readonly criticalReserveRatio: number
}

export const MAX_SAFE_HARD_CEILING_BYTES = 1_048_576

export const ELASTIC_ATTENTION_WINDOW_DEFAULTS: ElasticAttentionWindowConfig = Object.freeze({
  softTargetBytes: 32_768,
  burstMaxBytes: 98_304,
  hardCeilingBytes: 131_072,
  softFocusBytes: 8_192,
  burstFocusBytes: 24_576,
  shrinkGraceMs: 30_000,
  criticalReserveRatio: 0.1,
})

function assertPositiveSafeInt(name: string, val: unknown, maxBound = MAX_SAFE_HARD_CEILING_BYTES): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || !Number.isSafeInteger(val) || val <= 0 || val > maxBound) {
    throw new RangeError(`Invalid ElasticAttentionWindowConfig.${name}: expected positive safe integer <= ${maxBound}, got ${String(val)}`)
  }
  return val
}

/**
 * Resolves and strictly validates Elastic Attention Window configuration.
 * - Illegal values throw RangeError (never silently boot or relax constraints).
 * - Explicit legacy `limits.maxFrameBytes` / `limits.maxFocusBytes` without explicit `attentionWindow` are strictly honored
 *   as hard upper bounds so user/test small-cap configurations are never silently widened.
 */
export function resolveElasticAttentionWindowConfig(input?: {
  readonly attentionWindow?: Partial<ElasticAttentionWindowConfig>
  readonly explicitLegacyMaxFrameBytes?: number
  readonly explicitLegacyMaxFocusBytes?: number
}): ElasticAttentionWindowConfig {
  const aw = input?.attentionWindow
  const hasExplicitFrameAw =
    aw !== undefined &&
    (aw.softTargetBytes !== undefined || aw.burstMaxBytes !== undefined || aw.hardCeilingBytes !== undefined)
  const hasExplicitFocusAw =
    aw !== undefined && (aw.softFocusBytes !== undefined || aw.burstFocusBytes !== undefined)

  let softTargetBytes: number
  let burstMaxBytes: number
  let hardCeilingBytes: number
  let softFocusBytes: number
  let burstFocusBytes: number

  if (!hasExplicitFrameAw && input?.explicitLegacyMaxFrameBytes !== undefined) {
    const legacyFrame = assertPositiveSafeInt('explicitLegacyMaxFrameBytes', input.explicitLegacyMaxFrameBytes)
    hardCeilingBytes = legacyFrame
    burstMaxBytes = legacyFrame
    softTargetBytes = Math.min(legacyFrame, Math.max(Math.min(2048, legacyFrame), Math.floor(legacyFrame * 0.75)))
  } else {
    softTargetBytes = assertPositiveSafeInt('softTargetBytes', aw?.softTargetBytes ?? ELASTIC_ATTENTION_WINDOW_DEFAULTS.softTargetBytes)
    burstMaxBytes = assertPositiveSafeInt('burstMaxBytes', aw?.burstMaxBytes ?? ELASTIC_ATTENTION_WINDOW_DEFAULTS.burstMaxBytes)
    hardCeilingBytes = assertPositiveSafeInt('hardCeilingBytes', aw?.hardCeilingBytes ?? ELASTIC_ATTENTION_WINDOW_DEFAULTS.hardCeilingBytes)
  }

  if (!hasExplicitFocusAw && input?.explicitLegacyMaxFocusBytes !== undefined) {
    const legacyFocus = assertPositiveSafeInt('explicitLegacyMaxFocusBytes', input.explicitLegacyMaxFocusBytes)
    burstFocusBytes = Math.min(legacyFocus, burstMaxBytes)
    softFocusBytes = Math.min(legacyFocus, burstFocusBytes)
  } else if (!hasExplicitFocusAw && !hasExplicitFrameAw && input?.explicitLegacyMaxFrameBytes !== undefined) {
    const legacyDefaultFocus = Math.min(ORCHESTRATION_DEFAULT_LIMITS.maxFocusBytes, burstMaxBytes)
    burstFocusBytes = legacyDefaultFocus
    softFocusBytes = Math.min(legacyDefaultFocus, softTargetBytes)
  } else {
    softFocusBytes = assertPositiveSafeInt(
      'softFocusBytes',
      aw?.softFocusBytes ?? Math.min(ELASTIC_ATTENTION_WINDOW_DEFAULTS.softFocusBytes, softTargetBytes),
    )
    burstFocusBytes = assertPositiveSafeInt(
      'burstFocusBytes',
      aw?.burstFocusBytes ?? Math.min(ELASTIC_ATTENTION_WINDOW_DEFAULTS.burstFocusBytes, burstMaxBytes),
    )
  }

  const shrinkGraceMs = assertPositiveSafeInt(
    'shrinkGraceMs',
    aw?.shrinkGraceMs ?? ELASTIC_ATTENTION_WINDOW_DEFAULTS.shrinkGraceMs,
    3_600_000,
  )
  const criticalReserveRatio = aw?.criticalReserveRatio ?? ELASTIC_ATTENTION_WINDOW_DEFAULTS.criticalReserveRatio
  if (typeof criticalReserveRatio !== 'number' || !Number.isFinite(criticalReserveRatio) || criticalReserveRatio <= 0 || criticalReserveRatio >= 0.5) {
    throw new RangeError(`Invalid ElasticAttentionWindowConfig.criticalReserveRatio: expected (0, 0.5), got ${String(criticalReserveRatio)}`)
  }

  if (!(softTargetBytes <= burstMaxBytes && burstMaxBytes <= hardCeilingBytes)) {
    throw new RangeError(
      `Invalid ElasticAttentionWindowConfig ordering: softTargetBytes (${softTargetBytes}) <= burstMaxBytes (${burstMaxBytes}) <= hardCeilingBytes (${hardCeilingBytes}) violated`,
    )
  }
  if (!(softFocusBytes <= burstFocusBytes && burstFocusBytes <= burstMaxBytes && burstFocusBytes <= hardCeilingBytes)) {
    throw new RangeError(
      `Invalid ElasticAttentionWindowConfig focus bounds: softFocusBytes (${softFocusBytes}) <= burstFocusBytes (${burstFocusBytes}) <= burstMaxBytes (${burstMaxBytes}) violated`,
    )
  }

  return Object.freeze({
    softTargetBytes,
    burstMaxBytes,
    hardCeilingBytes,
    softFocusBytes,
    burstFocusBytes,
    shrinkGraceMs,
    criticalReserveRatio,
  })
}

/* Fixed order of the eight compile checks. Frozen for GREEN to lock the sequence. */
export const CHECK_ORDER = Object.freeze([
  'existence',
  'topology',
  'typing',
  'bounds',
  'budget',
  'grant',
  'secret',
  'freshness',
] as const)