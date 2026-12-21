/* M2 Stage C-Fix · Group CF-0: Trusted Build & Production Assembly Baseline.
 * Verifies:
 *  1. Duplicate core chunks detection (CHUNKS !== 1)
 *  2. Missing or corrupted Windows bridge detection + real superagent-bridge.exe execution usability
 *  3. Dual client.js parity drift detection
 *  4. Playbook vs Skill sync drift detection
 *  5. Erroneous Skill mount in bundles/amadeus/core/index.js detection
 *  6. Core orchestration domain-term pollution detection (DOMAIN_HITS === 0)
 *  7. Live repository baseline passes all guardrails, loads the actual built bundle matching build-manifest.json,
 *     and retains controlled rollback backup outside core/lib.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = resolve(process.cwd(), '..')
const VERIFY_SCRIPT = join(REPO_ROOT, 'app', 'scripts', 'verify-release-baseline.mjs')
const CORE_LIB_DIR = join(REPO_ROOT, 'bundles', 'amadeus', 'core', 'lib')
const CORE_INDEX_JS = join(REPO_ROOT, 'bundles', 'amadeus', 'core', 'index.js')
const BRIDGE_EXE = join(REPO_ROOT, 'app', 'lib', 'windows', 'superagent-bridge.exe')
const ROLLBACK_BACKUP_DIR = join(REPO_ROOT, '.local', 'release-backups', 'core-lib-prev')

describe('M2 Stage C-Fix · CF-0: Trusted Build & Production Assembly Baseline', () => {
  it('CF0-1: Release verifier detects all 6 failure modes (duplicate chunks, broken bridge, client drift, playbook drift, core index skill mount, domain pollution)', async () => {
    expect(existsSync(VERIFY_SCRIPT)).toBe(true)
    const mod = await import(pathToFileURL(VERIFY_SCRIPT).href)
    expect(typeof mod.inspectReleaseBaseline).toBe('function')

    const tmp = mkdtempSync(join(tmpdir(), 'ama-cf0-'))
    try {
      const makeHealthyFixture = (name: string) => {
        const root = join(tmp, name)
        const coreLib = join(root, 'bundles', 'amadeus', 'core', 'lib')
        const orchOut = join(coreLib, 'orchestration')
        const orchSrc = join(root, 'app', 'src', 'orchestration')
        const winDir = join(root, 'app', 'lib', 'windows')
        const docsDir = join(root, 'docs')
        const skillRefDir = join(root, 'bundles', 'amadeus', 'skills', 'amadeus-architecture', 'references')
        const studioDir = join(root, 'studio')
        for (const d of [orchOut, orchSrc, winDir, docsDir, skillRefDir, studioDir]) {
          mkdirSync(d, { recursive: true })
        }
        writeFileSync(join(coreLib, 'core-plugin-AAA111.js'), 'export const x = 1\n', 'utf8')
        writeFileSync(join(orchOut, 'core-plugin.js'), 'export * from "../core-plugin-AAA111.js"\n', 'utf8')
        writeFileSync(join(root, 'bundles', 'amadeus', 'core', 'index.js'), 'export * from "./lib/orchestration/core-plugin.js"\n', 'utf8')
        writeFileSync(join(orchSrc, 'sample.ts'), 'export const clean = true\n', 'utf8')
        writeFileSync(join(docsDir, 'AMADEUS-PIPELINE-PLAYBOOK.md'), '# Playbook\n', 'utf8')
        writeFileSync(join(skillRefDir, 'pipeline-playbook.md'), '# Playbook\n', 'utf8')
        writeFileSync(join(root, 'bundles', 'amadeus', 'client.js'), "const id = '@local/amadeus'\n", 'utf8')
        writeFileSync(join(studioDir, 'client.js'), "const id = '@local/amadeus-live-studio'\n", 'utf8')
        writeFileSync(join(winDir, 'superagent-bridge.exe'), Buffer.from([0x4d, 0x5a, 0x90, 0x00]))
        return {
          repoRoot: root,
          studioClientPath: join(studioDir, 'client.js'),
          skipBridgeExecProbe: true,
          requireManifest: false,
        }
      }

      /* 1. Duplicate chunks detected */
      const f1 = makeHealthyFixture('dup-chunks')
      writeFileSync(join(f1.repoRoot, 'bundles', 'amadeus', 'core', 'lib', 'core-plugin-BBB222.js'), 'export const y = 2\n', 'utf8')
      const r1 = mod.inspectReleaseBaseline(f1)
      expect(r1.ok).toBe(false)
      expect(r1.CHUNKS).toBe(2)

      /* 2. Missing or non-PE Windows bridge detected */
      const f2 = makeHealthyFixture('bad-bridge')
      rmSync(join(f2.repoRoot, 'app', 'lib', 'windows', 'superagent-bridge.exe'))
      const r2 = mod.inspectReleaseBaseline(f2)
      expect(r2.ok).toBe(false)
      expect(r2.BRIDGE_EXE_EXISTS).toBe(false)

      const f2b = makeHealthyFixture('corrupt-bridge')
      writeFileSync(join(f2b.repoRoot, 'app', 'lib', 'windows', 'superagent-bridge.exe'), 'NOT_A_PE_BINARY', 'utf8')
      const r2b = mod.inspectReleaseBaseline(f2b)
      expect(r2b.ok).toBe(false)
      expect(r2b.BRIDGE_EXE_USABLE).toBe(false)

      /* 3. Dual client.js parity drift detected */
      const f3 = makeHealthyFixture('client-drift')
      writeFileSync(f3.studioClientPath, "const id = '@local/amadeus-live-studio'\nconst extra = 1\n", 'utf8')
      const r3 = mod.inspectReleaseBaseline(f3)
      expect(r3.ok).toBe(false)
      expect(r3.CLIENT_PARITY).toBe(false)

      /* 4. Playbook vs Skill sync drift detected */
      const f4 = makeHealthyFixture('playbook-drift')
      writeFileSync(join(f4.repoRoot, 'docs', 'AMADEUS-PIPELINE-PLAYBOOK.md'), '# Playbook v2\n', 'utf8')
      const r4 = mod.inspectReleaseBaseline(f4)
      expect(r4.ok).toBe(false)
      expect(r4.PLAYBOOK_SYNC_PARITY).toBe(false)

      /* 5. Erroneous Skill mount in core/index.js detected */
      const f5 = makeHealthyFixture('skill-mount')
      writeFileSync(
        join(f5.repoRoot, 'bundles', 'amadeus', 'core', 'index.js'),
        'import "./register-skill.js"\nexport * from "./lib/orchestration/core-plugin.js"\n',
        'utf8',
      )
      const r5 = mod.inspectReleaseBaseline(f5)
      expect(r5.ok).toBe(false)
      expect(r5.INDEX_HAS_SKILL).toBe(true)

      /* 6. Domain-term pollution in core orchestration detected */
      const f6 = makeHealthyFixture('domain-hit')
      writeFileSync(join(f6.repoRoot, 'app', 'src', 'orchestration', 'leak.ts'), 'export const site = "touhou"\n', 'utf8')
      const r6 = mod.inspectReleaseBaseline(f6)
      expect(r6.ok).toBe(false)
      expect(r6.DOMAIN_HITS).toBeGreaterThan(0)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('CF0-2: Live workspace release baseline passes all guardrails, executes real superagent-bridge.exe sid, matches build-manifest.json, and loads actual published core bundle', async () => {
    expect(existsSync(VERIFY_SCRIPT)).toBe(true)
    const mod = await import(pathToFileURL(VERIFY_SCRIPT).href)
    const report = mod.inspectReleaseBaseline({ repoRoot: REPO_ROOT })

    expect(report.CHUNKS).toBe(1)
    expect(report.BRIDGE_EXE_EXISTS).toBe(true)
    expect(report.BRIDGE_EXE_USABLE).toBe(true)
    expect(report.INDEX_HAS_SKILL).toBe(false)
    expect(report.CLIENT_PARITY).toBe(true)
    expect(report.PLAYBOOK_SYNC_PARITY).toBe(true)
    expect(report.DOMAIN_HITS).toBe(0)
    expect(report.BUILD_MANIFEST_MATCH).toBe(true)
    expect(report.ok).toBe(true)

    /* Real PE execution evidence on Windows (not placeholder bytes!) */
    if (process.platform === 'win32') {
      const sidOut = execFileSync(BRIDGE_EXE, ['sid'], { encoding: 'utf8', timeout: 5000 })
      const parsed = JSON.parse(sidOut) as { sid?: string }
      expect(typeof parsed.sid).toBe('string')
      expect(parsed.sid).toMatch(/^S-1-5-/)
    }

    /* Controlled rollback backup exists outside bundles/amadeus/core/lib */
    expect(existsSync(ROLLBACK_BACKUP_DIR)).toBe(true)

    /* Actual published DSH bundle entrypoint imports cleanly and matches manifest chunk */
    const manifestPath = join(CORE_LIB_DIR, 'build-manifest.json')
    expect(existsSync(manifestPath)).toBe(true)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    expect(typeof manifest.buildId).toBe('string')
    expect(manifest.chunkFile).toMatch(/^core-plugin-.*\.js$/)
    const corePluginEntry = await import(pathToFileURL(CORE_INDEX_JS).href)
    expect(typeof corePluginEntry.createAmadeusCoreInstance).toBe('function')
    expect(typeof corePluginEntry.apply).toBe('function')
  })
})
