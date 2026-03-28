import { describe, it, expect, afterEach } from 'vitest'
import { createConduit } from '../core/app.js'
import type { Conduit } from '../core/app.js'
import { defineConnector } from '../core/connector.js'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'

function tmpDb(): string {
  return path.join(os.tmpdir(), `conduit-server-test-${crypto.randomUUID()}.db`)
}

async function readStreamUntil(reader: ReadableStreamDefaultReader<Uint8Array>, decoder: TextDecoder, patterns: string[], maxChunks = 8) {
  let text = ''
  for (let index = 0; index < maxChunks; index += 1) {
    const chunk = await reader.read()
    text += decoder.decode(chunk.value)
    if (patterns.every((pattern) => text.includes(pattern))) {
      return text
    }
  }
  throw new Error(`Stream did not contain expected patterns: ${patterns.join(', ')}`)
}

describe('Server', () => {
  let app: Conduit
  let dbPath: string | null = null

  afterEach(async () => {
    if (app) await app.stop()
    if (dbPath) {
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          fs.unlinkSync(dbPath + suffix)
        } catch {}
      }
      dbPath = null
    }
  })

  it('always exposes a hono app', () => {
    app = createConduit()
    expect(app.hono).toBeDefined()
  })

  describe('API routes', () => {
    it('GET /health returns queue status', async () => {
      app = createConduit()

      app.on('test:event', async () => ({ success: true }))

      const response = await app.hono.request('/health')

      const body = (await response.json()) as any
      expect(response.status).toBe(200)
      expect(body.status).toBe('ok')
      expect(body.queue).toHaveProperty('running')
      expect(body.queue).toHaveProperty('idle')
      expect(body.queue).toHaveProperty('errored')
      expect(body.processes).toHaveLength(1)
    })

    it('GET /metrics returns queue and totals', async () => {
      app = createConduit()

      app.on('test:event', async () => ({ success: true }))
      await app.emitAndWait('test:event', {})

      const response = await app.hono.request('/metrics')
      const body = (await response.json()) as any

      expect(response.status).toBe(200)
      expect(body.queue).toHaveProperty('completed')
      expect(body.totals).toHaveProperty('retries')
      expect(body.totals).toHaveProperty('resumes')
    })

    it('GET /runs returns all runs', async () => {
      app = createConduit()

      app.on('test:echo', async () => ({ success: true }))
      await app.emitAndWait('test:echo', { msg: 'hi' })

      const response = await app.hono.request('/runs')

      const body = (await response.json()) as any
      expect(response.status).toBe(200)
      expect(body.runs.length).toBe(1)
      expect(body.total).toBe(1)
    })

    it('GET /runs?state=completed filters by state', async () => {
      app = createConduit()

      app.on('test:echo', async () => ({ success: true }))
      await app.emitAndWait('test:echo', {})

      const completed = await app.hono.request('/runs?state=completed')
      const idle = await app.hono.request('/runs?state=idle')

      expect(((await completed.json()) as any).runs.length).toBe(1)
      expect(((await idle.json()) as any).runs.length).toBe(0)
    })

    it('GET /runs/:id returns a specific run', async () => {
      app = createConduit()

      app.on('test:echo', async () => ({ success: true }))
      const runs = await app.emitAndWait('test:echo', { v: 1 })

      const response = await app.hono.request(`/runs/${runs[0].id}`)

      const body = (await response.json()) as any
      expect(response.status).toBe(200)
      expect(body.id).toBe(runs[0].id)
      expect(body.state).toBe('completed')
    })

    it('GET /runs/:id returns 404 for unknown run', async () => {
      app = createConduit()

      const response = await app.hono.request('/runs/nonexistent')

      expect(response.status).toBe(404)
    })

    it('GET /runs/:id/chain returns the run chain', async () => {
      app = createConduit()

      app.process({
        name: 'step1',
        on: 'pipe:start',
        run: async () => ({
          success: true,
          triggerEvent: 'pipe:end',
        }),
      })
      app.on('pipe:end', async () => ({ success: true }))

      const runs = await app.emitAndWait('pipe:start', {})
      const rootId = runs[0].id

      const response = await app.hono.request(`/runs/${rootId}/chain`)

      const body = (await response.json()) as any
      expect(response.status).toBe(200)
      expect(body.runs.length).toBe(2)
    })

    it('GET /runs/:id/trace returns Gantt trace data', async () => {
      app = createConduit()

      app.process({
        name: 'step1',
        on: 'trace:start',
        run: async () => ({
          success: true,
          triggerEvent: 'trace:mid',
        }),
      })
      app.process({
        name: 'step2',
        on: 'trace:mid',
        run: async () => ({
          success: true,
          triggerEvent: 'trace:end',
        }),
      })
      app.on('trace:end', async () => ({ success: true }))

      const runs = await app.emitAndWait('trace:start', {})
      const rootId = runs[0].id

      const response = await app.hono.request(`/runs/${rootId}/trace`)

      const body = (await response.json()) as any
      expect(response.status).toBe(200)
      expect(body.spans.length).toBe(3)
      expect(body.spans[0].processName).toBe('step1')
      expect(body.spans[0].depth).toBe(0)
      expect(body.spans[1].depth).toBe(1)
      expect(body.spans[2].depth).toBe(2)
      expect(body.durationMs).toBeGreaterThanOrEqual(0)
      expect(body.minTime).toBeGreaterThan(0)
      expect(body.maxTime).toBeGreaterThanOrEqual(body.minTime)

      for (const span of body.spans) {
        expect(span.idleAt).toBeGreaterThan(0)
        expect(span.runningAt).toBeGreaterThan(0)
        expect(span.completedAt).toBeGreaterThan(0)
        expect(span.state).toBe('completed')
      }
    })

    it('GET /runs/:id/trace returns 404 for unknown run', async () => {
      app = createConduit()

      const response = await app.hono.request('/runs/nonexistent/trace')

      expect(response.status).toBe(404)
    })

    it('POST /emit creates runs', async () => {
      app = createConduit()

      app.on('test:emit', async () => ({ success: true }))

      const response = await app.hono.request('/emit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'test:emit', payload: { data: 42 } }),
      })

      const body = (await response.json()) as any
      expect(response.status).toBe(201)
      expect(body.created).toBe(1)

      await app.drain()
    })

    it('POST /emit returns 400 without event field', async () => {
      app = createConduit()

      const response = await app.hono.request('/emit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: {} }),
      })

      expect(response.status).toBe(400)
    })

    it('POST /emit supports idempotency key', async () => {
      app = createConduit({ engine: { store: 'memory' } })

      app.on('test:idem', async () => ({ success: true }))

      const first = await app.hono.request('/emit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'test:idem', payload: {}, idempotencyKey: 'once' }),
      })

      const second = await app.hono.request('/emit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'test:idem', payload: {}, idempotencyKey: 'once' }),
      })

      expect(((await first.json()) as any).created).toBe(1)
      expect(((await second.json()) as any).created).toBe(0)

      await app.drain()
    })
  })

  describe('Auth config routes', () => {
    it('GET /api/auth returns 501 without db', async () => {
      app = createConduit()
      const res = await app.hono.request('/api/auth')
      expect(res.status).toBe(501)
    })

    it('CRUD auth configs with db', async () => {
      dbPath = tmpDb()
      app = createConduit({ db: dbPath })

      // List empty
      let res = await app.hono.request('/api/auth')
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual([])

      // Create
      res = await app.hono.request('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'slack', baseUrl: 'https://slack.com/api', authType: 'api_key', authConfig: { key: 'xoxb' } }),
      })
      expect(res.status).toBe(201)
      const created = (await res.json()) as any
      expect(created.name).toBe('slack')

      // List with entry
      res = await app.hono.request('/api/auth')
      const list = (await res.json()) as any[]
      expect(list.length).toBe(1)

      // Delete
      res = await app.hono.request('/api/auth/slack', { method: 'DELETE' })
      expect(res.status).toBe(200)

      // Delete again returns 404
      res = await app.hono.request('/api/auth/slack', { method: 'DELETE' })
      expect(res.status).toBe(404)
    })

    it('POST /api/auth returns 400 for missing fields', async () => {
      dbPath = tmpDb()
      app = createConduit({ db: dbPath })

      const res = await app.hono.request('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'test' }),
      })
      expect(res.status).toBe(400)
    })
  })

  describe('Connector config routes', () => {
    it('GET /api/connectors includes connector status', async () => {
      app = createConduit()

      await app.connector(
        defineConnector({
          name: 'status-test',
          version: '1.0.0',
        }),
      )

      const res = await app.hono.request('/api/connectors')
      expect(res.status).toBe(200)
      const body = (await res.json()) as any[]
      expect(body).toHaveLength(1)
      expect(body[0].name).toBe('status-test')
      expect(body[0].status.status).toBe('healthy')
    })

    it('GET /api/connectors/:name/observability returns connector report', async () => {
      app = createConduit()
      let emitConnectorEvent: ((event: string, payload: unknown) => void) | null = null

      await app.connector(
        defineConnector({
          name: 'obs-test',
          version: '1.0.0',
          methods: {
            ping: {
              description: 'Ping',
              run: async (input) => ({ ok: true, input }),
            },
          },
          setup(ctx) {
            emitConnectorEvent = ctx.emit
            return {}
          },
        }),
      )

      app.on('obs:invoke', async (ctx) => {
        await (ctx.connector('obs-test').ping as (input: unknown) => Promise<unknown>)({ msg: 'hi' })
        return { success: true }
      })

      await app.emitAndWait('obs:invoke', {})
      emitConnectorEvent?.('incoming', { id: 'evt-1' })
      await app.drain()

      const res = await app.hono.request('/api/connectors/obs-test/observability?window=1h')
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.connectorName).toBe('obs-test')
      expect(body.status.status).toBe('healthy')
      expect(body.summary.methods.calls).toBe(1)
      expect(body.summary.events.emitted).toBe(1)
      expect(body.bucketSizeMs).toBe(5 * 60_000)
      expect(body.buckets.length).toBeGreaterThan(1)
      expect(body.buckets.some((bucket: any) => bucket.events.emitted === 0 && bucket.methods.calls === 0)).toBe(true)
    })

    it('GET /api/audit reports built-in, webhook, connector, and raw routes', async () => {
      app = createConduit({
        server: {
          auth: {
            operator: async (_c, next) => next(),
            ingress: async (_c, next) => next(),
          },
        },
      })

      app.webhook('/hooks/github', {
        verify: async (_c, next) => next(),
        eventType: 'github:push',
      })

      await app.connector(
        defineConnector(
          {
            name: 'audit-connector',
            version: '0.1.0',
          },
          ({ routes }) => {
            routes.get('/inbound', (c) => c.json({ ok: true }))
            return {}
          },
        ),
      )

      app.hono.get('/custom', (c) => c.text('ok'))

      const res = await app.hono.request('/api/audit')
      const body = (await res.json()) as any

      expect(res.status).toBe(200)
      expect(body.disclaimers[0]).toMatch(/primary Conduit Hono app/)
      expect(body.routes).toEqual(expect.arrayContaining([
        expect.objectContaining({
          method: 'GET',
          path: '/custom',
          origin: 'raw',
          surface: 'operator',
          riskFlags: expect.arrayContaining(['raw-route']),
        }),
        expect.objectContaining({
          method: 'POST',
          path: '/hooks/github',
          origin: 'webhook',
          surface: 'ingress',
          guards: expect.arrayContaining(['ingress surface middleware', 'webhook verifier']),
        }),
        expect.objectContaining({
          method: 'GET',
          path: '/connectors/audit-connector/inbound',
          origin: 'connector',
          surface: 'ingress',
        }),
        expect.objectContaining({
          method: 'GET',
          path: '/livez',
          surface: 'public',
        }),
      ]))
      expect(body.summary.rawRoutes).toBeGreaterThanOrEqual(1)
    })

    it('GET /api/events streams initial overview snapshots and live engine observability updates', async () => {
      app = createConduit()

      app.on('stream:test', async () => ({ success: true }))

      const res = await app.hono.request('/api/events?connectors=true&engineWindow=2h')
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/event-stream')

      const reader = res.body!.getReader()
      const decoder = new TextDecoder()

      const firstText = await readStreamUntil(reader, decoder, ['"kind":"connected"', '"kind":"connectors"', '"kind":"engine-observability"'])
      expect(firstText).toContain('"kind":"connected"')
      expect(firstText).toContain('"kind":"connectors"')
      expect(firstText).toContain('"kind":"engine-observability"')

      app.emit('stream:test', {})

      const nextText = await readStreamUntil(reader, decoder, ['"kind":"engine-observability"', '"window":"2h"'], 4)
      expect(nextText).toContain('"kind":"engine-observability"')
      expect(nextText).toContain('"window":"2h"')

      await reader.cancel()
      await app.drain()
    })

    it('GET /api/events streams connector detail observability updates for the active connector', async () => {
      app = createConduit()
      let emitConnectorEvent: ((event: string, payload: unknown) => void) | null = null

      await app.connector(
        defineConnector({
          name: 'stream-connector',
          version: '1.0.0',
          methods: {
            ping: {
              description: 'Ping',
              run: async (input) => ({ ok: true, input }),
            },
          },
          setup(ctx) {
            emitConnectorEvent = ctx.emit
            return {}
          },
        }),
      )

      app.on('stream-connector:invoke', async (ctx) => {
        await (ctx.connector('stream-connector').ping as (input: unknown) => Promise<unknown>)({ msg: 'hi' })
        return { success: true }
      })

      const res = await app.hono.request('/api/events?connectors=true&connectorName=stream-connector&connectorWindow=2h')
      expect(res.status).toBe(200)

      const reader = res.body!.getReader()
      const decoder = new TextDecoder()

      const firstText = await readStreamUntil(reader, decoder, ['"kind":"connectors"', '"kind":"connector-observability"'])
      expect(firstText).toContain('"kind":"connectors"')
      expect(firstText).toContain('"kind":"connector-observability"')

      await app.emitAndWait('stream-connector:invoke', {})
      emitConnectorEvent?.('incoming', { id: 'evt-1' })

      const nextText = await readStreamUntil(reader, decoder, ['"kind":"connector-observability"', '"connectorName":"stream-connector"'], 4)
      expect(nextText).toContain('"kind":"connector-observability"')
      expect(nextText).toContain('"connectorName":"stream-connector"')

      await reader.cancel()
    })

    it('GET /api/connectors/:name/config returns manifest and values', async () => {
      dbPath = tmpDb()
      app = createConduit({ db: dbPath })

      await app.connector(
        defineConnector({
          name: 'test-conn',
          version: '1.0.0',
          config: {
            api_url: { required: true, description: 'API endpoint' },
            api_key: { required: true, secret: true, description: 'Secret key' },
          },
        }),
      )

      app.db!.setConnectorConfig('test-conn', { api_url: 'https://example.com', api_key: 'my-secret' })

      const res = await app.hono.request('/api/connectors/test-conn/config')
      expect(res.status).toBe(200)

      const body = (await res.json()) as any
      expect(body.manifest).toEqual({
        api_url: { required: true, description: 'API endpoint' },
        api_key: { required: true, secret: true, description: 'Secret key' },
      })
      expect(body.values).toEqual({
        api_url: 'https://example.com',
        api_key: 'my-secret',
      })
    })

    it('PUT /api/connectors/:name/config saves config', async () => {
      dbPath = tmpDb()
      app = createConduit({ db: dbPath })

      await app.connector(
        defineConnector({
          name: 'cfg-test',
          version: '1.0.0',
        }),
      )

      const res = await app.hono.request('/api/connectors/cfg-test/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://api.test.com', timeout: 5000 }),
      })
      expect(res.status).toBe(200)

      const config = app.db!.getConnectorConfig('cfg-test')
      expect(config).toEqual({ url: 'https://api.test.com', timeout: 5000 })
    })

    it('returns 404 for unknown connector', async () => {
      app = createConduit()
      const res = await app.hono.request('/api/connectors/unknown/config')
      expect(res.status).toBe(404)
    })

    it('returns 501 for PUT without db', async () => {
      app = createConduit()
      await app.connector(
        defineConnector({
          name: 'no-db',
          version: '1.0.0',
        }),
      )

      const res = await app.hono.request('/api/connectors/no-db/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ x: 'y' }),
      })
      expect(res.status).toBe(501)
    })
  })

  describe('Cron routes', () => {
    it('GET /api/cron returns registered jobs', async () => {
      dbPath = tmpDb()
      app = createConduit({ db: dbPath })
      app.cron('test-job', '0 * * * *')

      const res = await app.hono.request('/api/cron')
      expect(res.status).toBe(200)
      const jobs = await res.json()
      expect(jobs).toHaveLength(1)
      expect(jobs[0].name).toBe('test-job')
      expect(jobs[0].pattern).toBe('0 * * * *')
    })

    it('PUT /api/cron/:name/pause returns 200 for existing job', async () => {
      dbPath = tmpDb()
      app = createConduit({ db: dbPath })
      app.cron('test-job', '0 * * * *')

      const res = await app.hono.request('/api/cron/test-job/pause', { method: 'PUT' })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.ok).toBe(true)
    })

    it('PUT /api/cron/:name/pause returns 404 for unknown job', async () => {
      dbPath = tmpDb()
      app = createConduit({ db: dbPath })

      const res = await app.hono.request('/api/cron/unknown/pause', { method: 'PUT' })
      expect(res.status).toBe(404)
    })

    it('PUT /api/cron/:name/resume returns 200 for paused job', async () => {
      dbPath = tmpDb()
      app = createConduit({ db: dbPath })
      app.cron('test-job', '0 * * * *')
      app.pauseCron('test-job')

      const res = await app.hono.request('/api/cron/test-job/resume', { method: 'PUT' })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.ok).toBe(true)
    })

    it('PUT /api/cron/:name/resume returns 404 for unknown job', async () => {
      dbPath = tmpDb()
      app = createConduit({ db: dbPath })

      const res = await app.hono.request('/api/cron/unknown/resume', { method: 'PUT' })
      expect(res.status).toBe(404)
    })
  })

  describe('Config resolution (DB + code merge)', () => {
    it('code config overrides DB config', async () => {
      dbPath = tmpDb()
      app = createConduit({ db: dbPath })

      // Set DB config first
      app.db!.setConnectorConfig('merge-test', { url: 'from-db', extra: 'db-only' })

      let capturedConfig: Record<string, unknown> = {}
      await app.connector(
        defineConnector({
          name: 'merge-test',
          version: '1.0.0',
          setup: (ctx) => {
            capturedConfig = ctx.config
            return {}
          },
        }),
        { config: { url: 'from-code' } },
      )

      // Code wins for 'url', DB fills 'extra'
      expect(capturedConfig.url).toBe('from-code')
      expect(capturedConfig.extra).toBe('db-only')
    })
  })
})
