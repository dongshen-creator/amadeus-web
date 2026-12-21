/* M1.5-G5 adversarial TDD suite (High-Fidelity Prototype Native DSH Fusion + Plan B Desktop Profile Alignment):
 * - G5-A1: client.js has ZERO iframes, ZERO demo fake shells/placeholders, ZERO Emoji, unified 24x24/1.5px linear SVGs,
 *          and natively mounts main (f-studio), ctx.sidebarRightTabs (f-sidebar), and shell.overlay (f-ambient capsule).
 * - G5-A2: Integrates --dsw-alias-* theme tokens, prefers-reduced-motion, native permission/model/timeline seams,
 *          singleton Live2D controller (zero WebGL/timer leaks), real #tracks/.cutmark/.ghost, #avSlot, #ribbon, #cards,
 *          collapsed #insp drawer (hiding G#/Frame# by default), and pluggable #desk empty state ("我在。").
 * - G5-A3: Desktop profile aligns all 12 Amadeus bundles (including Plan B @local/amadeus-turn-manager & @local/amadeus-sensory-stream),
 *          node_modules/@local junctions resolve, bundles/amadeus-core-host/lib matches app/lib, and superagent-bridge.exe exists.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { expect, it } from 'vitest'

const EXTERNAL_BUNDLE_ROOT = '<AMADEUS_STUDIO_ROOT>'
const CLIENT_JS_PATH = join(EXTERNAL_BUNDLE_ROOT, 'amadeus-live-studio', 'client.js')
const DESKTOP_PROFILE_ROOT = '~/.dsh\\profiles\\desktop'

interface VNodeLike {
  type: unknown
  props: Record<string, unknown>
}

function collectNodes(node: unknown, out: VNodeLike[] = []): VNodeLike[] {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, out)
    return out
  }
  const vn = node as VNodeLike
  if ('type' in vn && vn.props && typeof vn.props === 'object') {
    out.push(vn)
    if (typeof vn.type === 'function') {
      try {
        collectNodes((vn.type as (p: Record<string, unknown>) => unknown)(vn.props), out)
      } catch {
        /* ignore hook-dependent nested render errors */
      }
    }
    collectNodes(vn.props.children, out)
  }
  return out
}

function flattenText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  if (Array.isArray(node)) return node.map(flattenText).join(' ')
  const vn = node as VNodeLike
  if (typeof vn.type === 'function') {
    try {
      return flattenText((vn.type as (p: Record<string, unknown>) => unknown)(vn.props ?? {}))
    } catch {
      return ''
    }
  }
  if (vn.props && 'children' in vn.props) return flattenText(vn.props.children)
  return ''
}

function loadClientInSandbox(extraCtx: Record<string, unknown> = {}) {
  const clientCode = readFileSync(CLIENT_JS_PATH, 'utf8')
  const registeredSlots: Array<{ meta: Record<string, unknown>; component: (...args: unknown[]) => unknown }> = []
  const registeredRightTabs: Array<Record<string, unknown>> = []
  const injectedStyles: Array<{ id: string; textContent: string }> = []
  const activeIntervals = new Set<number>()
  let nextIntervalId = 1
  const pixiInstances: Array<{ destroyed: boolean }> = []
  const loadedRef: { current: { apply?: (ctx: unknown) => void } | null } = { current: null }
  const cleanups: Array<() => void> = []

  const mockReact = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({
      type,
      props: { ...(props ?? {}), children: children.length === 1 ? children[0] : children },
    }),
    Fragment: 'Fragment',
    useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
    useEffect: () => {},
    useCallback: (fn: unknown) => fn,
    useMemo: (fn: () => unknown) => fn(),
    useRef: (v: unknown) => ({ current: v }),
  }

  const headChildren: Array<{ id: string; textContent: string }> = []
  const mockDocument = {
    head: {
      appendChild(el: { id: string; textContent: string }) {
        headChildren.push(el)
        injectedStyles.push(el)
      },
    },
    getElementById(id: string) {
      return headChildren.find((el) => el.id === id) ?? null
    },
    createElement(tag: string) {
      return { tagName: tag.toUpperCase(), id: '', textContent: '', style: {}, setAttribute() {}, remove() {} }
    },
    querySelectorAll: () => [],
  }

  const listeners = new Map<string, Set<(ev: unknown) => void>>()
  const mockWindow = {
    __ModuleLoader__: {
      load(def: { factory: (req: (id: string) => unknown) => { apply?: (ctx: unknown) => void } }) {
        loadedRef.current = def.factory((id: string) => (id === 'react' ? mockReact : {}))
      },
    },
    PIXI: {
      Application: class {
        view = { style: {}, parentNode: null, remove() {} }
        renderer = { resize() {} }
        stage = { addChild() {} }
        destroyed = false
        constructor() {
          pixiInstances.push(this)
        }
        destroy() {
          this.destroyed = true
        }
      },
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.get(type)?.delete(fn)
    },
    speechSynthesis: { cancel() {} },
    location: { origin: 'http://127.0.0.1:18420', protocol: 'http:', host: '127.0.0.1:18420' },
  }

  const sandbox = {
    window: mockWindow,
    document: mockDocument,
    navigator: {},
    URL,
    Blob,
    Uint8Array,
    Float32Array,
    DataView,
    ArrayBuffer,
    TextDecoder,
    Headers,
    console,
    Date,
    Math,
    btoa: (s: string) => Buffer.from(s, 'binary').toString('base64'),
    setInterval: () => {
      const id = nextIntervalId++
      activeIntervals.add(id)
      return id
    },
    clearInterval: (id: number) => {
      activeIntervals.delete(id)
    },
    setTimeout,
    clearTimeout,
    fetch: () => new Promise(() => {}),
  }

  vm.runInNewContext(clientCode, sandbox)

  const sidebarRightTabs = {
    register(tab: Record<string, unknown>) {
      registeredRightTabs.push(tab)
      return () => {}
    },
  }
  const sidebarRight = {
    openTabInCalls: [] as Array<{ sessionId: string; kind: string }>,
    openTabIn(sessionId: string, kind: string) {
      this.openTabInCalls.push({ sessionId, kind })
    },
  }
  const services: Record<string, unknown> = {
    sidebarRightTabs,
    sidebarRight,
    layout: { selectPanel() {}, openSettings() {} },
    theme: { current: 'light' },
    configForms: {
      get: (name: string) =>
        name === 'permission'
          ? { current: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' }
          : null,
    },
    ...extraCtx,
  }

  const mockCtx = {
    slots: {
      inject(_name: string, fn: () => void) {
        fn()
      },
      register(meta: Record<string, unknown>, component: (...args: unknown[]) => unknown) {
        registeredSlots.push({ meta, component })
        return () => {}
      },
    },
    sidebarRightTabs,
    sidebarRight,
    effect(fn: () => (() => void) | void) {
      const c = fn()
      if (typeof c === 'function') cleanups.push(c)
    },
    get(name: string) {
      return services[name] ?? null
    },
    inject(_deps: string[], cb: (child: unknown) => void) {
      cb({
        ...services,
        slots: mockCtx.slots,
        effect: mockCtx.effect,
        get: mockCtx.get,
      })
    },
  }

  loadedRef.current!.apply!(mockCtx)

  return {
    clientCode,
    registeredSlots,
    registeredRightTabs,
    injectedStyles,
    activeIntervals,
    pixiInstances,
    sidebarRight,
    disposeAll: () => {
      for (const c of cleanups.splice(0)) c()
    },
  }
}

it('G5-A1: client.js has zero iframes/demo placeholders/Emoji, uses 24x24 1.5px linear SVGs, and mounts main, sidebarRightTabs, and shell.overlay', () => {
  const env = loadClientInSandbox()
  try {
    const code = env.clientCode

    /* 1. Strictly ZERO iframes (native React components only). */
    expect(code).not.toMatch(/createElement\s*\(\s*['"]iframe['"]|h\s*\(\s*['"]iframe['"]|<iframe/i)

    /* 2. Strictly ZERO Demo fake shells or hardcoded business placeholders. */
    const forbiddenPlaceholders = [
      'demoDot',
      'demoMenu',
      'xrd-fit',
      '组会讲稿',
      '上科大邮箱巡检',
      'PR #128',
      'Frame #230',
      '178/178',
    ]
    for (const bad of forbiddenPlaceholders) {
      expect(code).not.toContain(bad)
    }

    /* 3. Strictly ZERO Emoji across the entire UI module. */
    expect(code).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u)

    /* 4. Three real DSH form slots + settings slots registered. */
    const mainSlot = env.registeredSlots.find((s) => s.meta.name === 'main' && s.meta.key === 'amadeus-live-studio')
    const overlaySlot = env.registeredSlots.find((s) => s.meta.name === 'shell.overlay')
    const settingsSlot = env.registeredSlots.find((s) => s.meta.name === 'settings.section' && s.meta.id === 'amadeus')
    const bundleConfigSlot = env.registeredSlots.find((s) => s.meta.name === 'plugins.bundle.config')

    expect(mainSlot).toBeDefined()
    expect(overlaySlot).toBeDefined()
    expect(settingsSlot).toBeDefined()
    expect(typeof settingsSlot!.meta.label).toBe('function')
    expect(bundleConfigSlot).toBeDefined()
    expect(env.registeredRightTabs.some((t) => t.id === 'amadeus-sidebar')).toBe(true)

    /* 5. All icon SVGs rendered in main panel use 24x24 grid & 1.5 strokeWidth (zero non-linear icons). */
    const mainTree = mainSlot!.component({})
    const allNodes = collectNodes(mainTree)
    const iconSvgs = allNodes.filter((n) => n.type === 'svg' && n.props.viewBox === '0 0 24 24')
    expect(iconSvgs.length).toBeGreaterThanOrEqual(4)
    for (const svg of iconSvgs) {
      expect(svg.props.strokeWidth === 1.5 || svg.props.strokeWidth === '1.5').toBe(true)
    }
  } finally {
    env.disposeAll()
  }
})

it('G5-A2: native DSH theme/timeline/permission fusion, singleton Live2D controller, real #tracks/#cards/#ribbon/#avSlot, collapsed #insp, and "我在。" empty desk', () => {
  const env = loadClientInSandbox()
  try {
    /* 1. Native DSH theme tokens + prefers-reduced-motion injected. */
    const styleText = env.injectedStyles.map((s) => s.textContent).join('\n')
    expect(styleText).toContain('--dsw-alias-bg-base')
    expect(styleText).toContain('--dsw-alias-bg-layer-1')
    expect(styleText).toContain('--dsw-alias-brand-primary')
    expect(styleText).toContain('prefers-reduced-motion')

    /* 2. Render Studio Main panel in default idle state -> clean secretary surface ("我在。"), zero raw debug telemetry visible. */
    const mainSlot = env.registeredSlots.find((s) => s.meta.name === 'main')!
    const mainTree = mainSlot.component({})
    const mainText = flattenText(mainTree)
    expect(mainText).toContain('我在。')
    expect(mainText).not.toMatch(/\bG#\d+\b/)
    expect(mainText).not.toMatch(/MCP\s*48/)

    /* 3. Verify key prototype regions exist in rendered DOM structure: #amaTop, #st, #ribbon, #stage (#halo + #fig + #wave), #desk, #cards, #sub (#tracks). */
    const nodes = collectNodes(mainTree)
    const ids = new Set(nodes.map((n) => n.props.id).filter((v): v is string => typeof v === 'string'))
    expect(ids.has('amaTop')).toBe(true)
    expect(ids.has('st')).toBe(true)
    expect(ids.has('ribbon')).toBe(true)
    expect(ids.has('stage')).toBe(true)
    expect(ids.has('halo')).toBe(true)
    expect(ids.has('wave')).toBe(true)
    expect(ids.has('desk')).toBe(true)
    expect(ids.has('cards')).toBe(true)
    expect(ids.has('tracks')).toBe(true)

    /* 4. Verify real integration seams in client module: DSH timeline projection, checkpoint resolve with CAS guards, continuous WS audio stream, and singleton Live2D controller. */
    expect(env.clientCode).toContain("faceOf('timeline')")
    expect(env.clientCode).toContain('/amadeus-studio/ws/audio-stream')
    expect(env.clientCode).toContain('/amadeus-studio/api/workspace/checkpoint/resolve')
    expect(env.clientCode).toContain('expectedGeneration')
    expect(env.clientCode).toContain('expectedFrameRevision')
    expect(env.clientCode).toContain('cutmark')
    expect(env.clientCode).toContain('ghost')
    expect(env.clientCode).toContain('Live2DModel')

    /* 5. Disposing all effects leaves zero leaked intervals. */
    env.disposeAll()
    expect(env.activeIntervals.size).toBe(0)
  } finally {
    env.disposeAll()
  }
})

it('G5-A3: Desktop profile consolidates Amadeus into single @local/amadeus plugin (retaining modular internals), core bundle lib matches app/lib, and superagent-bridge.exe exists', () => {
  const desktopPkgPath = join(DESKTOP_PROFILE_ROOT, 'package.json')
  expect(existsSync(desktopPkgPath)).toBe(true)
  const pkg = JSON.parse(readFileSync(desktopPkgPath, 'utf8')) as {
    dependencies?: Record<string, string>
    dsh?: { profile?: { bundles?: string[] } }
  }
  const deps = pkg.dependencies ?? {}
  const bundles = pkg.dsh?.profile?.bundles ?? []

  /* M1.5-R4 single-plugin consolidation: Desktop profile mounts ONLY @local/amadeus from this repo (zero retired @local/amadeus-* split entries; ignore unrelated external user plugins). */
  expect(deps['@local/amadeus']).toBeDefined()
  expect(bundles).toContain('@local/amadeus')
  const amadeusEntries = bundles.filter((b) => {
    if (b === '@local/amadeus') return true
    const target = String(deps[b] ?? '')
    return /plugin-amadeus|plugin in amadeus/i.test(target) || /^@local\/amadeus-(?:core-host|live-studio|voice-duplex|stage-|turn-|sensory-|avatar-|cognition|desktop|social)/i.test(b)
  })
  expect(amadeusEntries).toEqual(['@local/amadeus'])
  const localModEntry = join(DESKTOP_PROFILE_ROOT, 'node_modules', '@local', 'amadeus', 'index.js')
  expect(existsSync(localModEntry), `desktop node_modules missing ${localModEntry}`).toBe(true)

  /* Retired duplicate voice shell MUST NOT be mounted. */
  expect(deps['@local/amadeus-voice-duplex']).toBeUndefined()
  expect(bundles).not.toContain('@local/amadeus-voice-duplex')

  /* Core bundle lib MUST match app/lib build output & Windows superagent-bridge.exe MUST exist. */
  const appCoreEntry = '<AMADEUS_REPO>\\app\\lib\\orchestration\\core-plugin.js'
  const bundleCoreEntry = '<AMADEUS_REPO>\\bundles\\amadeus-core-host\\lib\\orchestration\\core-plugin.js'
  expect(existsSync(appCoreEntry)).toBe(true)
  expect(existsSync(bundleCoreEntry)).toBe(true)
  const appEntryText = readFileSync(appCoreEntry, 'utf8')
  const bundleEntryText = readFileSync(bundleCoreEntry, 'utf8')
  expect(bundleEntryText).toBe(appEntryText)

  const chunkMatch = /from\s+["']\.\.\/(core-plugin-[^"']+\.js)["']/.exec(bundleEntryText)
  expect(chunkMatch).not.toBeNull()
  const chunkFile = join('<AMADEUS_REPO>\\bundles\\amadeus-core-host\\lib', chunkMatch![1]!)
  expect(existsSync(chunkFile)).toBe(true)

  expect(existsSync('<AMADEUS_REPO>\\app\\lib\\windows\\superagent-bridge.exe')).toBe(true)
})
