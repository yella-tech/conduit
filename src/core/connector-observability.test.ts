import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createMemoryConnectorObservabilityStore, createConnectorObservabilityRecorder, CONNECTOR_OBSERVABILITY_BASE_BUCKET_MS } from './connector-observability.js'
import type { ConnectorObservabilityStore, ConnectorRollupRecord, ConnectorStatusRecord, ConnectorEvent } from './connector-observability.js'

function emptyHistogram() {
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

function makeRollup(overrides: Partial<ConnectorRollupRecord> = {}): ConnectorRollupRecord {
  return {
    connectorName: 'test',
    bucketStart: 0,
    bucketSizeMs: CONNECTOR_OBSERVABILITY_BASE_BUCKET_MS,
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
    ...overrides,
  }
}

describe('createMemoryConnectorObservabilityStore', () => {
  let store: ConnectorObservabilityStore

  beforeEach(() => {
    store = createMemoryConnectorObservabilityStore()
  })

  it('starts with no statuses', () => {
    expect(store.listConnectorStatuses()).toEqual([])
  })

  it('stores and retrieves connector status', () => {
    const status: ConnectorStatusRecord = {
      connectorName: 'slack',
      status: 'healthy',
      lastSeenAt: Date.now(),
      lastStartedAt: Date.now(),
      lastStoppedAt: null,
      lastEventAt: null,
      lastMethodAt: null,
      lastErrorAt: null,
      lastErrorMessage: null,
      consecutiveFailures: 0,
    }
    store.setConnectorStatus(status)
    expect(store.getConnectorStatus('slack')).toEqual(status)
    expect(store.listConnectorStatuses()).toHaveLength(1)
  })

  it('returns null for unknown connector status', () => {
    expect(store.getConnectorStatus('unknown')).toBeNull()
  })

  it('upserts rollups and retrieves by range', () => {
    store.upsertConnectorRollups([
      makeRollup({ connectorName: 'slack', bucketStart: 1000, eventEmittedCount: 5 }),
      makeRollup({ connectorName: 'slack', bucketStart: 2000, eventEmittedCount: 3 }),
    ])

    const rows = store.listConnectorRollups('slack', 1000, 2000)
    expect(rows).toHaveLength(2)
    expect(rows[0].eventEmittedCount).toBe(5)
    expect(rows[1].eventEmittedCount).toBe(3)
  })

  it('merges rollups for same bucket', () => {
    store.upsertConnectorRollups([
      makeRollup({ connectorName: 'slack', bucketStart: 1000, eventEmittedCount: 5 }),
    ])
    store.upsertConnectorRollups([
      makeRollup({ connectorName: 'slack', bucketStart: 1000, eventEmittedCount: 3 }),
    ])

    const rows = store.listConnectorRollups('slack', 1000, 1000)
    expect(rows).toHaveLength(1)
    expect(rows[0].eventEmittedCount).toBe(8)
  })

  it('inserts and retrieves errors', () => {
    store.insertConnectorError({
      connectorName: 'slack',
      kind: 'lifecycle',
      phase: 'start',
      methodName: null,
      eventName: null,
      createdAt: 1000,
      message: 'Connection refused',
    })
    store.insertConnectorError({
      connectorName: 'slack',
      kind: 'method',
      phase: null,
      methodName: 'postMessage',
      eventName: null,
      createdAt: 2000,
      message: 'Rate limited',
    })

    const errors = store.listConnectorErrors('slack', 0, 3000, 10)
    expect(errors).toHaveLength(2)
    expect(errors[0].createdAt).toBe(2000) // DESC order
    expect(errors[0].kind).toBe('method')
    expect(errors[1].kind).toBe('lifecycle')
  })

  it('filters errors by connector and time range', () => {
    store.insertConnectorError({
      connectorName: 'slack',
      kind: 'lifecycle',
      phase: 'start',
      methodName: null,
      eventName: null,
      createdAt: 1000,
      message: 'Error 1',
    })
    store.insertConnectorError({
      connectorName: 'discord',
      kind: 'lifecycle',
      phase: 'start',
      methodName: null,
      eventName: null,
      createdAt: 1500,
      message: 'Error 2',
    })

    expect(store.listConnectorErrors('slack', 0, 5000, 10)).toHaveLength(1)
    expect(store.listConnectorErrors('discord', 0, 5000, 10)).toHaveLength(1)
    expect(store.listConnectorErrors('slack', 2000, 5000, 10)).toHaveLength(0)
  })

  it('respects error limit', () => {
    for (let i = 0; i < 5; i++) {
      store.insertConnectorError({
        connectorName: 'slack',
        kind: 'method',
        phase: null,
        methodName: 'send',
        eventName: null,
        createdAt: i * 100,
        message: `Error ${i}`,
      })
    }
    expect(store.listConnectorErrors('slack', 0, 500, 2)).toHaveLength(2)
  })
})

describe('createConnectorObservabilityRecorder', () => {
  let store: ConnectorObservabilityStore
  let recorder: ReturnType<typeof createConnectorObservabilityRecorder>

  beforeEach(() => {
    store = createMemoryConnectorObservabilityStore()
    recorder = createConnectorObservabilityRecorder({
      store,
      flushIntervalMs: 100_000, // don't auto-flush in tests
    })
  })

  afterEach(() => {
    recorder.close()
  })

  it('records connector:start events', () => {
    recorder.record({ type: 'connector:start', connector: 'slack', durationMs: 50 })
    const statuses = recorder.listStatuses()
    const slack = statuses.find((s) => s.connectorName === 'slack')
    expect(slack).toBeTruthy()
    expect(slack!.status).toBe('healthy')
    expect(slack!.lastStartedAt).toBeTruthy()
    expect(slack!.consecutiveFailures).toBe(0)
  })

  it('records connector:stop events', () => {
    recorder.record({ type: 'connector:start', connector: 'slack', durationMs: 10 })
    recorder.record({ type: 'connector:stop', connector: 'slack', durationMs: 5 })
    const slack = recorder.listStatuses().find((s) => s.connectorName === 'slack')
    expect(slack!.status).toBe('stopped')
    expect(slack!.lastStoppedAt).toBeTruthy()
  })

  it('records connector:status events', () => {
    recorder.record({ type: 'connector:status', connector: 'slack', status: 'healthy' })
    const slack = recorder.listStatuses().find((s) => s.connectorName === 'slack')
    expect(slack!.status).toBe('healthy')
  })

  it('records connector:event events', () => {
    recorder.record({ type: 'connector:event', connector: 'slack', event: 'message' })
    const slack = recorder.listStatuses().find((s) => s.connectorName === 'slack')
    expect(slack!.lastEventAt).toBeTruthy()
  })

  it('records connector:method:success events', () => {
    recorder.record({ type: 'connector:method:start', connector: 'slack', method: 'postMessage' })
    recorder.record({ type: 'connector:method:success', connector: 'slack', method: 'postMessage', durationMs: 100 })
    const slack = recorder.listStatuses().find((s) => s.connectorName === 'slack')
    expect(slack!.status).toBe('healthy')
    expect(slack!.lastMethodAt).toBeTruthy()
    expect(slack!.consecutiveFailures).toBe(0)
  })

  it('records connector:method:error events and increments failures', () => {
    recorder.record({ type: 'connector:method:error', connector: 'slack', method: 'postMessage', error: 'Rate limited', durationMs: 50 })
    const slack = recorder.listStatuses().find((s) => s.connectorName === 'slack')
    expect(slack!.status).toBe('degraded')
    expect(slack!.consecutiveFailures).toBe(1)
    expect(slack!.lastErrorMessage).toBe('Rate limited')
  })

  it('records connector:error events', () => {
    recorder.record({ type: 'connector:error', connector: 'slack', phase: 'start', error: 'ECONNREFUSED' })
    const slack = recorder.listStatuses().find((s) => s.connectorName === 'slack')
    expect(slack!.status).toBe('errored')
    expect(slack!.lastErrorMessage).toBe('ECONNREFUSED')
    expect(slack!.consecutiveFailures).toBe(1)
  })

  it('records connector:internal:error events', () => {
    recorder.record({ type: 'connector:internal:error', connector: 'slack', error: new Error('boom'), context: 'observability' })
    const slack = recorder.listStatuses().find((s) => s.connectorName === 'slack')
    expect(slack!.lastErrorMessage).toBe('boom')
  })

  it('ignores internal errors without connector name', () => {
    recorder.record({ type: 'connector:internal:error', error: new Error('boom'), context: 'observability' })
    expect(recorder.listStatuses()).toHaveLength(0)
  })

  it('resets consecutive failures on success', () => {
    recorder.record({ type: 'connector:method:error', connector: 'slack', method: 'send', error: 'fail', durationMs: 10 })
    recorder.record({ type: 'connector:method:error', connector: 'slack', method: 'send', error: 'fail2', durationMs: 10 })
    expect(recorder.listStatuses().find((s) => s.connectorName === 'slack')!.consecutiveFailures).toBe(2)

    recorder.record({ type: 'connector:method:success', connector: 'slack', method: 'send', durationMs: 10 })
    expect(recorder.listStatuses().find((s) => s.connectorName === 'slack')!.consecutiveFailures).toBe(0)
  })

  it('flushes pending rollups to store', () => {
    recorder.record({ type: 'connector:event', connector: 'slack', event: 'message' })
    recorder.record({ type: 'connector:event', connector: 'slack', event: 'message' })

    expect(store.listConnectorRollups('slack', 0, Date.now() + 100_000)).toHaveLength(0)

    recorder.flush()

    const rollups = store.listConnectorRollups('slack', 0, Date.now() + 100_000)
    expect(rollups.length).toBeGreaterThanOrEqual(1)
    const total = rollups.reduce((sum, r) => sum + r.eventEmittedCount, 0)
    expect(total).toBe(2)
  })

  it('generates a report with status, summary, buckets, and errors', () => {
    recorder.record({ type: 'connector:start', connector: 'slack', durationMs: 10 })
    recorder.record({ type: 'connector:event', connector: 'slack', event: 'message' })
    recorder.record({ type: 'connector:method:success', connector: 'slack', method: 'send', durationMs: 100 })
    recorder.record({ type: 'connector:method:error', connector: 'slack', method: 'send', error: 'oops', durationMs: 50 })

    const report = recorder.getReport('slack')
    expect(report.connectorName).toBe('slack')
    expect(report.status).toBeTruthy()
    expect(report.summary.events.emitted).toBe(1)
    expect(report.summary.methods.succeeded).toBe(1)
    expect(report.summary.methods.failed).toBe(1)
    expect(report.summary.methods.calls).toBe(2)
    expect(report.summary.lifecycle.started).toBe(1)
    expect(report.buckets.length).toBeGreaterThanOrEqual(1)
    expect(report.recentErrors).toHaveLength(1)
  })

  it('generates report for unknown connector', () => {
    const report = recorder.getReport('nonexistent')
    expect(report.connectorName).toBe('nonexistent')
    expect(report.status).toBeNull()
    expect(report.summary.events.emitted).toBe(0)
    expect(report.buckets.length).toBeGreaterThanOrEqual(1) // backfilled empty buckets
  })

  it('records connector:reconnect events', () => {
    recorder.record({ type: 'connector:reconnect', connector: 'slack', durationMs: 20 })
    const slack = recorder.listStatuses().find((s) => s.connectorName === 'slack')
    expect(slack!.status).toBe('healthy')
    expect(slack!.lastStartedAt).toBeTruthy()
  })
})
