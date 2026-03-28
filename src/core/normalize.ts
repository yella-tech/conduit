import { CloudEvent } from 'cloudevents'
import crypto from 'node:crypto'

/** Create a CloudEvent with a unique ID, connector source path, and current timestamp. */
export function createConnectorEvent(source: string, type: string, data: Record<string, unknown>): CloudEvent<Record<string, unknown>> {
  return new CloudEvent({
    id: crypto.randomUUID(),
    source: `/connectors/${source}`,
    type,
    time: new Date().toISOString(),
    data,
  })
}

/**
 * Wrap an event payload as a CloudEvent envelope.
 *
 * Used internally to normalize all events (connector, webhook, cron, manual emit)
 * into a consistent CloudEvents format with causation tracking.
 */
export function wrapPayload(source: string, type: string, data?: unknown, causationId?: string): CloudEvent<unknown> {
  return new CloudEvent({
    id: crypto.randomUUID(),
    source,
    type,
    time: new Date().toISOString(),
    ...(data !== undefined ? { data } : {}),
    ...(causationId ? { causationid: causationId } : {}),
  })
}
