import type { AuthConfig, ConduitDb } from './db.js'
import { createRequestClient, type OutboundAuth, type OutboundAuthToken, type OutboundAuthTokenStore } from './outbound-auth.js'

/**
 * Pre-configured HTTP client for authenticated outbound requests.
 *
 * Created from a stored {@link AuthConfig} via {@link createAuthClient}.
 * Handles auth header injection (API key, basic, OAuth2) transparently.
 */
export interface AuthClient {
  /** Make an authenticated request. Relative paths are resolved against `baseUrl`. */
  request(path: string, init?: RequestInit): Promise<Response>
  readonly baseUrl: string
  readonly authType: AuthConfig['authType']
}

interface OAuth2Config {
  clientId: string
  clientSecret: string
  tokenUrl: string
  scopes?: string[]
  authMethod?: 'post_body' | 'basic_auth'
}

interface ApiKeyConfig {
  key: string
  headerName?: string
  prefix?: string
}

interface BasicConfig {
  username: string
  password: string
}

function toOutboundAuth(config: AuthConfig): OutboundAuth {
  switch (config.authType) {
    case 'none':
      return { type: 'none' }

    case 'api_key': {
      const authConfig = config.authConfig as unknown as ApiKeyConfig
      return {
        type: 'api_key',
        key: authConfig.key,
        headerName: authConfig.headerName,
        prefix: authConfig.prefix,
      }
    }

    case 'basic': {
      const authConfig = config.authConfig as unknown as BasicConfig
      return {
        type: 'basic',
        username: authConfig.username,
        password: authConfig.password,
      }
    }

    case 'oauth2': {
      const authConfig = config.authConfig as unknown as OAuth2Config
      return {
        type: 'oauth2',
        clientId: authConfig.clientId,
        clientSecret: authConfig.clientSecret,
        tokenUrl: authConfig.tokenUrl,
        scopes: authConfig.scopes,
        authMethod: authConfig.authMethod,
        cacheKey: config.id,
      }
    }
  }
}

function createDbTokenStore(db: ConduitDb | null): OutboundAuthTokenStore | undefined {
  if (!db) return undefined

  return {
    get(key) {
      return db.getCachedToken(key)
    },
    set(key, token: OutboundAuthToken) {
      db.setCachedToken(key, token)
    },
  }
}

/**
 * Create an {@link AuthClient} from a stored auth configuration.
 *
 * Wraps {@link createRequestClient} with the appropriate auth strategy
 * and optional DB-backed token caching for OAuth2.
 *
 * @param config - The auth configuration (from the conduit database).
 * @param db - Optional conduit database for OAuth2 token caching.
 */
export function createAuthClient(config: AuthConfig, db: ConduitDb | null): AuthClient {
  const client = createRequestClient({
    baseUrl: config.baseUrl,
    auth: toOutboundAuth(config),
    tokenStore: createDbTokenStore(db),
  })

  return {
    baseUrl: config.baseUrl,
    authType: config.authType,
    request(path, init = {}) {
      return client.request(path, init)
    },
  }
}
