import { describe, it, expect, afterEach } from 'vitest'
import { createConduitDb } from './db.js'
import type { ConduitDb } from './db.js'
import { defineConnector } from './connector.js'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'

function tmpDb(): string {
  return path.join(os.tmpdir(), `conduit-test-${crypto.randomUUID()}.db`)
}

describe('ConduitDb', () => {
  let db: ConduitDb
  let dbPath: string

  afterEach(() => {
    if (db) db.close()
    if (dbPath) {
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          fs.unlinkSync(dbPath + suffix)
        } catch {}
      }
    }
  })

  it('creates migration tracking table', () => {
    dbPath = tmpDb()
    db = createConduitDb(dbPath)

    // Can reopen without error, migrations are idempotent
    db.close()
    db = createConduitDb(dbPath)
  })

  it('upserts and retrieves auth configs', () => {
    dbPath = tmpDb()
    db = createConduitDb(dbPath)

    const config = db.upsertAuthConfig({
      name: 'microsoft-graph',
      baseUrl: 'https://graph.microsoft.com/v1.0',
      authType: 'oauth2',
      authConfig: { clientId: 'abc', clientSecret: 'secret', tokenUrl: 'https://login.microsoftonline.com/token' },
    })

    expect(config.name).toBe('microsoft-graph')
    expect(config.baseUrl).toBe('https://graph.microsoft.com/v1.0')
    expect(config.authType).toBe('oauth2')
    expect(config.authConfig.clientId).toBe('abc')
    expect(config.isActive).toBe(true)
    expect(config.id).toBeTruthy()
  })

  it('retrieves by name', () => {
    dbPath = tmpDb()
    db = createConduitDb(dbPath)

    db.upsertAuthConfig({
      name: 'slack',
      baseUrl: 'https://slack.com/api',
      authType: 'api_key',
      authConfig: { key: 'xoxb-123', headerName: 'Authorization' },
    })

    const found = db.getAuthConfig('slack')
    expect(found).not.toBeNull()
    expect(found!.baseUrl).toBe('https://slack.com/api')

    expect(db.getAuthConfig('nonexistent')).toBeNull()
  })

  it('lists all configs', () => {
    dbPath = tmpDb()
    db = createConduitDb(dbPath)

    db.upsertAuthConfig({ name: 'aaa', baseUrl: 'https://a.com', authType: 'none', authConfig: {} })
    db.upsertAuthConfig({ name: 'bbb', baseUrl: 'https://b.com', authType: 'basic', authConfig: { username: 'u', password: 'p' } })

    const all = db.listAuthConfigs()
    expect(all.length).toBe(2)
    expect(all[0].name).toBe('aaa')
    expect(all[1].name).toBe('bbb')
  })

  it('upsert updates existing config by name', () => {
    dbPath = tmpDb()
    db = createConduitDb(dbPath)

    db.upsertAuthConfig({ name: 'svc', baseUrl: 'https://old.com', authType: 'none', authConfig: {} })
    db.upsertAuthConfig({ name: 'svc', baseUrl: 'https://new.com', authType: 'api_key', authConfig: { key: '123' } })

    const all = db.listAuthConfigs()
    expect(all.length).toBe(1)
    expect(all[0].baseUrl).toBe('https://new.com')
    expect(all[0].authType).toBe('api_key')
  })

  it('deletes auth config', () => {
    dbPath = tmpDb()
    db = createConduitDb(dbPath)

    db.upsertAuthConfig({ name: 'temp', baseUrl: 'https://temp.com', authType: 'none', authConfig: {} })
    expect(db.deleteAuthConfig('temp')).toBe(true)
    expect(db.getAuthConfig('temp')).toBeNull()
    expect(db.deleteAuthConfig('temp')).toBe(false)
  })

  describe('connector config CRUD', () => {
    it('stores and retrieves connector config', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      db.setConnectorConfig('slack', { webhook_url: 'https://hooks.slack.com/xxx', api_key: 's3cret' })

      const config = db.getConnectorConfig('slack')
      expect(config).toEqual({ webhook_url: 'https://hooks.slack.com/xxx', api_key: 's3cret' })
    })

    it('returns empty object for unknown connector', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      expect(db.getConnectorConfig('nonexistent')).toEqual({})
    })

    it('overwrites config on set', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      db.setConnectorConfig('discord', { token: 'old', channel: '#general' })
      db.setConnectorConfig('discord', { token: 'new' })

      const config = db.getConnectorConfig('discord')
      expect(config).toEqual({ token: 'new' })
    })

    it('isolates config between connectors', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      db.setConnectorConfig('a', { shared_key: 'val_a' })
      db.setConnectorConfig('b', { shared_key: 'val_b' })

      expect(db.getConnectorConfig('a')).toEqual({ shared_key: 'val_a' })
      expect(db.getConnectorConfig('b')).toEqual({ shared_key: 'val_b' })
    })
  })

  describe('connector observability', () => {
    it('stores and lists connector status', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      db.setConnectorStatus({
        connectorName: 'discord',
        status: 'healthy',
        lastSeenAt: 100,
        lastStartedAt: 90,
        lastStoppedAt: null,
        lastEventAt: 95,
        lastMethodAt: 96,
        lastErrorAt: null,
        lastErrorMessage: null,
        consecutiveFailures: 0,
      })

      expect(db.getConnectorStatus('discord')).toEqual({
        connectorName: 'discord',
        status: 'healthy',
        lastSeenAt: 100,
        lastStartedAt: 90,
        lastStoppedAt: null,
        lastEventAt: 95,
        lastMethodAt: 96,
        lastErrorAt: null,
        lastErrorMessage: null,
        consecutiveFailures: 0,
      })
      expect(db.listConnectorStatuses()).toHaveLength(1)
    })

    it('stores rollups and recent connector errors', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      db.upsertConnectorRollups([
        {
          connectorName: 'github',
          bucketStart: 1000,
          bucketSizeMs: 300000,
          eventEmittedCount: 2,
          methodSuccessCount: 3,
          methodFailureCount: 1,
          startedCount: 1,
          stoppedCount: 0,
          reconnectCount: 0,
          lifecycleErrorCount: 1,
          internalErrorCount: 0,
          methodDurationSumMs: 420,
          methodDurationCount: 4,
          methodDurationMinMs: 50,
          methodDurationMaxMs: 200,
          methodDurationHistogram: {
            le10ms: 0,
            le50ms: 1,
            le100ms: 1,
            le250ms: 2,
            le500ms: 0,
            le1000ms: 0,
            le2500ms: 0,
            le5000ms: 0,
            le10000ms: 0,
            gt10000ms: 0,
          },
        },
      ])
      db.insertConnectorError({
        connectorName: 'github',
        kind: 'method',
        phase: null,
        methodName: 'createIssue',
        eventName: null,
        createdAt: 2000,
        message: 'boom',
      })

      const rollups = db.listConnectorRollups('github', 0, 5000)
      expect(rollups).toHaveLength(1)
      expect(rollups[0].methodSuccessCount).toBe(3)
      expect(rollups[0].methodDurationHistogram.le250ms).toBe(2)

      const errors = db.listConnectorErrors('github', 0, 5000, 10)
      expect(errors).toHaveLength(1)
      expect(errors[0].methodName).toBe('createIssue')
      expect(errors[0].message).toBe('boom')
    })
  })

  it('applies migrations on existing databases', () => {
    dbPath = tmpDb()
    db = createConduitDb(dbPath)

    db.setConnectorConfig('test', { key: 'value' })
    expect(db.getConnectorConfig('test')).toEqual({ key: 'value' })
  })

  it('migration 5 creates conduit_cron_jobs table', () => {
    dbPath = tmpDb()
    db = createConduitDb(dbPath)
    const Database = require('better-sqlite3')
    const raw = new Database(dbPath)
    const cols = raw
      .prepare("PRAGMA table_info('conduit_cron_jobs')")
      .all() as { name: string }[]
    const names = cols.map((c) => c.name)
    expect(names).toEqual([
      'name', 'pattern', 'timezone', 'payload',
      'paused', 'last_fired_at', 'metadata',
      'created_at', 'updated_at',
    ])
    raw.close()
  })

  describe('cron job CRUD', () => {
    it('upserts and retrieves cron jobs', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      db.upsertCronJob('daily-report', '0 9 * * *', 'America/New_York', '{"type":"report"}')
      db.upsertCronJob('hourly-check', '0 * * * *', null, null)

      const jobs = db.getCronJobs()
      expect(jobs).toHaveLength(2)
      expect(jobs[0].name).toBe('daily-report')
      expect(jobs[0].pattern).toBe('0 9 * * *')
      expect(jobs[0].timezone).toBe('America/New_York')
      expect(jobs[0].payload).toBe('{"type":"report"}')
      expect(jobs[0].paused).toBe(0)
      expect(jobs[1].name).toBe('hourly-check')
      expect(jobs[1].timezone).toBeNull()
      expect(jobs[1].payload).toBeNull()
    })

    it('upsert preserves paused and last_fired_at on conflict', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      db.upsertCronJob('job1', '0 * * * *', null, null)
      db.setCronJobPaused('job1', true)
      db.updateCronJobLastFired('job1', '2026-03-19T10:00:00Z')

      // Re-upsert with different pattern
      db.upsertCronJob('job1', '*/5 * * * *', 'UTC', '{"v":2}')

      const jobs = db.getCronJobs()
      expect(jobs).toHaveLength(1)
      expect(jobs[0].pattern).toBe('*/5 * * * *')
      expect(jobs[0].timezone).toBe('UTC')
      expect(jobs[0].payload).toBe('{"v":2}')
      // paused and last_fired_at should be preserved
      expect(jobs[0].paused).toBe(1)
      expect(jobs[0].last_fired_at).toBe('2026-03-19T10:00:00Z')
    })

    it('deleteCronJobsNotIn removes jobs not in the list', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      db.upsertCronJob('keep', '0 * * * *', null, null)
      db.upsertCronJob('remove1', '0 * * * *', null, null)
      db.upsertCronJob('remove2', '0 * * * *', null, null)

      db.deleteCronJobsNotIn(['keep'])

      const jobs = db.getCronJobs()
      expect(jobs).toHaveLength(1)
      expect(jobs[0].name).toBe('keep')
    })

    it('deleteCronJobsNotIn with empty list deletes all', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      db.upsertCronJob('a', '0 * * * *', null, null)
      db.upsertCronJob('b', '0 * * * *', null, null)

      db.deleteCronJobsNotIn([])

      expect(db.getCronJobs()).toHaveLength(0)
    })

    it('setCronJobPaused returns false for unknown name', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      expect(db.setCronJobPaused('nonexistent', true)).toBe(false)
    })

    it('setCronJobPaused returns true and updates for existing job', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      db.upsertCronJob('job1', '0 * * * *', null, null)
      expect(db.setCronJobPaused('job1', true)).toBe(true)

      const jobs = db.getCronJobs()
      expect(jobs[0].paused).toBe(1)

      expect(db.setCronJobPaused('job1', false)).toBe(true)
      expect(db.getCronJobs()[0].paused).toBe(0)
    })

    it('updateCronJobLastFired sets the timestamp', () => {
      dbPath = tmpDb()
      db = createConduitDb(dbPath)

      db.upsertCronJob('job1', '0 * * * *', null, null)
      db.updateCronJobLastFired('job1', '2026-03-19T12:00:00Z')

      const jobs = db.getCronJobs()
      expect(jobs[0].last_fired_at).toBe('2026-03-19T12:00:00Z')
    })
  })

  it('coexists with engine tables in the same file', () => {
    dbPath = tmpDb()
    db = createConduitDb(dbPath)

    // Simulate engine opening the same file
    const Database = require('better-sqlite3')
    const engineDb = new Database(dbPath)
    engineDb.pragma('journal_mode = WAL')

    // Engine can create its own tables without conflict
    engineDb.exec('CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY)')
    const tables = engineDb.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]
    const names = tables.map((t) => t.name)

    expect(names).toContain('conduit_auth_configs')
    expect(names).toContain('conduit_oauth_tokens')
    expect(names).toContain('_conduit_migrations')
    expect(names).toContain('conduit_connector_status')
    expect(names).toContain('conduit_connector_rollups')
    expect(names).toContain('conduit_connector_errors')
    expect(names).toContain('runs')

    engineDb.close()
  })
})

describe('createConduit with db option', () => {
  it('creates conduit with db and exposes it', async () => {
    const { createConduit } = await import('./app.js')
    const dbPath = tmpDb()

    const app = createConduit({ db: dbPath })

    expect(app.db).not.toBeNull()
    expect(app.db!.listAuthConfigs()).toEqual([])

    await app.stop()

    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(dbPath + suffix)
      } catch {}
    }
  })

  it('auto-configures engine sqlite store from db path', async () => {
    const { createConduit } = await import('./app.js')
    const dbPath = tmpDb()

    const app = createConduit({ db: dbPath })

    // Engine should be using SQLite, emit + drain should work with persistence
    app.on('test:db', async () => ({ success: true }))
    const runs = await app.emitAndWait('test:db', { v: 1 })
    expect(runs.length).toBe(1)
    expect(runs[0].state).toBe('completed')

    await app.stop()

    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(dbPath + suffix)
      } catch {}
    }
  })

  it('works without db option (in-memory)', async () => {
    const { createConduit } = await import('./app.js')

    const app = createConduit()
    expect(app.db).toBeNull()

    app.on('test:mem', async () => ({ success: true }))
    const runs = await app.emitAndWait('test:mem', {})
    expect(runs.length).toBe(1)

    await app.stop()
  })

  it('auto-configures conduit db from engine sqlite store path', async () => {
    const { createConduit } = await import('./app.js')
    const dbPath = tmpDb()

    const app = createConduit({ engine: { store: { type: 'sqlite', path: dbPath } } })
    expect(app.db).not.toBeNull()

    await app.connector(
      defineConnector({
        name: 'persisted',
        version: '1.0.0',
      }),
    )

    await app.stop()

    const reopened = createConduitDb(dbPath)
    expect(reopened.getConnectorStatus('persisted')?.status).toBe('stopped')
    reopened.close()

    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(dbPath + suffix)
      } catch {}
    }
  })

  it('does not attach conduit db for engine sqlite memory store', async () => {
    const { createConduit } = await import('./app.js')

    const app = createConduit({ engine: { store: { type: 'sqlite', path: ':memory:' } } })
    expect(app.db).toBeNull()

    await app.stop()
  })
})
