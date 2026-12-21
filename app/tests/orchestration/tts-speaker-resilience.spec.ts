import { readFileSync } from 'node:fs'
import { mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import AmadeusOrchestrationService from '../../src/orchestration/host-service.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const BUNDLE_CLIENT_PATH = resolve(REPO_ROOT, 'bundles/amadeus/client.js')
const STUDIO_CLIENT_PATH = '<AMADEUS_STUDIO_DIR>\\client.js'
const BRIDGE_URL = 'file:///D:/plugin%20in%20amadeus/amadeus-live-studio/studio-bridge.js'
const TTS_ENGINE_URL = 'file:///D:/plugin%20in%20amadeus/amadeus-stage-tts/tts-engine.js'

async function bootTtsBridge({
  streamImpl,
  oneshotImpl,
}: {
  streamImpl: (req: Record<string, unknown>) => Promise<Record<string, unknown>>
  oneshotImpl: (req: Record<string, unknown>) => Promise<Record<string, unknown>>
}) {
  const { createStudioBridge } = await import(BRIDGE_URL)
  const tmpDir = join(tmpdir(), `amadeus-tts-r15-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
  mkdirSync(tmpDir, { recursive: true })
  const root = new Context()
  root.plugin(AmadeusOrchestrationService, {})
  await new Promise((r) => setTimeout(r, 20))
  const amadeus = root.get('amadeus') as AmadeusOrchestrationService
  amadeus.registerRuntimeHandle('voice:stage-tts', {
    synthesizeAudioStream: streamImpl,
    synthesizeAudio: oneshotImpl,
  })
  const bridge = await createStudioBridge({
    amadeus,
    chatLedgerPath: join(tmpDir, 'chat.json'),
    settingsPath: join(tmpDir, 'settings.json'),
    knowledgeIndexPath: join(tmpDir, 'kb.json'),
    storedWorkPath: join(tmpDir, 'work.json'),
    enableBackgroundLoops: false,
    initialSettings: {
      ttsEnabled: true,
      ttsProvider: 'fish-audio',
      speechLanguage: 'zh',
    },
  })
  const addr = await bridge.listen(0, '127.0.0.1')
  return {
    base: `http://127.0.0.1:${addr.port}`,
    amadeus,
    async close() {
      await bridge.close()
      try {
        await (root as unknown as { dispose?: () => Promise<void> }).dispose?.()
      } catch {}
      rmSync(tmpDir, { recursive: true, force: true })
    },
  }
}

describe('Phase R-1.5: TTS / Speaker Full-Chain Resilience & Idempotency Lock Release', () => {
  it('TTS-R1: when /api/tts/stream fails (502 or 0-byte stream), fallback /api/tts with the SAME speechItemId MUST succeed with valid audio (NEVER false 204)', async () => {
    let streamCalls = 0
    let fallbackCalls = 0
    const ctx = await bootTtsBridge({
      streamImpl: async () => {
        streamCalls += 1
        if (streamCalls === 1) {
          return { ok: false, code: 'network-error', message: 'fetch failed' }
        }
        /* Second test case: stream claims ok but writes 0 bytes! */
        return { ok: true, deliveryMode: 'streaming', mimeType: 'audio/mpeg', bytesSent: 0, chunkCount: 0 }
      },
      oneshotImpl: async () => {
        fallbackCalls += 1
        return { ok: true, audioBuffer: Buffer.from('ID3_FAKE_MP3_BYTES_VALID_AUDIO'), mimeType: 'audio/mpeg' }
      },
    })
    try {
      /* Case 1: /api/tts/stream returns 502 -> fallback /api/tts with same speechItemId MUST return 200 + audio! */
      const payload1 = {
        text: '测试失败释放幂等锁。',
        utteranceId: 'utt-r15-1',
        index: 0,
        speechItemId: 'utt-r15-1:0',
        generation: 1,
        ttsConfig: { provider: 'fish-audio', apiKey: 'dummy' },
      }
      const r1 = await fetch(`${ctx.base}/api/tts/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload1),
      })
      expect(r1.status).toBe(502)

      const fb1 = await fetch(`${ctx.base}/api/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload1, triggerSource: 'fallback' }),
      })
      expect(fb1.status).toBe(200)
      const buf1 = Buffer.from(await fb1.arrayBuffer())
      expect(buf1.byteLength).toBeGreaterThan(10)
      expect(fallbackCalls).toBe(1)

      /* Case 2: /api/tts/stream writes 0 bytes -> fallback /api/tts with same speechItemId MUST STILL return 200 + audio! */
      const payload2 = {
        text: '测试空流释放幂等锁。',
        utteranceId: 'utt-r15-2',
        index: 0,
        speechItemId: 'utt-r15-2:0',
        generation: 1,
        ttsConfig: { provider: 'fish-audio', apiKey: 'dummy' },
      }
      const r2 = await fetch(`${ctx.base}/api/tts/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload2),
      })
      await r2.arrayBuffer()

      const fb2 = await fetch(`${ctx.base}/api/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload2, triggerSource: 'fallback' }),
      })
      expect(fb2.status).toBe(200)
      const buf2 = Buffer.from(await fb2.arrayBuffer())
      expect(buf2.byteLength).toBeGreaterThan(10)
      expect(fallbackCalls).toBe(2)
    } finally {
      await ctx.close()
    }
  })

  it('TTS-R2: once /api/tts/stream succeeds with audio bytes, duplicate /api/tts/stream and /api/tts with same speechItemId STILL return 204 DUPLICATE_SUPPRESSED (zero double-play)', async () => {
    let synthCount = 0
    const ctx = await bootTtsBridge({
      streamImpl: async (req) => {
        synthCount += 1
        const onStart = req.onStart as ((m: { deliveryMode: string; mimeType: string }) => void) | undefined
        const onChunk = req.onChunk as ((b: Buffer) => void) | undefined
        onStart?.({ deliveryMode: 'streaming', mimeType: 'audio/mpeg' })
        onChunk?.(Buffer.from('ID3_STREAMED_MP3_PAYLOAD'))
        return { ok: true, deliveryMode: 'streaming', mimeType: 'audio/mpeg', bytesSent: 24, chunkCount: 1 }
      },
      oneshotImpl: async () => {
        synthCount += 1
        return { ok: true, audioBuffer: Buffer.from('SHOULD_NOT_RUN'), mimeType: 'audio/mpeg' }
      },
    })
    try {
      const payload = {
        text: '测试成功锁住零双播。',
        utteranceId: 'utt-r15-dup',
        index: 0,
        speechItemId: 'utt-r15-dup:0',
        generation: 1,
        ttsConfig: { provider: 'fish-audio', apiKey: 'dummy' },
      }
      const okRes = await fetch(`${ctx.base}/api/tts/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      expect(okRes.status).toBe(200)
      expect((await okRes.arrayBuffer()).byteLength).toBe(24)

      /* Duplicate stream call MUST be blocked with 204 */
      const dupStream = await fetch(`${ctx.base}/api/tts/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      expect(dupStream.status).toBe(204)
      expect(dupStream.headers.get('x-amadeus-dedup-blocked')).toBe('1')

      /* Duplicate fallback /api/tts call MUST ALSO be blocked with 204 */
      const dupFallback = await fetch(`${ctx.base}/api/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...payload, triggerSource: 'fallback' }),
      })
      expect(dupFallback.status).toBe(204)
      expect(dupFallback.headers.get('x-amadeus-dedup-blocked')).toBe('1')
      expect(synthCount).toBe(1)
    } finally {
      await ctx.close()
    }
  })

  it('TTS-R3: tts-engine.js resolves proxy candidates and recovers via HTTP proxy when direct fetch fails with network error', async () => {
    const mod = await import(TTS_ENGINE_URL)
    expect(typeof mod.fetchViaHttpProxy).toBe('function')
    expect(typeof mod.resolveProxyCandidates).toBe('function')

    /* Spin up a real local mock HTTP proxy server that answers proxied HTTP TTS requests */
    let proxyHits = 0
    const proxyServer = createServer((req, res) => {
      proxyHits += 1
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' })
      res.end(Buffer.from('ID3_PROXY_RECOVERED_MP3_AUDIO'))
    })
    await new Promise<void>((r) => proxyServer.listen(0, '127.0.0.1', () => r()))
    const proxyPort = (proxyServer.address() as { port: number }).port
    const prevHttps = process.env.HTTPS_PROXY
    const prevHttp = process.env.HTTP_PROXY
    try {
      process.env.HTTP_PROXY = `http://127.0.0.1:${proxyPort}`
      process.env.HTTPS_PROXY = `http://127.0.0.1:${proxyPort}`
      const cands = mod.resolveProxyCandidates() as string[]
      expect(cands.some((c: string) => c.includes(`127.0.0.1:${proxyPort}`))).toBe(true)

      const proxyRes = await mod.fetchViaHttpProxy(
        'http://unreachable.invalid/v1/tts',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer dummy' },
          body: JSON.stringify({ text: 'hello' }),
        },
        `http://127.0.0.1:${proxyPort}`,
      )
      expect(proxyRes.ok).toBe(true)
      expect(proxyRes.status).toBe(200)
      const bodyBuf = Buffer.from(await proxyRes.arrayBuffer())
      expect(bodyBuf.toString('utf8')).toBe('ID3_PROXY_RECOVERED_MP3_AUDIO')
      expect(proxyHits).toBe(1)
    } finally {
      if (prevHttps === undefined) delete process.env.HTTPS_PROXY
      else process.env.HTTPS_PROXY = prevHttps
      if (prevHttp === undefined) delete process.env.HTTP_PROXY
      else process.env.HTTP_PROXY = prevHttp
      await new Promise<void>((r) => proxyServer.close(() => r()))
    }
  })

  it('TTS-R4: both client.js copies stay synced, forward speechItemId/triggerSource to TTS endpoints, and assign per-clause speechItemId on multi-sentence proactive_speech', () => {
    const bundleSrc = readFileSync(BUNDLE_CLIENT_PATH, 'utf8')
    const studioSrc = readFileSync(STUDIO_CLIENT_PATH, 'utf8')
    /* Both copies differ ONLY by package id */
    expect(bundleSrc.replaceAll("'@local/amadeus'", "'@local/amadeus-live-studio'")).toBe(studioSrc)
    /* prefetchTtsItem forwards speechItemId & triggerSource (with fallback override on /api/tts) */
    expect(bundleSrc).toContain('speechItemId: item.speechItemId || undefined')
    expect(bundleSrc).toContain("fetchOnce('/amadeus-studio/api/tts', 'fallback')")
    /* Multi-sentence proactive_speech MUST compute per-clause speechItemId instead of reusing single d.speechItemId */
    expect(bundleSrc).not.toContain('speechItemId: d.speechItemId || undefined,\n                        triggerSource: \'proactive\'')
    expect(bundleSrc).toContain('d.clauses[idx].speechItemId')
  })
})
