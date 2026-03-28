import type { ConnectorDefinition, ConnectorRuntime } from './connector.js'
import { toConnectorManifest } from './connector.js'
import { Hono } from 'hono'
import { wrapPayload } from './normalize.js'

/** Options for the legacy {@link connect} function. Prefer {@link createConduit} for new code. */
export interface ConnectOptions {
  engine: {
    emit: (event: string, payload: unknown) => void
    stop: (opts?: { graceful?: boolean; timeoutMs?: number }) => Promise<void>
  }
  connectors: ConnectorDefinition[]
  eventPrefix?: boolean
}

/** Lightweight wrapper returned by {@link connect} with start/stop lifecycle. */
export interface ConnectedApp {
  start(): Promise<void>
  stop(): Promise<void>
}

/**
 * Legacy connector wiring function. Connects connectors directly to an engine
 * without the full conduit infrastructure (no auth, cron, observability, or dashboard).
 *
 * Prefer {@link createConduit} for new code.
 */
export async function connect(options: ConnectOptions): Promise<ConnectedApp> {
  const { engine, connectors, eventPrefix = true } = options
  const runtimes: ConnectorRuntime[] = []

  for (const def of connectors) {
    const manifest = toConnectorManifest(def)
    const routes = new Hono()
    const ctx = {
      emit(event: string, payload: unknown) {
        const eventName = eventPrefix ? `${manifest.name}:${event}` : event
        engine.emit(eventName, wrapPayload(`connector/${manifest.name}`, event, payload))
      },
      status() {
        // Legacy connect() has no connector observability layer.
      },
      config: {},
      auth: null,
      routes,
    }
    const runtime = (await def.setup?.(ctx)) ?? {}
    runtimes.push(runtime)
  }

  return {
    async start() {
      for (const runtime of runtimes) {
        await runtime.start?.()
      }
    },

    async stop() {
      for (const runtime of runtimes) {
        await runtime.stop?.()
      }
      await engine.stop({ graceful: true })
    },
  }
}
