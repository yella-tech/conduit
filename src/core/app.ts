import path from 'node:path'
import fs from 'node:fs'
import { createEngine, serveDashboard, registerRoutes } from '@yellatech/engine'
import { serve } from '@hono/node-server'
import type {
  EngineOptions,
  Handler,
  HandlerResult,
  HandlerContext,
  Run,
  ProcessState,
  ProcessDefinition,
  RetryPolicy,
  Schema,
  EffectRecord,
  EventGraph,

  EngineMetrics,
  EngineObservabilityQuery,
  EngineObservabilityReport,
  EngineEvent,
  RunQueryOptions,
  RunStatus,
} from '@yellatech/engine'
import { Hono } from 'hono'
import type { MiddlewareHandler } from 'hono'
import type { ConnectorDefinition, ConnectorManifest, ConnectorMethodContext, ConnectorMethodDefinition, RegisteredConnector } from './connector.js'
import { toConnectorManifest } from './connector.js'
import { registerConduitRoutes } from '../server/index.js'
import { wrapPayload } from './normalize.js'
import { createConduitDb, type ConduitDb } from './db.js'
import {
  createConnectorObservabilityRecorder,
  createMemoryConnectorObservabilityStore,
  type ConnectorEvent,
  type ConnectorObservabilityQuery,
  type ConnectorObservabilityReport,
  type ConnectorStatusRecord,
  type ConnectorRuntimeStatus,
} from './connector-observability.js'
import { createAuthClient, type AuthClient } from './auth.js'
import { createCronManager, type CronJobInfo } from './cron.js'
import type { OutboundAuth } from './outbound-auth.js'
import { executeHttpMethod } from './http-method.js'
import type { LLMMessage, LLMResponse, EmitOption, EmitDefinition, DecideOptions, DescribeContextResult } from '../llm/types.js'
import { normalizeEmit, emitToString } from '../llm/types.js'
import { loadSkills } from '../llm/skills.js'
import { assembleContext, emitsToTools, fromToolName } from '../llm/context.js'
import {
  buildAuditRoute,
  createAuditReport,
  includeAuditRoute,
  inferAuditSurface,
  inferSurfaceGuards,
  joinAuditPath,
  routeAuditKey,
  type ConduitAuditAuthState,
  type ConduitAuditReport,
  type ConduitAuditRoute,
} from './audit.js'

/**
 * Hono middleware hooks applied to the three auth surfaces.
 *
 * - **operator**: dashboard, admin APIs, engine routes (catch-all)
 * - **ingress**: connector routes (`/connectors/*`) and webhooks (`/hooks/*`)
 * - **public**: health/readiness probes (`/livez`, `/readyz`)
 */
export interface ConduitAuthHooks {
  operator?: MiddlewareHandler
  ingress?: MiddlewareHandler
  public?: MiddlewareHandler
}

/** Server-level configuration for auth surfaces and route exclusions. */
export interface ConduitServerConfig {
  auth?: ConduitAuthHooks
  /** Path prefixes excluded from operator auth (e.g. ['/auth'] for app-specific auth routes) */
  operatorExclude?: string[]
}

/** Options for {@link createConduit}. */
export interface ConduitOptions {
  /** Engine-level options (store, concurrency, hooks, etc.). The `server` sub-option is ignored: conduit manages its own server. */
  engine?: EngineOptions
  /** SQLite database path for conduit state (auth configs, connector configs, cron jobs, observability). Falls back to `CONDUIT_DB_PATH` env var, then to the engine's SQLite path if available. */
  db?: string
  /** Paths to markdown skill files or directories, or inline skill text, loaded for LLM context assembly. */
  skills?: string[]
  /** Server auth surface configuration. */
  server?: ConduitServerConfig
  /** Global listener for all connector observability events. */
  onConnectorEvent?: (event: ConnectorEvent) => void
}

/**
 * Handle returned by `ctx.connector(name)` inside a handler.
 *
 * Provides the connector's manifest plus callable methods as properties
 * (e.g. `handle.postMessage(input)` for a connector with a `postMessage` method).
 */
export interface ConnectorHandle extends Record<string, unknown> {
  manifest: ConnectorManifest
}

/** Extended handler context providing connector access, auth, and LLM decision-making. */
export interface ConduitHandlerContext<T = unknown> extends HandlerContext<T> {
  /** Get a registered connector's handle for invoking its methods. */
  connector(name: string): ConnectorHandle
  /** Get a named auth client from the database. */
  auth(name: string): AuthClient
  /** Ask an LLM connector to choose the next event from the process's declared `emits`. */
  decide(opts: DecideOptions): Promise<HandlerResult>
  /** Build a description of the current context (connectors, skills, emits) for inspection or custom LLM calls. */
  describeContext(): DescribeContextResult
}

/** A conduit event handler function. Receives a {@link ConduitHandlerContext} with connector and auth access. */
export type ConduitHandler<T = unknown> = (ctx: ConduitHandlerContext<T>) => Promise<HandlerResult> | HandlerResult

/** Named process registration with schema validation, retry policy, and LLM emit declarations. */
export interface ProcessConfig<T = unknown> {
  /** Unique process name. */
  name: string
  /** Event name to listen for. */
  on: string
  /** Zod-compatible schema to validate the event payload. */
  schema?: Schema<T>
  retry?: RetryPolicy
  /** Maximum concurrent active runs for this process. `1` means only one at a time. Omit for unlimited. */
  concurrency?: number
  /** @deprecated Use `concurrency: 1` instead. */
  singleton?: boolean
  /** Events this process may emit (used by `ctx.decide()` for LLM tool selection). */
  emits?: EmitOption[]
  run: ConduitHandler<T>
}

/** Options for registering an inbound webhook endpoint. */
export interface WebhookOptions {
  /** Optional verification middleware (e.g. HMAC signature check). */
  verify?: MiddlewareHandler
  /** Static event type string or function that derives the event type from the request body. */
  eventType: string | ((body: any) => string)
}

/** Return value from `conduit.listen()`, providing access to the Hono app, bound address, and stop function. */
export interface ConduitServer {
  app: import('hono').Hono
  address: { host: string; port: number }
  stop: () => Promise<void>
}

/**
 * The main conduit instance. Wraps a Yella engine with connectors, auth, cron, webhooks, and LLM support.
 *
 * Created via {@link createConduit}.
 */
export interface Conduit {
  /** Register a simple event handler (auto-named). */
  on(event: string, handler: ConduitHandler): void
  /** Register a named process with full configuration (schema, retry, emits). */
  process<T = unknown>(config: ProcessConfig<T>): void

  /** Register and start a connector. If already registered, stops the existing instance first. */
  connector(def: ConnectorDefinition, opts?: { config?: Record<string, unknown>; auth?: string | OutboundAuth }): Promise<void>
  /** Stop and re-register an existing connector with its original definition and options. */
  reconnect(connectorName: string): Promise<void>
  /** Get a named auth client from the database. Throws if not found or inactive. */
  auth(name: string): AuthClient
  getConnectors(): ConnectorManifest[]
  listConnectorStatuses(): ConnectorStatusRecord[]
  getConnectorStatus(connectorName: string): ConnectorStatusRecord | null
  getConnectorObservability(connectorName: string, query?: ConnectorObservabilityQuery): ConnectorObservabilityReport
  subscribeConnectorEvents(listener: (event: ConnectorEvent) => void): () => void
  /** Invoke a connector method directly (outside a handler context). */
  invoke(connectorName: string, methodName: string, input?: unknown): Promise<unknown>
  /** Generate a security audit report of all registered routes with surface classification and risk flags. */
  getAuditReport(): ConduitAuditReport

  /** Register an inbound webhook endpoint at the given path (ingress surface). */
  webhook(path: string, options: WebhookOptions): void

  /** Register a cron job that emits `cron:{name}` on the given schedule. Requires a database. */
  cron(name: string, pattern: string, options?: { timezone?: string; payload?: Record<string, unknown> }): void
  getCronJobs(): CronJobInfo[]
  pauseCron(name: string): boolean
  resumeCron(name: string): boolean

  emit(event: string, payload?: unknown, opts?: { idempotencyKey?: string }): Run[]
  emitAndWait(event: string, payload?: unknown, opts?: { idempotencyKey?: string; timeoutMs?: number }): Promise<Run[]>

  /** The composed Hono app with all middleware and routes. Available after construction. */
  hono: import('hono').Hono
  /** The conduit database instance, or null if no database path was resolved. */
  db: ConduitDb | null

  getRun(id: string): Run | null
  getRunning(): Run[]
  /** @deprecated Prefer `getRunsPaginated('completed', ...)` or `getRunsByStatusPaginated(...)` to avoid materializing all completed runs. */
  getCompleted(): Run[]
  getErrored(): Run[]
  getIdle(): Run[]
  getChain(runId: string): Run[]
  getProcesses(): ProcessDefinition[]
  getEffects(runId: string): EffectRecord[]
  getGraph(): EventGraph
  countByState(state: ProcessState): number
  getRunsByStatusPaginated(status: RunStatus, limit: number, offset: number, opts?: RunQueryOptions): { runs: Run[]; total: number }
  getRunsPaginated(state: ProcessState | null, limit: number, offset: number, opts?: RunQueryOptions): { runs: Run[]; total: number }
  getMetrics(): EngineMetrics
  getObservability(query?: EngineObservabilityQuery): EngineObservabilityReport
  subscribeEvents(listener: (event: EngineEvent) => void): () => void
  retryRun(runId: string): Run
  requeueDead(runId: string): Run
  resume(runId: string, payload?: unknown): Run[]

  /** Wait for all in-flight runs to complete (with optional timeout). */
  drain(timeoutMs?: number): Promise<void>
  /** Start the HTTP server. Defaults to port 3000 on 0.0.0.0. */
  listen(port?: number, host?: string): Promise<ConduitServer>
  /** Gracefully stop everything: HTTP server, cron, connectors, observability, and the engine. */
  stop(): Promise<void>
}

function resolveConduitDbPath(options: ConduitOptions, engineOpts: EngineOptions): string | null {
  if (process.env.CONDUIT_DB_PATH) return process.env.CONDUIT_DB_PATH
  if (options.db) return options.db
  if (!engineOpts.store || engineOpts.store === 'memory') return null
  if (engineOpts.store.type !== 'sqlite') return null
  return engineOpts.store.path === ':memory:' ? null : engineOpts.store.path
}

/**
 * Create a new conduit instance.
 *
 * Sets up the engine, database, cron manager, observability recorder, auth surface middleware,
 * and a composed Hono server with engine routes, conduit API routes, and the dashboard UI.
 *
 * @param options - Configuration for engine, database, auth surfaces, and skills.
 * @returns A fully initialized {@link Conduit} instance ready for connector/handler registration.
 *
 * @example
 * ```ts
 * const app = createConduit({ db: './data/conduit.db' })
 * app.on('user:signup', async (ctx) => {
 *   const slack = ctx.connector('slack')
 *   await slack.postMessage({ channel: '#signups', text: `New user!` })
 *   return { success: true }
 * })
 * await app.listen(3000)
 * ```
 */
export function createConduit(options: ConduitOptions = {}): Conduit {
  let conduitDb: ConduitDb | null = null
  const engineOpts = { ...options.engine }
  const conduitDbPath = resolveConduitDbPath(options, engineOpts)

  if (conduitDbPath) {
    conduitDb = createConduitDb(conduitDbPath)
    engineOpts.store = { type: 'sqlite', path: conduitDbPath }
  }

  const cronManager = conduitDb ? createCronManager({
    db: conduitDb,
    emit: (event, payload) => {
      // Record in connector observability as virtual connector 'cron'
      try {
        emitConnectorEvent({ type: 'connector:event', connector: 'cron', event })
      } catch { /* observability must never break cron */ }
      engine.emit(event, payload)
    },
  }) : null

  // Don't pass server option, conduit manages its own server
  delete engineOpts.server
  const engine = createEngine(engineOpts)
  const registered = new Map<string, RegisteredConnector>()
  const connectorSubscribers = new Set<(event: ConnectorEvent) => void>()

  // Auth hooks applied by path pattern during server composition
  const authHooks = options.server?.auth
  const authState: ConduitAuditAuthState = {
    operator: Boolean(authHooks?.operator),
    ingress: Boolean(authHooks?.ingress),
    public: Boolean(authHooks?.public),
  }
  const operatorExclude = options.server?.operatorExclude ?? []
  let handlerCount = 0
  let serverApp: Hono | null = null
  let httpServer: ReturnType<typeof serve> | null = null
  const loadedSkills = loadSkills(options.skills)
  const processEmits = new Map<string, EmitDefinition[]>()
  const connectorObservability = createConnectorObservabilityRecorder({
    store: conduitDb ?? createMemoryConnectorObservabilityStore(),
  })
  const knownAuditRoutes = new Map<string, ConduitAuditRoute>()

  function recordAuditRoute(route: ConduitAuditRoute): void {
    knownAuditRoutes.set(routeAuditKey(route.method, route.path), route)
  }

  function buildKnownAuditRoute(input: {
    method: string
    path: string
    surface: ConduitAuditRoute['surface']
    origin: ConduitAuditRoute['origin']
    guards?: string[]
    note?: string
  }): ConduitAuditRoute {
    return buildAuditRoute({
      method: input.method,
      path: input.path,
      surface: input.surface,
      origin: input.origin,
      guards: input.guards,
      coverage: 'classified',
      note: input.note,
    })
  }

  function emitConnectorEvent(event: ConnectorEvent): void {
    if (event.type === 'connector:internal:error') {
      try {
        connectorObservability.record(event)
      } catch {
        /* observability must never break conduit */
      }
      if (options.onConnectorEvent) {
        try {
          options.onConnectorEvent(event)
        } catch {
          /* user hook must never break conduit */
        }
      }
      return
    }

    try {
      connectorObservability.record(event)
    } catch (err) {
      emitConnectorEvent({ type: 'connector:internal:error', connector: 'connector' in event ? event.connector : undefined, error: err, context: 'observability' })
    }

    if (options.onConnectorEvent) {
      try {
        options.onConnectorEvent(event)
      } catch (err) {
        emitConnectorEvent({ type: 'connector:internal:error', connector: 'connector' in event ? event.connector : undefined, error: err, context: 'onConnectorEvent' })
      }
    }

    for (const listener of connectorSubscribers) {
      try {
        listener(event)
      } catch {
        /* connector event subscribers must never break conduit */
      }
    }
  }

  function stringifyConnectorError(error: unknown): string {
    if (error instanceof Error) return error.message
    return String(error)
  }

  function updateConnectorStatus(connectorName: string, status: ConnectorRuntimeStatus, message?: string | null): void {
    emitConnectorEvent({ type: 'connector:status', connector: connectorName, status, message })
  }

  function emitConnectorPayload(connectorName: string, event: string, payload: unknown): void {
    try {
      const eventName = `${connectorName}:${event}`
      engine.emit(eventName, wrapPayload(`connector/${connectorName}`, event, payload))
      emitConnectorEvent({ type: 'connector:event', connector: connectorName, event })
    } catch (err) {
      emitConnectorEvent({
        type: 'connector:error',
        connector: connectorName,
        phase: 'emit',
        event,
        error: stringifyConnectorError(err),
      })
      throw err
    }
  }

  function getRegistered(name: string): RegisteredConnector {
    const conn = registered.get(name)
    if (!conn) throw new Error(`Connector not found: ${name}`)
    return conn
  }

  function getAuthClientByName(name: string): AuthClient {
    if (!conduitDb) throw new Error('Auth requires a database, pass db path to createConduit()')
    const config = conduitDb.getAuthConfig(name)
    if (!config) throw new Error(`Auth config not found: ${name}`)
    if (!config.isActive) throw new Error(`Auth config is inactive: ${name}`)
    return createAuthClient(config, conduitDb)
  }

  function withConfigDefaults(definition: ConnectorDefinition, config: Record<string, unknown>): Record<string, unknown> {
    const defaults = Object.fromEntries(
      Object.entries(definition.config ?? {})
        .filter(([, field]) => field.default !== undefined)
        .map(([key, field]) => [key, field.default]),
    )

    return {
      ...defaults,
      ...config,
    }
  }

  function buildMethodContext(conn: RegisteredConnector, methodName: string): ConnectorMethodContext {
    return {
      emit(event: string, payload: unknown) {
        emitConnectorPayload(conn.manifest.name, event, payload)
      },
      status(status, info) {
        updateConnectorStatus(conn.manifest.name, status, info?.message ?? null)
      },
      config: conn.config,
      auth: conn.auth,
      routes: conn.routes,
      connector: conn.manifest,
      method: methodName,
    }
  }

  async function invokeConnectorMethod(conn: RegisteredConnector, methodName: string, input: unknown): Promise<unknown> {
    const method = conn.definition.methods?.[methodName]
    if (!method) {
      throw new Error(`Connector "${conn.manifest.name}" does not implement method "${methodName}"`)
    }

    const validatedInput = method.validateInput ? method.validateInput.parse(input) : input
    const methodCtx = buildMethodContext(conn, methodName)
    emitConnectorEvent({ type: 'connector:method:start', connector: conn.manifest.name, method: methodName })
    const startedAt = Date.now()

    try {
      let result: unknown
      const runtimeMethod = conn.runtime.methods?.[methodName]
      if (runtimeMethod) {
        result = await runtimeMethod(validatedInput, methodCtx)
      } else if (method.run) {
        result = await method.run(validatedInput, methodCtx)
      } else if (method.http) {
        result = await executeHttpMethod({
          definition: method.http,
          input: validatedInput,
          config: conn.config,
          auth: typeof conn.opts?.auth === 'object' ? conn.opts.auth : undefined,
          client: typeof conn.opts?.auth === 'string' || conn.auth ? (conn.auth ?? undefined) : undefined,
        })
      } else {
        throw new Error(`Connector "${conn.manifest.name}" method "${methodName}" has no implementation`)
      }

      const validatedOutput = method.validateOutput ? method.validateOutput.parse(result) : result
      emitConnectorEvent({
        type: 'connector:method:success',
        connector: conn.manifest.name,
        method: methodName,
        durationMs: Date.now() - startedAt,
      })
      return validatedOutput
    } catch (err) {
      emitConnectorEvent({
        type: 'connector:method:error',
        connector: conn.manifest.name,
        method: methodName,
        error: stringifyConnectorError(err),
        durationMs: Date.now() - startedAt,
      })
      throw err
    }
  }

  function createConnectorHandle(conn: RegisteredConnector): Record<string, unknown> & { manifest: ConnectorManifest } {
    const handle: Record<string, unknown> & { manifest: ConnectorManifest } = {
      manifest: conn.manifest,
    }

    for (const methodName of Object.keys(conn.definition.methods ?? {})) {
      handle[methodName] = (input: unknown) => invokeConnectorMethod(conn, methodName, input)
    }

    return handle
  }

  function wrapHandler<T>(handler: ConduitHandler<T>, processName: string): Handler {
    return async (ctx: HandlerContext) => {
      const emits = processEmits.get(processName) ?? []
      let effectCount = 0

      function getConnectorHandle(name: string): ConnectorHandle {
        return getRegistered(name).handle
      }

      async function decide(opts: DecideOptions): Promise<HandlerResult> {
        if (!opts.connector) throw new Error('ctx.decide() requires a connector name')
        if (emits.length === 0) throw new Error('ctx.decide() requires emits to be declared on the process')

        const context = buildDescribeContext(opts.connector)
        const tools = emitsToTools(emits)

        const messages: LLMMessage[] = []
        if (opts.history) messages.push(...opts.history)
        messages.push({ role: 'user', content: `Current event: ${ctx.event}\n\nPayload: ${JSON.stringify(ctx.payload)}\n\nInstruction: ${opts.instruction}` })

        const request = {
          model: opts.model,
          messages: [{ role: 'system' as const, content: context.system }, ...messages],
          tools,
          temperature: opts.temperature,
        }

        const callIndex = effectCount++
        const llmConnector = getConnectorHandle(opts.connector!)
        if (typeof llmConnector.complete !== 'function') {
          throw new Error(`Connector "${opts.connector}" does not implement complete()`)
        }
        const response = (await ctx.effect(`decide:${processName}:${ctx.runId}:${callIndex}`, () => (llmConnector.complete as (input: unknown) => Promise<unknown>)(request))) as LLMResponse

        if (!response.toolCalls?.length) {
          throw new Error(`LLM did not return a tool call, expected one of: ${emits.map((e) => e.event).join(', ')}`)
        }

        const chosen = response.toolCalls[0]
        const resolvedEvent = fromToolName(chosen.name, emits)
        if (!resolvedEvent) {
          throw new Error(`LLM chose "${chosen.name}" which is not a declared emit. Valid: ${emits.map((e) => e.event).join(', ')}`)
        }

        return {
          success: true,
          triggerEvent: resolvedEvent,
          payload: chosen.arguments.payload ?? chosen.arguments,
        }
      }

      function buildDescribeContext(llmConnector?: string): DescribeContextResult {
        return assembleContext({
          event: ctx.event,
          payload: ctx.payload,
          connectors: [...registered.values()].map((r) => r.manifest),
          skills: loadedSkills,
          emits,
          llmConnector,
        })
      }

      const conduitCtx: ConduitHandlerContext = {
        ...ctx,
        connector: getConnectorHandle,
        auth: getAuthClientByName,
        decide,
        describeContext: () => buildDescribeContext(),
      }
      const result = await handler(conduitCtx as ConduitHandlerContext<T>)

      if (result.triggerEvent) {
        const incomingEvent = ctx.payload as { id?: string } | undefined
        result.payload = wrapPayload(`process/${processName}`, result.triggerEvent, result.payload, incomingEvent?.id)
      }

      return result
    }
  }

  // Use a lazy getter, devServer is created after conduit object exists
  // so conduit-only routes and connector routes can be registered on it
  function getApp() {
    if (!serverApp) throw new Error('Server not initialized')
    return serverApp
  }

  async function startRegisteredConnector(entry: RegisteredConnector, phase: 'start' | 'reconnect' = 'start'): Promise<void> {
    const connectorName = entry.manifest.name
    updateConnectorStatus(connectorName, phase === 'reconnect' ? 'reconnecting' : 'starting')
    const startedAt = Date.now()
    try {
      await entry.runtime.start?.()
      emitConnectorEvent({
        type: phase === 'reconnect' ? 'connector:reconnect' : 'connector:start',
        connector: connectorName,
        durationMs: Date.now() - startedAt,
      })
      updateConnectorStatus(connectorName, 'healthy')
    } catch (err) {
      emitConnectorEvent({
        type: 'connector:error',
        connector: connectorName,
        phase,
        error: stringifyConnectorError(err),
      })
      updateConnectorStatus(connectorName, 'errored', stringifyConnectorError(err))
      throw err
    }
  }

  async function stopRegisteredConnector(entry: RegisteredConnector): Promise<void> {
    const connectorName = entry.manifest.name
    const startedAt = Date.now()
    try {
      await entry.runtime.stop?.()
      emitConnectorEvent({
        type: 'connector:stop',
        connector: connectorName,
        durationMs: Date.now() - startedAt,
      })
      updateConnectorStatus(connectorName, 'stopped')
    } catch (err) {
      emitConnectorEvent({
        type: 'connector:error',
        connector: connectorName,
        phase: 'stop',
        error: stringifyConnectorError(err),
      })
      updateConnectorStatus(connectorName, 'errored', stringifyConnectorError(err))
      throw err
    }
  }

  const conduit: Conduit = {
    on(event, handler) {
      const name = `${event}#${++handlerCount}`
      engine.register(name, event, wrapHandler(handler, name))
    },

    process(config) {
      const emitDefs = config.emits?.map(normalizeEmit) ?? []
      const emitStrings = config.emits?.map(emitToString)
      processEmits.set(config.name, emitDefs)

      const opts: { retry?: RetryPolicy; concurrency?: number; emits?: string[] } = {}
      if (config.retry) opts.retry = config.retry
      const resolvedConcurrency = config.concurrency ?? (config.singleton ? 1 : undefined)
      if (resolvedConcurrency !== undefined) opts.concurrency = resolvedConcurrency
      if (emitStrings?.length) opts.emits = emitStrings
      const hasOpts = Object.keys(opts).length > 0 ? opts : undefined

      if (config.schema) {
        engine.register(config.name, config.on, config.schema, wrapHandler(config.run, config.name), hasOpts)
      } else {
        engine.register(config.name, config.on, wrapHandler(config.run as ConduitHandler, config.name), hasOpts)
      }
    },

    async connector(def, opts) {
      const manifest = toConnectorManifest(def)
      const setup = def.setup

      // Stop existing connector if re-registering
      const existing = registered.get(manifest.name)
      if (existing) {
        await stopRegisteredConnector(existing)
      }

      // Build connector context, DB config as base, code config overrides
      const routes = new Hono()
      const auth = typeof opts?.auth === 'string' ? getAuthClientByName(opts.auth) : conduitDb?.getAuthConfig(manifest.name) ? getAuthClientByName(manifest.name) : null
      const dbConfig = conduitDb?.getConnectorConfig(manifest.name) ?? {}
      const config = withConfigDefaults(def, {
        ...dbConfig,
        ...opts?.config,
      })

      const ctx = {
        emit(event: string, payload: unknown) {
          emitConnectorPayload(manifest.name, event, payload)
        },
        status(status: ConnectorRuntimeStatus, info?: { message?: string | null }) {
          updateConnectorStatus(manifest.name, status, info?.message ?? null)
        },
        config,
        auth,
        routes,
      }

      updateConnectorStatus(manifest.name, 'starting')
      let runtime
      try {
        runtime = (await setup?.(ctx)) ?? {}
      } catch (err) {
        emitConnectorEvent({
          type: 'connector:error',
          connector: manifest.name,
          phase: 'setup',
          error: stringifyConnectorError(err),
        })
        updateConnectorStatus(manifest.name, 'errored', stringifyConnectorError(err))
        throw err
      }

      const entry: RegisteredConnector = {
        definition: def,
        manifest,
        runtime,
        routes,
        config,
        auth,
        opts,
        handle: { manifest },
      }
      entry.handle = createConnectorHandle(entry)
      registered.set(manifest.name, entry)

      // Mount connector routes on the root app (ingress middleware applied by path)
      const connectorBasePath = `/connectors/${manifest.name}`
      getApp().route(connectorBasePath, routes)
      for (const route of routes.routes.filter(includeAuditRoute)) {
        recordAuditRoute(buildKnownAuditRoute({
          method: route.method,
          path: joinAuditPath(connectorBasePath, route.path),
          surface: 'ingress',
          origin: 'connector',
          guards: inferSurfaceGuards(connectorBasePath, 'ingress', authState, operatorExclude),
        }))
      }
      await startRegisteredConnector(entry, existing ? 'reconnect' : 'start')
    },

    async reconnect(connectorName) {
      const entry = registered.get(connectorName)
      if (!entry) throw new Error(`Connector not found: ${connectorName}`)
      await conduit.connector(entry.definition, entry.opts)
    },

    auth: getAuthClientByName,

    getConnectors() {
      return [...registered.values()].map((r) => r.manifest)
    },

    listConnectorStatuses() {
      return connectorObservability.listStatuses()
    },

    getConnectorStatus(connectorName) {
      return connectorObservability.listStatuses().find((status) => status.connectorName === connectorName) ?? null
    },

    getConnectorObservability(connectorName, query) {
      return connectorObservability.getReport(connectorName, query)
    },

    subscribeConnectorEvents(listener) {
      connectorSubscribers.add(listener)
      return () => {
        connectorSubscribers.delete(listener)
      }
    },

    async invoke(connectorName, methodName, input?) {
      const conn = getRegistered(connectorName)
      return invokeConnectorMethod(conn, methodName, input)
    },

    getAuditReport() {
      const entries = new Map(knownAuditRoutes)
      const currentRoutes = getApp().routes.filter(includeAuditRoute)

      for (const route of currentRoutes) {
        const key = routeAuditKey(route.method, route.path)
        if (entries.has(key)) continue

        const inferred = inferAuditSurface(route.path, operatorExclude)
        entries.set(key, buildAuditRoute({
          method: route.method,
          path: route.path,
          surface: inferred.surface,
          origin: 'raw',
          guards: inferSurfaceGuards(route.path, inferred.surface, authState, operatorExclude),
          coverage: 'inferred',
          note: inferred.note,
        }))
      }

      return createAuditReport([...entries.values()])
    },

    webhook(path, options) {
      const handler = async (c: any) => {
        const body = await c.req.json()
        const eventType = typeof options.eventType === 'function' ? options.eventType(body) : options.eventType
        conduit.emit(eventType, body)
        return c.json({ received: true })
      }
      if (options.verify) {
        getApp().post(path, options.verify, handler)
      } else {
        getApp().post(path, handler)
      }

      const guards = inferSurfaceGuards(path, 'ingress', authState, operatorExclude)
      if (options.verify) guards.push('webhook verifier')
      recordAuditRoute(buildKnownAuditRoute({
        method: 'POST',
        path,
        surface: 'ingress',
        origin: 'webhook',
        guards,
      }))
    },

    cron(name, pattern, opts) {
      if (!cronManager) throw new Error('cron() requires a database. Configure a db path in ConduitOptions or CONDUIT_DB_PATH.')
      cronManager.register(name, pattern, opts)
    },

    getCronJobs() {
      return cronManager?.getJobs() ?? []
    },

    pauseCron(name) {
      if (!cronManager) return false
      return cronManager.pause(name)
    },

    resumeCron(name) {
      if (!cronManager) return false
      return cronManager.resume(name)
    },

    emit(event, payload, opts) {
      return engine.emit(event, wrapPayload('app/emit', event, payload), opts)
    },

    emitAndWait(event, payload, opts) {
      return engine.emitAndWait(event, wrapPayload('app/emit', event, payload), opts)
    },

    get hono() {
      return getApp()
    },
    db: conduitDb,

    getRun: (id) => engine.getRun(id),
    getRunning: () => engine.getRunning(),
    getCompleted: () => engine.getCompleted(),
    getErrored: () => engine.getErrored(),
    getIdle: () => engine.getIdle(),
    getChain: (runId) => engine.getChain(runId),
    getProcesses: () => engine.getProcesses(),
    getEffects: (runId) => engine.getEffects(runId),
    getGraph: () => engine.getGraph(),
    countByState: (state) => engine.countByState(state),
    getRunsByStatusPaginated: (status, limit, offset, opts) => engine.getRunsByStatusPaginated(status, limit, offset, opts),
    getRunsPaginated: (state, limit, offset, opts) => engine.getRunsPaginated(state, limit, offset, opts),
    getMetrics: () => engine.getMetrics(),
    getObservability: (query) => engine.getObservability(query),
    subscribeEvents: (listener) => engine.subscribeEvents(listener),
    retryRun: (runId) => engine.retryRun(runId),
    requeueDead: (runId) => engine.requeueDead(runId),
    resume: (runId, payload) => engine.resume(runId, payload),

    drain(timeoutMs) {
      return engine.drain(timeoutMs)
    },

    async listen(port = 3000, host = '0.0.0.0') {
      const app = getApp()
      const address = await new Promise<{ host: string; port: number }>((resolve, reject) => {
        try {
          const s = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
            resolve({ host: info.address as string, port: info.port })
          })
          httpServer = s
          s.once('error', reject)
        } catch (err) {
          reject(err)
        }
      })
      return { app, address, stop: () => conduit.stop() }
    },

    async stop() {
      if (httpServer) {
        await new Promise<void>((res, rej) => httpServer!.close((err) => (err ? rej(err) : res())))
        httpServer = null
      }
      cronManager?.stop()
      for (const entry of registered.values()) {
        await stopRegisteredConnector(entry)
      }
      connectorObservability.close()
      await engine.stop({ graceful: true })
      if (conduitDb) conduitDb.close()
    },
  }

  // Build composed server: middleware BEFORE routes.
  const candidateUiDir = path.join(__dirname, '../ui')
  const conduitUiDir = fs.existsSync(path.join(candidateUiDir, 'app.js')) ? candidateUiDir : path.join(__dirname, '../../dist/ui')

  const root = new Hono()

  // 1. Public surface: health/readiness (always open)
  if (authHooks?.public) {
    root.use('/livez', authHooks.public)
    root.use('/readyz', authHooks.public)
  }
  root.get('/livez', (c) => c.json({ ok: true }))
  root.get('/readyz', (c) => c.json({ ok: true, uptime: process.uptime() }))

  // 2. Ingress surface middleware (connector + webhook routes mount later)
  if (authHooks?.ingress) {
    root.use('/connectors/*', authHooks.ingress)
    root.use('/hooks/*', authHooks.ingress)
  }

  // 3. Operator surface middleware: catch-all, skip public/ingress/excluded paths
  if (authHooks?.operator) {
    root.use('*', async (c, next) => {
      const p = c.req.path
      if (p === '/livez' || p === '/readyz') return next()
      if (p.startsWith('/connectors/') || p.startsWith('/hooks/')) return next()
      for (const prefix of operatorExclude) {
        if (p === prefix || p.startsWith(prefix + '/')) return next()
      }
      return authHooks.operator!(c, next)
    })
  }

  // 4. Register routes after middleware
  registerRoutes(root, conduit)
  registerConduitRoutes(root, conduit)
  serveDashboard(root, conduitUiDir)

  for (const route of root.routes.filter(includeAuditRoute)) {
    const surface = route.path === '/livez' || route.path === '/readyz' ? 'public' : 'operator'
    const origin = route.path === '/livez' || route.path === '/readyz'
      ? 'conduit'
      : route.path.startsWith('/api/')
        ? 'conduit'
        : 'engine'

    recordAuditRoute(buildKnownAuditRoute({
      method: route.method,
      path: route.path,
      surface,
      origin,
      guards: inferSurfaceGuards(route.path, surface, authState, operatorExclude),
    }))
  }

  serverApp = root

  queueMicrotask(() => {
    if (cronManager) {
      cronManager.start()
      try {
        emitConnectorEvent({ type: 'connector:status', connector: 'cron', status: 'healthy' })
      } catch { /* observability must never break cron */ }
    }
  })

  return conduit
}
