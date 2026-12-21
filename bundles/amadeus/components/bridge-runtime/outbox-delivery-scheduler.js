/* Spec 026 · G3 (IR-3): Event-Driven Durable Outbox Delivery Scheduler.
 * Completely decoupled from RuntimeWatchdog's 12-recovery health cap:
 * normal Outbox draining is driven by:
 *   1. enqueue events (notifyEnqueued)
 *   2. precise nextRetryAt timer (scheduleNextRetry)
 *   3. user-idle transitions (notifyUserIdle)
 *   4. client reconnect (notifyReconnected)
 *   5. boot reconciliation (notifyBootReconciled)
 * RuntimeWatchdog remains strictly an anomaly supervisor and never drives normal delivery. */

export function createOutboxDeliveryScheduler({
  store,
  drainFn = null,
  deliverItem = null,
  isBusy = () => false,
  onAfterDrain = null,
  now = () => Date.now(),
  minTimerDelayMs = 20,
  busyRetryMs = 1500,
  maxTimerDelayMs = 60_000,
  enqueueDebounceMs = 0,
  autoSubscribe = true,
} = {}) {
  let disposed = false
  let inFlight = false
  let rerunRequested = false
  let retryTimer = null
  let enqueueDebounceTimer = null
  let totalDrains = 0
  let lastDrainAt = null
  let lastDeliveredCount = 0

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const clearEnqueueDebounce = () => {
    if (enqueueDebounceTimer !== null) {
      clearTimeout(enqueueDebounceTimer)
      enqueueDebounceTimer = null
    }
  }

  const scheduleNextRetry = (fromBusy = false) => {
    clearRetryTimer()
    if (disposed || !store) return
    const nextDueAt =
      typeof store.getNextOutboxDueAt === 'function'
        ? store.getNextOutboxDueAt()
        : (() => {
            const pending = typeof store.listOutbox === 'function' ? store.listOutbox({ status: 'pending' }) : []
            if (!pending || pending.length === 0) return null
            return pending.reduce((min, it) => Math.min(min, Number(it.nextRetryAt) || 0), Infinity)
          })()
    if (nextDueAt === null || !Number.isFinite(nextDueAt)) return
    const cur = now()
    /* Prevent 50Hz busy-spin while human is busy: wait calmly (busyRetryMs) for notifyUserIdle()! */
    const floorMs = fromBusy ? Math.max(minTimerDelayMs, busyRetryMs) : minTimerDelayMs
    const rawDelay = Math.max(floorMs, nextDueAt - cur)
    const delayMs = Math.min(maxTimerDelayMs, rawDelay)
    retryTimer = setTimeout(() => {
      retryTimer = null
      void triggerDrain('retry-timer').catch(() => {})
    }, delayMs)
    if (retryTimer && typeof retryTimer.unref === 'function') retryTimer.unref()
  }

  const triggerDrain = async (reason = 'manual') => {
    if (disposed) return { attempted: 0, delivered: 0, failed: 0, deferred: 0, deadLettered: 0, skipped: 'disposed' }
    if (isBusy()) {
      scheduleNextRetry(true)
      return { attempted: 0, delivered: 0, failed: 0, deferred: 1, deadLettered: 0, skipped: 'busy' }
    }
    if (inFlight) {
      rerunRequested = true
      return { attempted: 0, delivered: 0, failed: 0, deferred: 0, deadLettered: 0, skipped: 'in-flight' }
    }
    inFlight = true
    try {
      const ts = now()
      let res
      if (typeof drainFn === 'function') {
        res = await drainFn(ts, reason)
      } else if (store && typeof store.drainOutbox === 'function' && typeof deliverItem === 'function') {
        res = await store.drainOutbox((item) => deliverItem(item), ts)
      } else {
        res = { attempted: 0, delivered: 0, failed: 0, deferred: 0, deadLettered: 0 }
      }
      totalDrains += 1
      lastDrainAt = ts
      lastDeliveredCount = Number(res?.delivered || 0)
      if (typeof onAfterDrain === 'function') {
        try {
          onAfterDrain(res, reason)
        } catch {}
      }
      return res
    } finally {
      inFlight = false
      if (!disposed) {
        if (rerunRequested) {
          rerunRequested = false
          queueMicrotask(() => {
            void triggerDrain('rerun').catch(() => {})
          })
        } else {
          scheduleNextRetry(false)
        }
      }
    }
  }

  const scheduleEnqueuedDrain = (reason = 'enqueue-hook') => {
    if (disposed) return
    if (enqueueDebounceMs > 0) {
      clearEnqueueDebounce()
      enqueueDebounceTimer = setTimeout(() => {
        enqueueDebounceTimer = null
        void triggerDrain(reason).catch(() => {})
      }, enqueueDebounceMs)
      if (enqueueDebounceTimer && typeof enqueueDebounceTimer.unref === 'function') enqueueDebounceTimer.unref()
      return
    }
    queueMicrotask(() => {
      void triggerDrain(reason).catch(() => {})
    })
  }

  const unsubscribeEnqueue =
    autoSubscribe && store && typeof store.onOutboxEnqueued === 'function'
      ? store.onOutboxEnqueued(() => {
          scheduleEnqueuedDrain('enqueue-hook')
        })
      : () => {}

  return {
    notifyEnqueued() {
      scheduleEnqueuedDrain('enqueued')
    },
    notifyUserIdle() {
      if (disposed || !autoSubscribe) return
      queueMicrotask(() => {
        void triggerDrain('user-idle').catch(() => {})
      })
    },
    notifyReconnected() {
      if (disposed || !autoSubscribe) return
      queueMicrotask(() => {
        void triggerDrain('reconnected').catch(() => {})
      })
    },
    notifyBootReconciled() {
      if (disposed) return
      queueMicrotask(() => {
        void triggerDrain('boot-reconciled').catch(() => {})
      })
    },
    drainNow: (reason = 'explicit') => triggerDrain(reason),
    getMetrics() {
      return {
        inFlight,
        totalDrains,
        lastDrainAt,
        lastDeliveredCount,
        timerArmed: retryTimer !== null || enqueueDebounceTimer !== null,
      }
    },
    dispose() {
      disposed = true
      clearRetryTimer()
      clearEnqueueDebounce()
      try {
        unsubscribeEnqueue()
      } catch {}
    },
  }
}
