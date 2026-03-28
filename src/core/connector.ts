import type { Schema } from '@yellatech/engine'
import type { Hono } from 'hono'
import type { AuthClient } from './auth.js'
import type { ConnectorRuntimeStatus } from './connector-observability.js'
import type { OutboundAuth } from './outbound-auth.js'

/** Describes a single configuration field exposed by a connector. */
export interface ConnectorConfigField {
  required?: boolean
  /** When true, the value is masked in the dashboard and API responses. */
  secret?: boolean
  description?: string
  default?: unknown
}

/** Declares an event type that a connector can emit. Used for audit and LLM context assembly. */
export interface ConnectorEventDefinition {
  description?: string
  /** JSON Schema describing the event payload shape. */
  payload?: Record<string, unknown>
}

/** Public metadata for a connector method, exposed in manifests and LLM tool surfaces. */
export interface ConnectorMethodManifest {
  description: string
  /** Permissions required to invoke this method (informational, surfaced in audit). */
  permissions?: string[]
  /** JSON Schema for method input. */
  input?: Record<string, unknown>
  /** JSON Schema for method output. */
  output?: Record<string, unknown>
}

/** Declarative HTTP method definition with template resolution for config/input values. */
export interface ConnectorHttpMethodDefinition {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  baseUrl?: string
  query?: Record<string, unknown>
  headers?: Record<string, unknown>
  body?: unknown
  auth?: OutboundAuth
}

/** Context provided to a connector's `setup()` function. */
export interface ConnectorContext {
  /** Emit an event into the engine as `connectorName:event`. */
  emit(event: string, payload: unknown): void
  /** Report the connector's runtime status for observability. */
  status(status: ConnectorRuntimeStatus, info?: { message?: string | null }): void
  /** Merged configuration (DB defaults + code overrides). */
  config: Record<string, unknown>
  /** Auth client for outbound requests, or null if no auth configured. */
  auth: AuthClient | null
  /** Hono instance for registering connector-specific HTTP routes (mounted at `/connectors/{name}`). */
  routes: Hono
}

/** Extended context passed to connector method implementations, adding the connector manifest and method name. */
export interface ConnectorMethodContext extends ConnectorContext {
  connector: ConnectorManifest
  method: string
}

/**
 * Full method definition including validation schemas and implementation.
 *
 * Methods resolve in priority order: runtime method > `run` function > `http` definition.
 */
export interface ConnectorMethodDefinition<TInput = unknown, TOutput = unknown> extends ConnectorMethodManifest {
  /** Zod-compatible schema to validate input before execution. */
  validateInput?: Schema<TInput>
  /** Zod-compatible schema to validate output before returning. */
  validateOutput?: Schema<TOutput>
  /** Declarative HTTP request definition with template interpolation. */
  http?: ConnectorHttpMethodDefinition
  /** Imperative method implementation. Takes precedence over `http` if both are defined. */
  run?: (input: TInput, ctx: ConnectorMethodContext) => Promise<TOutput> | TOutput
}

/** Read-only public metadata extracted from a ConnectorDefinition. Safe to serialize and expose. */
export interface ConnectorManifest {
  name: string
  version: string
  description?: string
  events?: Record<string, ConnectorEventDefinition>
  methods?: Record<string, ConnectorMethodManifest>
  config?: Record<string, ConnectorConfigField>
}

/** Runtime object returned from a connector's `setup()`. Provides lifecycle hooks and runtime method overrides. */
export interface ConnectorRuntime {
  start?(): Promise<void> | void
  stop?(): Promise<void> | void
  /** Runtime method implementations. These take priority over definition-level `run` and `http`. */
  methods?: Record<string, (input: unknown, ctx: ConnectorMethodContext) => Promise<unknown> | unknown>
}

/**
 * Complete connector definition: metadata, events, methods, config schema, and setup function.
 *
 * The `setup()` function receives a {@link ConnectorContext} and returns a {@link ConnectorRuntime}
 * with optional lifecycle hooks and runtime method overrides.
 */
export interface ConnectorDefinition {
  name: string
  version: string
  description?: string
  events?: Record<string, ConnectorEventDefinition>
  methods?: Record<string, ConnectorMethodDefinition>
  config?: Record<string, ConnectorConfigField>
  setup?(ctx: ConnectorContext): ConnectorRuntime | Promise<ConnectorRuntime>
}

/** Internal bookkeeping for a connector that has been registered with a conduit instance. */
export interface RegisteredConnector {
  definition: ConnectorDefinition
  manifest: ConnectorManifest
  runtime: ConnectorRuntime
  routes: Hono
  config: Record<string, unknown>
  auth: AuthClient | null
  opts?: { config?: Record<string, unknown>; auth?: string | OutboundAuth }
  handle: Record<string, unknown> & { manifest: ConnectorManifest }
}

/**
 * Extract the public {@link ConnectorManifest} from a {@link ConnectorDefinition},
 * stripping implementation details (setup, run, http, validation schemas).
 */
export function toConnectorManifest(definition: ConnectorDefinition): ConnectorManifest {
  const methods = definition.methods
    ? Object.fromEntries(
        Object.entries(definition.methods).map(([name, method]) => [
          name,
          {
            description: method.description,
            permissions: method.permissions,
            input: method.input,
            output: method.output,
          },
        ]),
      )
    : undefined

  return {
    name: definition.name,
    version: definition.version,
    description: definition.description,
    events: definition.events,
    methods,
    config: definition.config,
  }
}

/**
 * Helper to create a type-safe {@link ConnectorDefinition}.
 *
 * Accepts either a full definition object, or a manifest + setup function pair.
 *
 * @example
 * ```ts
 * const myConnector = defineConnector({
 *   name: 'slack',
 *   version: '1.0.0',
 *   events: { message: { description: 'New message received' } },
 *   setup(ctx) {
 *     return { start() { ... }, stop() { ... } }
 *   },
 * })
 * ```
 */
export function defineConnector(definition: ConnectorDefinition): ConnectorDefinition
export function defineConnector(manifest: ConnectorManifest, setup: ConnectorDefinition['setup']): ConnectorDefinition
export function defineConnector(definitionOrManifest: ConnectorDefinition | ConnectorManifest, setup?: ConnectorDefinition['setup']): ConnectorDefinition {
  if (setup) {
    return {
      ...definitionOrManifest,
      setup,
    }
  }

  return definitionOrManifest
}
