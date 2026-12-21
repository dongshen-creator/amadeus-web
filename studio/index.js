/* DSH Host plugin entry for @local/amadeus-live-studio: mounts same-origin on DSH ctx.webServer (/amadeus-studio) and optionally listens on loopback. */
import { createStudioBridge, DEFAULT_PERSISTED_SETTINGS } from './studio-bridge.js'

export const name = 'amadeus-live-studio'

function normalizeStudioPluginConfig(input = {}) {
  const src = input && typeof input === 'object' ? input : {}
  return {
    ...src,
    autoListen: src.autoListen !== false,
    host: typeof src.host === 'string' && src.host.trim() ? src.host.trim() : (process.env.AMADEUS_STUDIO_HOST || '127.0.0.1'),
    port: typeof src.port === 'number' && Number.isFinite(src.port)
      ? src.port
      : (process.env.AMADEUS_STUDIO_PORT ? Number(process.env.AMADEUS_STUDIO_PORT) : 18420),
  }
}

/* Standard Schema v1 compatible Host Config (matches @deepseek-ai/cordis resolveConfig["~standard"].validate with zero external runtime imports). */
export const Config = Object.freeze({
  type: 'object',
  properties: Object.freeze({
    autoListen: Object.freeze({ type: 'boolean', default: true }),
    host: Object.freeze({ type: 'string', default: '127.0.0.1' }),
    port: Object.freeze({ type: 'number', default: 18420 }),
    settings: Object.freeze({
      type: 'object',
      default: DEFAULT_PERSISTED_SETTINGS,
    }),
  }),
  '~standard': Object.freeze({
    version: 1,
    vendor: 'amadeus',
    validate(value) {
      if (value !== undefined && value !== null && typeof value !== 'object') {
        return { issues: [{ message: 'amadeus-live-studio config must be an object' }] }
      }
      return { value: normalizeStudioPluginConfig(value ?? {}) }
    },
  }),
})

/* Track active prefix & upgrade route disposers per webServer instance and serialize async mount/close across HMR reloads. */
const activeRouteByWebServer = new WeakMap()
const activeUpgradeByWebServer = new WeakMap()
let lifecycleQueue = Promise.resolve()

function enqueueLifecycle(task) {
  const next = lifecycleQueue.then(task, task)
  lifecycleQueue = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

export function apply(ctx, config = {}) {
  const autoListen = config.autoListen !== false
  const host = typeof config.host === 'string' ? config.host : (process.env.AMADEUS_STUDIO_HOST || '127.0.0.1')
  const port = typeof config.port === 'number' ? config.port : (process.env.AMADEUS_STUDIO_PORT ? Number(process.env.AMADEUS_STUDIO_PORT) : 18420)

  ctx.inject(['amadeus'], (child) => {
    child.effect(() => {
      let disposed = false
      let bridge = null
      let disposeWebRoute = null
      let disposeUpgradeRoute = null
      let boundWebServer = null
      let injectedConfigEditor = child.get?.('configEditor') ?? null

      if (!injectedConfigEditor && typeof child.inject === 'function') {
        try {
          child.inject(['configEditor'], (ceChild) => {
            ceChild.effect(() => {
              injectedConfigEditor = ceChild.configEditor ?? ceChild.get?.('configEditor') ?? null
              return () => {
                injectedConfigEditor = null
              }
            })
          })
        } catch {
          /* ignore in minimal contexts */
        }
      }

      const detachWebRoute = () => {
        const ws = boundWebServer
        boundWebServer = null
        if (disposeWebRoute) {
          const fn = disposeWebRoute
          disposeWebRoute = null
          if (ws && activeRouteByWebServer.get(ws) === fn) {
            activeRouteByWebServer.delete(ws)
          }
          try {
            fn()
          } catch {
            /* ignore duplicate teardown */
          }
        }
        if (disposeUpgradeRoute) {
          const fn = disposeUpgradeRoute
          disposeUpgradeRoute = null
          if (ws && activeUpgradeByWebServer.get(ws) === fn) {
            activeUpgradeByWebServer.delete(ws)
          }
          try {
            fn()
          } catch {
            /* ignore duplicate teardown */
          }
        }
      }

      const attachToWebServer = (webServer, targetBridge) => {
        if (disposed || !webServer || typeof webServer.register !== 'function' || disposeWebRoute !== null) return
        const prevDisposer = activeRouteByWebServer.get(webServer)
        if (typeof prevDisposer === 'function') {
          activeRouteByWebServer.delete(webServer)
          try {
            prevDisposer()
          } catch {
            /* ignore stale disposer error */
          }
        }
        const registered = webServer.register({
          kind: 'prefix',
          path: '/amadeus-studio',
          handler: async (req, res) => {
            await targetBridge.handleRequest(req, res)
          },
        })
        let registeredUpgrade = null
        if (typeof webServer.registerUpgrade === 'function' && typeof targetBridge.handleUpgrade === 'function') {
          const prevUpgrade = activeUpgradeByWebServer.get(webServer)
          if (typeof prevUpgrade === 'function') {
            activeUpgradeByWebServer.delete(webServer)
            try {
              prevUpgrade()
            } catch {
              /* ignore */
            }
          }
          registeredUpgrade = webServer.registerUpgrade({
            path: '/amadeus-studio/ws/audio-stream',
            handler: (req, socket, head) => {
              targetBridge.handleUpgrade(req, socket, head)
            },
          })
        }
        if (disposed) {
          try {
            registered()
          } catch {
            /* ignore */
          }
          if (typeof registeredUpgrade === 'function') {
            try {
              registeredUpgrade()
            } catch {
              /* ignore */
            }
          }
          return
        }
        disposeWebRoute = registered
        disposeUpgradeRoute = registeredUpgrade
        boundWebServer = webServer
        activeRouteByWebServer.set(webServer, registered)
        if (typeof registeredUpgrade === 'function') {
          activeUpgradeByWebServer.set(webServer, registeredUpgrade)
        }
      }

      void enqueueLifecycle(async () => {
        if (disposed) return
        const created = await createStudioBridge({
          amadeus: child.amadeus,
          voiceControllerGetter: config.getVoiceController,
          avatarControllerGetter: config.getAvatarController,
          allowedSpeechClassifications: config.allowedSpeechClassifications,
          chatLedgerPath: config.chatLedgerPath,
          settingsPath: config.settingsPath,
          initialSettings: config.settings,
          configEditorGetter: () => injectedConfigEditor ?? child.get?.('configEditor') ?? null,
          configEntryId: typeof config.configEntryId === 'string' && config.configEntryId ? config.configEntryId : name,
          controlPlaneAdapter: config.controlPlaneAdapter,
          proactiveAggregateWindowMs: config.proactiveAggregateWindowMs,
          screenCaptureFn: config.screenCaptureFn,
          videoCaptureFn: config.videoCaptureFn,
        })
        if (disposed) {
          await created.close()
          return
        }
        bridge = created

        /* Mount same-origin inside DeepSeek Harness webServer whenever present. */
        const existingWebServer = child.get?.('webServer')
        if (existingWebServer) {
          attachToWebServer(existingWebServer, bridge)
        } else {
          child.inject(['webServer'], (wsChild) => {
            wsChild.effect(() => {
              if (!disposed && bridge) attachToWebServer(wsChild.webServer, bridge)
              return () => {
                detachWebRoute()
              }
            })
          })
        }

        /* Optional standalone loopback listener (used by local preview & integration tests). */
        if (autoListen) {
          try {
            const addr = await bridge.listen(port, host)
            if (disposed) {
              const toClose = bridge
              bridge = null
              detachWebRoute()
              await toClose.close()
              return
            }
            if (typeof config.onListening === 'function') {
              config.onListening(addr, bridge)
            }
          } catch (err) {
            /* If mounted inside DSH webServer and standalone port is already taken, stay healthy on same-origin /amadeus-studio. */
            if (!disposeWebRoute && typeof config.onError === 'function') config.onError(err)
          }
        } else if (typeof config.onReady === 'function') {
          config.onReady(bridge)
        }
      }).catch((err) => {
        if (typeof config.onError === 'function') config.onError(err)
      })

      return () => {
        disposed = true
        detachWebRoute()
        const toClose = bridge
        bridge = null
        if (toClose !== null) {
          void enqueueLifecycle(async () => {
            await toClose.close()
          })
        }
      }
    })
  })
}
