import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { createConduitDb } from './db.js'
import { createAuthClient } from './auth.js'
import type { ConduitDb, AuthConfig } from './db.js'
import { Hono } from 'hono'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'

function tmpDb(): string {
  return path.join(os.tmpdir(), `conduit-auth-test-${crypto.randomUUID()}.db`)
}

function cleanDb(dbPath: string) {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(dbPath + suffix)
    } catch {}
  }
}

function useAppFetch(app: Hono): void {
  vi.stubGlobal('fetch', ((input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    return app.fetch(request)
  }) as typeof globalThis.fetch)
}

describe('AuthClient', () => {
  let db: ConduitDb
  let dbPath: string

  beforeEach(() => {
    dbPath = tmpDb()
    db = createConduitDb(dbPath)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    if (db) db.close()
    cleanDb(dbPath)
  })

  describe('none auth', () => {
    it('makes requests without auth headers', async () => {
      const mockApp = new Hono()
      let receivedHeaders: Record<string, string> = {}
      mockApp.get('/test', (c) => {
        receivedHeaders = Object.fromEntries(c.req.raw.headers.entries())
        return c.json({ ok: true })
      })

      useAppFetch(mockApp)

      const config = db.upsertAuthConfig({
        name: 'no-auth-svc',
        baseUrl: 'http://no-auth.test',
        authType: 'none',
        authConfig: {},
      })

      const client = createAuthClient(config, db)
      const res = await client.request('/test')
      const body = (await res.json()) as any

      expect(res.status).toBe(200)
      expect(body.ok).toBe(true)
      expect(receivedHeaders.authorization).toBeUndefined()
    })
  })

  describe('api_key auth', () => {
    it('sends API key in Authorization header by default', async () => {
      const mockApp = new Hono()
      let authHeader = ''
      mockApp.get('/data', (c) => {
        authHeader = c.req.header('authorization') || ''
        return c.json({ ok: true })
      })

      useAppFetch(mockApp)

      const config = db.upsertAuthConfig({
        name: 'api-key-svc',
        baseUrl: 'http://api-key.test',
        authType: 'api_key',
        authConfig: { key: 'sk-test-123' },
      })

      const client = createAuthClient(config, db)
      await client.request('/data')

      expect(authHeader).toBe('Bearer sk-test-123')
    })

    it('supports custom header name and no prefix', async () => {
      const mockApp = new Hono()
      let customHeader = ''
      mockApp.get('/data', (c) => {
        customHeader = c.req.header('x-api-key') || ''
        return c.json({ ok: true })
      })

      useAppFetch(mockApp)

      const config = db.upsertAuthConfig({
        name: 'custom-header-svc',
        baseUrl: 'http://custom-header.test',
        authType: 'api_key',
        authConfig: { key: 'my-key-456', headerName: 'X-Api-Key', prefix: '' },
      })

      const client = createAuthClient(config, db)
      await client.request('/data')

      expect(customHeader).toBe('my-key-456')
    })
  })

  describe('basic auth', () => {
    it('sends Basic auth header', async () => {
      const mockApp = new Hono()
      let authHeader = ''
      mockApp.get('/secure', (c) => {
        authHeader = c.req.header('authorization') || ''
        return c.json({ ok: true })
      })

      useAppFetch(mockApp)

      const config = db.upsertAuthConfig({
        name: 'basic-svc',
        baseUrl: 'http://basic.test',
        authType: 'basic',
        authConfig: { username: 'admin', password: 's3cret' },
      })

      const client = createAuthClient(config, db)
      await client.request('/secure')

      const expected = `Basic ${Buffer.from('admin:s3cret').toString('base64')}`
      expect(authHeader).toBe(expected)
    })
  })

  describe('oauth2 auth', () => {
    it('fetches token and sends Bearer header', async () => {
      const mockApp = new Hono()
      let authHeader = ''
      let tokenRequests = 0

      mockApp.post('/oauth/token', async (c) => {
        tokenRequests++
        return c.json({
          access_token: 'test-access-token',
          token_type: 'Bearer',
          expires_in: 3600,
        })
      })

      mockApp.get('/api/data', (c) => {
        authHeader = c.req.header('authorization') || ''
        return c.json({ items: [] })
      })

      useAppFetch(mockApp)

      const config = db.upsertAuthConfig({
        name: 'oauth-svc',
        baseUrl: 'http://oauth.test/api',
        authType: 'oauth2',
        authConfig: {
          clientId: 'my-client',
          clientSecret: 'my-secret',
          tokenUrl: 'http://oauth.test/oauth/token',
        },
      })

      const client = createAuthClient(config, db)
      await client.request('/data')

      expect(authHeader).toBe('Bearer test-access-token')
      expect(tokenRequests).toBe(1)

      // Second request should use cached token
      await client.request('/data')
      expect(tokenRequests).toBe(1)
    })

    it('sends credentials in basic auth header when authMethod is basic_auth', async () => {
      const mockApp = new Hono()
      let tokenAuthHeader = ''

      mockApp.post('/token', async (c) => {
        tokenAuthHeader = c.req.header('authorization') || ''
        return c.json({ access_token: 'tok', expires_in: 3600 })
      })

      mockApp.get('/test', (c) => c.json({ ok: true }))

      useAppFetch(mockApp)

      const config = db.upsertAuthConfig({
        name: 'oauth-basic-svc',
        baseUrl: 'http://oauth-basic.test',
        authType: 'oauth2',
        authConfig: {
          clientId: 'cid',
          clientSecret: 'csec',
          tokenUrl: 'http://oauth-basic.test/token',
          authMethod: 'basic_auth',
        },
      })

      const client = createAuthClient(config, db)
      await client.request('/test')

      const expected = `Basic ${Buffer.from('cid:csec').toString('base64')}`
      expect(tokenAuthHeader).toBe(expected)
    })
  })

  describe('URL joining', () => {
    it('joins base URL and path correctly', async () => {
      const mockApp = new Hono()
      let requestedPath = ''
      mockApp.all('*', (c) => {
        requestedPath = new URL(c.req.url).pathname
        return c.json({ ok: true })
      })

      useAppFetch(mockApp)

      const config = db.upsertAuthConfig({
        name: 'url-test',
        baseUrl: 'http://url-test.test/v1',
        authType: 'none',
        authConfig: {},
      })

      const client = createAuthClient(config, db)

      await client.request('/users')
      expect(requestedPath).toBe('/v1/users')

      await client.request('messages')
      expect(requestedPath).toBe('/v1/messages')
    })
  })

  describe('request passthrough', () => {
    it('forwards method, body, and custom headers', async () => {
      const mockApp = new Hono()
      let method = ''
      let receivedBody: any
      let customHeader = ''

      mockApp.all('/api', async (c) => {
        method = c.req.method
        receivedBody = await c.req.json()
        customHeader = c.req.header('x-custom') || ''
        return c.json({ ok: true })
      })

      useAppFetch(mockApp)

      const config = db.upsertAuthConfig({
        name: 'passthrough',
        baseUrl: 'http://passthrough.test',
        authType: 'api_key',
        authConfig: { key: 'test' },
      })

      const client = createAuthClient(config, db)
      await client.request('/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Custom': 'hello' },
        body: JSON.stringify({ data: 42 }),
      })

      expect(method).toBe('POST')
      expect(receivedBody.data).toBe(42)
      expect(customHeader).toBe('hello')
    })

    it('does not overwrite user-provided Authorization header', async () => {
      const mockApp = new Hono()
      let authHeader = ''
      mockApp.get('/test', (c) => {
        authHeader = c.req.header('authorization') || ''
        return c.json({ ok: true })
      })

      useAppFetch(mockApp)

      const config = db.upsertAuthConfig({
        name: 'no-override',
        baseUrl: 'http://no-override.test',
        authType: 'api_key',
        authConfig: { key: 'default-key' },
      })

      const client = createAuthClient(config, db)
      await client.request('/test', {
        headers: { Authorization: 'Bearer my-own-token' },
      })

      expect(authHeader).toBe('Bearer my-own-token')
    })
  })
})

describe('createConduit auth integration', () => {
  it('ctx.auth() returns auth client in handlers', async () => {
    const { createConduit } = await import('./app.js')

    const mockApp = new Hono()
    mockApp.get('/api/test', (c) => c.json({ result: 'ok' }))
    useAppFetch(mockApp)

    const dbPath = tmpDb()
    const app = createConduit({ db: dbPath })

    app.db!.upsertAuthConfig({
      name: 'test-api',
      baseUrl: 'http://test-api.test/api',
      authType: 'api_key',
      authConfig: { key: 'sk-test' },
    })

    let responseData: any

    app.on('do:fetch', async (ctx) => {
      const client = ctx.auth('test-api')
      const res = await client.request('/test')
      responseData = await res.json()
      return { success: true }
    })

    await app.emitAndWait('do:fetch', {})

    expect(responseData).toEqual({ result: 'ok' })

    await app.stop()
    cleanDb(dbPath)
  })

  it('ctx.auth() throws without db configured', async () => {
    const { createConduit } = await import('./app.js')

    const app = createConduit()
    let thrownError: Error | null = null

    app.on('do:fail', async (ctx) => {
      try {
        ctx.auth('anything')
      } catch (e) {
        thrownError = e as Error
      }
      return { success: true }
    })

    await app.emitAndWait('do:fail', {})

    expect(thrownError).not.toBeNull()
    expect(thrownError!.message).toContain('Auth requires a database')

    await app.stop()
  })

  it('app.auth() works at the top level too', async () => {
    const { createConduit } = await import('./app.js')

    const mockApp = new Hono()
    mockApp.get('/ping', (c) => c.json({ pong: true }))
    useAppFetch(mockApp)

    const dbPath = tmpDb()
    const app = createConduit({ db: dbPath })

    app.db!.upsertAuthConfig({
      name: 'ping-svc',
      baseUrl: 'http://ping.test',
      authType: 'none',
      authConfig: {},
    })

    const client = app.auth('ping-svc')
    const res = await client.request('/ping')
    const body = (await res.json()) as any

    expect(body.pong).toBe(true)

    await app.stop()
    cleanDb(dbPath)
  })

  it('connector setup receives auth client when auth config matches manifest name', async () => {
    const { createConduit } = await import('./app.js')
    const { defineConnector } = await import('./connector.js')

    const mockApi = new Hono()
    let authHeader = ''
    mockApi.get('/api/data', (c) => {
      authHeader = c.req.header('authorization') || ''
      return c.json({ items: [1, 2, 3] })
    })
    useAppFetch(mockApi)

    const dbPath = tmpDb()
    const app = createConduit({ db: dbPath })

    app.db!.upsertAuthConfig({
      name: 'test-svc',
      baseUrl: 'http://test-svc.test/api',
      authType: 'api_key',
      authConfig: { key: 'connector-key' },
    })

    let capturedAuth: any = null
    let responseData: any

    await app.connector(
      defineConnector({ name: 'test-svc', version: '0.1.0' }, (ctx) => {
        capturedAuth = ctx.auth
        return {
          async start() {
            // Use auth client from setup context to make a request
            const res = await ctx.auth!.request('/data')
            responseData = await res.json()
          },
        }
      }),
    )

    expect(capturedAuth).not.toBeNull()
    expect(responseData).toEqual({ items: [1, 2, 3] })
    expect(authHeader).toBe('Bearer connector-key')

    await app.stop()
    cleanDb(dbPath)
  })

  it('connector setup receives auth client via explicit auth opt', async () => {
    const { createConduit } = await import('./app.js')
    const { defineConnector } = await import('./connector.js')

    const mockApi = new Hono()
    let authHeader = ''
    mockApi.get('/v1/me', (c) => {
      authHeader = c.req.header('authorization') || ''
      return c.json({ name: 'test' })
    })
    useAppFetch(mockApi)

    const dbPath = tmpDb()
    const app = createConduit({ db: dbPath })

    app.db!.upsertAuthConfig({
      name: 'graph-creds',
      baseUrl: 'http://graph-creds.test/v1',
      authType: 'api_key',
      authConfig: { key: 'graph-token' },
    })

    let capturedAuth: any = null
    let responseData: any

    await app.connector(
      defineConnector({ name: 'ms-graph', version: '0.1.0' }, (ctx) => {
        capturedAuth = ctx.auth
        return {
          async start() {
            const res = await ctx.auth!.request('/me')
            responseData = await res.json()
          },
        }
      }),
      { auth: 'graph-creds' },
    )

    expect(capturedAuth).not.toBeNull()
    expect(responseData).toEqual({ name: 'test' })
    expect(authHeader).toBe('Bearer graph-token')

    await app.stop()
    cleanDb(dbPath)
  })

  it('connector setup receives null auth when no auth config matches', async () => {
    const { createConduit } = await import('./app.js')
    const { defineConnector } = await import('./connector.js')

    const app = createConduit()

    let capturedAuth: any = 'not-set'

    await app.connector(
      defineConnector({ name: 'no-auth', version: '0.1.0' }, (ctx) => {
        capturedAuth = ctx.auth
        return {}
      }),
    )

    expect(capturedAuth).toBeNull()

    await app.stop()
  })
})
