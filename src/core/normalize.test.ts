import { describe, it, expect } from 'vitest'
import { createConnectorEvent, wrapPayload } from './normalize.js'

describe('createConnectorEvent', () => {
  it('creates a CloudEvent with connector source', () => {
    const event = createConnectorEvent('slack', 'message', { text: 'hello' })
    expect(event.source).toBe('/connectors/slack')
    expect(event.type).toBe('message')
    expect(event.data).toEqual({ text: 'hello' })
    expect(event.id).toBeTruthy()
    expect(event.time).toBeTruthy()
  })

  it('generates unique IDs', () => {
    const a = createConnectorEvent('slack', 'message', {})
    const b = createConnectorEvent('slack', 'message', {})
    expect(a.id).not.toBe(b.id)
  })
})

describe('wrapPayload', () => {
  it('wraps data in a CloudEvent', () => {
    const event = wrapPayload('connector/slack', 'message', { text: 'hi' })
    expect(event.source).toBe('connector/slack')
    expect(event.type).toBe('message')
    expect(event.data).toEqual({ text: 'hi' })
    expect(event.id).toBeTruthy()
  })

  it('handles undefined data', () => {
    const event = wrapPayload('app/emit', 'ping')
    expect(event.source).toBe('app/emit')
    expect(event.type).toBe('ping')
    expect(event.data).toBeUndefined()
  })

  it('includes causation ID when provided', () => {
    const event = wrapPayload('process/classify', 'ticket:question', { topic: 'billing' }, 'parent-123')
    expect((event as any).causationid).toBe('parent-123')
  })

  it('omits causation ID when not provided', () => {
    const event = wrapPayload('app/emit', 'ping', { ok: true })
    expect((event as any).causationid).toBeUndefined()
  })

  it('generates unique IDs', () => {
    const a = wrapPayload('app/emit', 'a', {})
    const b = wrapPayload('app/emit', 'b', {})
    expect(a.id).not.toBe(b.id)
  })
})
