import type { ConduitAuditReport, ConduitAuditRoute, ConduitAuditSurface } from '../../core/audit'

const SURFACE_INFO: Record<ConduitAuditSurface, { title: string; description: string }> = {
  operator: {
    title: 'Operator',
    description: 'Internal routes used by Conduit to run the app. Serves the dashboard, API endpoints, and runtime controls. Should be protected by operator auth in production.',
  },
  ingress: {
    title: 'Ingress',
    description: 'Routes that receive data from external services via connectors and webhooks. Each connector registers its own ingress endpoints. Should be protected by ingress auth or connector-level verification.',
  },
  public: {
    title: 'Public',
    description: 'Health and readiness probes exposed without authentication. Only /livez and /readyz are classified here by default.',
  },
  unknown: {
    title: 'Unknown',
    description: 'Routes that could not be automatically classified into a surface. These were discovered in the Hono route table but don\'t match any known prefix. Review and classify manually.',
  },
}

function routeRow(route: ConduitAuditRoute) {
  const guardText = route.guards.length > 0 ? route.guards.join(', ') : 'none'
  return (
    <tr key={`${route.method}:${route.path}`}>
      <td><code>{route.method}</code></td>
      <td><code>{route.path}</code></td>
      <td><span class={`badge ${route.origin === 'raw' ? 'badge-errored' : 'badge-idle'}`}>{route.origin}</span></td>
      <td>{guardText}</td>
      <td>{route.riskFlags.length > 0 ? route.riskFlags.map((flag) => <span class="badge badge-errored" style={{ whiteSpace: 'nowrap' }} key={flag}>{flag}</span>) : <span class="badge badge-completed">ok</span>}</td>
    </tr>
  )
}

function SurfaceTable({ surface, routes }: { surface: ConduitAuditSurface; routes: ConduitAuditRoute[] }) {
  const info = SURFACE_INFO[surface]
  const risky = routes.filter((r) => r.riskFlags.length > 0).length

  return (
    <section>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-3)' }}>
        <strong>{info.title}</strong>
        <span style={{ display: 'flex', gap: 'var(--space-2)' }}>
          <span class="badge badge-idle">{routes.length} route{routes.length !== 1 ? 's' : ''}</span>
          {risky > 0 && <span class="badge badge-errored">{risky} flagged</span>}
        </span>
      </div>
      <p style={{ marginBottom: 'var(--space-4)', color: 'var(--muted)', fontSize: 'var(--text-sm)' }}>{info.description}</p>
      {routes.length === 0 ? (
        <div class="empty">No {surface} routes</div>
      ) : (
        <div class="table-wrap">
          <table class="table" style={{ tableLayout: 'fixed', width: '100%' }}>
            <colgroup>
              <col style={{ width: '8%' }} />
              <col style={{ width: '37%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '20%' }} />
              <col style={{ width: '23%' }} />
            </colgroup>
            <thead>
              <tr>
                <th>Method</th>
                <th>Path</th>
                <th>Origin</th>
                <th>Protection</th>
                <th>Flags</th>
              </tr>
            </thead>
            <tbody>{routes.map(routeRow)}</tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export function SecurityPanel({ report }: { report: ConduitAuditReport }) {
  const bySurface = (surface: ConduitAuditSurface) => report.routes.filter((r) => r.surface === surface)
  const surfaces: ConduitAuditSurface[] = ['operator', 'ingress', 'public', 'unknown']
  const activeSurfaces = surfaces.filter((s) => bySurface(s).length > 0)

  return (
    <div style={{ display: 'grid', gap: 'var(--space-5)' }}>
      <section>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-3)' }}>
          <strong>Security audit</strong>
          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--muted)' }}>{new Date(report.generatedAt).toLocaleString()}</span>
        </div>
        {report.summary.riskyRoutes > 0 ? (
          <div class="alert alert-dark" style={{ marginBottom: 'var(--space-4)' }}>
            {report.summary.riskyRoutes} route{report.summary.riskyRoutes === 1 ? '' : 's'} need attention
          </div>
        ) : (
          <div class="alert alert-accent" style={{ marginBottom: 'var(--space-4)' }}>
            No risky routes detected
          </div>
        )}
        <div class="connector-observability-grid">
          <div class="connector-observability-card">
            <span class="label-muted">Routes</span>
            <div class="connector-observability-value">{report.summary.totalRoutes}</div>
          </div>
          <div class="connector-observability-card">
            <span class="label-muted">Operator</span>
            <div class="connector-observability-value">{report.summary.operatorRoutes}</div>
          </div>
          <div class="connector-observability-card">
            <span class="label-muted">Ingress</span>
            <div class="connector-observability-value">{report.summary.ingressRoutes}</div>
          </div>
          <div class="connector-observability-card">
            <span class="label-muted">Public</span>
            <div class="connector-observability-value">{report.summary.publicRoutes}</div>
          </div>
          {report.summary.rawRoutes > 0 && (
            <div class="connector-observability-card">
              <span class="label-muted">Raw</span>
              <div class="connector-observability-value">{report.summary.rawRoutes}</div>
              <div class="connector-observability-note">Inferred from Hono route table</div>
            </div>
          )}
        </div>
      </section>

      <section>
        <strong style={{ display: 'block', marginBottom: 'var(--space-3)' }}>Audit boundary</strong>
        {report.disclaimers.map((item) => (
          <div key={item} style={{ borderBottom: 'var(--border-thin) solid var(--black)', padding: 'var(--space-2) 0', fontSize: 'var(--text-sm)' }}>
            {item}
          </div>
        ))}
      </section>

      {activeSurfaces.map((surface) => (
        <SurfaceTable key={surface} surface={surface} routes={bySurface(surface)} />
      ))}
    </div>
  )
}
