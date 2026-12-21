#!/usr/bin/env node
/* Group 5 build checker: reads frozen build inputs, exercises the published
   orchestration subpath, and writes one new artifact-report. It never builds,
   installs dependencies, modifies source, or loads a host/plugin runtime. */
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const APP_ROOT = resolve(dirname(SCRIPT_PATH), '..')
const LIB_ROOT = join(APP_ROOT, 'lib')
const FIXTURE_PATH = join(APP_ROOT, 'tests', 'orchestration', 'build-input.json')
const PROBE_TEXT_PATH = join(APP_ROOT, 'tests', 'orchestration', 'package-types.ts.txt')
const PROBE_PATH = join(APP_ROOT, 'tests', 'orchestration', 'package-types.ts')
const PACKAGE_PATH = join(APP_ROOT, 'package.json')
const STALE_MARKER_PATH = join(LIB_ROOT, 's1-stale-marker.txt')

const PHASES = ['red', 'green', 'final']
const FI_STAGE_KEYS = ['compile-valid', 'compile-budget-reject', 'classification-reject', 'window-reject']
const CHECK_NAMES = [
  'existence',
  'topology',
  'typing',
  'bounds',
  'budget',
  'grant',
  'secret',
  'freshness',
]
const GUARD_LIMITS_EXPECTED = {
  maxDepth: 16,
  maxNodes: 4096,
  maxEnumValues: 64,
  maxMatchTerms: 64,
  maxPathSegments: 16,
}
const DEFAULT_LIMIT_NAMES = [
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
].sort()
const ORIGINAL_ARTIFACTS = [
  'lib/index.js',
  'lib/index.d.ts',
  'lib/github-watch.js',
  'lib/feishu-watch.js',
  'lib/client.js',
]
const ORCHESTRATION_ARTIFACTS = ['lib/orchestration/index.js', 'lib/orchestration/index.d.ts']
const ARTIFACT_PATHS = [...ORIGINAL_ARTIFACTS, ...ORCHESTRATION_ARTIFACTS]
const FILE_CHECK_IDS = ARTIFACT_PATHS.map((path) => 'file:' + path)
const DEPENDENT_CHECK_IDS = [
  'package-import',
  'public-exports',
  'compile-valid',
  'compile-budget-reject',
  'schema-guard',
  'match-guard',
  'sub-schema',
  'classification-reject',
  'window-reject',
]
const FIXED_CHECK_IDS = [
  ...FILE_CHECK_IDS,
  'browser-wrapper',
  'stale-marker-absent',
  ...DEPENDENT_CHECK_IDS,
]
const MANIFEST_FIXED_PATHS = [
  'package.json',
  'tsdown.config.ts',
  'tsconfig.json',
  'vitest.config.ts',
  'pnpm-lock.yaml',
  'scripts/verify-orchestration-build.mjs',
  'tests/orchestration/build-input.json',
  'tests/orchestration/package-types.ts.txt',
]
const MANIFEST_TREES = ['src', 'prompts', 'skills', 'locale']
const PUBLIC_EXPORT_NAME = './orchestration'
const PUBLIC_DEFAULT = './lib/orchestration/index.js'
const PUBLIC_TYPES = './lib/orchestration/index.d.ts'
const WRAPPER_EXPECTED = { banner: true, factory: true, moduleExport: true }

class Blocked extends Error {
  constructor(stage, code, message) {
    super(message)
    this.stage = stage
    this.code = code
  }
}

const block = (stage, code, message) => {
  throw new Blocked(stage, code, message)
}

const errorMessage = (error) => {
  const text = error instanceof Error ? error.message : String(error)
  return text.length > 300 ? text.slice(0, 300) : text
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

const readBytes = (path, stage, code) => {
  try {
    return readFileSync(path)
  } catch (error) {
    block(stage, code, path + ': ' + errorMessage(error))
  }
}

const toAbsolute = (relativePath) => join(APP_ROOT, ...relativePath.split('/'))
const toPosix = (absolutePath) => relative(APP_ROOT, absolutePath).split(sep).join('/')
const comparePaths = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const boundedText = (value, max) => (typeof value === 'string' ? value.slice(0, max) : null)

const artifactRecord = (relativePath) => {
  const absolutePath = toAbsolute(relativePath)
  let stat
  try {
    stat = lstatSync(absolutePath)
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return { path: relativePath, exists: false, bytes: 0, sha256: null }
    }
    block('artifacts', 'artifact-stat-failed', relativePath + ': ' + errorMessage(error))
  }
  if (!stat.isFile()) {
    return { path: relativePath, exists: false, bytes: 0, sha256: null }
  }
  const bytes = readBytes(absolutePath, 'artifacts', 'artifact-read-failed')
  return { path: relativePath, exists: true, bytes: bytes.length, sha256: sha256(bytes) }
}

const artifactIsNonEmpty = (record) => record.exists && record.bytes > 0

const walkTree = (relativeRoot, collected) => {
  const absoluteRoot = toAbsolute(relativeRoot)
  let entries
  try {
    entries = readdirSync(absoluteRoot, { withFileTypes: true })
  } catch (error) {
    block('input-manifest', 'manifest-walk-failed', relativeRoot + ': ' + errorMessage(error))
  }
  for (const entry of entries) {
    const relativePath = relativeRoot + '/' + entry.name
    if (entry.isSymbolicLink()) block('input-manifest', 'manifest-symlink', relativePath)
    if (entry.isDirectory()) {
      walkTree(relativePath, collected)
    } else if (entry.isFile()) {
      collected.push(relativePath)
    } else {
      block('input-manifest', 'manifest-entry-unsupported', relativePath)
    }
  }
}

const buildInputManifest = () => {
  const paths = new Set(MANIFEST_FIXED_PATHS)
  if (existsSync(PROBE_PATH)) paths.add(toPosix(PROBE_PATH))
  const collected = []
  for (const tree of MANIFEST_TREES) walkTree(tree, collected)
  for (const path of collected) paths.add(path)
  return [...paths].sort(comparePaths).map((path) => ({
    path,
    sha256: sha256(readBytes(toAbsolute(path), 'input-manifest', 'manifest-read-failed')),
  }))
}

const parseFixture = (bytes) => {
  let fixture
  try {
    fixture = JSON.parse(bytes.toString('utf8'))
  } catch (error) {
    block('fixture', 'fixture-parse-failed', errorMessage(error))
  }
  if (!isRecord(fixture)) block('fixture', 'fixture-shape', 'fixture root must be a JSON object')
  for (const key of FI_STAGE_KEYS) {
    const stage = fixture[key]
    if (!isRecord(stage)) block('fixture', 'fixture-shape', key + ' must be an object')
    const keys = Object.keys(stage).sort(comparePaths)
    if (keys.length !== 2 || keys[0] !== 'context' || keys[1] !== 'input') {
      block('fixture', 'fixture-shape', key + ' must be exactly {input,context}')
    }
    if (!isRecord(stage.input) || !isRecord(stage.context)) {
      block('fixture', 'fixture-shape', key + '.input and .context must be objects')
    }
  }
  return fixture
}

const addCheck = (checks, id, status, expected, actual, code = null) => {
  checks.push({ id, status, expected, actual, code })
}

const reasonTriple = (reason) => {
  if (!isRecord(reason)) return null
  return {
    check: boundedText(reason.check, 40),
    code: boundedText(reason.code, 40),
    path: boundedText(reason.path, 120),
  }
}

const reasonsOf = (result) => {
  if (!isRecord(result) || !Array.isArray(result.reasons)) return null
  return result.reasons.slice(0, 4).map(reasonTriple)
}

const reasonCountOf = (result) =>
  isRecord(result) && Array.isArray(result.reasons) ? result.reasons.length : null

const expectedReason = (check, code, path) => ({ ok: false, reasonCount: 1, reason: { check, code, path } })

const runDependentChecks = async (fixture, checks) => {
  const packageBytes = readBytes(PACKAGE_PATH, 'package-import', 'package-json-read-failed')
  let packageJson
  try {
    packageJson = JSON.parse(packageBytes.toString('utf8'))
  } catch (error) {
    block('package-import', 'package-json-parse-failed', errorMessage(error))
  }
  const exportsMap = isRecord(packageJson) && isRecord(packageJson.exports) ? packageJson.exports : null
  const exportEntry = exportsMap !== null && Object.prototype.hasOwnProperty.call(exportsMap, PUBLIC_EXPORT_NAME)
    ? exportsMap[PUBLIC_EXPORT_NAME]
    : undefined
  const exportPresent = exportEntry !== undefined
  const exportTypes = isRecord(exportEntry) ? boundedText(exportEntry.types, 120) : null
  const exportDefault = isRecord(exportEntry) ? boundedText(exportEntry.default, 120) : null
  const exportMatches = exportTypes === PUBLIC_TYPES && exportDefault === PUBLIC_DEFAULT
  const packageExpected = {
    subpath: PUBLIC_EXPORT_NAME,
    types: PUBLIC_TYPES,
    default: PUBLIC_DEFAULT,
    imported: true,
  }
  const packageActual = {
    exportPresent,
    types: exportTypes,
    default: exportDefault,
    imported: false,
  }

  if (!exportPresent) {
    addCheck(checks, 'package-import', 'failed', packageExpected, packageActual, 'export-missing')
    for (const id of DEPENDENT_CHECK_IDS.slice(1)) {
      addCheck(checks, id, 'not-run', { status: 'passed' }, null, 'export-missing')
    }
    return
  }
  if (!exportMatches) {
    addCheck(checks, 'package-import', 'failed', packageExpected, packageActual, 'export-mismatch')
    for (const id of DEPENDENT_CHECK_IDS.slice(1)) {
      addCheck(checks, id, 'not-run', { status: 'passed' }, null, 'export-mismatch')
    }
    return
  }

  let publicModule
  try {
    publicModule = await import('dsh-superagent/orchestration')
  } catch (error) {
    const code = isRecord(error) && typeof error.code === 'string' ? error.code : 'module-load-failed'
    addCheck(checks, 'package-import', 'failed', packageExpected, packageActual, 'module-load-failed')
    for (const id of DEPENDENT_CHECK_IDS.slice(1)) {
      addCheck(checks, id, 'not-run', { status: 'passed' }, null, 'module-load-failed')
    }
    block('package-import', 'module-load-failed', code + ': ' + errorMessage(error))
  }
  packageActual.imported = true
  addCheck(checks, 'package-import', 'passed', packageExpected, packageActual)

  const moduleKeys = ['isSchema', 'isMatchExpr', 'isSubSchema', 'compile'].map((name) => ({
    name,
    type: typeof publicModule[name],
  }))
  const presentFunctions = moduleKeys.filter((entry) => entry.type === 'function').map((entry) => entry.name)
  const constantNames = ['CHECK_ORDER', 'ORCHESTRATION_GUARD_LIMITS', 'ORCHESTRATION_DEFAULT_LIMITS']
  const presentConstants = constantNames.filter((name) =>
    Object.prototype.hasOwnProperty.call(publicModule, name),
  )
  const checkOrder = publicModule.CHECK_ORDER
  const checkOrderMatches =
    Array.isArray(checkOrder) &&
    checkOrder.length === CHECK_NAMES.length &&
    JSON.stringify(checkOrder) === JSON.stringify(CHECK_NAMES)
  const guardLimits = publicModule.ORCHESTRATION_GUARD_LIMITS
  const guardLimitsMatch =
    isRecord(guardLimits) &&
    Object.isFrozen(guardLimits) &&
    Object.keys(guardLimits).length === Object.keys(GUARD_LIMITS_EXPECTED).length &&
    Object.keys(GUARD_LIMITS_EXPECTED).every((key) => guardLimits[key] === GUARD_LIMITS_EXPECTED[key])
  const defaultLimits = publicModule.ORCHESTRATION_DEFAULT_LIMITS
  const defaultLimitKeys = isRecord(defaultLimits) ? Object.keys(defaultLimits).sort(comparePaths) : []
  const defaultLimitsMatch =
    isRecord(defaultLimits) &&
    Object.isFrozen(defaultLimits) &&
    JSON.stringify(defaultLimitKeys) === JSON.stringify(DEFAULT_LIMIT_NAMES) &&
    DEFAULT_LIMIT_NAMES.every((key) => Number.isSafeInteger(defaultLimits[key]) && defaultLimits[key] > 0)
  const publicExpected = {
    functions: ['isSchema', 'isMatchExpr', 'isSubSchema', 'compile'],
    constants: constantNames,
    checkOrderMatches: true,
    guardLimitsMatch: true,
    defaultLimitsMatch: true,
  }
  const publicActual = {
    functions: presentFunctions,
    constants: presentConstants,
    checkOrderMatches,
    guardLimitsMatch,
    defaultLimitsMatch,
  }
  const publicPassed =
    JSON.stringify(publicActual) === JSON.stringify(publicExpected)
  addCheck(
    checks,
    'public-exports',
    publicPassed ? 'passed' : 'failed',
    publicExpected,
    publicActual,
    publicPassed ? null : 'public-exports-mismatch',
  )

  const compileValid = fixture['compile-valid']
  try {
    const result = publicModule.compile(compileValid.input, compileValid.context)
    const ok = isRecord(result) && result.ok === true
    const checksRun =
      isRecord(result) && Array.isArray(result.checksRun) && result.checksRun.length === CHECK_NAMES.length
        ? result.checksRun.map((name) => boundedText(name, 32))
        : null
    const validExpected = { ok: true, checksRun: CHECK_NAMES }
    const validActual = { ok, checksRun }
    const validPassed = ok && checksRun !== null && JSON.stringify(checksRun) === JSON.stringify(CHECK_NAMES)
    addCheck(
      checks,
      'compile-valid',
      validPassed ? 'passed' : 'failed',
      validExpected,
      validActual,
      validPassed ? null : 'compile-valid-mismatch',
    )
  } catch {
    addCheck(checks, 'compile-valid', 'failed', { ok: true, checksRun: CHECK_NAMES }, { threw: true }, 'compile-valid-threw')
  }

  const rejectCases = [
    ['compile-budget-reject', expectedReason('budget', 'budget-exceeded', '/input/budget/maxSteps')],
    ['classification-reject', expectedReason('typing', 'classification-mismatch', '/input/nodes/1/inputs/0/classification')],
    ['window-reject', expectedReason('bounds', 'invalid-value', '/input/bindings/0/dedupWindowMs')],
  ]
  for (const [id, expected] of rejectCases) {
    const stage = fixture[id]
    try {
      const result = publicModule.compile(stage.input, stage.context)
      const reasons = reasonsOf(result)
      const actual = {
        ok: isRecord(result) && result.ok === false,
        reasonCount: reasonCountOf(result),
        reason: reasons !== null && reasons.length === 1 ? reasons[0] : null,
      }
      const passed =
        actual.ok &&
        actual.reasonCount === 1 &&
        JSON.stringify(actual.reason) === JSON.stringify(expected.reason)
      addCheck(
        checks,
        id,
        passed ? 'passed' : 'failed',
        expected,
        actual,
        passed ? null : id + '-mismatch',
      )
    } catch {
      addCheck(checks, id, 'failed', expected, { threw: true }, id + '-threw')
    }
  }

  const schemaValid = { type: 'string', maxLength: 8 }
  const schemaOpenObject = {
    type: 'object',
    properties: { name: { type: 'string', maxLength: 8 } },
    required: ['name'],
    additionalProperties: true,
  }
  const schemaUnbounded = { type: 'string' }
  try {
    const expected = { valid: true, openObject: false, unboundedString: false }
    const actual = {
      valid: publicModule.isSchema(schemaValid),
      openObject: publicModule.isSchema(schemaOpenObject),
      unboundedString: publicModule.isSchema(schemaUnbounded),
    }
    const passed = JSON.stringify(actual) === JSON.stringify(expected)
    addCheck(checks, 'schema-guard', passed ? 'passed' : 'failed', expected, actual, passed ? null : 'schema-guard-mismatch')
  } catch {
    addCheck(checks, 'schema-guard', 'failed', { valid: true, openObject: false, unboundedString: false }, { threw: true }, 'schema-guard-threw')
  }

  try {
    const expected = { eq: true, emptyAnd: false, unknownOp: false }
    const actual = {
      eq: publicModule.isMatchExpr({ op: 'eq', path: ['eventId'], value: 1 }),
      emptyAnd: publicModule.isMatchExpr({ op: 'and', terms: [] }),
      unknownOp: publicModule.isMatchExpr({ op: 'lt', path: ['eventId'], value: 1 }),
    }
    const passed = JSON.stringify(actual) === JSON.stringify(expected)
    addCheck(checks, 'match-guard', passed ? 'passed' : 'failed', expected, actual, passed ? null : 'match-guard-mismatch')
  } catch {
    addCheck(checks, 'match-guard', 'failed', { eq: true, emptyAnd: false, unknownOp: false }, { threw: true }, 'match-guard-threw')
  }

  try {
    const expected = { forward: true, reverse: false }
    const actual = {
      forward: publicModule.isSubSchema({ type: 'string', maxLength: 4 }, { type: 'string', maxLength: 8 }),
      reverse: publicModule.isSubSchema({ type: 'string', maxLength: 8 }, { type: 'string', maxLength: 4 }),
    }
    const passed = JSON.stringify(actual) === JSON.stringify(expected)
    addCheck(checks, 'sub-schema', passed ? 'passed' : 'failed', expected, actual, passed ? null : 'sub-schema-mismatch')
  } catch {
    addCheck(checks, 'sub-schema', 'failed', { forward: true, reverse: false }, { threw: true }, 'sub-schema-threw')
  }
}

const runChecks = async (fixture, phase, state) => {
  const checks = state.checks
  const byPath = new Map(state.artifacts.map((record) => [record.path, record]))
  for (const record of state.artifacts) {
    const passed = artifactIsNonEmpty(record)
    addCheck(
      checks,
      'file:' + record.path,
      passed ? 'passed' : 'failed',
      { exists: true, minBytes: 1 },
      { exists: record.exists, bytes: record.bytes },
      passed ? null : record.exists ? 'artifact-empty' : 'artifact-missing',
    )
  }
  if (phase === 'red') {
    for (const path of ORIGINAL_ARTIFACTS) {
      const record = byPath.get(path)
      if (!artifactIsNonEmpty(record)) {
        block('artifacts', 'original-artifact-missing', path + ' is missing or empty')
      }
    }
    if (ORCHESTRATION_ARTIFACTS.every((path) => artifactIsNonEmpty(byPath.get(path)))) {
      block('phase', 'red-artifacts-present', 'RED requires missing orchestration outputs')
    }
  }

  const clientRecord = byPath.get('lib/client.js')
  const clientText = clientRecord !== undefined && clientRecord.exists
    ? readBytes(toAbsolute('lib/client.js'), 'artifacts', 'client-read-failed').toString('utf8')
    : ''
  const wrapperActual = {
    banner: clientText.includes('window.__ModuleLoader__.load('),
    factory: clientText.includes('factory: (require) =>'),
    moduleExport: clientText.includes('return module.exports;'),
  }
  const wrapperPassed = JSON.stringify(wrapperActual) === JSON.stringify(WRAPPER_EXPECTED)
  addCheck(
    checks,
    'browser-wrapper',
    wrapperPassed ? 'passed' : 'failed',
    WRAPPER_EXPECTED,
    wrapperActual,
    wrapperPassed ? null : clientRecord !== undefined && clientRecord.exists ? 'wrapper-missing' : 'artifact-missing',
  )

  const markerExists = existsSync(STALE_MARKER_PATH)
  addCheck(
    checks,
    'stale-marker-absent',
    markerExists ? 'failed' : 'passed',
    { exists: false },
    { exists: markerExists },
    markerExists ? 'stale-marker-present' : null,
  )

  const orchestrationReady = ORCHESTRATION_ARTIFACTS.every((path) => artifactIsNonEmpty(byPath.get(path)))
  if (!orchestrationReady) {
    for (const id of DEPENDENT_CHECK_IDS) {
      addCheck(checks, id, 'not-run', { status: 'passed' }, null, 'artifact-missing')
    }
    return
  }

  await runDependentChecks(fixture, checks)
}

const parseArguments = (argv) => {
  if (argv.length === 1 && argv[0] === '--prepare') return { mode: 'prepare' }
  const phaseFirst = argv.length === 4 && argv[0] === '--phase' && argv[2] === '--report'
  const reportFirst = argv.length === 4 && argv[0] === '--report' && argv[2] === '--phase'
  if (!phaseFirst && !reportFirst) {
    block('arguments', 'usage', 'expected --prepare or --phase <red|green|final> --report <path>')
  }
  const phase = phaseFirst ? argv[1] : argv[3]
  const report = reportFirst ? argv[1] : argv[3]
  if (!PHASES.includes(phase)) block('arguments', 'invalid-phase', 'phase must be red, green, or final')
  if (typeof report !== 'string' || report.length === 0) block('arguments', 'invalid-report', 'report path is required')
  return { mode: 'phase', phase, reportPath: resolve(process.cwd(), report) }
}

const printError = (stage, code, message) => {
  console.error(JSON.stringify({ stage, code, message }))
}

const prepareMarker = () => {
  try {
    mkdirSync(LIB_ROOT, { recursive: true })
    writeFileSync(STALE_MARKER_PATH, 's1 stale marker\n', { flag: 'wx' })
  } catch (error) {
    const code = isRecord(error) && error.code === 'EEXIST' ? 'stale-marker-exists' : 'stale-marker-write-failed'
    printError('prepare', code, errorMessage(error))
    process.exit(2)
  }
  process.exit(0)
}

const completeMissingChecks = (checks) => {
  const recorded = new Set(checks.map((check) => check.id))
  for (const id of FIXED_CHECK_IDS) {
    if (!recorded.has(id)) {
      checks.push({ id, status: 'not-run', expected: { status: 'passed' }, actual: null, code: 'blocked' })
    }
  }
  checks.sort((a, b) => FIXED_CHECK_IDS.indexOf(a.id) - FIXED_CHECK_IDS.indexOf(b.id))
}

const writeReport = (reportPath, report) => {
  try {
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  } catch (error) {
    const code = isRecord(error) && error.code === 'EEXIST' ? 'report-exists' : 'report-write-failed'
    printError('report', code, errorMessage(error))
    process.exit(2)
  }
}

const main = async () => {
  let args
  try {
    args = parseArguments(process.argv.slice(2))
  } catch (error) {
    const stage = error instanceof Blocked ? error.stage : 'arguments'
    const code = error instanceof Blocked ? error.code : 'usage'
    printError(stage, code, errorMessage(error))
    process.exit(2)
  }

  if (args.mode === 'prepare') prepareMarker()

  const state = {
    checkerSha256: null,
    fixtureSha256: null,
    inputManifest: [],
    artifacts: [],
    checks: [],
  }
  let blockedError = null
  try {
    state.checkerSha256 = sha256(readBytes(SCRIPT_PATH, 'checker', 'checker-read-failed'))
    const fixtureBytes = readBytes(FIXTURE_PATH, 'fixture', 'fixture-read-failed')
    state.fixtureSha256 = sha256(fixtureBytes)
    const fixture = parseFixture(fixtureBytes)
    state.inputManifest = buildInputManifest()
    state.artifacts = ARTIFACT_PATHS.map(artifactRecord)
    await runChecks(fixture, args.phase, state)
  } catch (error) {
    const stage = error instanceof Blocked ? error.stage : 'checker'
    const code = error instanceof Blocked ? error.code : 'internal-error'
    blockedError = { stage, code, message: errorMessage(error) }
  }

  completeMissingChecks(state.checks)
  const failed = state.checks.some((check) => check.status !== 'passed')
  const outcome = blockedError !== null ? 'blocked' : failed ? 'assertion-failed' : 'passed'
  const report = {
    schemaVersion: 1,
    kind: 'artifact-report',
    phase: args.phase,
    checkerSha256: state.checkerSha256,
    fixtureSha256: state.fixtureSha256,
    inputManifest: state.inputManifest,
    artifacts: state.artifacts,
    checks: state.checks,
    outcome,
    error: blockedError,
  }
  writeReport(args.reportPath, report)

  const counts = { passed: 0, failed: 0, 'not-run': 0 }
  for (const check of state.checks) counts[check.status] += 1
  console.log(
    'verify-orchestration-build: phase=' + args.phase +
      ' outcome=' + outcome +
      ' passed=' + counts.passed +
      ' failed=' + counts.failed +
      ' not-run=' + counts['not-run'],
  )
  for (const check of state.checks) {
    if (check.status !== 'passed') {
      console.log('  ' + check.id + ': ' + check.status + (check.code === null ? '' : ' (' + check.code + ')'))
    }
  }
  if (blockedError !== null) printError(blockedError.stage, blockedError.code, blockedError.message)
  process.exit(outcome === 'passed' ? 0 : outcome === 'assertion-failed' ? 1 : 2)
}

await main()
