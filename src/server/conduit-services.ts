import { defaultBucketMsForWindow } from '@yellatech/engine'
import type { Conduit } from '../core/app.js'

const STREAM_MIN_INTERVAL_MS = 10_000

type StreamTimerKey = 'connectors' | 'engine' | 'connector'

type ObservabilityWindowQuery = {
  from?: number
  to?: number
  windowMs?: number
  bucketMs?: number
  errorLimit?: number
}

type ConnectorConfigInput = {
  name: string
  baseUrl: string
  authType: string
  authConfig?: Record<string, unknown>
}

function listConnectorsWithStatus(conduit: Conduit) {
  const statuses = new Map(conduit.listConnectorStatuses().map((status) => [status.connectorName, status]))
  return conduit.getConnectors().map((connector) => ({
    ...connector,
    status: statuses.get(connector.name) ?? null,
  }))
}

export function createConduitRouteServices(conduit: Conduit) {
  return {
    live: {
      stream(signal: AbortSignal, opts: { includeConnectors: boolean; engineWindow?: string; engineWindowMs?: number; connectorName?: string; connectorWindow?: string; connectorWindowMs?: number }) {
        const { includeConnectors, engineWindow, engineWindowMs, connectorName, connectorWindow, connectorWindowMs } = opts
        const encoder = new TextEncoder()
        let engineUnsubscribe: (() => void) | null = null
        let connectorUnsubscribe: (() => void) | null = null
        let heartbeat: ReturnType<typeof setInterval> | null = null
        const timers: Record<StreamTimerKey, ReturnType<typeof setTimeout> | null> = {
          connectors: null,
          engine: null,
          connector: null,
        }
        const lastSentAt: Record<StreamTimerKey, number> = {
          connectors: 0,
          engine: 0,
          connector: 0,
        }
        let closed = false
        let cleanup: (() => void) | null = null

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const send = (payload: unknown) => {
              if (closed) return
              try {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
              } catch {
                cleanup?.()
              }
            }

            const clearTimer = (key: StreamTimerKey) => {
              if (!timers[key]) return
              clearTimeout(timers[key]!)
              timers[key] = null
            }

            const sendConnectors = (track = true) => {
              if (!includeConnectors) return
              clearTimer('connectors')
              const at = Date.now()
              if (track) lastSentAt.connectors = at
              send({ kind: 'connectors', at, connectors: listConnectorsWithStatus(conduit) })
            }

            const sendEngineObservability = (track = true) => {
              if (!engineWindow || !engineWindowMs) return
              clearTimer('engine')
              const to = Date.now()
              if (track) lastSentAt.engine = to
              send({
                kind: 'engine-observability',
                at: to,
                window: engineWindow,
                report: conduit.getObservability({
                  from: Math.max(0, to - engineWindowMs),
                  to,
                  bucketMs: defaultBucketMsForWindow(engineWindowMs),
                }),
              })
            }

            const sendConnectorObservability = (track = true) => {
              if (!connectorName || !connectorWindow || !connectorWindowMs) return
              clearTimer('connector')
              const to = Date.now()
              if (track) lastSentAt.connector = to
              send({
                kind: 'connector-observability',
                at: to,
                connectorName,
                window: connectorWindow,
                report: conduit.getConnectorObservability(connectorName, {
                  from: Math.max(0, to - connectorWindowMs),
                  to,
                  bucketMs: defaultBucketMsForWindow(connectorWindowMs),
                }),
              })
            }

            const schedule = (key: StreamTimerKey, flush: () => void, delayMs = 300) => {
              if (timers[key]) return
              const sinceLast = Date.now() - lastSentAt[key]
              const effectiveDelay = Math.max(delayMs, sinceLast >= STREAM_MIN_INTERVAL_MS ? 0 : STREAM_MIN_INTERVAL_MS - sinceLast)
              timers[key] = setTimeout(() => {
                timers[key] = null
                flush()
              }, effectiveDelay)
              timers[key]?.unref?.()
            }

            cleanup = () => {
              if (closed) return
              closed = true
              clearTimer('connectors')
              clearTimer('engine')
              clearTimer('connector')
              if (heartbeat) clearInterval(heartbeat)
              heartbeat = null
              engineUnsubscribe?.()
              engineUnsubscribe = null
              connectorUnsubscribe?.()
              connectorUnsubscribe = null
              try {
                controller.close()
              } catch {
                /* stream already closed */
              }
            }

            send({ kind: 'connected', at: Date.now() })
            if (includeConnectors) sendConnectors(false)
            if (engineWindow && engineWindowMs) sendEngineObservability(false)
            if (connectorName && connectorWindow && connectorWindowMs) sendConnectorObservability(false)

            if (engineWindow && engineWindowMs) {
              engineUnsubscribe = conduit.subscribeEvents(() => {
                schedule('engine', sendEngineObservability)
              })
            }

            if (includeConnectors || (connectorName && connectorWindow && connectorWindowMs)) {
              connectorUnsubscribe = conduit.subscribeConnectorEvents((event) => {
                if (includeConnectors) schedule('connectors', sendConnectors)
                if (connectorName && connectorWindow && connectorWindowMs && event.connector === connectorName) {
                  schedule('connector', sendConnectorObservability)
                }
              })
            }

            heartbeat = setInterval(() => {
              try {
                controller.enqueue(encoder.encode(': keepalive\n\n'))
              } catch {
                cleanup?.()
              }
            }, 15_000)
            heartbeat.unref?.()
            signal.addEventListener('abort', () => cleanup?.(), { once: true })
          },
          cancel() {
            cleanup?.()
          },
        })

        return new Response(stream, {
          headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
          },
        })
      },
    },
    reads: {
      connectors() {
        return listConnectorsWithStatus(conduit)
      },
      connectorExists(name: string) {
        return conduit.getConnectors().some((m) => m.name === name)
      },
      connectorObservability(name: string, query: ObservabilityWindowQuery) {
        const to = query.to ?? Date.now()
        const from = query.from ?? (query.windowMs ? Math.max(0, to - query.windowMs) : undefined)
        const bucketMs = query.bucketMs ?? (query.windowMs ? defaultBucketMsForWindow(query.windowMs) : undefined)
        return conduit.getConnectorObservability(name, { from, to, bucketMs, errorLimit: query.errorLimit })
      },
      authConfigs() {
        if (!conduit.db) return { error: 'No database configured' as const }
        return { data: conduit.db.listAuthConfigs() }
      },
      connectorConfig(name: string) {
        const manifest = conduit.getConnectors().find((m) => m.name === name)
        if (!manifest) return null
        return {
          manifest: manifest.config ?? {},
          values: conduit.db?.getConnectorConfig(name) ?? {},
        }
      },
      audit() {
        return conduit.getAuditReport()
      },
      cronJobs() {
        return conduit.getCronJobs()
      },
    },
    commands: {
      createAuthConfig(input: ConnectorConfigInput) {
        if (!conduit.db) return { error: 'No database configured' as const }
        if (!input.name || !input.baseUrl || !input.authType) {
          return { error: 'Missing required fields: name, baseUrl, authType' as const }
        }
        try {
          const config = conduit.db.upsertAuthConfig({
            name: input.name,
            baseUrl: input.baseUrl,
            authType: input.authType as 'none' | 'api_key' | 'basic' | 'oauth2',
            authConfig: input.authConfig ?? {},
          })
          return { data: config }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return { error: message }
        }
      },
      deleteAuthConfig(name: string) {
        if (!conduit.db) return { error: 'No database configured' as const }
        return conduit.db.deleteAuthConfig(name) ? { deleted: true as const } : { error: 'Not found' as const }
      },
      pauseCron(name: string) {
        const ok = conduit.pauseCron(name)
        if (!ok) return { error: 'not_found' as const }
        return { ok: true }
      },
      resumeCron(name: string) {
        const ok = conduit.resumeCron(name)
        if (!ok) return { error: 'not_found' as const }
        return { ok: true }
      },
      async saveConnectorConfig(name: string, config: Record<string, unknown>) {
        if (!conduit.db) return { error: 'No database configured' as const }
        try {
          conduit.db.setConnectorConfig(name, config)
          await conduit.reconnect(name)
          return { saved: true as const }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return { error: message }
        }
      },
    },
  }
}
