import Database from 'better-sqlite3'
import type { ConnectorObservabilityError, ConnectorObservabilityStore, ConnectorStatusRecord } from './connector-observability.js'

/** Stored authentication configuration for outbound requests. */
export interface AuthConfig {
  id: string
  name: string
  baseUrl: string
  authType: 'none' | 'api_key' | 'basic' | 'oauth2'
  authConfig: Record<string, unknown>
  isActive: boolean
  createdAt: string
  updatedAt: string
}

/** Input for creating or updating an auth configuration (ID and timestamps are auto-generated). */
export interface AuthConfigInput {
  name: string
  baseUrl: string
  authType: AuthConfig['authType']
  authConfig: Record<string, unknown>
}

/** Cached OAuth2 access token stored in the database. */
export interface CachedToken {
  accessToken: string
  tokenType: string
  expiresAt: number
}

type ConnectorRollupRow = {
  connector_name: string
  bucket_start_ms: number
  bucket_size_ms: number
  event_emitted_count: number
  method_success_count: number
  method_failure_count: number
  started_count: number
  stopped_count: number
  reconnect_count: number
  lifecycle_error_count: number
  internal_error_count: number
  method_duration_sum_ms: number
  method_duration_count: number
  method_duration_min_ms: number | null
  method_duration_max_ms: number | null
  method_dur_le_10ms: number
  method_dur_le_50ms: number
  method_dur_le_100ms: number
  method_dur_le_250ms: number
  method_dur_le_500ms: number
  method_dur_le_1000ms: number
  method_dur_le_2500ms: number
  method_dur_le_5000ms: number
  method_dur_le_10000ms: number
  method_dur_gt_10000ms: number
}

type ConnectorStatusRow = {
  connector_name: string
  status: string
  last_seen_at_ms: number | null
  last_started_at_ms: number | null
  last_stopped_at_ms: number | null
  last_event_at_ms: number | null
  last_method_at_ms: number | null
  last_error_at_ms: number | null
  last_error_message: string | null
  consecutive_failures: number
}

type ConnectorErrorRow = {
  id: number
  connector_name: string
  kind: string
  phase: string | null
  method_name: string | null
  event_name: string | null
  created_at_ms: number
  message: string
}

function rowToConnectorStatus(row: ConnectorStatusRow): ConnectorStatusRecord {
  return {
    connectorName: row.connector_name,
    status: row.status as ConnectorStatusRecord['status'],
    lastSeenAt: row.last_seen_at_ms,
    lastStartedAt: row.last_started_at_ms,
    lastStoppedAt: row.last_stopped_at_ms,
    lastEventAt: row.last_event_at_ms,
    lastMethodAt: row.last_method_at_ms,
    lastErrorAt: row.last_error_at_ms,
    lastErrorMessage: row.last_error_message,
    consecutiveFailures: row.consecutive_failures,
  }
}

function rowToConnectorError(row: ConnectorErrorRow): ConnectorObservabilityError {
  return {
    id: row.id,
    connectorName: row.connector_name,
    kind: row.kind as ConnectorObservabilityError['kind'],
    phase: row.phase,
    methodName: row.method_name,
    eventName: row.event_name,
    createdAt: row.created_at_ms,
    message: row.message,
  }
}

/**
 * Conduit's SQLite database interface.
 *
 * Manages auth configs, OAuth2 token caching, connector configuration,
 * connector observability (status, rollups, errors), and cron job state.
 * Also implements {@link ConnectorObservabilityStore}.
 */
export interface ConduitDb extends ConnectorObservabilityStore {
  getAuthConfig(name: string): AuthConfig | null
  listAuthConfigs(): AuthConfig[]
  upsertAuthConfig(input: AuthConfigInput): AuthConfig
  deleteAuthConfig(name: string): boolean
  getCachedToken(authConfigId: string): CachedToken | null
  setCachedToken(authConfigId: string, token: CachedToken): void
  getConnectorConfig(connectorName: string): Record<string, unknown>
  setConnectorConfig(connectorName: string, config: Record<string, unknown>): void
  upsertCronJob(name: string, pattern: string, timezone: string | null, payload: string | null): void
  deleteCronJobsNotIn(names: string[]): void
  getCronJobs(): Array<{ name: string; pattern: string; timezone: string | null; payload: string | null; paused: number; last_fired_at: string | null; metadata: string | null }>
  setCronJobPaused(name: string, paused: boolean): boolean
  updateCronJobLastFired(name: string, firedAt: string): void
  close(): void
}

type AuthConfigRow = {
  id: string
  name: string
  base_url: string
  auth_type: string
  auth_config: string
  is_active: number
  created_at: string
  updated_at: string
}

function rowToAuthConfig(row: AuthConfigRow): AuthConfig {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    authType: row.auth_type as AuthConfig['authType'],
    authConfig: JSON.parse(row.auth_config),
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const migrations: ((db: Database.Database) => void)[] = [
  // Migration 1: auth configs
  (db) => {
    db.exec(`
      CREATE TABLE conduit_auth_configs (
        id          TEXT PRIMARY KEY,
        name        TEXT UNIQUE NOT NULL,
        base_url    TEXT NOT NULL,
        auth_type   TEXT NOT NULL CHECK(auth_type IN ('none','api_key','basic','oauth2')),
        auth_config TEXT NOT NULL DEFAULT '{}',
        is_active   INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE conduit_oauth_tokens (
        auth_config_id TEXT PRIMARY KEY REFERENCES conduit_auth_configs(id) ON DELETE CASCADE,
        access_token   TEXT NOT NULL,
        token_type     TEXT NOT NULL DEFAULT 'Bearer',
        expires_at     INTEGER NOT NULL,
        created_at     TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `)
  },
  // Migration 2: connector config key-value store (legacy, replaced by migration 3)
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS conduit_connector_configs (
        connector_name TEXT NOT NULL,
        key            TEXT NOT NULL,
        value          TEXT NOT NULL,
        is_secret      INTEGER NOT NULL DEFAULT 0,
        updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (connector_name, key)
      );
    `)
  },
  // Migration 3: replace key-value config with simple JSON blob
  (db) => {
    db.exec(`
      DROP TABLE IF EXISTS conduit_connector_configs;
      CREATE TABLE conduit_connector_config (
        connector_name TEXT PRIMARY KEY,
        config         TEXT NOT NULL DEFAULT '{}'
      );
    `)
  },
  // Migration 4: connector observability rollups, status, and recent errors
  (db) => {
    db.exec(`
      CREATE TABLE conduit_connector_status (
        connector_name        TEXT PRIMARY KEY,
        status                TEXT NOT NULL CHECK(status IN ('starting','healthy','degraded','reconnecting','stopped','errored')),
        last_seen_at_ms       INTEGER,
        last_started_at_ms    INTEGER,
        last_stopped_at_ms    INTEGER,
        last_event_at_ms      INTEGER,
        last_method_at_ms     INTEGER,
        last_error_at_ms      INTEGER,
        last_error_message    TEXT,
        consecutive_failures  INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE conduit_connector_rollups (
        connector_name           TEXT NOT NULL,
        bucket_start_ms          INTEGER NOT NULL,
        bucket_size_ms           INTEGER NOT NULL,
        event_emitted_count      INTEGER NOT NULL DEFAULT 0,
        method_success_count     INTEGER NOT NULL DEFAULT 0,
        method_failure_count     INTEGER NOT NULL DEFAULT 0,
        started_count            INTEGER NOT NULL DEFAULT 0,
        stopped_count            INTEGER NOT NULL DEFAULT 0,
        reconnect_count          INTEGER NOT NULL DEFAULT 0,
        lifecycle_error_count    INTEGER NOT NULL DEFAULT 0,
        internal_error_count     INTEGER NOT NULL DEFAULT 0,
        method_duration_sum_ms   INTEGER NOT NULL DEFAULT 0,
        method_duration_count    INTEGER NOT NULL DEFAULT 0,
        method_duration_min_ms   INTEGER,
        method_duration_max_ms   INTEGER,
        method_dur_le_10ms       INTEGER NOT NULL DEFAULT 0,
        method_dur_le_50ms       INTEGER NOT NULL DEFAULT 0,
        method_dur_le_100ms      INTEGER NOT NULL DEFAULT 0,
        method_dur_le_250ms      INTEGER NOT NULL DEFAULT 0,
        method_dur_le_500ms      INTEGER NOT NULL DEFAULT 0,
        method_dur_le_1000ms     INTEGER NOT NULL DEFAULT 0,
        method_dur_le_2500ms     INTEGER NOT NULL DEFAULT 0,
        method_dur_le_5000ms     INTEGER NOT NULL DEFAULT 0,
        method_dur_le_10000ms    INTEGER NOT NULL DEFAULT 0,
        method_dur_gt_10000ms    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (connector_name, bucket_start_ms, bucket_size_ms)
      );

      CREATE TABLE conduit_connector_errors (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        connector_name   TEXT NOT NULL,
        kind             TEXT NOT NULL CHECK(kind IN ('lifecycle','method','internal')),
        phase            TEXT,
        method_name      TEXT,
        event_name       TEXT,
        created_at_ms    INTEGER NOT NULL,
        message          TEXT NOT NULL
      );

      CREATE INDEX idx_conduit_connector_rollups_bucket ON conduit_connector_rollups(connector_name, bucket_start_ms DESC);
      CREATE INDEX idx_conduit_connector_errors_created_at ON conduit_connector_errors(connector_name, created_at_ms DESC);
    `)
  },
  // Migration 5: Cron jobs
  (db) => {
    db.exec(`
      CREATE TABLE conduit_cron_jobs (
        name TEXT PRIMARY KEY,
        pattern TEXT NOT NULL,
        timezone TEXT,
        payload TEXT,
        paused INTEGER NOT NULL DEFAULT 0,
        last_fired_at TEXT,
        metadata TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `)
  },
]

function applyMigrations(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _conduit_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `)

  const currentVersion = (db.prepare('SELECT MAX(version) as v FROM _conduit_migrations').get() as { v: number | null })?.v ?? 0

  for (let i = currentVersion; i < migrations.length; i++) {
    migrations[i](db)
    db.prepare('INSERT INTO _conduit_migrations (version) VALUES (?)').run(i + 1)
  }
}

/**
 * Open (or create) a conduit SQLite database at the given path.
 *
 * Runs schema migrations automatically, uses WAL mode for concurrent reads.
 * The database co-exists with engine tables when sharing the same file.
 *
 * @param dbPath - Path to the SQLite database file.
 */
export function createConduitDb(dbPath: string): ConduitDb {
  const db = new Database(dbPath)
  db.pragma('journal_mode = WAL')
  applyMigrations(db)

  const stmts = {
    get: db.prepare<[string], AuthConfigRow>('SELECT * FROM conduit_auth_configs WHERE name = ?'),
    list: db.prepare<[], AuthConfigRow>('SELECT * FROM conduit_auth_configs ORDER BY name'),
    upsert: db.prepare<[string, string, string, string, string], unknown>(`
      INSERT INTO conduit_auth_configs (id, name, base_url, auth_type, auth_config)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        base_url = excluded.base_url,
        auth_type = excluded.auth_type,
        auth_config = excluded.auth_config,
        updated_at = datetime('now')
    `),
    delete: db.prepare<[string], unknown>('DELETE FROM conduit_auth_configs WHERE name = ?'),
    getToken: db.prepare<[string], { access_token: string; token_type: string; expires_at: number }>('SELECT access_token, token_type, expires_at FROM conduit_oauth_tokens WHERE auth_config_id = ?'),
    upsertToken: db.prepare<[string, string, string, number], unknown>(`
      INSERT INTO conduit_oauth_tokens (auth_config_id, access_token, token_type, expires_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(auth_config_id) DO UPDATE SET
        access_token = excluded.access_token,
        token_type = excluded.token_type,
        expires_at = excluded.expires_at,
        created_at = datetime('now')
    `),
    getConnConfig: db.prepare<[string], { config: string }>('SELECT config FROM conduit_connector_config WHERE connector_name = ?'),
    setConnConfig: db.prepare<[string, string], unknown>(`
      INSERT INTO conduit_connector_config (connector_name, config)
      VALUES (?, ?)
      ON CONFLICT(connector_name) DO UPDATE SET config = excluded.config
    `),
    listConnectorStatuses: db.prepare<[], ConnectorStatusRow>('SELECT * FROM conduit_connector_status ORDER BY connector_name'),
    getConnectorStatus: db.prepare<[string], ConnectorStatusRow>('SELECT * FROM conduit_connector_status WHERE connector_name = ?'),
    upsertConnectorStatus: db.prepare<[string, string, number | null, number | null, number | null, number | null, number | null, number | null, string | null, number], unknown>(`
      INSERT INTO conduit_connector_status (
        connector_name,
        status,
        last_seen_at_ms,
        last_started_at_ms,
        last_stopped_at_ms,
        last_event_at_ms,
        last_method_at_ms,
        last_error_at_ms,
        last_error_message,
        consecutive_failures
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(connector_name) DO UPDATE SET
        status = excluded.status,
        last_seen_at_ms = excluded.last_seen_at_ms,
        last_started_at_ms = excluded.last_started_at_ms,
        last_stopped_at_ms = excluded.last_stopped_at_ms,
        last_event_at_ms = excluded.last_event_at_ms,
        last_method_at_ms = excluded.last_method_at_ms,
        last_error_at_ms = excluded.last_error_at_ms,
        last_error_message = excluded.last_error_message,
        consecutive_failures = excluded.consecutive_failures
    `),
    listConnectorRollups: db.prepare<[string, number, number], ConnectorRollupRow>(`
      SELECT *
      FROM conduit_connector_rollups
      WHERE connector_name = ? AND bucket_start_ms >= ? AND bucket_start_ms <= ?
      ORDER BY bucket_start_ms ASC
    `),
    upsertConnectorRollup: db.prepare(`
      INSERT INTO conduit_connector_rollups (
        connector_name,
        bucket_start_ms,
        bucket_size_ms,
        event_emitted_count,
        method_success_count,
        method_failure_count,
        started_count,
        stopped_count,
        reconnect_count,
        lifecycle_error_count,
        internal_error_count,
        method_duration_sum_ms,
        method_duration_count,
        method_duration_min_ms,
        method_duration_max_ms,
        method_dur_le_10ms,
        method_dur_le_50ms,
        method_dur_le_100ms,
        method_dur_le_250ms,
        method_dur_le_500ms,
        method_dur_le_1000ms,
        method_dur_le_2500ms,
        method_dur_le_5000ms,
        method_dur_le_10000ms,
        method_dur_gt_10000ms
      ) VALUES (
        @connector_name,
        @bucket_start_ms,
        @bucket_size_ms,
        @event_emitted_count,
        @method_success_count,
        @method_failure_count,
        @started_count,
        @stopped_count,
        @reconnect_count,
        @lifecycle_error_count,
        @internal_error_count,
        @method_duration_sum_ms,
        @method_duration_count,
        @method_duration_min_ms,
        @method_duration_max_ms,
        @method_dur_le_10ms,
        @method_dur_le_50ms,
        @method_dur_le_100ms,
        @method_dur_le_250ms,
        @method_dur_le_500ms,
        @method_dur_le_1000ms,
        @method_dur_le_2500ms,
        @method_dur_le_5000ms,
        @method_dur_le_10000ms,
        @method_dur_gt_10000ms
      )
      ON CONFLICT(connector_name, bucket_start_ms, bucket_size_ms) DO UPDATE SET
        event_emitted_count = conduit_connector_rollups.event_emitted_count + excluded.event_emitted_count,
        method_success_count = conduit_connector_rollups.method_success_count + excluded.method_success_count,
        method_failure_count = conduit_connector_rollups.method_failure_count + excluded.method_failure_count,
        started_count = conduit_connector_rollups.started_count + excluded.started_count,
        stopped_count = conduit_connector_rollups.stopped_count + excluded.stopped_count,
        reconnect_count = conduit_connector_rollups.reconnect_count + excluded.reconnect_count,
        lifecycle_error_count = conduit_connector_rollups.lifecycle_error_count + excluded.lifecycle_error_count,
        internal_error_count = conduit_connector_rollups.internal_error_count + excluded.internal_error_count,
        method_duration_sum_ms = conduit_connector_rollups.method_duration_sum_ms + excluded.method_duration_sum_ms,
        method_duration_count = conduit_connector_rollups.method_duration_count + excluded.method_duration_count,
        method_duration_min_ms = CASE
          WHEN conduit_connector_rollups.method_duration_min_ms IS NULL THEN excluded.method_duration_min_ms
          WHEN excluded.method_duration_min_ms IS NULL THEN conduit_connector_rollups.method_duration_min_ms
          ELSE MIN(conduit_connector_rollups.method_duration_min_ms, excluded.method_duration_min_ms)
        END,
        method_duration_max_ms = CASE
          WHEN conduit_connector_rollups.method_duration_max_ms IS NULL THEN excluded.method_duration_max_ms
          WHEN excluded.method_duration_max_ms IS NULL THEN conduit_connector_rollups.method_duration_max_ms
          ELSE MAX(conduit_connector_rollups.method_duration_max_ms, excluded.method_duration_max_ms)
        END,
        method_dur_le_10ms = conduit_connector_rollups.method_dur_le_10ms + excluded.method_dur_le_10ms,
        method_dur_le_50ms = conduit_connector_rollups.method_dur_le_50ms + excluded.method_dur_le_50ms,
        method_dur_le_100ms = conduit_connector_rollups.method_dur_le_100ms + excluded.method_dur_le_100ms,
        method_dur_le_250ms = conduit_connector_rollups.method_dur_le_250ms + excluded.method_dur_le_250ms,
        method_dur_le_500ms = conduit_connector_rollups.method_dur_le_500ms + excluded.method_dur_le_500ms,
        method_dur_le_1000ms = conduit_connector_rollups.method_dur_le_1000ms + excluded.method_dur_le_1000ms,
        method_dur_le_2500ms = conduit_connector_rollups.method_dur_le_2500ms + excluded.method_dur_le_2500ms,
        method_dur_le_5000ms = conduit_connector_rollups.method_dur_le_5000ms + excluded.method_dur_le_5000ms,
        method_dur_le_10000ms = conduit_connector_rollups.method_dur_le_10000ms + excluded.method_dur_le_10000ms,
        method_dur_gt_10000ms = conduit_connector_rollups.method_dur_gt_10000ms + excluded.method_dur_gt_10000ms
    `),
    insertConnectorError: db.prepare<[string, string, string | null, string | null, string | null, number, string], unknown>(`
      INSERT INTO conduit_connector_errors (
        connector_name,
        kind,
        phase,
        method_name,
        event_name,
        created_at_ms,
        message
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    listConnectorErrors: db.prepare<[string, number, number, number], ConnectorErrorRow>(`
      SELECT *
      FROM conduit_connector_errors
      WHERE connector_name = ? AND created_at_ms >= ? AND created_at_ms <= ?
      ORDER BY created_at_ms DESC, id DESC
      LIMIT ?
    `),
    upsertCronJob: db.prepare<[string, string, string | null, string | null], unknown>(`
      INSERT INTO conduit_cron_jobs (name, pattern, timezone, payload)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        pattern = excluded.pattern,
        timezone = excluded.timezone,
        payload = excluded.payload,
        updated_at = datetime('now')
    `),
    getCronJobs: db.prepare<[], { name: string; pattern: string; timezone: string | null; payload: string | null; paused: number; last_fired_at: string | null; metadata: string | null }>('SELECT name, pattern, timezone, payload, paused, last_fired_at, metadata FROM conduit_cron_jobs ORDER BY name'),
    setCronJobPaused: db.prepare<[number, string], unknown>('UPDATE conduit_cron_jobs SET paused = ?, updated_at = datetime(\'now\') WHERE name = ?'),
    updateCronJobLastFired: db.prepare<[string, string], unknown>('UPDATE conduit_cron_jobs SET last_fired_at = ?, updated_at = datetime(\'now\') WHERE name = ?'),
  }

  const upsertConnectorRollupsTx = db.transaction(
    (
      rows: Array<{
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
        methodDurationHistogram: {
          le10ms: number
          le50ms: number
          le100ms: number
          le250ms: number
          le500ms: number
          le1000ms: number
          le2500ms: number
          le5000ms: number
          le10000ms: number
          gt10000ms: number
        }
      }>,
    ) => {
      for (const row of rows) {
        stmts.upsertConnectorRollup.run({
          connector_name: row.connectorName,
          bucket_start_ms: row.bucketStart,
          bucket_size_ms: row.bucketSizeMs,
          event_emitted_count: row.eventEmittedCount,
          method_success_count: row.methodSuccessCount,
          method_failure_count: row.methodFailureCount,
          started_count: row.startedCount,
          stopped_count: row.stoppedCount,
          reconnect_count: row.reconnectCount,
          lifecycle_error_count: row.lifecycleErrorCount,
          internal_error_count: row.internalErrorCount,
          method_duration_sum_ms: row.methodDurationSumMs,
          method_duration_count: row.methodDurationCount,
          method_duration_min_ms: row.methodDurationMinMs,
          method_duration_max_ms: row.methodDurationMaxMs,
          method_dur_le_10ms: row.methodDurationHistogram.le10ms,
          method_dur_le_50ms: row.methodDurationHistogram.le50ms,
          method_dur_le_100ms: row.methodDurationHistogram.le100ms,
          method_dur_le_250ms: row.methodDurationHistogram.le250ms,
          method_dur_le_500ms: row.methodDurationHistogram.le500ms,
          method_dur_le_1000ms: row.methodDurationHistogram.le1000ms,
          method_dur_le_2500ms: row.methodDurationHistogram.le2500ms,
          method_dur_le_5000ms: row.methodDurationHistogram.le5000ms,
          method_dur_le_10000ms: row.methodDurationHistogram.le10000ms,
          method_dur_gt_10000ms: row.methodDurationHistogram.gt10000ms,
        })
      }
    },
  )

  return {
    getAuthConfig(name) {
      const row = stmts.get.get(name)
      return row ? rowToAuthConfig(row) : null
    },

    listAuthConfigs() {
      return stmts.list.all().map(rowToAuthConfig)
    },

    upsertAuthConfig(input) {
      const id = crypto.randomUUID()
      stmts.upsert.run(id, input.name, input.baseUrl, input.authType, JSON.stringify(input.authConfig))
      return this.getAuthConfig(input.name)!
    },

    deleteAuthConfig(name) {
      const result = stmts.delete.run(name)
      return result.changes > 0
    },

    getCachedToken(authConfigId) {
      const row = stmts.getToken.get(authConfigId)
      if (!row) return null
      return { accessToken: row.access_token, tokenType: row.token_type, expiresAt: row.expires_at }
    },

    setCachedToken(authConfigId, token) {
      stmts.upsertToken.run(authConfigId, token.accessToken, token.tokenType, token.expiresAt)
    },

    getConnectorConfig(connectorName) {
      const row = stmts.getConnConfig.get(connectorName)
      return row ? JSON.parse(row.config) : {}
    },

    setConnectorConfig(connectorName, config) {
      stmts.setConnConfig.run(connectorName, JSON.stringify(config))
    },

    listConnectorStatuses() {
      return stmts.listConnectorStatuses.all().map(rowToConnectorStatus)
    },

    getConnectorStatus(connectorName) {
      const row = stmts.getConnectorStatus.get(connectorName)
      return row ? rowToConnectorStatus(row) : null
    },

    setConnectorStatus(status) {
      stmts.upsertConnectorStatus.run(
        status.connectorName,
        status.status,
        status.lastSeenAt,
        status.lastStartedAt,
        status.lastStoppedAt,
        status.lastEventAt,
        status.lastMethodAt,
        status.lastErrorAt,
        status.lastErrorMessage,
        status.consecutiveFailures,
      )
    },

    upsertConnectorRollups(rows) {
      upsertConnectorRollupsTx(rows)
    },

    listConnectorRollups(connectorName, from, to) {
      return stmts.listConnectorRollups.all(connectorName, from, to).map((row) => ({
        connectorName: row.connector_name,
        bucketStart: row.bucket_start_ms,
        bucketSizeMs: row.bucket_size_ms,
        eventEmittedCount: row.event_emitted_count,
        methodSuccessCount: row.method_success_count,
        methodFailureCount: row.method_failure_count,
        startedCount: row.started_count,
        stoppedCount: row.stopped_count,
        reconnectCount: row.reconnect_count,
        lifecycleErrorCount: row.lifecycle_error_count,
        internalErrorCount: row.internal_error_count,
        methodDurationSumMs: row.method_duration_sum_ms,
        methodDurationCount: row.method_duration_count,
        methodDurationMinMs: row.method_duration_min_ms,
        methodDurationMaxMs: row.method_duration_max_ms,
        methodDurationHistogram: {
          le10ms: row.method_dur_le_10ms,
          le50ms: row.method_dur_le_50ms,
          le100ms: row.method_dur_le_100ms,
          le250ms: row.method_dur_le_250ms,
          le500ms: row.method_dur_le_500ms,
          le1000ms: row.method_dur_le_1000ms,
          le2500ms: row.method_dur_le_2500ms,
          le5000ms: row.method_dur_le_5000ms,
          le10000ms: row.method_dur_le_10000ms,
          gt10000ms: row.method_dur_gt_10000ms,
        },
      }))
    },

    insertConnectorError(error) {
      stmts.insertConnectorError.run(error.connectorName, error.kind, error.phase, error.methodName, error.eventName, error.createdAt, error.message)
    },

    listConnectorErrors(connectorName, from, to, limit) {
      return stmts.listConnectorErrors.all(connectorName, from, to, limit).map(rowToConnectorError)
    },

    upsertCronJob(name, pattern, timezone, payload) {
      stmts.upsertCronJob.run(name, pattern, timezone, payload)
    },

    deleteCronJobsNotIn(names) {
      if (names.length === 0) {
        db.prepare('DELETE FROM conduit_cron_jobs').run()
      } else {
        const placeholders = names.map(() => '?').join(', ')
        db.prepare(`DELETE FROM conduit_cron_jobs WHERE name NOT IN (${placeholders})`).run(...names)
      }
    },

    getCronJobs() {
      return stmts.getCronJobs.all()
    },

    setCronJobPaused(name, paused) {
      const result = stmts.setCronJobPaused.run(paused ? 1 : 0, name)
      return result.changes > 0
    },

    updateCronJobLastFired(name, firedAt) {
      stmts.updateCronJobLastFired.run(firedAt, name)
    },

    close() {
      db.close()
    },
  }
}
