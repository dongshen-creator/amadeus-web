/* Group 5 delayed type probe. This exact text is frozen in
   `package-types.ts.txt` and, only after the first d.ts build, is materialized
   byte-for-byte as `package-types.ts`. It imports exclusively from the published
   `dsh-superagent/orchestration` subpath (never internal paths), so it proves the
   generated declarations expose the four guards/compile, the three frozen
   constants, and the real compile signature with CompileContext/CompileResult.
   No product types are invented here; every symbol comes from the built d.ts. */
import {
  CHECK_ORDER,
  ORCHESTRATION_DEFAULT_LIMITS,
  ORCHESTRATION_GUARD_LIMITS,
  compile,
  isMatchExpr,
  isSchema,
  isSubSchema,
} from 'dsh-superagent/orchestration'
import type {
  Budget,
  CheckName,
  CompileCatalog,
  CompileContext,
  CompileResult,
  GrantSnapshot,
  LineageBudget,
  MatchExpr,
  NetworkBudget,
  OrchestrationIR,
  OrchestrationLimits,
  RejectReason,
  RevisionBaseline,
  Schema,
} from 'dsh-superagent/orchestration'

/* Function shapes: the guards narrow `unknown`; compile maps (unknown, context)
   to a CompileResult. These assignments fail if the published signatures drift. */
const schemaGuard: (value: unknown) => value is Schema = isSchema
const matchGuard: (value: unknown) => value is MatchExpr = isMatchExpr
const subSchemaGuard: (sub: unknown, sup: unknown) => boolean = isSubSchema
const compileFn: (input: unknown, context: CompileContext) => CompileResult = compile

/* Frozen constant shapes as actually exported by the built declarations. */
const checkOrder: readonly CheckName[] = CHECK_ORDER
const guardLimits = ORCHESTRATION_GUARD_LIMITS
const defaultLimits: OrchestrationLimits = ORCHESTRATION_DEFAULT_LIMITS

/* Calls compile through the published signature and returns both arms, so the
   real CompileResult union, its `input`, and its `reasons` are all exercised. */
const compileOnce = (
  input: unknown,
  context: CompileContext,
): { readonly ir: OrchestrationIR | null; readonly reasons: readonly RejectReason[] } => {
  const result: CompileResult = compileFn(input, context)
  return result.ok ? { ir: result.input, reasons: [] } : { ir: null, reasons: result.reasons }
}

export const probeSummary = (): string => {
  const sampleSchema: Schema = { type: 'string', maxLength: 8 }
  const sampleMatch: MatchExpr = { op: 'eq', path: ['eventId'], value: 1 }
  const runBudget: Budget = { maxSteps: 1, maxWallMs: 1, maxTokens: 0 }
  const lineageBudget: LineageBudget = { ...runBudget, maxDepth: 0, maxRuns: 1, maxExternalJobs: 0 }
  const networkBudget: NetworkBudget = { ...runBudget, maxActiveRuns: 1, maxActiveLineages: 1, maxExternalJobs: 0 }
  const grants: GrantSnapshot = {
    principalId: 'user-a',
    revision: 1,
    expiresAt: 1000,
    capabilityRefs: [],
    sourceIds: [],
    pipelineIds: [],
    networkIds: [],
    outputScopes: [],
  }
  const baseline: RevisionBaseline = { kind: 'pipeline', id: 'pipe-a', version: null, revision: 0 }
  const catalog: CompileCatalog = { components: [], pipelines: [], sources: [] }
  const context: CompileContext = {
    nowMs: 0,
    expectedGrantRevision: 1,
    grants,
    baseline,
    catalog,
    classificationIds: [],
    limits: defaultLimits,
    budgetCaps: { run: runBudget, lineage: lineageBudget, network: networkBudget },
  }
  const guardsAccept: boolean =
    schemaGuard(sampleSchema) && matchGuard(sampleMatch) && subSchemaGuard(sampleSchema, sampleSchema)
  const outcome = compileOnce({ kind: 'pipeline' }, context)
  return [
    String(guardsAccept),
    String(outcome.ir === null),
    String(outcome.reasons.length === 0),
    String(checkOrder.length),
    String(guardLimits.maxDepth),
    String(Object.keys(defaultLimits).length),
  ].join(':')
}
