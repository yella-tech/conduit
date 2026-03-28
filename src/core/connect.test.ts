import { describe, it, expect } from 'vitest'
import { createEngine } from '@yellatech/engine'
import { connect } from './connect.js'
import { defineConnector } from './connector.js'
import type { ConnectorContext } from './connector.js'
import type { CloudEventV1 } from 'cloudevents'

function createTickConnector(name = 'ticker') {
  let interval: ReturnType<typeof setInterval> | null = null
  let emitFn: ConnectorContext['emit'] | null = null

  return defineConnector({
    name,
    version: '0.1.0',
    description: 'Emits tick events on an interval',
    setup(ctx) {
      emitFn = ctx.emit
      return {
        async start() {
          interval = setInterval(() => {
            emitFn?.('tick', { id: `tick-${Date.now()}`, content: 'tick' })
          }, 200)
        },
        async stop() {
          if (interval) clearInterval(interval)
        },
      }
    },
  })
}

describe('connect()', () => {
  it('wires connector events into the engine', async () => {
    const engine = createEngine()
    const results: unknown[] = []

    engine.register('log-tick', 'ticker:tick', async ({ payload }) => {
      results.push(payload)
      return { success: true }
    })

    const app = await connect({ engine, connectors: [createTickConnector()] })
    await app.start()

    await new Promise((r) => setTimeout(r, 500))

    expect(results.length).toBeGreaterThanOrEqual(1)
    const first = results[0] as CloudEventV1<unknown>
    expect(first.source).toBe('connector/ticker')
    expect(first.type).toBe('tick')
    const data = first.data as Record<string, unknown>
    expect(data.content).toBe('tick')

    await app.stop()
  })

  it('prefixes events with connector name by default', async () => {
    const engine = createEngine()
    const emitted: string[] = []

    const origEmit = engine.emit.bind(engine)
    engine.emit = (event: string, payload: unknown) => {
      emitted.push(event)
      return origEmit(event, payload)
    }

    const app = await connect({ engine, connectors: [createTickConnector()] })
    await app.start()

    await new Promise((r) => setTimeout(r, 500))

    expect(emitted.some((e) => e === 'ticker:tick')).toBe(true)

    await app.stop()
  })

  it('skips event prefix when disabled', async () => {
    const engine = createEngine()
    const emitted: string[] = []

    const origEmit = engine.emit.bind(engine)
    engine.emit = (event: string, payload: unknown) => {
      emitted.push(event)
      return origEmit(event, payload)
    }

    const app = await connect({ engine, connectors: [createTickConnector()], eventPrefix: false })
    await app.start()

    await new Promise((r) => setTimeout(r, 500))

    expect(emitted.some((e) => e === 'tick')).toBe(true)
    expect(emitted.some((e) => e === 'ticker:tick')).toBe(false)

    await app.stop()
  })

  it('stops connectors and engine on stop()', async () => {
    const engine = createEngine()
    const app = await connect({ engine, connectors: [createTickConnector()] })
    await app.start()

    await new Promise((r) => setTimeout(r, 500))
    await app.stop()

    // engine should be stopped, emit should be safe but no processing
    const emitted: string[] = []
    const origEmit = engine.emit.bind(engine)
    engine.emit = (event: string, payload: unknown) => {
      emitted.push(event)
      return origEmit(event, payload)
    }

    await new Promise((r) => setTimeout(r, 500))
    expect(emitted.length).toBe(0)
  })

  it('works with a connector that has no setup function', async () => {
    const engine = createEngine()
    const noSetup = defineConnector({
      name: 'passive',
      version: '0.1.0',
    })

    const app = await connect({ engine, connectors: [noSetup] })
    await app.start()
    await app.stop()
    // Should not throw
  })

  it('wires multiple connectors', async () => {
    const engine = createEngine()
    const events: string[] = []

    const origEmit = engine.emit.bind(engine)
    engine.emit = (event: string, payload: unknown) => {
      events.push(event)
      return origEmit(event, payload)
    }

    const a = defineConnector({
      name: 'alpha',
      version: '0.1.0',
      setup(ctx) {
        return {
          start() {
            ctx.emit('ready', { from: 'alpha' })
          },
        }
      },
    })
    const b = defineConnector({
      name: 'beta',
      version: '0.1.0',
      setup(ctx) {
        return {
          start() {
            ctx.emit('ready', { from: 'beta' })
          },
        }
      },
    })

    const app = await connect({ engine, connectors: [a, b] })
    await app.start()

    expect(events).toContain('alpha:ready')
    expect(events).toContain('beta:ready')

    await app.stop()
  })

  it('wraps connector events as CloudEvents', async () => {
    const engine = createEngine()
    const payloads: unknown[] = []

    engine.register('log', 'simple:ping', async ({ payload }) => {
      payloads.push(payload)
      return { success: true }
    })

    const simple = defineConnector({
      name: 'simple',
      version: '0.1.0',
      setup(ctx) {
        return {
          start() {
            ctx.emit('ping', { value: 1 })
          },
        }
      },
    })

    const app = await connect({ engine, connectors: [simple] })
    await app.start()
    await engine.drain(2000)

    expect(payloads.length).toBeGreaterThanOrEqual(1)
    const first = payloads[0] as CloudEventV1<unknown>
    expect(first.source).toBe('connector/simple')
    expect(first.type).toBe('ping')

    await app.stop()
  })
})
