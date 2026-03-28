import { describe, it, expect, afterEach } from 'vitest'
import path from 'path'
import os from 'os'
import crypto from 'crypto'
import fs from 'fs'
import { createConduitDb } from './db.js'
import { createCronManager, type CronManager } from './cron.js'

function tmpDb() {
  return path.join(os.tmpdir(), `conduit-cron-test-${crypto.randomUUID()}.db`)
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('createCronManager', () => {
  const dbPaths: string[] = []
  const managers: CronManager[] = []

  function setup() {
    const dbPath = tmpDb()
    dbPaths.push(dbPath)
    const db = createConduitDb(dbPath)
    const events: Array<{ event: string; payload: unknown }> = []
    const emit = (event: string, payload: unknown) => events.push({ event, payload })
    const manager = createCronManager({ db, emit })
    managers.push(manager)
    return { db, dbPath, events, manager }
  }

  afterEach(() => {
    for (const m of managers) {
      m.stop()
    }
    managers.length = 0
    for (const p of dbPaths) {
      try {
        fs.unlinkSync(p)
      } catch {}
      try {
        fs.unlinkSync(p + '-wal')
      } catch {}
      try {
        fs.unlinkSync(p + '-shm')
      } catch {}
    }
    dbPaths.length = 0
  })

  it('registers a job and fires events', async () => {
    const { manager, events } = setup()
    manager.register('tick', '* * * * * *')
    manager.start()
    await wait(1500)
    manager.stop()
    expect(events.length).toBeGreaterThanOrEqual(1)
    expect(events[0].event).toBe('cron:tick')
    const payload = events[0].payload as Record<string, unknown>
    expect(payload.name).toBe('tick')
    expect(payload.pattern).toBe('* * * * * *')
  }, 5000)

  it('paused jobs do not fire', async () => {
    const { manager, events } = setup()
    manager.register('nope', '* * * * * *')
    manager.pause('nope')
    await wait(1500)
    manager.stop()
    expect(events.length).toBe(0)
  }, 5000)

  it('pause() and resume() toggle timer and DB state', async () => {
    const { manager, events } = setup()
    manager.register('toggle', '* * * * * *')
    manager.start()
    await wait(1200)
    const countBeforePause = events.length
    expect(countBeforePause).toBeGreaterThanOrEqual(1)

    const paused = manager.pause('toggle')
    expect(paused).toBe(true)
    const countAtPause = events.length
    await wait(1200)
    expect(events.length).toBe(countAtPause)

    const resumed = manager.resume('toggle')
    expect(resumed).toBe(true)
    await wait(1200)
    expect(events.length).toBeGreaterThan(countAtPause)
    manager.stop()
  }, 10000)

  it('pause() returns false for unknown job', () => {
    const { manager } = setup()
    expect(manager.pause('nonexistent')).toBe(false)
  })

  it('orphaned DB rows cleaned up on start()', () => {
    const { db, manager } = setup()
    // Insert an orphan directly into DB
    db.upsertCronJob('orphan', '0 0 * * *', null, null)
    expect(db.getCronJobs().length).toBe(1)

    manager.register('keeper', '0 0 * * *')
    manager.start()

    const jobs = db.getCronJobs()
    expect(jobs.length).toBe(1)
    expect(jobs[0].name).toBe('keeper')
    manager.stop()
  })

  it('invalid pattern throws at register() time', () => {
    const { manager } = setup()
    expect(() => manager.register('bad', 'not-a-cron-pattern')).toThrow()
  })

  it('getJobs() returns correct info', () => {
    const { db, manager } = setup()
    manager.register('info', '0 0 * * *', { timezone: 'UTC', payload: { key: 'val' } })
    manager.start()

    const jobs = manager.getJobs()
    expect(jobs.length).toBe(1)
    expect(jobs[0].name).toBe('info')
    expect(jobs[0].pattern).toBe('0 0 * * *')
    expect(jobs[0].timezone).toBe('UTC')
    expect(jobs[0].paused).toBe(false)
    expect(jobs[0].nextRun).toBeTruthy()
    expect(jobs[0].lastFiredAt).toBeNull()

    // Pause and verify
    manager.pause('info')
    const pausedJobs = manager.getJobs()
    expect(pausedJobs[0].paused).toBe(true)
    expect(pausedJobs[0].nextRun).toBeNull() // timer stopped
    manager.stop()
  })

  it('duplicate register() calls update the definition', () => {
    const { db, manager } = setup()
    manager.register('dup', '0 0 * * *')
    manager.register('dup', '*/5 * * * *')

    const jobs = db.getCronJobs()
    expect(jobs.length).toBe(1)
    expect(jobs[0].pattern).toBe('*/5 * * * *')
    manager.stop()
  })

  it('stop() halts all timers', async () => {
    const { manager, events } = setup()
    manager.register('stopper', '* * * * * *')
    manager.start()
    await wait(1200)
    expect(events.length).toBeGreaterThanOrEqual(1)

    manager.stop()
    const countAtStop = events.length
    await wait(1200)
    expect(events.length).toBe(countAtStop)
  }, 5000)

  it('last_fired_at updates on each tick', async () => {
    const { db, manager } = setup()
    manager.register('fired', '* * * * * *')
    manager.start()
    await wait(1500)
    manager.stop()

    const jobs = db.getCronJobs()
    const job = jobs.find((j) => j.name === 'fired')
    expect(job).toBeDefined()
    expect(job!.last_fired_at).toBeTruthy()
  }, 5000)
})
