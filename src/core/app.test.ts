import { describe, it, expect, afterEach } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createConduit } from './app.js'
import { defineConnector } from './connector.js'
import type { ConnectorDefinition, ConnectorContext } from './connector.js'
import type { CloudEventV1 } from 'cloudevents'

function createMockConnector(name: string) {
  let emitFn: ConnectorContext['emit'] | null = null
  let started = false
  let stopped = false

  const definition: ConnectorDefinition = defineConnector({
    name,
    version: '0.1.0',
    description: `Mock connector: ${name}`,
    methods: {
      ping: {
        description: 'Ping the connector',
      },
    },
    setup(ctx) {
      emitFn = ctx.emit
      return {
        async start() {
          started = true
        },
        async stop() {
          stopped = true
        },
        methods: {
          async ping(payload: unknown) {
            return { payload }
          },
        },
      }
    },
  })

  return {
    definition,
    triggerEvent(event: string, payload: unknown) {
      if (!emitFn) throw new Error('Connector not registered yet, call app.connector() first')
      emitFn(event, payload)
    },
    get started() {
      return started
    },
    get stopped() {
      return stopped
    },
  }
}

describe('createConduit', () => {
  it('registers and executes handlers with app.on()', async () => {
    const app = createConduit()
    const results: unknown[] = []

    app.on('test:event', async (ctx) => {
      results.push(ctx.payload)
      return { success: true }
    })

    app.emit('test:event', { msg: 'hello' })
    await app.drain()

    expect(results.length).toBe(1)
    const ce = results[0] as CloudEventV1<unknown>
    expect(ce.source).toBe('app/emit')
    expect(ce.type).toBe('test:event')
    expect((ce.data as Record<string, unknown>).msg).toBe('hello')

    await app.stop()
  })

  it('registers handlers with app.process()', async () => {
    const app = createConduit()
    const results: unknown[] = []

    app.process({
      name: 'my-process',
      on: 'test:event',
      run: async (ctx) => {
        results.push(ctx.payload)
        return { success: true }
      },
    })

    app.emit('test:event', { msg: 'hello' })
    await app.drain()

    expect(results.length).toBe(1)
    const ce = results[0] as CloudEventV1<unknown>
    expect(ce.source).toBe('app/emit')
    expect((ce.data as Record<string, unknown>).msg).toBe('hello')

    // Process name shows up in processes
    const processes = app.getProcesses()
    expect(processes[0].name).toBe('my-process')

    await app.stop()
  })

  it('provides connector access in handler context', async () => {
    const mock = createMockConnector('test-svc')
    const app = createConduit()
    await app.connector(mock.definition)
    let methodResult: unknown

    app.on('do:thing', async (ctx) => {
      const svc = ctx.connector('test-svc')
      methodResult = await (svc.ping as (input: unknown) => Promise<unknown>)({
        data: 42,
      })
      return { success: true }
    })

    app.emit('do:thing', {})
    await app.drain()

    expect(methodResult).toEqual({ payload: { data: 42 } })

    await app.stop()
  })

  it('re-registers connector, stopping the previous one', async () => {
    const a = createMockConnector('re-reg')
    const b = createMockConnector('re-reg')
    const app = createConduit()
    await app.connector(a.definition)

    await app.connector(b.definition)
    expect(a.stopped).toBe(true)
  })

  it('wires connector events into engine with prefix', async () => {
    const mock = createMockConnector('mail')
    const app = createConduit()
    await app.connector(mock.definition)
    const results: unknown[] = []

    app.on('mail:incoming', async (ctx) => {
      results.push(ctx.payload)
      return { success: true }
    })

    mock.triggerEvent('incoming', { id: 'msg-1', content: 'test' })

    await app.drain()

    expect(results.length).toBe(1)
    const ce = results[0] as CloudEventV1<unknown>
    expect(ce.source).toBe('connector/mail')
    expect(ce.type).toBe('incoming')
    expect((ce.data as Record<string, unknown>).id).toBe('msg-1')
    expect((ce.data as Record<string, unknown>).content).toBe('test')

    await app.stop()
  })

  it('integrates with cron end-to-end', async () => {
    const dbPath = path.join(os.tmpdir(), `conduit-cron-e2e-${crypto.randomUUID()}.db`)
    const app = createConduit({ db: dbPath })
    const results: unknown[] = []

    app.cron('tick', '* * * * * *')
    app.on('cron:tick', async (ctx) => {
      results.push(ctx.payload)
      return { success: true }
    })

    await new Promise((r) => setTimeout(r, 1500))

    expect(results.length).toBeGreaterThanOrEqual(1)

    await app.stop()
    fs.unlinkSync(dbPath)
  })

  it('exposes engine query methods', async () => {
    const app = createConduit()

    app.process({
      name: 'slow',
      on: 'test:slow',
      run: async () => {
        await new Promise((r) => setTimeout(r, 100))
        return { success: true }
      },
    })

    app.emit('test:slow', {})

    const processes = app.getProcesses()
    expect(processes.length).toBe(1)
    expect(processes[0].name).toBe('slow')

    await app.drain()

    const completed = app.getCompleted()
    expect(completed.length).toBe(1)

    const chain = app.getChain(completed[0].id)
    expect(chain.length).toBe(1)

    await app.stop()
  })

  it('emitAndWait returns completed runs', async () => {
    const app = createConduit()

    app.on('test:echo', async (ctx) => {
      return { success: true, result: ctx.payload }
    })

    const runs = await app.emitAndWait('test:echo', { value: 42 })

    expect(runs.length).toBe(1)
    expect(runs[0].result?.success).toBe(true)

    await app.stop()
  })

  it('handler can trigger chained events', async () => {
    const app = createConduit()
    const steps: string[] = []

    app.process({
      name: 'step-1',
      on: 'pipeline:start',
      run: async () => {
        steps.push('step-1')
        return { success: true, triggerEvent: 'pipeline:middle' }
      },
    })

    app.process({
      name: 'step-2',
      on: 'pipeline:middle',
      run: async () => {
        steps.push('step-2')
        return { success: true, triggerEvent: 'pipeline:end' }
      },
    })

    app.process({
      name: 'step-3',
      on: 'pipeline:end',
      run: async () => {
        steps.push('step-3')
        return { success: true }
      },
    })

    await app.emitAndWait('pipeline:start', {})

    expect(steps).toEqual(['step-1', 'step-2', 'step-3'])

    await app.stop()
  })

  it('wraps triggerEvent payloads as CloudEvents', async () => {
    const app = createConduit()
    const payloads: unknown[] = []

    app.process({
      name: 'step-1',
      on: 'chain:start',
      run: async () => {
        return { success: true, triggerEvent: 'chain:next', payload: { value: 42 } }
      },
    })

    app.on('chain:next', async (ctx) => {
      payloads.push(ctx.payload)
      return { success: true }
    })

    await app.emitAndWait('chain:start', { initial: true })

    expect(payloads.length).toBe(1)
    const ce = payloads[0] as CloudEventV1<unknown>
    expect(ce.source).toBe('process/step-1')
    expect(ce.type).toBe('chain:next')
    expect((ce.data as Record<string, unknown>).value).toBe(42)

    await app.stop()
  })

  it('links CloudEvents with causationid through chains', async () => {
    const app = createConduit()
    const received: CloudEventV1<unknown>[] = []

    app.process({
      name: 'first',
      on: 'chain:a',
      run: async (ctx) => {
        received.push(ctx.payload as CloudEventV1<unknown>)
        return { success: true, triggerEvent: 'chain:b', payload: { step: 1 } }
      },
    })

    app.process({
      name: 'second',
      on: 'chain:b',
      run: async (ctx) => {
        received.push(ctx.payload as CloudEventV1<unknown>)
        return { success: true, triggerEvent: 'chain:c', payload: { step: 2 } }
      },
    })

    app.process({
      name: 'third',
      on: 'chain:c',
      run: async (ctx) => {
        received.push(ctx.payload as CloudEventV1<unknown>)
        return { success: true }
      },
    })

    await app.emitAndWait('chain:a', { step: 0 })

    expect(received.length).toBe(3)

    // First handler gets the app.emit CloudEvent (no causationid)
    expect(received[0].source).toBe('app/emit')
    expect(received[0].type).toBe('chain:a')

    // Second handler gets CloudEvent from first handler
    expect(received[1].source).toBe('process/first')
    expect(received[1].type).toBe('chain:b')
    expect((received[1] as Record<string, unknown>).causationid).toBe(received[0].id)

    // Third handler gets CloudEvent from second handler
    expect(received[2].source).toBe('process/second')
    expect(received[2].type).toBe('chain:c')
    expect((received[2] as Record<string, unknown>).causationid).toBe(received[1].id)

    await app.stop()
  })

  it('stop() halts connectors then engine', async () => {
    const mock = createMockConnector('stoppable')
    const app = createConduit()
    await app.connector(mock.definition)

    await app.stop()

    expect(mock.stopped).toBe(true)
  })

  it('emits connector lifecycle events through onConnectorEvent', async () => {
    const events: string[] = []
    let emitFn: ConnectorContext['emit'] | null = null
    const app = createConduit({
      onConnectorEvent: (event) => events.push(event.type),
    })

    await app.connector(
      defineConnector({
        name: 'observable',
        version: '1.0.0',
        methods: {
          ping: {
            description: 'Ping',
            run: async (input) => input,
          },
        },
        setup(ctx) {
          emitFn = ctx.emit
          ctx.status('healthy')
          return {}
        },
      }),
    )

    app.on('observable:invoke', async (ctx) => {
      await (ctx.connector('observable').ping as (input: unknown) => Promise<unknown>)({ ok: true })
      return { success: true }
    })

    await app.emitAndWait('observable:invoke', {})
    emitFn?.('incoming', { id: 1 })
    await app.drain()
    await app.stop()

    expect(events).toContain('connector:status')
    expect(events).toContain('connector:start')
    expect(events).toContain('connector:method:start')
    expect(events).toContain('connector:method:success')
    expect(events).toContain('connector:event')
    expect(events).toContain('connector:stop')
  })

  it('exposes connector observability reports', async () => {
    const app = createConduit()

    await app.connector(
      defineConnector({
        name: 'reportable',
        version: '1.0.0',
        methods: {
          fail: {
            description: 'Fail',
            run: async () => {
              throw new Error('nope')
            },
          },
        },
      }),
    )

    app.on('reportable:invoke', async (ctx) => {
      try {
        await (ctx.connector('reportable').fail as (input: unknown) => Promise<unknown>)({})
      } catch {}
      return { success: true }
    })

    await app.emitAndWait('reportable:invoke', {})

    const report = app.getConnectorObservability('reportable')
    expect(report.status?.connectorName).toBe('reportable')
    expect(report.summary.methods.failed).toBe(1)
    expect(report.recentErrors[0]?.message).toBe('nope')

    await app.stop()
  })

  it('allows subscribing to connector events', async () => {
    const events: string[] = []
    let emitFn: ConnectorContext['emit'] | null = null
    const app = createConduit()
    const unsubscribe = app.subscribeConnectorEvents((event) => {
      events.push(event.type)
    })

    await app.connector(
      defineConnector({
        name: 'subscribable',
        version: '1.0.0',
        setup(ctx) {
          emitFn = ctx.emit
          ctx.status('healthy')
          return {}
        },
      }),
    )

    emitFn?.('incoming', { id: 1 })
    await app.drain()

    unsubscribe()
    await app.stop()

    expect(events).toContain('connector:status')
    expect(events).toContain('connector:start')
    expect(events).toContain('connector:event')
  })

  it('always exposes hono app', () => {
    const app = createConduit()
    expect(app.hono).toBeDefined()
    expect(typeof app.hono.request).toBe('function')
  })

  it('webhook registers a POST route that emits events', async () => {
    const app = createConduit()
    const results: unknown[] = []

    app.on('github:push', async (ctx) => {
      results.push(ctx.payload)
      return { success: true }
    })

    app.webhook('/hooks/github', {
      eventType: 'github:push',
    })

    const response = await app.hono.request('/hooks/github', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'refs/heads/main' }),
    })

    expect(response.status).toBe(200)
    expect(((await response.json()) as any).received).toBe(true)

    await app.drain()

    expect(results.length).toBe(1)
    const ce = results[0] as CloudEventV1<unknown>
    expect(ce.source).toBe('app/emit')
    expect(ce.type).toBe('github:push')
    expect((ce.data as Record<string, unknown>).ref).toBe('refs/heads/main')

    await app.stop()
  })

  it('webhook supports dynamic event type', async () => {
    const app = createConduit()
    const results: unknown[] = []

    app.on('github:opened', async (ctx) => {
      results.push(ctx.payload)
      return { success: true }
    })

    app.webhook('/hooks/github-dynamic', {
      eventType: (body) => `github:${body.action}`,
    })

    await app.hono.request('/hooks/github-dynamic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'opened', pr: 42 }),
    })

    await app.drain()

    expect(results.length).toBe(1)
    const ce = results[0] as CloudEventV1<unknown>
    expect(ce.type).toBe('github:opened')
    expect((ce.data as Record<string, unknown>).pr).toBe(42)

    await app.stop()
  })
})

describe('CONDUIT_DB_PATH override', () => {
  let tmpDir: string

  afterEach(async () => {
    delete process.env.CONDUIT_DB_PATH
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('should override explicit store config', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'conduit-dbpath-'))
    process.env.CONDUIT_DB_PATH = path.join(tmpDir, 'override.db')
    const app = createConduit({
      engine: { store: { type: 'sqlite', path: path.join(tmpDir, 'original.db') } },
    })
    expect(fs.existsSync(path.join(tmpDir, 'override.db'))).toBe(true)
    expect(fs.existsSync(path.join(tmpDir, 'original.db'))).toBe(false)
    await app.stop()
  })

  it('should force sqlite even when customer uses memory store', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'conduit-dbpath-'))
    process.env.CONDUIT_DB_PATH = path.join(tmpDir, 'forced.db')
    const app = createConduit({
      engine: { store: 'memory' },
    })
    expect(fs.existsSync(path.join(tmpDir, 'forced.db'))).toBe(true)
    await app.stop()
  })
})

describe('cron', () => {
  it('registers a cron job that emits events', async () => {
    const dbPath = path.join(os.tmpdir(), `conduit-cron-app-${crypto.randomUUID()}.db`)
    const app = createConduit({ db: dbPath })
    const results: unknown[] = []

    app.cron('tick', '* * * * * *')
    app.on('cron:tick', async (ctx) => {
      results.push(ctx.payload)
    })

    // Wait for queueMicrotask to start cron + at least one tick
    await new Promise((r) => setTimeout(r, 1500))
    await app.stop()
    fs.unlinkSync(dbPath)

    expect(results.length).toBeGreaterThanOrEqual(1)
  })

  it('throws without a database', () => {
    const app = createConduit()
    expect(() => app.cron('tick', '* * * * * *')).toThrow()
  })

  it('throws on invalid cron pattern', async () => {
    const dbPath = path.join(os.tmpdir(), `conduit-cron-invalid-${crypto.randomUUID()}.db`)
    const app = createConduit({ db: dbPath })
    expect(() => app.cron('bad', 'not a cron')).toThrow()
    await app.stop()
    fs.unlinkSync(dbPath)
  })

  it('pause and resume cron jobs', async () => {
    const dbPath = path.join(os.tmpdir(), `conduit-cron-pause-${crypto.randomUUID()}.db`)
    const app = createConduit({ db: dbPath })

    app.cron('heartbeat', '* * * * * *')

    // Wait for start
    await new Promise((r) => setTimeout(r, 100))

    expect(app.pauseCron('heartbeat')).toBe(true)
    const jobs = app.getCronJobs()
    expect(jobs.length).toBe(1)
    expect(jobs[0].paused).toBe(true)

    expect(app.resumeCron('heartbeat')).toBe(true)
    const resumed = app.getCronJobs()
    expect(resumed[0].paused).toBe(false)

    await app.stop()
    fs.unlinkSync(dbPath)
  })

  it('getCronJobs returns empty without db', () => {
    const app = createConduit()
    expect(app.getCronJobs()).toEqual([])
  })

  it('pauseCron/resumeCron return false without db', () => {
    const app = createConduit()
    expect(app.pauseCron('x')).toBe(false)
    expect(app.resumeCron('x')).toBe(false)
  })
})
