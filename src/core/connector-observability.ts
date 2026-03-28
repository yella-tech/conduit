import type { DurationHistogram, DurationStats } from '@yellatech/engine'

const DURATION_BOUNDS_MS = [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000] as const
const HISTOGRAM_KEYS = ['le10ms', 'le50ms', 'le100ms', 'le250ms', 'le500ms', 'le1000ms', 'le2500ms', 'le5000ms', 'le10000ms', 'gt10000ms'] as const

/** Default rollup bucket size: 5 minutes. */
export const CONNECTOR_OBSERVABILITY_BASE_BUCKET_MS = 5 * 60_000
const DEFAULT_OBSERVABILITY_WINDOW_MS = 24 * 60 * 60_000
const DEFAULT_ERROR_LIMIT = 20
const DEFAULT_FLUSH_INTERVAL_MS = 10_000

/** Runtime status of a connector, tracked in the observability system. */
export type ConnectorRuntimeStatus = 'starting' | 'healthy' | 'degraded' | 'reconnecting' | 'stopped' | 'errored'

/** Discriminated union of all connector lifecycle, method, and error events. Discriminant: `type`. */
export type ConnectorEvent =
  | { type: 'connector:start'; connector: string; durationMs: number }
  | { type: 'connector:stop'; connector: string; durationMs: number }
  | { type: 'connector:reconnect'; connector: string; durationMs: number }
  | { type: 'connector:status'; connector: string; status: ConnectorRuntimeStatus; message?: string | null }
  | { type: 'connector:event'; connector: string; event: string }
  | { type: 'connector:method:start'; connector: string; method: string }
  | { type: 'connector:method:success'; connector: string; method: string; durationMs: number }
  | { type: 'connector:method:error'; connector: string; method: string; error: string; durationMs: number }
  | { type: 'connector:error'; connector: string; phase: 'setup' | 'start' | 'stop' | 'emit' | 'reconnect'; error: string; event?: string; message?: string | null }
  | { type: 'connector:internal:error'; connector?: string; error: unknown; context: string }

/** Current status and timestamps for a connector, persisted in the database. */
export type ConnectorStatusRecord = {
  connectorName: string
  status: ConnectorRuntimeStatus
  lastSeenAt: number | null
  lastStartedAt: number | null
  lastStoppedAt: number | null
  lastEventAt: number | null
  lastMethodAt: number | null
  lastErrorAt: number | null
  lastErrorMessage: string | null
  consecutiveFailures: number
}

/** A recorded error from a connector (lifecycle, method, or internal). */
export type ConnectorObservabilityError = {
  id: number
  connectorName: string
  kind: 'lifecycle' | 'method' | 'internal'
  phase: string | null
  methodName: string | null
  eventName: string | null
  createdAt: number
  message: string
}

/** Query parameters for fetching a connector's observability report. */
export type ConnectorObservabilityQuery = {
  from?: number
  to?: number
  bucketMs?: number
  errorLimit?: number
}

/** A single time bucket of aggregated connector metrics. */
export type ConnectorObservabilityBucket = {
  bucketStart: number
  bucketSizeMs: number
  events: {
    emitted: number
  }
  methods: {
    calls: number
    succeeded: number
    failed: number
    successRate: number | null
    duration: DurationStats
  }
  lifecycle: {
    started: number
    stopped: number
    reconnected: number
    errors: number
    internalErrors: number
  }
}

/** Aggregated summary across all buckets in the query window. */
export type ConnectorObservabilitySummary = {
  status: ConnectorStatusRecord | null
  events: ConnectorObservabilityBucket['events']
  methods: ConnectorObservabilityBucket['methods']
  lifecycle: ConnectorObservabilityBucket['lifecycle'] & {
    recentErrorCount: number
  }
}

/** Full observability report for a connector: status, summary, time-bucketed metrics, and recent errors. */
export type ConnectorObservabilityReport = {
  connectorName: string
  from: number
  to: number
  bucketSizeMs: number
  status: ConnectorStatusRecord | null
  summary: ConnectorObservabilitySummary
  buckets: ConnectorObservabilityBucket[]
  recentErrors: ConnectorObservabilityError[]
}

/** Raw rollup record stored/queried from the database. Internal representation of a time bucket. */
export type ConnectorRollupRecord = {
  connectorName: string
  bucketStart: number
  bucketSizeMs: number
  eventEmittedCount: number
  methodSuccessCount: number
  methodFailureCount: number
  startedCount: number
  stoppedCount: number
  reconnectCount: number
  lifecycleErrorCount: number
  internalErrorCount: number
  methodDurationSumMs: number
  methodDurationCount: number
  methodDurationMinMs: number | null
  methodDurationMaxMs: number | null
  methodDurationHistogram: DurationHistogram
}

/** Storage interface for connector observability data. Implemented by {@link ConduitDb} and the in-memory store. */
export interface ConnectorObservabilityStore {
  listConnectorStatuses(): ConnectorStatusRecord[]
  getConnectorStatus(connectorName: string): ConnectorStatusRecord | null
  setConnectorStatus(status: ConnectorStatusRecord): void
  upsertConnectorRollups(rows: ConnectorRollupRecord[]): void
  listConnectorRollups(connectorName: string, from: number, to: number): ConnectorRollupRecord[]
  insertConnectorError(error: Omit<ConnectorObservabilityError, 'id'>): void
  listConnectorErrors(connectorName: string, from: number, to: number, limit: number): ConnectorObservabilityError[]
}

function emptyHistogram(): DurationHistogram {
  return {
    le10ms: 0,
    le50ms: 0,
    le100ms: 0,
    le250ms: 0,
    le500ms: 0,
    le1000ms: 0,
    le2500ms: 0,
    le5000ms: 0,
    le10000ms: 0,
    gt10000ms: 0,
  }
}

function cloneHistogram(histogram: DurationHistogram): DurationHistogram {
  return { ...histogram }
}

function cloneRollup(row: ConnectorRollupRecord): ConnectorRollupRecord {
  return {
    ...row,
    methodDurationHistogram: cloneHistogram(row.methodDurationHistogram),
  }
}

function emptyRollup(connectorName: string, bucketStart: number, bucketSizeMs: number): ConnectorRollupRecord {
  return {
    connectorName,
    bucketStart,
    bucketSizeMs,
    eventEmittedCount: 0,
    methodSuccessCount: 0,
    methodFailureCount: 0,
    startedCount: 0,
    stoppedCount: 0,
    reconnectCount: 0,
    lifecycleErrorCount: 0,
    internalErrorCount: 0,
    methodDurationSumMs: 0,
    methodDurationCount: 0,
    methodDurationMinMs: null,
    methodDurationMaxMs: null,
    methodDurationHistogram: emptyHistogram(),
  }
}

function mergeMin(current: number | null, next: number | null): number | null {
  if (current === null) return next
  if (next === null) return current
  return Math.min(current, next)
}

function mergeMax(current: number | null, next: number | null): number | null {
  if (current === null) return next
  if (next === null) return current
  return Math.max(current, next)
}

function mergeHistogram(target: DurationHistogram, source: DurationHistogram): void {
  for (const key of HISTOGRAM_KEYS) {
    target[key] += source[key]
  }
}

function mergeRollup(target: ConnectorRollupRecord, source: ConnectorRollupRecord): void {
  target.eventEmittedCount += source.eventEmittedCount
  target.methodSuccessCount += source.methodSuccessCount
  target.methodFailureCount += source.methodFailureCount
  target.startedCount += source.startedCount
  target.stoppedCount += source.stoppedCount
  target.reconnectCount += source.reconnectCount
  target.lifecycleErrorCount += source.lifecycleErrorCount
  target.internalErrorCount += source.internalErrorCount
  target.methodDurationSumMs += source.methodDurationSumMs
  target.methodDurationCount += source.methodDurationCount
  target.methodDurationMinMs = mergeMin(target.methodDurationMinMs, source.methodDurationMinMs)
  target.methodDurationMaxMs = mergeMax(target.methodDurationMaxMs, source.methodDurationMaxMs)
  mergeHistogram(target.methodDurationHistogram, source.methodDurationHistogram)
}

function bucketStartFor(timestamp: number, bucketSizeMs: number): number {
  return Math.floor(timestamp / bucketSizeMs) * bucketSizeMs
}

function backfillEmptyBuckets(connectorName: string, buckets: Map<number, ConnectorRollupRecord>, from: number, to: number, bucketSizeMs: number): Map<number, ConnectorRollupRecord> {
  const filled = new Map(buckets)
  for (let bucketStart = bucketStartFor(from, bucketSizeMs); bucketStart <= bucketStartFor(to, bucketSizeMs); bucketStart += bucketSizeMs) {
    if (!filled.has(bucketStart)) {
      filled.set(bucketStart, emptyRollup(connectorName, bucketStart, bucketSizeMs))
    }
  }
  return filled
}

function stringifyError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function observeDuration(histogram: DurationHistogram, durationMs: number): void {
  if (durationMs <= DURATION_BOUNDS_MS[0]) histogram.le10ms++
  else if (durationMs <= DURATION_BOUNDS_MS[1]) histogram.le50ms++
  else if (durationMs <= DURATION_BOUNDS_MS[2]) histogram.le100ms++
  else if (durationMs <= DURATION_BOUNDS_MS[3]) histogram.le250ms++
  else if (durationMs <= DURATION_BOUNDS_MS[4]) histogram.le500ms++
  else if (durationMs <= DURATION_BOUNDS_MS[5]) histogram.le1000ms++
  else if (durationMs <= DURATION_BOUNDS_MS[6]) histogram.le2500ms++
  else if (durationMs <= DURATION_BOUNDS_MS[7]) histogram.le5000ms++
  else if (durationMs <= DURATION_BOUNDS_MS[8]) histogram.le10000ms++
  else histogram.gt10000ms++
}

function addMethodDuration(row: ConnectorRollupRecord, durationMs: number): void {
  row.methodDurationSumMs += durationMs
  row.methodDurationCount++
  row.methodDurationMinMs = row.methodDurationMinMs === null ? durationMs : Math.min(row.methodDurationMinMs, durationMs)
  row.methodDurationMaxMs = row.methodDurationMaxMs === null ? durationMs : Math.max(row.methodDurationMaxMs, durationMs)
  observeDuration(row.methodDurationHistogram, durationMs)
}

function percentileFromHistogram(histogram: DurationHistogram, percentile: number): number | null {
  const total = HISTOGRAM_KEYS.reduce((count, key) => count + histogram[key], 0)
  if (total === 0) return null
  const target = Math.max(1, Math.ceil(total * percentile))
  let cumulative = 0
  for (let i = 0; i < HISTOGRAM_KEYS.length; i++) {
    cumulative += histogram[HISTOGRAM_KEYS[i]]
    if (cumulative >= target) {
      return i < DURATION_BOUNDS_MS.length ? DURATION_BOUNDS_MS[i] : DURATION_BOUNDS_MS[DURATION_BOUNDS_MS.length - 1]
    }
  }
  return DURATION_BOUNDS_MS[DURATION_BOUNDS_MS.length - 1]
}

function buildDurationStats(sumMs: number, count: number, minMs: number | null, maxMs: number | null, histogram: DurationHistogram): DurationStats {
  return {
    count,
    sumMs,
    minMs,
    maxMs,
    avgMs: count > 0 ? sumMs / count : null,
    p50Ms: percentileFromHistogram(histogram, 0.5),
    p95Ms: percentileFromHistogram(histogram, 0.95),
    histogram: cloneHistogram(histogram),
  }
}

function successRate(successes: number, failures: number): number | null {
  const total = successes + failures
  return total > 0 ? successes / total : null
}

function toPublicBucket(row: ConnectorRollupRecord): ConnectorObservabilityBucket {
  return {
    bucketStart: row.bucketStart,
    bucketSizeMs: row.bucketSizeMs,
    events: {
      emitted: row.eventEmittedCount,
    },
    methods: {
      calls: row.methodSuccessCount + row.methodFailureCount,
      succeeded: row.methodSuccessCount,
      failed: row.methodFailureCount,
      successRate: successRate(row.methodSuccessCount, row.methodFailureCount),
      duration: buildDurationStats(row.methodDurationSumMs, row.methodDurationCount, row.methodDurationMinMs, row.methodDurationMaxMs, row.methodDurationHistogram),
    },
    lifecycle: {
      started: row.startedCount,
      stopped: row.stoppedCount,
      reconnected: row.reconnectCount,
      errors: row.lifecycleErrorCount,
      internalErrors: row.internalErrorCount,
    },
  }
}

function summarizeBuckets(connectorName: string, buckets: ConnectorObservabilityBucket[], status: ConnectorStatusRecord | null, recentErrorCount: number): ConnectorObservabilitySummary {
  const aggregate = emptyRollup(connectorName, 0, 0)
  for (const bucket of buckets) {
    mergeRollup(aggregate, {
      connectorName,
      bucketStart: 0,
      bucketSizeMs: 0,
      eventEmittedCount: bucket.events.emitted,
      methodSuccessCount: bucket.methods.succeeded,
      methodFailureCount: bucket.methods.failed,
      startedCount: bucket.lifecycle.started,
      stoppedCount: bucket.lifecycle.stopped,
      reconnectCount: bucket.lifecycle.reconnected,
      lifecycleErrorCount: bucket.lifecycle.errors,
      internalErrorCount: bucket.lifecycle.internalErrors,
      methodDurationSumMs: bucket.methods.duration.sumMs,
      methodDurationCount: bucket.methods.duration.count,
      methodDurationMinMs: bucket.methods.duration.minMs,
      methodDurationMaxMs: bucket.methods.duration.maxMs,
      methodDurationHistogram: cloneHistogram(bucket.methods.duration.histogram),
    })
  }

  return {
    status,
    events: {
      emitted: aggregate.eventEmittedCount,
    },
    methods: {
      calls: aggregate.methodSuccessCount + aggregate.methodFailureCount,
      succeeded: aggregate.methodSuccessCount,
      failed: aggregate.methodFailureCount,
      successRate: successRate(aggregate.methodSuccessCount, aggregate.methodFailureCount),
      duration: buildDurationStats(aggregate.methodDurationSumMs, aggregate.methodDurationCount, aggregate.methodDurationMinMs, aggregate.methodDurationMaxMs, aggregate.methodDurationHistogram),
    },
    lifecycle: {
      started: aggregate.startedCount,
      stopped: aggregate.stoppedCount,
      reconnected: aggregate.reconnectCount,
      errors: aggregate.lifecycleErrorCount,
      internalErrors: aggregate.internalErrorCount,
      recentErrorCount,
    },
  }
}

/** Create an in-memory observability store (used when no database is configured). */
export function createMemoryConnectorObservabilityStore(): ConnectorObservabilityStore {
  const statuses = new Map<string, ConnectorStatusRecord>()
  const rollups = new Map<string, ConnectorRollupRecord>()
  const errors: ConnectorObservabilityError[] = []
  let nextErrorId = 1

  return {
    listConnectorStatuses() {
      return Array.from(statuses.values()).map((status) => ({ ...status }))
    },

    getConnectorStatus(connectorName) {
      const status = statuses.get(connectorName)
      return status ? { ...status } : null
    },

    setConnectorStatus(status) {
      statuses.set(status.connectorName, { ...status })
    },

    upsertConnectorRollups(rows) {
      for (const row of rows) {
        const key = `${row.connectorName}:${row.bucketSizeMs}:${row.bucketStart}`
        const existing = rollups.get(key)
        if (!existing) {
          rollups.set(key, cloneRollup(row))
          continue
        }
        mergeRollup(existing, row)
      }
    },

    listConnectorRollups(connectorName, from, to) {
      return Array.from(rollups.values())
        .filter((row) => row.connectorName === connectorName && row.bucketStart >= from && row.bucketStart <= to)
        .sort((a, b) => a.bucketStart - b.bucketStart)
        .map(cloneRollup)
    },

    insertConnectorError(error) {
      errors.push({ ...error, id: nextErrorId++ })
    },

    listConnectorErrors(connectorName, from, to, limit) {
      return errors
        .filter((error) => error.connectorName === connectorName && error.createdAt >= from && error.createdAt <= to)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit)
        .map((error) => ({ ...error }))
    },
  }
}

function createEmptyStatus(connectorName: string): ConnectorStatusRecord {
  return {
    connectorName,
    status: 'stopped',
    lastSeenAt: null,
    lastStartedAt: null,
    lastStoppedAt: null,
    lastEventAt: null,
    lastMethodAt: null,
    lastErrorAt: null,
    lastErrorMessage: null,
    consecutiveFailures: 0,
  }
}

/**
 * Create an observability recorder that processes {@link ConnectorEvent}s,
 * maintains in-memory rollups, and periodically flushes to the backing store.
 *
 * @param opts.store - Backing store (database or in-memory).
 * @param opts.baseBucketMs - Rollup bucket size in ms (default: 5 minutes).
 * @param opts.flushIntervalMs - How often to flush pending rollups (default: 10 seconds).
 */
export function createConnectorObservabilityRecorder(opts: { store: ConnectorObservabilityStore; baseBucketMs?: number; flushIntervalMs?: number }) {
  const baseBucketMs = opts.baseBucketMs ?? CONNECTOR_OBSERVABILITY_BASE_BUCKET_MS
  const flushIntervalMs = opts.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS
  const pending = new Map<string, ConnectorRollupRecord>()
  const statusCache = new Map<string, ConnectorStatusRecord>()

  const flushTimer = setInterval(() => {
    flush()
  }, flushIntervalMs)
  flushTimer.unref?.()

  function ensurePending(connectorName: string, timestamp: number): ConnectorRollupRecord {
    const bucketStart = bucketStartFor(timestamp, baseBucketMs)
    const key = `${connectorName}:${bucketStart}`
    const existing = pending.get(key)
    if (existing) return existing
    const next = emptyRollup(connectorName, bucketStart, baseBucketMs)
    pending.set(key, next)
    return next
  }

  function loadStatus(connectorName: string): ConnectorStatusRecord {
    const cached = statusCache.get(connectorName)
    if (cached) return { ...cached }
    const status = opts.store.getConnectorStatus(connectorName) ?? createEmptyStatus(connectorName)
    statusCache.set(connectorName, status)
    return { ...status }
  }

  function persistStatus(status: ConnectorStatusRecord): void {
    statusCache.set(status.connectorName, { ...status })
    opts.store.setConnectorStatus(status)
  }

  function insertError(error: Omit<ConnectorObservabilityError, 'id'>): void {
    opts.store.insertConnectorError(error)
  }

  function record(event: ConnectorEvent): void {
    const timestamp = Date.now()

    switch (event.type) {
      case 'connector:status': {
        const status = loadStatus(event.connector)
        status.status = event.status
        status.lastSeenAt = timestamp
        if (event.status === 'healthy') status.consecutiveFailures = 0
        if (event.status === 'errored' && event.message) {
          status.lastErrorAt = timestamp
          status.lastErrorMessage = event.message
        }
        persistStatus(status)
        return
      }

      case 'connector:start': {
        const row = ensurePending(event.connector, timestamp)
        row.startedCount++
        const status = loadStatus(event.connector)
        status.status = 'healthy'
        status.lastSeenAt = timestamp
        status.lastStartedAt = timestamp
        status.consecutiveFailures = 0
        persistStatus(status)
        return
      }

      case 'connector:stop': {
        const row = ensurePending(event.connector, timestamp)
        row.stoppedCount++
        const status = loadStatus(event.connector)
        status.status = 'stopped'
        status.lastSeenAt = timestamp
        status.lastStoppedAt = timestamp
        persistStatus(status)
        return
      }

      case 'connector:reconnect': {
        const row = ensurePending(event.connector, timestamp)
        row.reconnectCount++
        const status = loadStatus(event.connector)
        status.status = 'healthy'
        status.lastSeenAt = timestamp
        status.lastStartedAt = timestamp
        status.consecutiveFailures = 0
        persistStatus(status)
        return
      }

      case 'connector:event': {
        const row = ensurePending(event.connector, timestamp)
        row.eventEmittedCount++
        const status = loadStatus(event.connector)
        status.lastSeenAt = timestamp
        status.lastEventAt = timestamp
        persistStatus(status)
        return
      }

      case 'connector:method:start': {
        const status = loadStatus(event.connector)
        status.lastSeenAt = timestamp
        status.lastMethodAt = timestamp
        persistStatus(status)
        return
      }

      case 'connector:method:success': {
        const row = ensurePending(event.connector, timestamp)
        row.methodSuccessCount++
        addMethodDuration(row, event.durationMs)
        const status = loadStatus(event.connector)
        status.status = 'healthy'
        status.lastSeenAt = timestamp
        status.lastMethodAt = timestamp
        status.consecutiveFailures = 0
        persistStatus(status)
        return
      }

      case 'connector:method:error': {
        const row = ensurePending(event.connector, timestamp)
        row.methodFailureCount++
        addMethodDuration(row, event.durationMs)
        const status = loadStatus(event.connector)
        status.status = 'degraded'
        status.lastSeenAt = timestamp
        status.lastMethodAt = timestamp
        status.lastErrorAt = timestamp
        status.lastErrorMessage = event.error
        status.consecutiveFailures += 1
        persistStatus(status)
        insertError({
          connectorName: event.connector,
          kind: 'method',
          phase: null,
          methodName: event.method,
          eventName: null,
          createdAt: timestamp,
          message: event.error,
        })
        return
      }

      case 'connector:error': {
        const row = ensurePending(event.connector, timestamp)
        row.lifecycleErrorCount++
        const status = loadStatus(event.connector)
        status.status = 'errored'
        status.lastSeenAt = timestamp
        status.lastErrorAt = timestamp
        status.lastErrorMessage = event.error
        status.consecutiveFailures += 1
        persistStatus(status)
        insertError({
          connectorName: event.connector,
          kind: 'lifecycle',
          phase: event.phase,
          methodName: null,
          eventName: event.event ?? null,
          createdAt: timestamp,
          message: event.error,
        })
        return
      }

      case 'connector:internal:error': {
        if (!event.connector) return
        const row = ensurePending(event.connector, timestamp)
        row.internalErrorCount++
        const status = loadStatus(event.connector)
        status.lastSeenAt = timestamp
        status.lastErrorAt = timestamp
        status.lastErrorMessage = stringifyError(event.error)
        persistStatus(status)
        insertError({
          connectorName: event.connector,
          kind: 'internal',
          phase: event.context,
          methodName: null,
          eventName: null,
          createdAt: timestamp,
          message: stringifyError(event.error),
        })
      }
    }
  }

  function flush(): void {
    if (pending.size === 0) return
    const rows = Array.from(pending.values()).map(cloneRollup)
    pending.clear()
    opts.store.upsertConnectorRollups(rows)
  }

  function listStatuses(): ConnectorStatusRecord[] {
    const storeStatuses = opts.store.listConnectorStatuses()
    const merged = new Map(storeStatuses.map((status) => [status.connectorName, status]))
    for (const [name, status] of statusCache) {
      merged.set(name, { ...status })
    }
    return Array.from(merged.values()).sort((a, b) => a.connectorName.localeCompare(b.connectorName))
  }

  function getReport(connectorName: string, query: ConnectorObservabilityQuery = {}): ConnectorObservabilityReport {
    const to = query.to ?? Date.now()
    const from = query.from ?? Math.max(0, to - DEFAULT_OBSERVABILITY_WINDOW_MS)
    const bucketSizeMs = query.bucketMs ?? baseBucketMs
    const errorLimit = query.errorLimit ?? DEFAULT_ERROR_LIMIT

    const baseRows = new Map<number, ConnectorRollupRecord>()
    for (const row of opts.store.listConnectorRollups(connectorName, bucketStartFor(from, baseBucketMs), bucketStartFor(to, baseBucketMs))) {
      baseRows.set(row.bucketStart, row)
    }
    for (const row of pending.values()) {
      if (row.connectorName !== connectorName) continue
      const existing = baseRows.get(row.bucketStart)
      if (!existing) {
        baseRows.set(row.bucketStart, cloneRollup(row))
        continue
      }
      mergeRollup(existing, row)
    }

    const rebucketed = new Map<number, ConnectorRollupRecord>()
    for (const row of Array.from(baseRows.values()).sort((a, b) => a.bucketStart - b.bucketStart)) {
      const nextBucketStart = bucketStartFor(row.bucketStart, bucketSizeMs)
      const existing = rebucketed.get(nextBucketStart)
      if (!existing) {
        const next = emptyRollup(connectorName, nextBucketStart, bucketSizeMs)
        mergeRollup(next, row)
        rebucketed.set(nextBucketStart, next)
        continue
      }
      mergeRollup(existing, row)
    }

    const buckets = Array.from(backfillEmptyBuckets(connectorName, rebucketed, from, to, bucketSizeMs).values())
      .sort((a, b) => a.bucketStart - b.bucketStart)
      .map(toPublicBucket)
    const status = statusCache.get(connectorName) ?? opts.store.getConnectorStatus(connectorName)
    const recentErrors = opts.store.listConnectorErrors(connectorName, from, to, errorLimit)

    return {
      connectorName,
      from,
      to,
      bucketSizeMs,
      status: status ? { ...status } : null,
      summary: summarizeBuckets(connectorName, buckets, status ? { ...status } : null, recentErrors.length),
      buckets,
      recentErrors,
    }
  }

  function close(): void {
    clearInterval(flushTimer)
    flush()
  }

  return {
    record,
    flush,
    close,
    listStatuses,
    getReport,
  }
}
