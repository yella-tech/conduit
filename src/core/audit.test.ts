import { describe, it, expect } from 'vitest'
import {
  routeAuditKey,
  includeAuditRoute,
  joinAuditPath,
  inferAuditSurface,
  inferSurfaceGuards,
  buildAuditRoute,
  sortAuditRoutes,
  createAuditReport,
  type ConduitAuditAuthState,
} from './audit.js'

describe('routeAuditKey', () => {
  it('generates METHOD /path key', () => {
    expect(routeAuditKey('get', '/health')).toBe('GET /health')
    expect(routeAuditKey('POST', '/api/emit')).toBe('POST /api/emit')
  })

  it('uppercases the method', () => {
    expect(routeAuditKey('delete', '/users')).toBe('DELETE /users')
  })
})

describe('includeAuditRoute', () => {
  it('includes normal routes', () => {
    expect(includeAuditRoute({ method: 'GET', path: '/health' })).toBe(true)
    expect(includeAuditRoute({ method: 'POST', path: '/api/emit' })).toBe(true)
  })

  it('excludes wildcard catch-all middleware routes', () => {
    expect(includeAuditRoute({ method: 'ALL', path: '/*' })).toBe(false)
    expect(includeAuditRoute({ method: 'ALL', path: '/api/*' })).toBe(false)
  })

  it('includes ALL routes without wildcards', () => {
    expect(includeAuditRoute({ method: 'ALL', path: '/specific' })).toBe(true)
  })
})

describe('joinAuditPath', () => {
  it('joins prefix and path', () => {
    expect(joinAuditPath('/connectors/slack', '/webhook')).toBe('/connectors/slack/webhook')
  })

  it('returns prefix for root path', () => {
    expect(joinAuditPath('/connectors/slack', '/')).toBe('/connectors/slack')
  })

  it('returns prefix for empty path', () => {
    expect(joinAuditPath('/connectors/slack', '')).toBe('/connectors/slack')
  })

  it('handles trailing slash on prefix', () => {
    expect(joinAuditPath('/connectors/slack/', '/events')).toBe('/connectors/slack/events')
  })

  it('handles no leading slash on path', () => {
    expect(joinAuditPath('/connectors/slack', 'events')).toBe('/connectors/slack/events')
  })
})

describe('inferAuditSurface', () => {
  it('maps /livez and /readyz to public', () => {
    expect(inferAuditSurface('/livez')).toEqual({ surface: 'public' })
    expect(inferAuditSurface('/readyz')).toEqual({ surface: 'public' })
  })

  it('maps /connectors/* to ingress', () => {
    expect(inferAuditSurface('/connectors/slack/webhook')).toEqual({ surface: 'ingress' })
  })

  it('maps /hooks/* to ingress', () => {
    expect(inferAuditSurface('/hooks/github')).toEqual({ surface: 'ingress' })
  })

  it('maps other paths to operator', () => {
    expect(inferAuditSurface('/api/connectors')).toEqual({ surface: 'operator' })
    expect(inferAuditSurface('/runs')).toEqual({ surface: 'operator' })
  })

  it('maps excluded prefixes to unknown with note', () => {
    const result = inferAuditSurface('/auth/callback', ['/auth'])
    expect(result.surface).toBe('unknown')
    expect(result.note).toContain('/auth')
  })

  it('handles exact prefix match for exclusions', () => {
    const result = inferAuditSurface('/auth', ['/auth'])
    expect(result.surface).toBe('unknown')
  })
})

describe('inferSurfaceGuards', () => {
  const fullAuth: ConduitAuditAuthState = { operator: true, ingress: true, public: true }
  const noAuth: ConduitAuditAuthState = { operator: false, ingress: false, public: false }

  it('returns surface middleware guard when configured', () => {
    expect(inferSurfaceGuards('/api/runs', 'operator', fullAuth)).toEqual(['operator surface middleware'])
    expect(inferSurfaceGuards('/connectors/slack', 'ingress', fullAuth)).toEqual(['ingress surface middleware'])
    expect(inferSurfaceGuards('/livez', 'public', fullAuth)).toEqual(['public surface middleware'])
  })

  it('returns empty when no auth configured', () => {
    expect(inferSurfaceGuards('/api/runs', 'operator', noAuth)).toEqual([])
    expect(inferSurfaceGuards('/connectors/slack', 'ingress', noAuth)).toEqual([])
  })

  it('excludes operator guard for excluded prefixes', () => {
    expect(inferSurfaceGuards('/auth/callback', 'operator', fullAuth, ['/auth'])).toEqual([])
  })

  it('returns empty for unknown surface', () => {
    expect(inferSurfaceGuards('/custom', 'unknown', fullAuth)).toEqual([])
  })
})

describe('buildAuditRoute', () => {
  it('computes protection level from guards', () => {
    const route = buildAuditRoute({
      method: 'GET',
      path: '/runs',
      surface: 'operator',
      origin: 'engine',
      guards: ['operator surface middleware'],
    })
    expect(route.protection).toBe('surface')
    expect(route.riskFlags).toEqual([])
  })

  it('flags unprotected ingress routes', () => {
    const route = buildAuditRoute({
      method: 'POST',
      path: '/connectors/slack/webhook',
      surface: 'ingress',
      origin: 'connector',
      guards: [],
    })
    expect(route.protection).toBe('none')
    expect(route.riskFlags).toContain('unprotected-ingress')
  })

  it('flags unprotected operator routes', () => {
    const route = buildAuditRoute({
      method: 'GET',
      path: '/runs',
      surface: 'operator',
      origin: 'engine',
      guards: [],
    })
    expect(route.riskFlags).toContain('unprotected-operator')
  })

  it('flags raw origin routes', () => {
    const route = buildAuditRoute({
      method: 'POST',
      path: '/custom',
      surface: 'operator',
      origin: 'raw',
      guards: ['operator surface middleware'],
    })
    expect(route.riskFlags).toContain('raw-route')
  })

  it('flags unknown surface routes', () => {
    const route = buildAuditRoute({
      method: 'GET',
      path: '/auth/callback',
      surface: 'unknown',
      origin: 'conduit',
      guards: [],
    })
    expect(route.riskFlags).toContain('unknown-surface')
    expect(route.protection).toBe('unknown')
  })

  it('detects surface+route protection', () => {
    const route = buildAuditRoute({
      method: 'POST',
      path: '/hooks/github',
      surface: 'ingress',
      origin: 'webhook',
      guards: ['ingress surface middleware', 'webhook verifier'],
    })
    expect(route.protection).toBe('surface+route')
  })

  it('defaults coverage to classified', () => {
    const route = buildAuditRoute({
      method: 'GET',
      path: '/health',
      surface: 'public',
      origin: 'conduit',
    })
    expect(route.coverage).toBe('classified')
  })

  it('uppercases method', () => {
    const route = buildAuditRoute({
      method: 'get',
      path: '/health',
      surface: 'public',
      origin: 'conduit',
    })
    expect(route.method).toBe('GET')
  })
})

describe('sortAuditRoutes', () => {
  it('sorts by path then method', () => {
    const routes = [
      buildAuditRoute({ method: 'POST', path: '/b', surface: 'operator', origin: 'conduit' }),
      buildAuditRoute({ method: 'GET', path: '/a', surface: 'operator', origin: 'conduit' }),
      buildAuditRoute({ method: 'DELETE', path: '/a', surface: 'operator', origin: 'conduit' }),
    ]
    const sorted = sortAuditRoutes(routes)
    expect(sorted.map((r) => `${r.method} ${r.path}`)).toEqual(['DELETE /a', 'GET /a', 'POST /b'])
  })
})

describe('createAuditReport', () => {
  it('generates report with summary counts', () => {
    const routes = [
      buildAuditRoute({ method: 'GET', path: '/livez', surface: 'public', origin: 'conduit' }),
      buildAuditRoute({ method: 'GET', path: '/runs', surface: 'operator', origin: 'engine' }),
      buildAuditRoute({ method: 'POST', path: '/connectors/slack/hook', surface: 'ingress', origin: 'connector' }),
      buildAuditRoute({ method: 'GET', path: '/custom', surface: 'unknown', origin: 'raw' }),
    ]
    const report = createAuditReport(routes)
    expect(report.summary.totalRoutes).toBe(4)
    expect(report.summary.publicRoutes).toBe(1)
    expect(report.summary.operatorRoutes).toBe(1)
    expect(report.summary.ingressRoutes).toBe(1)
    expect(report.summary.unknownRoutes).toBe(1)
    expect(report.summary.rawRoutes).toBe(1)
    expect(report.routes).toHaveLength(4)
    expect(report.disclaimers.length).toBeGreaterThan(0)
    expect(report.generatedAt).toBeTruthy()
  })

  it('counts risky routes', () => {
    const routes = [
      buildAuditRoute({ method: 'GET', path: '/runs', surface: 'operator', origin: 'engine', guards: [] }),
      buildAuditRoute({ method: 'GET', path: '/livez', surface: 'public', origin: 'conduit', guards: ['public surface middleware'] }),
    ]
    const report = createAuditReport(routes)
    expect(report.summary.riskyRoutes).toBe(1)
  })
})
