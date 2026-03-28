import { Cron } from 'croner'
import type { ConduitDb } from './db.js'

/** Options for {@link createCronManager}. */
export interface CronManagerOptions {
  /** Conduit database for persisting cron job state (pause/resume, last fired). */
  db: ConduitDb
  /** Function to emit events into the engine when a cron job fires. */
  emit: (event: string, payload: unknown) => void
}

/** Read-only snapshot of a registered cron job's current state. */
export interface CronJobInfo {
  name: string
  pattern: string
  timezone: string | null
  paused: boolean
  nextRun: string | null
  lastFiredAt: string | null
}

/** Manages cron job registration, scheduling, and pause/resume with database-backed state. */
export interface CronManager {
  register(name: string, pattern: string, options?: { timezone?: string; payload?: Record<string, unknown> }): void
  start(): void
  stop(): void
  getJobs(): CronJobInfo[]
  pause(name: string): boolean
  resume(name: string): boolean
}

/**
 * Create a cron manager that emits events on a schedule.
 *
 * Jobs are persisted in the database and survive restarts. Pause/resume state
 * is preserved across process restarts. Orphaned DB rows (jobs no longer registered
 * in code) are cleaned up on `start()`.
 *
 * @param options - Database and emit function.
 */
export function createCronManager(options: CronManagerOptions): CronManager {
  const { db, emit } = options
  const timers = new Map<string, Cron>()
  const definitions = new Map<string, { pattern: string; timezone?: string; payload?: Record<string, unknown> }>()
  let tickCount = 0

  function startTimer(name: string) {
    const def = definitions.get(name)
    if (!def) return
    timers.get(name)?.stop()

    const cron = new Cron(def.pattern, { timezone: def.timezone }, () => {
      const id = `${name}-${++tickCount}`
      db.updateCronJobLastFired(name, new Date().toISOString())
      emit(`cron:${name}`, {
        id,
        name,
        pattern: def.pattern,
        ...(def.payload ?? {}),
      })
    })
    timers.set(name, cron)
  }

  return {
    register(name, pattern, opts = {}) {
      // Validate pattern eagerly: throws on invalid pattern
      new Cron(pattern, { timezone: opts.timezone, paused: true })

      definitions.set(name, { pattern, timezone: opts.timezone, payload: opts.payload })
      db.upsertCronJob(name, pattern, opts.timezone ?? null, opts.payload ? JSON.stringify(opts.payload) : null)

      // Start immediately unless paused in DB
      const row = db.getCronJobs().find((j) => j.name === name)
      if (!row?.paused) startTimer(name)
    },

    start() {
      db.deleteCronJobsNotIn([...definitions.keys()])

      const dbJobs = db.getCronJobs()
      const pausedSet = new Set(dbJobs.filter((j) => j.paused).map((j) => j.name))

      for (const name of definitions.keys()) {
        if (!pausedSet.has(name)) {
          startTimer(name)
        }
      }
    },

    stop() {
      for (const cron of timers.values()) {
        cron.stop()
      }
      timers.clear()
    },

    getJobs(): CronJobInfo[] {
      const dbJobs = db.getCronJobs()
      return dbJobs.map((row) => {
        const timer = timers.get(row.name)
        return {
          name: row.name,
          pattern: row.pattern,
          timezone: row.timezone,
          paused: Boolean(row.paused),
          nextRun: timer?.nextRun()?.toISOString() ?? null,
          lastFiredAt: row.last_fired_at,
        }
      })
    },

    pause(name) {
      const updated = db.setCronJobPaused(name, true)
      if (!updated) return false
      timers.get(name)?.stop()
      timers.delete(name)
      return true
    },

    resume(name) {
      const updated = db.setCronJobPaused(name, false)
      if (!updated) return false
      startTimer(name)
      return true
    },
  }
}
