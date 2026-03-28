import { useEffect, useState } from 'preact/hooks'
import { formatDurationMs, formatPercent } from '@yellatech/engine/ui'
import { conduitRpc } from '../lib/rpc'
import {
  type ConnectorObservabilityData,
  type ConnectorStatusData,
  type TimeframeKey,
  TIMEFRAME_OPTIONS,
  normalizeTimeframeKey,
  getConnectorObservabilityData,
  formatShortBucketLabel,
  chartLabelSet,
  formatCount,
  safeTimeAgo,
  DetailStatCard,
  ActivityChart,
  SuccessFailureChart,
  LatencyChart,
} from './observability-charts.js'

interface ConfigSchema {
  required?: boolean
  secret?: boolean
  description?: string
}

interface ConnectorConfigData {
  manifest: Record<string, ConfigSchema>
  values: Record<string, string>
}

function SecretInput({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const [revealed, setRevealed] = useState(false)
  return (
    <div style="display:flex;gap:var(--space-2)">
      <input type={revealed ? 'text' : 'password'} value={value} onInput={(e) => onChange((e.target as HTMLInputElement).value)} class="input" style="flex:1" disabled={disabled} />
      <button type="button" class="btn btn-sm" onClick={() => setRevealed(!revealed)} style="min-width:60px">
        {revealed ? 'Hide' : 'Show'}
      </button>
    </div>
  )
}

function truncateText(value: string | null | undefined, max = 120): string | null {
  if (!value) return null
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function statusLabel(status: string | null): string {
  if (!status) return 'Unknown'
  return status.replace(/[_-]/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase())
}

function statusBadgeClass(status: string | null): string {
  switch (status) {
    case 'healthy':
      return 'badge-completed'
    case 'degraded':
      return 'badge-running'
    case 'errored':
      return 'badge-errored'
    case 'stopped':
      return 'badge-idle'
    case 'starting':
    case 'reconnecting':
      return 'badge-running'
    default:
      return 'badge-idle'
  }
}

function getConnectorStatusData(source: any): ConnectorStatusData {
  const block = source?.observability?.status ?? (source?.status && typeof source.status === 'object' ? source.status : null) ?? {}
  const topLevelStatus = typeof source?.status === 'string' ? source.status : null
  return {
    status: topLevelStatus ?? block.status ?? null,
    lastSeenAt: block.lastSeenAt ?? source?.lastSeenAt ?? null,
    lastErrorAt: block.lastErrorAt ?? source?.lastErrorAt ?? null,
    lastErrorMessage: block.lastErrorMessage ?? source?.lastErrorMessage ?? null,
  }
}

function statusSubtitle(status: ConnectorStatusData): string | null {
  const lastError = truncateText(status.lastErrorMessage, 80)
  if (lastError) return lastError
  const lastSeen = safeTimeAgo(status.lastSeenAt)
  if (lastSeen) return `Seen ${lastSeen}`
  return null
}

function RecentErrorsList({ errors }: { errors: ConnectorObservabilityData['recentErrors'] }) {
  if (!errors.length) {
    return <div class="empty" style="padding:var(--space-4) 0">No recent connector errors</div>
  }

  return (
    <div class="connector-error-list">
      {errors.map((error, index) => (
        <div class="connector-error-item" key={`${error.kind ?? 'error'}-${error.createdAt ?? index}-${index}`}>
          <div class="connector-error-head">
            <span class="label-muted">{[error.kind, error.phase ?? error.methodName].filter(Boolean).join(' · ') || 'error'}</span>
            <span class="label-muted">{safeTimeAgo(error.createdAt) ?? 'unknown time'}</span>
          </div>
          <div class="connector-error-message">{truncateText(error.message ?? 'Unknown error', 240)}</div>
        </div>
      ))}
    </div>
  )
}

function ConnectorStatusChip({ status }: { status: string | null }) {
  return <span class={`badge ${statusBadgeClass(status)}`}>{statusLabel(status)}</span>
}

function ConfigForm({ connectorName, hasDb }: { connectorName: string; hasDb: boolean }) {
  const [data, setData] = useState<ConnectorConfigData | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

  useEffect(() => {
    conduitRpc
      .getConnectorConfig(connectorName)
      .then((d: ConnectorConfigData) => {
        setData(d)
        setValues(d.values)
      })
      .catch(() => {})
  }, [connectorName])

  async function save() {
    setSaving(true)
    setStatus(null)
    try {
      await conduitRpc.saveConnectorConfig(connectorName, values)
      setStatus('Configuration saved')
    } catch (err: any) {
      setStatus(`Error: ${err.message}`)
    }
    setSaving(false)
  }

  if (!data) return <div class="empty">Loading config…</div>

  const keys = Object.keys(data.manifest)
  if (keys.length === 0) return <div style="color:var(--muted);font-size:var(--text-sm)">No configuration keys defined</div>

  return (
    <div>
      {keys.map((key) => {
        const schema = data.manifest[key]
        return (
          <div key={key} style="margin-bottom:var(--space-3)">
            <label class="label" style="display:flex;align-items:center;gap:var(--space-2);margin-bottom:var(--space-1)">
              {key}
              {schema.required && <span style="color:var(--danger)">*</span>}
              {schema.secret && <span class="badge badge-idle" style="font-size:10px">secret</span>}
            </label>
            {schema.description && <div style="font-size:var(--text-xs);color:var(--muted);margin-bottom:var(--space-1)">{schema.description}</div>}
            {schema.secret ? (
              <SecretInput value={values[key] ?? ''} onChange={(v) => setValues((prev) => ({ ...prev, [key]: v }))} disabled={!hasDb} />
            ) : (
              <input
                type="text"
                value={values[key] ?? ''}
                onInput={(e) => setValues((prev) => ({ ...prev, [key]: (e.target as HTMLInputElement).value }))}
                class="input"
                disabled={!hasDb}
                placeholder={schema.description}
              />
            )}
          </div>
        )
      })}
      {hasDb && (
        <button class="btn" onClick={() => void save()} disabled={saving}>
          {saving ? 'Saving…' : 'Save Configuration'}
        </button>
      )}
      {!hasDb && <div style="font-size:var(--text-xs);color:var(--warning);margin-top:var(--space-2)">Database required to save config values</div>}
      {status && <div style="font-size:var(--text-xs);margin-top:var(--space-2);color:var(--muted)">{status}</div>}
    </div>
  )
}

export function ConnectorsPanel({ connectors, hasDb = false, onSelect }: { connectors: any[]; hasDb?: boolean; onSelect?: (name: string) => void }) {
  if (!connectors || !connectors.length) {
    return <div class="empty">No connectors installed</div>
  }

  return (
    <div class="connector-grid">
      {connectors.map((connector: any) => {
        const status = getConnectorStatusData(connector)
        const subtitle = statusSubtitle(status)

        return (
          <div class="connector-card connector-card-clickable" key={connector.name} onClick={() => onSelect?.(connector.name)}>
            <div class="connector-card-header">
              <span>{connector.name}</span>
              <div class="connector-card-header-meta">
                {status.status && <ConnectorStatusChip status={status.status} />}
                <span style="font-size:var(--text-xs);font-weight:400;opacity:0.7">v{connector.version}</span>
              </div>
            </div>
            <div class="connector-card-body">
              {connector.description && <p style="margin-bottom:var(--space-3);color:var(--muted);font-size:var(--text-sm)">{connector.description}</p>}

              <div class="connector-meta">
                {connector.config && Object.keys(connector.config).length > 0 && (
                  <span class="connector-meta-item">
                    Config: <strong>{Object.keys(connector.config).length} keys</strong>
                  </span>
                )}
              </div>

              <div class="connector-counts">
                {connector.events && Object.keys(connector.events).length > 0 && <span class="badge badge-idle">{Object.keys(connector.events).length} event{Object.keys(connector.events).length !== 1 ? 's' : ''}</span>}
                {connector.methods && Object.keys(connector.methods).length > 0 && <span class="badge">{Object.keys(connector.methods).length} method{Object.keys(connector.methods).length !== 1 ? 's' : ''}</span>}
              </div>

              {subtitle && <div class="connector-status-summary">{subtitle}</div>}
              {!subtitle && status.status && <div class="connector-status-summary">Status: {statusLabel(status.status)}</div>}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function ConnectorDetail({
  connectorName,
  connectors,
  hasDb = false,
  observabilityReport,
  loadingObservability = false,
  timeframeKey,
  onTimeframeChange,
  onBack,
}: {
  connectorName: string
  connectors: any[]
  hasDb?: boolean
  observabilityReport?: any
  loadingObservability?: boolean
  timeframeKey?: string
  onTimeframeChange?: (timeframe: TimeframeKey) => void
  onBack?: () => void
}) {
  const connector = connectors.find((entry: any) => entry.name === connectorName)
  const timeframe = normalizeTimeframeKey(timeframeKey) ?? '24h'

  if (!connector) {
    return (
      <div>
        <button class="btn btn-sm" onClick={onBack} style="margin-bottom:var(--space-4)">
          ← Back
        </button>
        <div class="empty">Connector not found: {connectorName}</div>
      </div>
    )
  }

  const activeObservability = observabilityReport ? getConnectorObservabilityData(observabilityReport) : getConnectorObservabilityData(connector)
  const activeTimeframe = TIMEFRAME_OPTIONS.find((option) => option.key === timeframe) ?? TIMEFRAME_OPTIONS[1]
  const hasObservability =
    !!activeObservability.status.status ||
    activeObservability.summary.events !== null ||
    activeObservability.summary.methodCalls !== null ||
    activeObservability.summary.recentErrorCount !== null ||
    activeObservability.recentErrors.length > 0 ||
    activeObservability.buckets.length > 0

  return (
    <div>
      <button class="btn btn-sm" onClick={onBack} style="margin-bottom:var(--space-4)">
        ← Connectors
      </button>

      <div class="connector-card">
        <div class="connector-card-header">
          <span>{connector.name}</span>
          <div class="connector-card-header-meta">
            {activeObservability.status.status && <ConnectorStatusChip status={activeObservability.status.status} />}
            <span style="font-size:var(--text-xs);font-weight:400;opacity:0.7">v{connector.version}</span>
          </div>
        </div>
        <div class="connector-card-body">
          {connector.description && <p style="margin-bottom:var(--space-4);color:var(--muted);font-size:var(--text-sm)">{connector.description}</p>}

          <div class="connector-toolbar">
            <div>
              <div class="label">Observability Window</div>
              <div class="connector-toolbar-note">{activeTimeframe.note}</div>
            </div>
            <div class="connector-timeframe-group">
              {TIMEFRAME_OPTIONS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  class={`btn btn-sm ${timeframe === option.key ? 'btn-primary' : 'btn-secondary'} connector-timeframe-btn`}
                  onClick={() => onTimeframeChange?.(option.key)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          {loadingObservability && <div class="label-muted" style="margin-bottom:var(--space-3)">Loading observability…</div>}

          {hasObservability && (
            <div class="connector-observability-grid">
              <DetailStatCard label="Status" value={statusLabel(activeObservability.status.status)} note={statusSubtitle(activeObservability.status) ?? 'Connector state'} />
              <DetailStatCard label="Events" value={formatCount(activeObservability.summary.events)} note={activeTimeframe.note} />
              <DetailStatCard label="Method Calls" value={formatCount(activeObservability.summary.methodCalls)} note={activeTimeframe.note} />
              <DetailStatCard label="Success Rate" value={formatPercent(activeObservability.summary.successRate)} note="Method success" />
              <DetailStatCard label="Avg Duration" value={formatDurationMs(activeObservability.summary.avgDurationMs)} note="Method latency" />
              <DetailStatCard label="P95 Duration" value={formatDurationMs(activeObservability.summary.p95DurationMs)} note="Tail latency" />
              <DetailStatCard
                label="Recent Errors"
                value={formatCount(activeObservability.summary.recentErrorCount ?? activeObservability.recentErrors.length)}
                note={activeObservability.status.lastErrorAt ? `Last ${safeTimeAgo(activeObservability.status.lastErrorAt) ?? 'recently'}` : 'Observed errors'}
              />
            </div>
          )}

          {hasObservability && (
            <div class="connector-chart-grid">
              <ActivityChart observability={activeObservability} />
              <SuccessFailureChart observability={activeObservability} />
              <LatencyChart observability={activeObservability} />
            </div>
          )}

          {connector.events && Object.keys(connector.events).length > 0 && (
            <div class="connector-list-section">
              <div class="label">Events</div>
              {Object.entries(connector.events).map(([name, event]: [string, any]) => (
                <div class="connector-list-item" key={name}>
                  <span class="item-name">{name}</span>
                  {event.description && <span class="item-desc">{event.description}</span>}
                </div>
              ))}
            </div>
          )}

          {connector.methods && Object.keys(connector.methods).length > 0 && (
            <div class="connector-list-section">
              <div class="label">Methods</div>
              {Object.entries(connector.methods).map(([name, method]: [string, any]) => (
                <div class="connector-list-item" key={name}>
                  <span class="item-name">{name}</span>
                  {method.description && <span class="item-desc">{method.description}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {hasObservability && (
        <div class="connector-card" style="margin-top:var(--space-4)">
          <div class="connector-card-header">Recent Errors</div>
          <div class="connector-card-body">
            <RecentErrorsList errors={activeObservability.recentErrors} />
          </div>
        </div>
      )}

      {connector.config && Object.keys(connector.config).length > 0 && (
        <div class="connector-card" style="margin-top:var(--space-4)">
          <div class="connector-card-header">Configuration</div>
          <div class="connector-card-body">
            <ConfigForm connectorName={connector.name} hasDb={hasDb} />
          </div>
        </div>
      )}
    </div>
  )
}
