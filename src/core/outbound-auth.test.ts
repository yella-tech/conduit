import crypto from 'node:crypto'
import { describe, it, expect, vi } from 'vitest'
import { createRequestClient, prepareAuthenticatedRequest, joinUrl, type OutboundAuthTokenStore } from './outbound-auth.js'

const TEST_RSA_KEYS = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

function mockResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response
}

describe('createRequestClient', () => {
  it('joins baseUrl and applies API key auth', async () => {
    const fetch = vi.fn().mockResolvedValue(mockResponse({ ok: true }))
    const client = createRequestClient({
      baseUrl: 'https://example.com/v1',
      auth: { type: 'api_key', key: 'secret-123' },
      fetch,
    })

    await client.request('/users', { method: 'GET' })

    expect(fetch).toHaveBeenCalledOnce()
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://example.com/v1/users')
    expect(init.method).toBe('GET')
    expect(init.headers.get('Authorization')).toBe('Bearer secret-123')
  })

  it('caches OAuth2 tokens between requests', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        mockResponse({
          access_token: 'cached-token',
          token_type: 'Bearer',
          expires_in: 3600,
        }),
      )
      .mockResolvedValue(mockResponse({ ok: true }))

    const client = createRequestClient({
      baseUrl: 'https://graph.microsoft.com/v1.0',
      auth: {
        type: 'oauth2',
        tokenUrl: 'https://login.example.com/token',
        clientId: 'client-id',
        clientSecret: 'client-secret',
      },
      fetch,
    })

    await client.request('/me')
    await client.request('/users')

    expect(fetch).toHaveBeenCalledTimes(3)
    expect(fetch.mock.calls[0][0]).toBe('https://login.example.com/token')
    expect(fetch.mock.calls[1][1].headers.get('Authorization')).toBe('Bearer cached-token')
    expect(fetch.mock.calls[2][1].headers.get('Authorization')).toBe('Bearer cached-token')
  })
})

describe('prepareAuthenticatedRequest', () => {
  it('supports custom request shaping for esoteric auth', async () => {
    const fetch = vi.fn()

    const request = await prepareAuthenticatedRequest(
      {
        url: 'https://api.example.com/items',
        init: { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      },
      {
        type: 'oauth2',
        tokenUrl: 'https://login.example.com/token',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        prepare(current) {
          const headers = new Headers(current.init.headers)
          headers.set('Ocp-Apim-Subscription-Key', 'sub-key-123')
          return {
            url: `${current.url}?api-version=2026-01-01`,
            init: { ...current.init, headers },
          }
        },
      },
      {
        fetch: fetch.mockResolvedValue(
          mockResponse({
            access_token: 'token-123',
            token_type: 'Bearer',
            expires_in: 3600,
          }),
        ),
      },
    )

    const headers = new Headers(request.init.headers)
    expect(request.url).toBe('https://api.example.com/items?api-version=2026-01-01')
    expect(headers.get('Authorization')).toBe('Bearer token-123')
    expect(headers.get('Ocp-Apim-Subscription-Key')).toBe('sub-key-123')
  })

  it('uses an injected token store cache key for oauth tokens', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(
      mockResponse({
        access_token: 'token-from-network',
        token_type: 'Bearer',
        expires_in: 3600,
      }),
    )

    const store: OutboundAuthTokenStore = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue(undefined),
    }

    await prepareAuthenticatedRequest(
      { url: 'https://graph.example.com/me', init: {} },
      {
        type: 'oauth2',
        tokenUrl: 'https://login.example.com/token',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        cacheKey: 'microsoft-graph-prod',
      },
      { fetch, tokenStore: store },
    )

    expect(store.get).toHaveBeenCalledWith('microsoft-graph-prod')
    expect(store.set).toHaveBeenCalledWith('microsoft-graph-prod', expect.objectContaining({ accessToken: 'token-from-network' }))
  })

  it('sends no auth headers for type none', async () => {
    const fetch = vi.fn().mockResolvedValue(mockResponse({ ok: true }))
    const request = await prepareAuthenticatedRequest(
      { url: 'https://api.example.com', init: { method: 'GET' } },
      { type: 'none' },
      { fetch },
    )
    const headers = new Headers(request.init.headers)
    expect(headers.has('Authorization')).toBe(false)
  })

  it('sends Basic auth header', async () => {
    const request = await prepareAuthenticatedRequest(
      { url: 'https://api.example.com', init: {} },
      { type: 'basic', username: 'user', password: 'pass' },
    )
    const headers = new Headers(request.init.headers)
    const expected = `Basic ${Buffer.from('user:pass').toString('base64')}`
    expect(headers.get('Authorization')).toBe(expected)
  })

  it('does not override existing Authorization header for api_key', async () => {
    const request = await prepareAuthenticatedRequest(
      { url: 'https://api.example.com', init: { headers: { Authorization: 'existing' } } },
      { type: 'api_key', key: 'new-key' },
    )
    const headers = new Headers(request.init.headers)
    expect(headers.get('Authorization')).toBe('existing')
  })

  it('uses custom header name for api_key', async () => {
    const request = await prepareAuthenticatedRequest(
      { url: 'https://api.example.com', init: {} },
      { type: 'api_key', key: 'my-key', headerName: 'X-API-Key', prefix: '' },
    )
    const headers = new Headers(request.init.headers)
    expect(headers.get('X-API-Key')).toBe('my-key')
    expect(headers.has('Authorization')).toBe(false)
  })

  it('delegates to custom auth prepare function', async () => {
    const request = await prepareAuthenticatedRequest(
      { url: 'https://api.example.com', init: {} },
      {
        type: 'custom',
        prepare(req) {
          return { url: req.url + '?token=abc', init: req.init }
        },
      },
    )
    expect(request.url).toBe('https://api.example.com?token=abc')
  })

  it('returns request unchanged when no auth provided', async () => {
    const original = { url: 'https://api.example.com', init: { method: 'GET' } }
    const result = await prepareAuthenticatedRequest(original)
    expect(result).toBe(original)
  })

  it('throws on OAuth2 token fetch failure', async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => 'Unauthorized',
    } as Response)

    await expect(
      prepareAuthenticatedRequest(
        { url: 'https://api.example.com', init: {} },
        {
          type: 'oauth2',
          tokenUrl: 'https://login.example.com/token',
          clientId: 'id',
          clientSecret: 'secret',
        },
        { fetch },
      ),
    ).rejects.toThrow(/OAuth2 token request failed/)
  })

  it('uses basic_auth method for OAuth2 when specified', async () => {
    const fetch = vi.fn().mockResolvedValue(
      mockResponse({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 }),
    )

    await prepareAuthenticatedRequest(
      { url: 'https://api.example.com', init: {} },
      {
        type: 'oauth2',
        tokenUrl: 'https://login.example.com/token',
        clientId: 'cid',
        clientSecret: 'csec',
        authMethod: 'basic_auth',
      },
      { fetch },
    )

    const tokenCall = fetch.mock.calls[0]
    const headers = tokenCall[1].headers as Record<string, string>
    expect(headers.Authorization).toMatch(/^Basic /)
  })
})

describe('jwt_bearer auth', () => {
  const jwtAuth = {
    type: 'jwt_bearer' as const,
    tokenUrl: 'https://oauth2.googleapis.com/token',
    issuer: 'test@project.iam.gserviceaccount.com',
    audience: 'https://oauth2.googleapis.com/token',
    scopes: ['https://www.googleapis.com/auth/gmail.send'],
    privateKey: TEST_RSA_KEYS.privateKey,
  }

  it('exchanges a signed JWT for an access token', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        mockResponse({
          access_token: 'gcp-token-123',
          token_type: 'Bearer',
          expires_in: 3600,
        }),
      )

    const request = await prepareAuthenticatedRequest(
      { url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', init: {} },
      jwtAuth,
      { fetch },
    )

    expect(fetch).toHaveBeenCalledOnce()
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://oauth2.googleapis.com/token')
    const body = init.body as string
    const params = new URLSearchParams(body)
    expect(params.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    expect(params.has('assertion')).toBe(true)

    const headers = new Headers(request.init.headers)
    expect(headers.get('Authorization')).toBe('Bearer gcp-token-123')
  })

  it('JWT assertion contains correct claims', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(
      mockResponse({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 }),
    )

    await prepareAuthenticatedRequest(
      { url: 'https://api.example.com', init: {} },
      jwtAuth,
      { fetch },
    )

    const body = fetch.mock.calls[0][1].body as string
    const params = new URLSearchParams(body)
    const assertion = params.get('assertion')!
    const [, payloadB64] = assertion.split('.')
    const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString())

    expect(claims.iss).toBe('test@project.iam.gserviceaccount.com')
    expect(claims.aud).toBe('https://oauth2.googleapis.com/token')
    expect(claims.scope).toBe('https://www.googleapis.com/auth/gmail.send')
    expect(typeof claims.iat).toBe('number')
    expect(claims.exp).toBe(claims.iat + 3600)
    expect(claims.sub).toBeUndefined()
  })

  it('includes sub claim when subject is set', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(
      mockResponse({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 }),
    )

    await prepareAuthenticatedRequest(
      { url: 'https://api.example.com', init: {} },
      { ...jwtAuth, subject: 'user@company.com' },
      { fetch },
    )

    const body = fetch.mock.calls[0][1].body as string
    const params = new URLSearchParams(body)
    const assertion = params.get('assertion')!
    const [, payloadB64] = assertion.split('.')
    const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString())

    expect(claims.sub).toBe('user@company.com')
  })

  it('JWT signature is valid RSA-SHA256', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(
      mockResponse({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 }),
    )

    await prepareAuthenticatedRequest(
      { url: 'https://api.example.com', init: {} },
      jwtAuth,
      { fetch },
    )

    const body = fetch.mock.calls[0][1].body as string
    const params = new URLSearchParams(body)
    const assertion = params.get('assertion')!
    const [headerB64, payloadB64, signatureB64] = assertion.split('.')
    const signingInput = `${headerB64}.${payloadB64}`
    const signature = Buffer.from(signatureB64, 'base64url')

    const isValid = crypto.verify(
      'RSA-SHA256',
      Buffer.from(signingInput),
      TEST_RSA_KEYS.publicKey,
      signature,
    )
    expect(isValid).toBe(true)
  })

  it('caches tokens between requests', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        mockResponse({
          access_token: 'cached-jwt-token',
          token_type: 'Bearer',
          expires_in: 3600,
        }),
      )
      .mockResolvedValue(mockResponse({ ok: true }))

    const client = createRequestClient({
      baseUrl: 'https://gmail.googleapis.com/gmail/v1',
      auth: jwtAuth,
      fetch,
    })

    await client.request('/users/me/messages')
    await client.request('/users/me/labels')

    // 1 token fetch + 2 API requests = 3 total
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(fetch.mock.calls[0][0]).toBe('https://oauth2.googleapis.com/token')
    expect(fetch.mock.calls[1][1].headers.get('Authorization')).toBe('Bearer cached-jwt-token')
    expect(fetch.mock.calls[2][1].headers.get('Authorization')).toBe('Bearer cached-jwt-token')
  })

  it('throws on token fetch failure', async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => 'Bad Request',
    } as Response)

    await expect(
      prepareAuthenticatedRequest(
        { url: 'https://api.example.com', init: {} },
        jwtAuth,
        { fetch },
      ),
    ).rejects.toThrow(/JWT bearer token request failed/)
  })

  it('uses injected token store', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(
      mockResponse({ access_token: 'store-token', token_type: 'Bearer', expires_in: 3600 }),
    )

    const store: OutboundAuthTokenStore = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue(undefined),
    }

    await prepareAuthenticatedRequest(
      { url: 'https://api.example.com', init: {} },
      { ...jwtAuth, cacheKey: 'google-gmail-prod' },
      { fetch, tokenStore: store },
    )

    expect(store.get).toHaveBeenCalledWith('google-gmail-prod')
    expect(store.set).toHaveBeenCalledWith('google-gmail-prod', expect.objectContaining({ accessToken: 'store-token' }))
  })
})

describe('joinUrl', () => {
  it('joins base and relative path', () => {
    expect(joinUrl('https://api.example.com', '/users')).toBe('https://api.example.com/users')
  })

  it('returns absolute path as-is', () => {
    expect(joinUrl('https://api.example.com', 'https://other.com/path')).toBe('https://other.com/path')
  })

  it('handles trailing slash on base', () => {
    expect(joinUrl('https://api.example.com/', '/users')).toBe('https://api.example.com/users')
  })

  it('adds leading slash to path if missing', () => {
    expect(joinUrl('https://api.example.com', 'users')).toBe('https://api.example.com/users')
  })
})

describe('createRequestClient', () => {
  it('throws for relative path without baseUrl', async () => {
    const client = createRequestClient({ fetch: vi.fn() })
    await expect(client.request('/users')).rejects.toThrow('requires a baseUrl')
  })

  it('allows absolute URLs without baseUrl', async () => {
    const fetch = vi.fn().mockResolvedValue(mockResponse({ ok: true }))
    const client = createRequestClient({ fetch })
    await client.fetch('https://api.example.com/users')
    expect(fetch.mock.calls[0][0]).toBe('https://api.example.com/users')
  })

  it('exposes baseUrl property', () => {
    const client = createRequestClient({ baseUrl: 'https://api.example.com' })
    expect(client.baseUrl).toBe('https://api.example.com')
  })
})
