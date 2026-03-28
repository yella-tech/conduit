/** Which auth surface a route belongs to. */
export type ConduitAuditSurface = 'operator' | 'ingress' | 'public' | 'unknown'
/** Where a route was registered from. */
export type ConduitAuditOrigin = 'engine' | 'conduit' | 'connector' | 'webhook' | 'raw'
/** Whether the route was explicitly classified or inferred from path prefixes. */
export type ConduitAuditCoverage = 'classified' | 'inferred'
/** What level of auth protection a route has. */
export type ConduitAuditProtection = 'surface' | 'route' | 'surface+route' | 'none' | 'unknown'

/** Input for building an audit route entry. */
export interface ConduitAuditRouteInput {
  method: string
  path: string
  surface: ConduitAuditSurface
  origin: ConduitAuditOrigin
  guards?: string[]
  coverage?: ConduitAuditCoverage
  note?: string
}

/** A classified route with its surface, origin, protection level, and risk flags. */
export interface ConduitAuditRoute {
  method: string
  path: string
  surface: ConduitAuditSurface
  origin: ConduitAuditOrigin
  guards: string[]
  coverage: ConduitAuditCoverage
  protection: ConduitAuditProtection
  note?: string
  riskFlags: string[]
}

/** Aggregate counts of routes by surface and risk. */
export interface ConduitAuditSummary {
  totalRoutes: number
  operatorRoutes: number
  ingressRoutes: number
  publicRoutes: number
  unknownRoutes: number
  rawRoutes: number
  riskyRoutes: number
}

/** Complete audit report: sorted routes, summary counts, and caveats. */
export interface ConduitAuditReport {
  generatedAt: string
  disclaimers: string[]
  summary: ConduitAuditSummary
  routes: ConduitAuditRoute[]
}

/** Snapshot of which auth surfaces have middleware configured. */
export interface ConduitAuditAuthState {
  operator: boolean
  ingress: boolean
  public: boolean
}

/** Generate a unique key for deduplicating routes: `"METHOD /path"`. */
export function routeAuditKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path}`
}

/** Filter predicate: excludes wildcard catch-all middleware routes from audit. */
export function includeAuditRoute(route: { method: string; path: string }): boolean {
  if (route.method === 'ALL' && route.path.includes('*')) return false
  return true
}

/** Join a route prefix with a sub-path, handling slash normalization. */
export function joinAuditPath(prefix: string, path: string): string {
  if (!path || path === '/') return prefix
  const left = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix
  const right = path.startsWith('/') ? path : `/${path}`
  return `${left}${right}` || '/'
}

/** Infer the auth surface for a route based on its path prefix and operator exclusions. */
export function inferAuditSurface(path: string, operatorExclude: string[] = []): { surface: ConduitAuditSurface; note?: string } {
  if (path === '/livez' || path === '/readyz') return { surface: 'public' }
  if (path.startsWith('/connectors/') || path.startsWith('/hooks/')) return { surface: 'ingress' }

  for (const prefix of operatorExclude) {
    if (path === prefix || path.startsWith(`${prefix}/`)) {
      return {
        surface: 'unknown',
        note: `Excluded from operator surface by prefix ${prefix}`,
      }
    }
  }

  return { surface: 'operator' }
}

/** Determine which auth guards apply to a route based on its surface and the configured auth hooks. */
export function inferSurfaceGuards(
  path: string,
  surface: ConduitAuditSurface,
  auth: ConduitAuditAuthState,
  operatorExclude: string[] = [],
): string[] {
  if (surface === 'public') {
    return auth.public ? ['public surface middleware'] : []
  }
  if (surface === 'ingress') {
    return auth.ingress ? ['ingress surface middleware'] : []
  }
  if (surface === 'operator') {
    const isExcluded = operatorExclude.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
    if (isExcluded) return []
    return auth.operator ? ['operator surface middleware'] : []
  }
  return []
}

function inferProtection(guards: string[], surface: ConduitAuditSurface): ConduitAuditProtection {
  const hasSurfaceGuard = guards.some((guard) => guard.includes('surface middleware'))
  const hasRouteGuard = guards.some((guard) => guard.includes('verifier') || guard.includes('route'))

  if (hasSurfaceGuard && hasRouteGuard) return 'surface+route'
  if (hasSurfaceGuard) return 'surface'
  if (hasRouteGuard) return 'route'
  if (surface === 'unknown') return 'unknown'
  return 'none'
}

/** Build a fully classified audit route entry with protection level and risk flags. */
export function buildAuditRoute(input: ConduitAuditRouteInput): ConduitAuditRoute {
  const guards = [...new Set(input.guards ?? [])]
  const coverage = input.coverage ?? 'classified'
  const protection = inferProtection(guards, input.surface)
  const riskFlags: string[] = []

  if (input.origin === 'raw') riskFlags.push('raw-route')
  if (input.surface === 'unknown') riskFlags.push('unknown-surface')
  if (input.surface === 'ingress' && guards.length === 0) riskFlags.push('unprotected-ingress')
  if (input.surface === 'operator' && guards.length === 0) riskFlags.push('unprotected-operator')

  return {
    method: input.method.toUpperCase(),
    path: input.path,
    surface: input.surface,
    origin: input.origin,
    guards,
    coverage,
    protection,
    note: input.note,
    riskFlags,
  }
}

/** Sort routes alphabetically by path, then by method. */
export function sortAuditRoutes(routes: ConduitAuditRoute[]): ConduitAuditRoute[] {
  return [...routes].sort((a, b) => {
    if (a.path !== b.path) return a.path.localeCompare(b.path)
    return a.method.localeCompare(b.method)
  })
}

/** Generate a complete audit report from a list of classified routes. */
export function createAuditReport(routes: ConduitAuditRoute[]): ConduitAuditReport {
  const sorted = sortAuditRoutes(routes)
  const summary: ConduitAuditSummary = {
    totalRoutes: sorted.length,
    operatorRoutes: sorted.filter((route) => route.surface === 'operator').length,
    ingressRoutes: sorted.filter((route) => route.surface === 'ingress').length,
    publicRoutes: sorted.filter((route) => route.surface === 'public').length,
    unknownRoutes: sorted.filter((route) => route.surface === 'unknown').length,
    rawRoutes: sorted.filter((route) => route.origin === 'raw').length,
    riskyRoutes: sorted.filter((route) => route.riskFlags.length > 0).length,
  }

  return {
    generatedAt: new Date().toISOString(),
    disclaimers: [
      'Only routes registered on the primary Conduit Hono app are classified.',
      'Detached Hono instances, external proxies, and custom servers are outside this audit boundary.',
      'Raw routes are inferred from path prefixes and current Conduit surface rules.',
    ],
    summary,
    routes: sorted,
  }
}
