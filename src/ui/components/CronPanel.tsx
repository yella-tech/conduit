import {
  type ConnectorObservabilityData,
  type TimeframeKey,
  TIMEFRAME_OPTIONS,
  normalizeTimeframeKey,
  getConnectorObservabilityData,
  ObservabilityStatsGrid,
  ActivityChart,
  SuccessFailureChart,
  LatencyChart,
} from './observability-charts.js'

interface CronRun {
  id: string
  processName: string
  eventName: string
  status: string
  startedAt: number
  completedAt: number | null
}

export interface CronPanelProps {
  jobs: Array<{
    name: string
    pattern: string
    timezone: string | null
    paused: boolean
    nextRun: string | null
    lastFiredAt: string | null
  }>
  recentRuns?: CronRun[]
  observabilityReport?: any
  loadingObservability?: boolean
  timeframeKey?: string
  onTimeframeChange?: (timeframe: TimeframeKey) => void
  onPause: (name: string) => void
  onResume: (name: string) => void
}

function formatDuration(startedAt: number, completedAt: number | null): string {
  if (!completedAt) return '—'
  const ms = completedAt - startedAt
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'completed':
      return 'badge badge-completed'
    case 'errored':
    case 'dead-letter':
      return 'badge badge-errored'
    case 'running':
      return 'badge badge-running'
    default:
      return 'badge badge-idle'
  }
}

export function CronPanel({ jobs, recentRuns, observabilityReport, loadingObservability, timeframeKey, onTimeframeChange, onPause, onResume }: CronPanelProps) {
  if (jobs.length === 0) {
    return <div class="empty">No cron jobs registered</div>
  }

  const timeframe = normalizeTimeframeKey(timeframeKey) ?? '24h'
  const activeTimeframe = TIMEFRAME_OPTIONS.find((option) => option.key === timeframe) ?? TIMEFRAME_OPTIONS[1]
  const observability: ConnectorObservabilityData | null = observabilityReport ? getConnectorObservabilityData(observabilityReport) : null
  const hasObservability = observability && (
    observability.summary.events !== null ||
    observability.summary.recentErrorCount !== null ||
    observability.recentErrors.length > 0 ||
    observability.buckets.length > 0
  )

  return (
    <div style={{ display: 'grid', gap: 'var(--space-5)' }}>
      <section>
        <strong style={{ display: 'block', marginBottom: 'var(--space-3)' }}>Cron jobs</strong>
        <div class="table-wrap">
          <table class="table" style={{ tableLayout: 'fixed', width: '100%' }}>
            <colgroup>
              <col style={{ width: '18%' }} />
              <col style={{ width: '15%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '18%' }} />
              <col style={{ width: '18%' }} />
              <col style={{ width: '9%' }} />
            </colgroup>
            <thead>
              <tr>
                <th>Name</th>
                <th>Pattern</th>
                <th>Timezone</th>
                <th>Status</th>
                <th>Next Fire</th>
                <th>Last Fired</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.name}>
                  <td>
                    <code>{job.name}</code>
                  </td>
                  <td>
                    <code>{job.pattern}</code>
                  </td>
                  <td>{job.timezone ?? '—'}</td>
                  <td>
                    <span class={`badge ${job.paused ? 'badge-idle' : 'badge-completed'}`}>{job.paused ? 'paused' : 'active'}</span>
                  </td>
                  <td>{job.nextRun ? new Date(job.nextRun).toLocaleString() : '—'}</td>
                  <td>{job.lastFiredAt ? new Date(job.lastFiredAt).toLocaleString() : '—'}</td>
                  <td>
                    <button class="btn btn-sm" onClick={() => (job.paused ? onResume(job.name) : onPause(job.name))}>
                      {job.paused ? 'Resume' : 'Pause'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {recentRuns && recentRuns.length > 0 && (
        <section>
          <strong style={{ display: 'block', marginBottom: 'var(--space-3)' }}>Recent cron runs</strong>
          <div class="table-wrap">
            <table class="table" style={{ tableLayout: 'fixed', width: '100%' }}>
              <colgroup>
                <col style={{ width: '22%' }} />
                <col style={{ width: '22%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '24%' }} />
                <col style={{ width: '20%' }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Process</th>
                  <th>Event</th>
                  <th>Status</th>
                  <th>Started</th>
                  <th>Duration</th>
                </tr>
              </thead>
              <tbody>
                {recentRuns.map((run) => (
                  <tr key={run.id}>
                    <td>
                      <code>{run.processName}</code>
                    </td>
                    <td>
                      <code>{run.eventName}</code>
                    </td>
                    <td>
                      <span class={statusBadgeClass(run.status)}>{run.status}</span>
                    </td>
                    <td>{new Date(run.startedAt).toLocaleString()}</td>
                    <td>{formatDuration(run.startedAt, run.completedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section>
        <div class="connector-toolbar" style={{ marginBottom: 'var(--space-3)' }}>
          <div>
            <strong>Observability</strong>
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

        {loadingObservability && <div class="label-muted" style={{ marginBottom: 'var(--space-3)' }}>Loading observability…</div>}

        {hasObservability && observability && (
          <div>
            <ObservabilityStatsGrid observability={observability} timeframeNote={activeTimeframe.note} />
            <div class="connector-chart-grid">
              <ActivityChart observability={observability} />
              <SuccessFailureChart observability={observability} />
              <LatencyChart observability={observability} />
            </div>
          </div>
        )}

        {!hasObservability && !loadingObservability && (
          <div class="empty">No cron observability data yet. Data appears after cron jobs fire.</div>
        )}
      </section>
    </div>
  )
}
