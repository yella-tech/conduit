import crypto from 'node:crypto'

type MaybePromise<T> = T | Promise<T>

type FetchFn = typeof globalThis.fetch

/** Cached OAuth2 token with expiry timestamp (epoch seconds). */
export interface OutboundAuthToken {
  accessToken: string
  tokenType: string
  /** Expiry time as Unix epoch seconds. */
  expiresAt: number
}

/** Pluggable store for caching outbound auth tokens. Implementations may be sync or async. */
export interface OutboundAuthTokenStore {
  get(key: string): MaybePromise<OutboundAuthToken | null>
  set(key: string, token: OutboundAuthToken): MaybePromise<void>
}

/** A fully resolved request ready to be sent via `fetch()`. */
export interface PreparedRequest {
  url: string
  init: RequestInit
}

export interface OutboundAuthPrepareContext {
  fetch: FetchFn
  tokenStore?: OutboundAuthTokenStore
}

interface OutboundAuthBase {
  prepare?(request: PreparedRequest, ctx: OutboundAuthPrepareContext): MaybePromise<PreparedRequest>
}

/** No authentication: requests are sent without auth headers. */
export interface NoOutboundAuth extends OutboundAuthBase {
  type: 'none'
}

/** API key auth. Defaults to `Authorization: Bearer {key}`. Customizable via `headerName` and `prefix`. */
export interface ApiKeyOutboundAuth extends OutboundAuthBase {
  type: 'api_key'
  key: string
  /** Header name (default: `Authorization`). */
  headerName?: string
  /** Prefix before the key (default: `Bearer`). Set to empty string for no prefix. */
  prefix?: string
}

/** HTTP Basic authentication. Encodes `username:password` as Base64. */
export interface BasicOutboundAuth extends OutboundAuthBase {
  type: 'basic'
  username: string
  password: string
}

/** OAuth2 client credentials flow. Tokens are cached and refreshed automatically. */
export interface OAuth2OutboundAuth extends OutboundAuthBase {
  type: 'oauth2'
  clientId: string
  clientSecret: string
  tokenUrl: string
  scopes?: string[]
  /** How to send client credentials: `post_body` (default) or `basic_auth` (HTTP Basic header). */
  authMethod?: 'post_body' | 'basic_auth'
  /** Explicit cache key for token storage. If omitted, a hash of the OAuth2 config is used. */
  cacheKey?: string
}

/** OAuth2 JWT bearer assertion flow (e.g. Google service accounts). Tokens are cached and refreshed automatically. */
export interface JwtBearerOutboundAuth extends OutboundAuthBase {
  type: 'jwt_bearer'
  /** Token endpoint URL */
  tokenUrl: string
  /** JWT issuer (iss claim): typically the service account email */
  issuer: string
  /** JWT subject (sub claim): optional, for domain-wide delegation */
  subject?: string
  /** JWT audience (aud claim): typically the token endpoint URL */
  audience: string
  /** Scopes to request */
  scopes?: string[]
  /** RSA private key in PEM format */
  privateKey: string
  /** Explicit cache key for token storage. If omitted, a hash of the JWT config is used. */
  cacheKey?: string
}

/** Fully custom auth: you provide a `prepare()` function that modifies the request before sending. */
export interface CustomOutboundAuth {
  type: 'custom'
  prepare(request: PreparedRequest, ctx: OutboundAuthPrepareContext): MaybePromise<PreparedRequest>
}

/** Discriminated union of all supported outbound auth strategies. Discriminant: `type`. */
export type OutboundAuth = NoOutboundAuth | ApiKeyOutboundAuth | BasicOutboundAuth | OAuth2OutboundAuth | JwtBearerOutboundAuth | CustomOutboundAuth

/** Authenticated HTTP client with a `request()` method for relative paths and a `fetch()` for absolute URLs. */
export interface RequestClient {
  readonly baseUrl?: string
  /** Make a request relative to `baseUrl`. */
  request(path: string, init?: RequestInit): Promise<Response>
  /** Make a request to any URL (absolute or relative to `baseUrl`). */
  fetch(input: string | URL, init?: RequestInit): Promise<Response>
}

/** Options for {@link createRequestClient}. */
export interface CreateRequestClientOptions {
  baseUrl?: string
  auth?: OutboundAuth
  /** Custom fetch implementation (defaults to `globalThis.fetch`). */
  fetch?: FetchFn
  /** Token store for outbound auth caching (defaults to in-memory). */
  tokenStore?: OutboundAuthTokenStore
}

function isAbsoluteUrl(value: string): boolean {
  return /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(value)
}

function withDefaultHeaders(init: RequestInit, entries: Record<string, string>): RequestInit {
  const headers = new Headers(init.headers)
  for (const [key, value] of Object.entries(entries)) {
    if (!headers.has(key)) {
      headers.set(key, value)
    }
  }
  return { ...init, headers }
}

function createMemoryTokenStore(): OutboundAuthTokenStore {
  const tokens = new Map<string, OutboundAuthToken>()
  return {
    get(key) {
      return tokens.get(key) ?? null
    },
    set(key, token) {
      tokens.set(key, token)
    },
  }
}

function getOAuthCacheKey(auth: OAuth2OutboundAuth): string {
  if (auth.cacheKey) return auth.cacheKey

  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        tokenUrl: auth.tokenUrl,
        clientId: auth.clientId,
        scopes: auth.scopes ?? [],
        authMethod: auth.authMethod ?? 'post_body',
      }),
    )
    .digest('hex')
}

async function fetchOAuth2Token(auth: OAuth2OutboundAuth, fetchFn: FetchFn): Promise<OutboundAuthToken> {
  const body = new URLSearchParams({ grant_type: 'client_credentials' })

  if (auth.scopes?.length) {
    body.set('scope', auth.scopes.join(' '))
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  }

  if (auth.authMethod === 'basic_auth') {
    headers.Authorization = `Basic ${Buffer.from(`${auth.clientId}:${auth.clientSecret}`).toString('base64')}`
  } else {
    body.set('client_id', auth.clientId)
    body.set('client_secret', auth.clientSecret)
  }

  const response = await fetchFn(auth.tokenUrl, {
    method: 'POST',
    headers,
    body: body.toString(),
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(`OAuth2 token request failed (${response.status}): ${text}`)
  }

  const data = (await response.json()) as {
    access_token: string
    token_type?: string
    expires_in?: number
  }

  return {
    accessToken: data.access_token,
    tokenType: data.token_type ?? 'Bearer',
    expiresAt: Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
  }
}

async function getOAuth2Token(auth: OAuth2OutboundAuth, ctx: OutboundAuthPrepareContext): Promise<OutboundAuthToken> {
  const cacheKey = getOAuthCacheKey(auth)

  if (ctx.tokenStore) {
    const cached = await ctx.tokenStore.get(cacheKey)
    if (cached && cached.expiresAt > Date.now() / 1000 + 60) {
      return cached
    }
  }

  const token = await fetchOAuth2Token(auth, ctx.fetch)

  if (ctx.tokenStore) {
    await ctx.tokenStore.set(cacheKey, token)
  }

  return token
}

function getJwtBearerCacheKey(auth: JwtBearerOutboundAuth): string {
  if (auth.cacheKey) return auth.cacheKey
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        tokenUrl: auth.tokenUrl,
        issuer: auth.issuer,
        subject: auth.subject ?? null,
        audience: auth.audience,
        scopes: auth.scopes ?? [],
      }),
    )
    .digest('hex')
}

function buildSignedJwt(auth: JwtBearerOutboundAuth): string {
  const now = Math.floor(Date.now() / 1000)
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const claims: Record<string, unknown> = {
    iss: auth.issuer,
    aud: auth.audience,
    iat: now,
    exp: now + 3600,
  }
  if (auth.subject) claims.sub = auth.subject
  if (auth.scopes?.length) claims.scope = auth.scopes.join(' ')
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const signingInput = `${header}.${payload}`
  const signature = crypto.sign('RSA-SHA256', Buffer.from(signingInput), auth.privateKey).toString('base64url')
  return `${header}.${payload}.${signature}`
}

async function fetchJwtBearerToken(auth: JwtBearerOutboundAuth, fetchFn: FetchFn): Promise<OutboundAuthToken> {
  const jwt = buildSignedJwt(auth)
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: jwt,
  })
  const response = await fetchFn(auth.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })
  if (!response.ok) {
    const text = await response.text()
    throw new Error(`JWT bearer token request failed (${response.status}): ${text}`)
  }
  const data = (await response.json()) as {
    access_token: string
    token_type?: string
    expires_in?: number
  }
  return {
    accessToken: data.access_token,
    tokenType: data.token_type ?? 'Bearer',
    expiresAt: Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
  }
}

async function getJwtBearerToken(auth: JwtBearerOutboundAuth, ctx: OutboundAuthPrepareContext): Promise<OutboundAuthToken> {
  const cacheKey = getJwtBearerCacheKey(auth)
  if (ctx.tokenStore) {
    const cached = await ctx.tokenStore.get(cacheKey)
    if (cached && cached.expiresAt > Date.now() / 1000 + 60) {
      return cached
    }
  }
  const token = await fetchJwtBearerToken(auth, ctx.fetch)
  if (ctx.tokenStore) {
    await ctx.tokenStore.set(cacheKey, token)
  }
  return token
}

async function runPrepareHook(auth: OutboundAuth, request: PreparedRequest, ctx: OutboundAuthPrepareContext): Promise<PreparedRequest> {
  if (auth.type === 'custom') {
    return auth.prepare(request, ctx)
  }

  if (auth.prepare) {
    return auth.prepare(request, ctx)
  }

  return request
}

/**
 * Join a base URL with a path. If `path` is already absolute, it is returned as-is.
 * Handles trailing/leading slash normalization.
 */
export function joinUrl(base: string, path: string): string {
  if (isAbsoluteUrl(path)) return path
  const cleanBase = base.endsWith('/') ? base.slice(0, -1) : base
  const cleanPath = path.startsWith('/') ? path : `/${path}`
  return `${cleanBase}${cleanPath}`
}

function resolveUrl(baseUrl: string | undefined, input: string | URL): string {
  if (input instanceof URL) return input.toString()
  if (isAbsoluteUrl(input)) return input
  if (!baseUrl) {
    throw new Error(`Relative request path "${input}" requires a baseUrl`)
  }
  return joinUrl(baseUrl, input)
}

/**
 * Apply auth headers to a {@link PreparedRequest} based on the given {@link OutboundAuth} strategy.
 *
 * For OAuth2, fetches/caches tokens automatically. For custom auth, delegates to the `prepare()` hook.
 * Returns the request unchanged if no auth is provided.
 */
export async function prepareAuthenticatedRequest(request: PreparedRequest, auth?: OutboundAuth, options: { fetch?: FetchFn; tokenStore?: OutboundAuthTokenStore } = {}): Promise<PreparedRequest> {
  if (!auth) return request

  const ctx: OutboundAuthPrepareContext = {
    fetch: options.fetch ?? globalThis.fetch,
    tokenStore: options.tokenStore,
  }

  let prepared: PreparedRequest = { url: request.url, init: { ...request.init } }

  switch (auth.type) {
    case 'none':
      break

    case 'api_key': {
      const headerName = auth.headerName ?? 'Authorization'
      const prefix = auth.prefix ?? 'Bearer'
      const headerValue = prefix ? `${prefix} ${auth.key}` : auth.key
      prepared = {
        ...prepared,
        init: withDefaultHeaders(prepared.init, { [headerName]: headerValue }),
      }
      break
    }

    case 'basic': {
      const encoded = Buffer.from(`${auth.username}:${auth.password}`).toString('base64')
      prepared = {
        ...prepared,
        init: withDefaultHeaders(prepared.init, { Authorization: `Basic ${encoded}` }),
      }
      break
    }

    case 'oauth2': {
      const token = await getOAuth2Token(auth, ctx)
      prepared = {
        ...prepared,
        init: withDefaultHeaders(prepared.init, {
          Authorization: `${token.tokenType} ${token.accessToken}`,
        }),
      }
      break
    }

    case 'jwt_bearer': {
      const token = await getJwtBearerToken(auth, ctx)
      prepared = {
        ...prepared,
        init: withDefaultHeaders(prepared.init, {
          Authorization: `${token.tokenType} ${token.accessToken}`,
        }),
      }
      break
    }

    case 'custom':
      return runPrepareHook(auth, prepared, ctx)
  }

  return runPrepareHook(auth, prepared, ctx)
}

/**
 * Create a {@link RequestClient} that transparently applies outbound auth to every request.
 *
 * @example
 * ```ts
 * const client = createRequestClient({
 *   baseUrl: 'https://api.example.com',
 *   auth: { type: 'api_key', key: 'sk-...' },
 * })
 * const res = await client.request('/users')
 * ```
 */
export function createRequestClient(options: CreateRequestClientOptions): RequestClient {
  const fetchFn = options.fetch ?? globalThis.fetch
  const tokenStore = options.tokenStore ?? createMemoryTokenStore()

  async function execute(input: string | URL, init: RequestInit = {}): Promise<Response> {
    const url = resolveUrl(options.baseUrl, input)
    const prepared = await prepareAuthenticatedRequest({ url, init }, options.auth, { fetch: fetchFn, tokenStore })
    return fetchFn(prepared.url, prepared.init)
  }

  return {
    baseUrl: options.baseUrl,
    request(path, init) {
      return execute(path, init)
    },
    fetch(input, init) {
      return execute(input, init)
    },
  }
}
