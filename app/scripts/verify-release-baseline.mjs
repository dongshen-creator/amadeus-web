#!/usr/bin/env node
/* CF-0 Release & Assembly Baseline Verifier.
 * Checks CHUNKS=1, BRIDGE_EXE_EXISTS/USABLE (with real PE sid execution), INDEX_HAS_SKILL=False,
 * CLIENT_PARITY=True, PLAYBOOK_SYNC_PARITY=True, DOMAIN_HITS=0, and BUILD_MANIFEST_MATCH=True.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  computeCanonicalContractSha256,
  renderLocalCanonicalReferenceMarkdown,
  renderPortableSkillMarkdown,
} from './generate-portable-amadeus-skill.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_REPO_ROOT = resolve(__dirname, '..', '..')
const DEFAULT_STUDIO_CLIENT = '<AMADEUS_STUDIO_DIR>\\client.js'

const CORE_DOMAIN_TERM_RE = /\b(touhou|thwiki|th_常驻|minecraft|bilichat|feishu_bot_hardcoded)\b/i
const PORTABLE_SHA_MARKER_RE = /<!--\s*CANONICAL_CONTRACT_SHA256:\s*([0-9a-f]{64})\s*-->/i
const PORTABLE_FORBIDDEN_MD_LINK_RE = /\[[^\]]+\]\((?!#|https?:\/\/)([^)]+)\)/gi
const PORTABLE_FORBIDDEN_LOCAL_REF_RE =
  /(?:file:\/\/\/|[A-Za-z]:\\[A-Za-z0-9_.\-\\]+|(?:^|[\s(`"'])(?:\.\.?[\\/]|references[\\/]|templates[\\/]|docs[\\/]|\.specify[\\/]|bundles[\\/]|app[\\/]src[\\/])[A-Za-z0-9_./\\-]+)/gm

function countPortableRequiredReferences(markdown) {
  const hits = []
  let m
  PORTABLE_FORBIDDEN_MD_LINK_RE.lastIndex = 0
  while ((m = PORTABLE_FORBIDDEN_MD_LINK_RE.exec(markdown)) !== null) {
    hits.push(`md-link:${m[1]}`)
  }
  PORTABLE_FORBIDDEN_LOCAL_REF_RE.lastIndex = 0
  while ((m = PORTABLE_FORBIDDEN_LOCAL_REF_RE.exec(markdown)) !== null) {
    hits.push(`local-path:${m[0].trim()}`)
  }
  return hits
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function collectTsFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectTsFiles(full, out)
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full)
  }
  return out
}

export function inspectReleaseBaseline(opts = {}) {
  const repoRoot = resolve(opts.repoRoot || DEFAULT_REPO_ROOT)
  const studioClientPath = opts.studioClientPath || DEFAULT_STUDIO_CLIENT
  const skipBridgeExecProbe = Boolean(opts.skipBridgeExecProbe)
  const requireManifest = opts.requireManifest !== false
  const requirePortableSkill = opts.requirePortableSkill ?? requireManifest

  const coreLibDir = join(repoRoot, 'bundles', 'amadeus', 'core', 'lib')
  const coreEntryOrch = join(coreLibDir, 'orchestration', 'core-plugin.js')
  const coreIndexPath = join(repoRoot, 'bundles', 'amadeus', 'core', 'index.js')
  const bridgeExePath = join(repoRoot, 'app', 'lib', 'windows', 'superagent-bridge.exe')
  const bundleClientPath = join(repoRoot, 'bundles', 'amadeus', 'client.js')
  const playbookDocPath = join(repoRoot, 'docs', 'AMADEUS-PIPELINE-PLAYBOOK.md')
  const playbookSkillPath = join(
    repoRoot,
    'bundles',
    'amadeus',
    'skills',
    'amadeus-architecture',
    'references',
    'pipeline-playbook.md',
  )
  const manifestPath = join(coreLibDir, 'build-manifest.json')
  const portableDocPath = join(repoRoot, 'docs', 'AMADEUS-PORTABLE-SKILL.md')
  const portableBundlePath = join(repoRoot, 'bundles', 'amadeus', 'skills', 'amadeus-architecture', 'PORTABLE-SKILL.md')
  const localCanonicalRefPath = join(
    repoRoot,
    'bundles',
    'amadeus',
    'skills',
    'amadeus-architecture',
    'references',
    'canonical-contracts-v2.md',
  )

  const errors = []

  /* 1. Core chunks count & import consistency */
  const chunkFiles = existsSync(coreLibDir)
    ? readdirSync(coreLibDir).filter((f) => /^core-plugin-.*\.js$/.test(f))
    : []
  const CHUNKS = chunkFiles.length
  if (CHUNKS !== 1) {
    errors.push(`expected CHUNKS=1 in ${coreLibDir}, found ${CHUNKS} (${chunkFiles.join(', ')})`)
  }
  if (CHUNKS === 1 && existsSync(coreEntryOrch)) {
    const entryCode = readFileSync(coreEntryOrch, 'utf8')
    if (!entryCode.includes(chunkFiles[0])) {
      errors.push(`core-plugin.js does not import active chunk ${chunkFiles[0]}`)
    }
  } else if (!existsSync(coreEntryOrch)) {
    errors.push(`missing published entry ${coreEntryOrch}`)
  }

  /* 2. Windows native bridge existence + PE header + real usability probe */
  const BRIDGE_EXE_EXISTS = existsSync(bridgeExePath) && statSync(bridgeExePath).size > 0
  let BRIDGE_EXE_USABLE = false
  let bridgeSid = null
  if (!BRIDGE_EXE_EXISTS) {
    errors.push(`missing Windows bridge binary at ${bridgeExePath}`)
  } else {
    const hdr = readFileSync(bridgeExePath).subarray(0, 2)
    const isPe = hdr.length >= 2 && hdr[0] === 0x4d && hdr[1] === 0x5a
    if (!isPe) {
      errors.push(`Windows bridge binary at ${bridgeExePath} is not a valid PE image`)
    } else if (skipBridgeExecProbe || process.platform !== 'win32') {
      BRIDGE_EXE_USABLE = true
    } else {
      try {
        const raw = execFileSync(bridgeExePath, ['sid'], { encoding: 'utf8', timeout: 5000 })
        const parsed = JSON.parse(raw)
        if (typeof parsed?.sid === 'string' && /^S-1-5-/.test(parsed.sid)) {
          BRIDGE_EXE_USABLE = true
          bridgeSid = parsed.sid
        } else {
          errors.push(`Windows bridge sid returned unexpected payload: ${raw.slice(0, 120)}`)
        }
      } catch (err) {
        errors.push(`Windows bridge execution probe failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  /* 3. Core index skill mount prohibition */
  let INDEX_HAS_SKILL = true
  if (existsSync(coreIndexPath)) {
    const idxCode = readFileSync(coreIndexPath, 'utf8')
    INDEX_HAS_SKILL = /registerAmadeusArchitectureSkill|register-skill\.js/.test(idxCode)
  } else {
    errors.push(`missing ${coreIndexPath}`)
  }
  if (INDEX_HAS_SKILL) {
    errors.push(`bundles/amadeus/core/index.js illegally references Skill registration`)
  }

  /* 4. Dual client.js parity */
  let CLIENT_PARITY = false
  if (existsSync(bundleClientPath) && existsSync(studioClientPath)) {
    const a = readFileSync(bundleClientPath, 'utf8')
    const b = readFileSync(studioClientPath, 'utf8')
    CLIENT_PARITY =
      a.replaceAll('@local/amadeus-live-studio', '@local/amadeus') ===
      b.replaceAll('@local/amadeus-live-studio', '@local/amadeus')
  }
  if (!CLIENT_PARITY) {
    errors.push(`client.js parity mismatch between ${bundleClientPath} and ${studioClientPath}`)
  }

  /* 5. Playbook vs Skill sync parity */
  let PLAYBOOK_SYNC_PARITY = false
  if (existsSync(playbookDocPath) && existsSync(playbookSkillPath)) {
    PLAYBOOK_SYNC_PARITY =
      readFileSync(playbookDocPath, 'utf8') === readFileSync(playbookSkillPath, 'utf8')
  }
  if (!PLAYBOOK_SYNC_PARITY) {
    errors.push(`Playbook and Skill reference playbook are out of sync`)
  }

  /* 6. Core execution paths domain-term scan (orchestration + memory, never narrowed) */
  const scanDirs = [
    join(repoRoot, 'app', 'src', 'orchestration'),
    join(repoRoot, 'app', 'src', 'memory'),
  ]
  const domainHitFiles = []
  for (const dir of scanDirs) {
    for (const file of collectTsFiles(dir)) {
      const text = readFileSync(file, 'utf8')
      if (CORE_DOMAIN_TERM_RE.test(text)) {
        domainHitFiles.push(file)
      }
    }
  }
  const DOMAIN_HITS = domainHitFiles.length
  if (DOMAIN_HITS > 0) {
    errors.push(`DOMAIN_HITS=${DOMAIN_HITS}: ${domainHitFiles.join(', ')}`)
  }

  /* 7. Privacy isolation gate (CM-2): ZERO personal SQLite DBs, import manifests, .corrupt.* backups, or user .wife/memory paths inside release packages! */
  const PRIVATE_FILE_RE =
    /(?:\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?|\.corrupt\.[^\\/]+|wife-import-manifest.*\.json|memory-import.*\.json)$/i
  const PRIVATE_DIR_RE = /^(?:\.wife|amadeus-memory)$/i
  const PRIVATE_USER_PATH_RE =
    /(?:[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)[^\\/"'\r\n]+(?:\\{1,2}|\/)(?:\.wife|\.dsh(?:\\{1,2}|\/)amadeus-memory)|\/(?:Users|home)\/[^/"'\r\n]+\/(?:\.wife|\.dsh\/amadeus-memory))/i
  const packageScanDirs = [
    join(repoRoot, 'bundles', 'amadeus'),
    join(repoRoot, 'bundles', 'amadeus-core-host'),
  ]
  const privateDataHits = []
  const scanPackagePrivacy = (dir) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue
        if (PRIVATE_DIR_RE.test(entry.name)) {
          privateDataHits.push(full)
          continue
        }
        scanPackagePrivacy(full)
      } else if (entry.isFile()) {
        if (PRIVATE_FILE_RE.test(entry.name)) {
          privateDataHits.push(full)
        } else if (/\.(?:json|jsonl|yml|yaml|txt|md|js|mjs|cjs|py)$/i.test(entry.name)) {
          try {
            if (statSync(full).size <= 2 * 1024 * 1024) {
              const txt = readFileSync(full, 'utf8')
              if (PRIVATE_USER_PATH_RE.test(txt)) privateDataHits.push(full)
            }
          } catch {}
        }
      }
    }
  }
  for (const pdir of packageScanDirs) scanPackagePrivacy(pdir)
  const PRIVATE_DATA_IN_PACKAGE = privateDataHits.length
  if (PRIVATE_DATA_IN_PACKAGE > 0) {
    errors.push(`PRIVATE_DATA_IN_PACKAGE=${PRIVATE_DATA_IN_PACKAGE}: ${privateDataHits.join(', ')}`)
  }

  /* 8. Build manifest identity match */
  let BUILD_MANIFEST_MATCH = !requireManifest
  let manifest = null
  if (existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const chunkOk =
        CHUNKS === 1 &&
        manifest.chunkFile === chunkFiles[0] &&
        manifest.chunkSha256 === sha256File(join(coreLibDir, chunkFiles[0]))
      const bridgeOk =
        BRIDGE_EXE_EXISTS &&
        manifest.bridgeExeSha256 === sha256File(bridgeExePath)
      BUILD_MANIFEST_MATCH = Boolean(chunkOk && bridgeOk)
      if (!BUILD_MANIFEST_MATCH && requireManifest) {
        errors.push(`build-manifest.json hash mismatch against published chunk or Windows bridge`)
      }
    } catch (err) {
      BUILD_MANIFEST_MATCH = false
      if (requireManifest) {
        errors.push(`build-manifest.json parse failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  } else if (requireManifest) {
    BUILD_MANIFEST_MATCH = false
    errors.push(`missing build-manifest.json at ${manifestPath}`)
  }

  /* 9. Single-source Portable Skill parity & zero external required references (G11) */
  let PORTABLE_CONTRACT_PARITY = !requirePortableSkill
  let PORTABLE_REQUIRED_REFERENCES = 0
  const portableReferenceHits = []
  const portableFilesPresent =
    existsSync(portableDocPath) && existsSync(portableBundlePath) && existsSync(localCanonicalRefPath)
  if (portableFilesPresent) {
    const portableDocText = readFileSync(portableDocPath, 'utf8')
    const portableBundleText = readFileSync(portableBundlePath, 'utf8')
    const localCanonicalRefText = readFileSync(localCanonicalRefPath, 'utf8')
    const docSha = portableDocText.match(PORTABLE_SHA_MARKER_RE)?.[1] ?? null
    const bundleSha = portableBundleText.match(PORTABLE_SHA_MARKER_RE)?.[1] ?? null
    const refSha = localCanonicalRefText.match(PORTABLE_SHA_MARKER_RE)?.[1] ?? null

    let parityOk =
      portableDocText === portableBundleText &&
      docSha !== null &&
      docSha === bundleSha &&
      docSha === refSha

    if (requirePortableSkill || repoRoot === DEFAULT_REPO_ROOT) {
      const expectedSha = computeCanonicalContractSha256()
      const expectedPortable = renderPortableSkillMarkdown()
      const expectedLocalRef = renderLocalCanonicalReferenceMarkdown()
      parityOk =
        parityOk &&
        docSha === expectedSha &&
        portableDocText === expectedPortable &&
        localCanonicalRefText === expectedLocalRef
    }
    PORTABLE_CONTRACT_PARITY = parityOk
    if (!PORTABLE_CONTRACT_PARITY && requirePortableSkill) {
      errors.push(`PORTABLE_CONTRACT_PARITY=False: portable single-file skill and local canonical reference drifted`)
    }

    const docHits = countPortableRequiredReferences(portableDocText)
    const bundleHits = countPortableRequiredReferences(portableBundleText)
    for (const h of docHits) portableReferenceHits.push(`docs/AMADEUS-PORTABLE-SKILL.md:${h}`)
    for (const h of bundleHits) portableReferenceHits.push(`PORTABLE-SKILL.md:${h}`)
    PORTABLE_REQUIRED_REFERENCES = portableReferenceHits.length
    if (PORTABLE_REQUIRED_REFERENCES > 0 && requirePortableSkill) {
      errors.push(`PORTABLE_REQUIRED_REFERENCES=${PORTABLE_REQUIRED_REFERENCES}: ${portableReferenceHits.join(', ')}`)
    }
  } else if (requirePortableSkill) {
    PORTABLE_CONTRACT_PARITY = false
    errors.push(`Missing portable skill distribution files (${portableDocPath}, ${portableBundlePath}, or ${localCanonicalRefPath})`)
  }

  return {
    ok:
      errors.length === 0 &&
      CHUNKS === 1 &&
      BRIDGE_EXE_EXISTS &&
      BRIDGE_EXE_USABLE &&
      !INDEX_HAS_SKILL &&
      CLIENT_PARITY &&
      PLAYBOOK_SYNC_PARITY &&
      DOMAIN_HITS === 0 &&
      PRIVATE_DATA_IN_PACKAGE === 0 &&
      (!requirePortableSkill || (PORTABLE_CONTRACT_PARITY && PORTABLE_REQUIRED_REFERENCES === 0)) &&
      BUILD_MANIFEST_MATCH,
    CHUNKS,
    chunkFiles,
    BRIDGE_EXE_EXISTS,
    BRIDGE_EXE_USABLE,
    bridgeSid,
    INDEX_HAS_SKILL,
    CLIENT_PARITY,
    PLAYBOOK_SYNC_PARITY,
    DOMAIN_HITS,
    domainHitFiles,
    PRIVATE_DATA_IN_PACKAGE,
    privateDataHits,
    PORTABLE_CONTRACT_PARITY,
    PORTABLE_REQUIRED_REFERENCES,
    portableReferenceHits,
    BUILD_MANIFEST_MATCH,
    manifest,
    errors,
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isCli) {
  const r = inspectReleaseBaseline()
  const pyBool = (v) => (v ? 'True' : 'False')
  console.log(`CHUNKS=${r.CHUNKS}`)
  console.log(`BRIDGE_EXE_EXISTS=${pyBool(r.BRIDGE_EXE_EXISTS)}`)
  console.log(`BRIDGE_EXE_USABLE=${pyBool(r.BRIDGE_EXE_USABLE)}`)
  console.log(`INDEX_HAS_SKILL=${pyBool(r.INDEX_HAS_SKILL)}`)
  console.log(`CLIENT_PARITY=${pyBool(r.CLIENT_PARITY)}`)
  console.log(`PLAYBOOK_SYNC_PARITY=${pyBool(r.PLAYBOOK_SYNC_PARITY)}`)
  console.log(`DOMAIN_HITS=${r.DOMAIN_HITS}`)
  console.log(`PRIVATE_DATA_IN_PACKAGE=${r.PRIVATE_DATA_IN_PACKAGE}`)
  console.log(`PORTABLE_CONTRACT_PARITY=${pyBool(r.PORTABLE_CONTRACT_PARITY)}`)
  console.log(`PORTABLE_REQUIRED_REFERENCES=${r.PORTABLE_REQUIRED_REFERENCES}`)
  console.log(`BUILD_MANIFEST_MATCH=${pyBool(r.BUILD_MANIFEST_MATCH)}`)
  if (r.manifest?.buildId) {
    console.log(`BUILD_ID=${r.manifest.buildId}`)
  }
  if (!r.ok) {
    for (const e of r.errors) console.error(`VERIFY_ERROR: ${e}`)
    process.exit(1)
  }
}
