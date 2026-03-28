import { formatDurationMs, formatPercent } from '@yellatech/engine/ui'
import { ChartCard, buildLinePoints } from './chart-utils.js'

const OVERVIEW_TIMEFRAMES = [
  { key: '2h', label: '2H', window: '2h', note: 'Last 2 hours' },
  { key: '24h', label: '24H', window: '24h', note: 'Last 24 hours' },
  { key: '7d', label: '7D', window: '7d', note: 'Last 7 days' },
  { key: '30d', label: '30D', window: '30d', note: 'Last 30 days' },
] as const

type OverviewTimeframeKey = (typeof OVERVIEW_TIMEFRAMES)[number]['key']

function isOverviewTimeframeKey(value: string | undefined): value is OverviewTimeframeKey {
  return OVERVIEW_TIMEFRAMES.some((option) => option.key === value)
}

function normalizeOverviewTimeframeKey(value: string | undefined): OverviewTimeframeKey | undefined {
  if (value === '1h') return '2h'
  return isOverviewTimeframeKey(value) ? value : undefined
}

const DEFAULT_OVERVIEW_TIMEFRAME: OverviewTimeframeKey = '7d'

interface EngineTrendBucket {
  bucketStart: number
  bucketSizeMs: number
  started: number
  avgDurationMs: number | null
  p95DurationMs: number | null
}

interface EngineTrendReport {
  from: number | null
  to: number | null
  bucketSizeMs: number | null
  summary: {
    started: number | null
    completed: number | null
    failed: number | null
    successRate: number | null
    durationCount: number | null
    avgDurationMs: number | null
    p95DurationMs: number | null
  }
  buckets: EngineTrendBucket[]
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function connectorRuntimeStatus(connector: any): string | null {
  if (typeof connector?.status === 'string') return connector.status
  if (connector?.status && typeof connector.status === 'object' && typeof connector.status.status === 'string') {
    return connector.status.status
  }
  return null
}

function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--'
  return new Intl.NumberFormat().format(value)
}

function formatCoverage(report: Pick<EngineTrendReport, 'buckets' | 'bucketSizeMs'>): string | null {
  if (report.buckets.length === 0) return null
  const first = report.buckets[0]
  const last = report.buckets[report.buckets.length - 1]
  const end = last.bucketStart + (last.bucketSizeMs || report.bucketSizeMs || 0)
  const sameDay = new Date(first.bucketStart).toDateString() === new Date(end).toDateString()
  const startText = new Date(first.bucketStart).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: sameDay ? undefined : 'numeric',
    minute: sameDay ? undefined : '2-digit',
  })
  const endText = new Date(end).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
  return `Observed ${startText} → ${endText}`
}

function formatBucketLabel(timestamp: number, bucketSizeMs: number | null | undefined): string {
  const date = new Date(timestamp)
  if (!bucketSizeMs || bucketSizeMs <= 60 * 60_000) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  if (bucketSizeMs <= 24 * 60 * 60_000) {
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

function trendLabels(report: Pick<EngineTrendReport, 'from' | 'to' | 'bucketSizeMs' | 'buckets'>): string[] {
  if (report.buckets.length === 0) {
    return [
      report.from ? formatBucketLabel(report.from, report.bucketSizeMs) : 'Start',
      'No data',
      report.to ? formatBucketLabel(report.to, report.bucketSizeMs) : 'Now',
    ]
  }
  if (report.buckets.length === 1) {
    const only = report.buckets[0]
    return [
      report.from ? formatBucketLabel(report.from, report.bucketSizeMs) : 'Start',
      formatBucketLabel(only.bucketStart, only.bucketSizeMs),
      report.to ? formatBucketLabel(report.to, report.bucketSizeMs) : 'Now',
    ]
  }
  const first = report.buckets[0]
  const middle = report.buckets[Math.floor(report.buckets.length / 2)]
  const last = report.buckets[report.buckets.length - 1]
  return [
    formatBucketLabel(first.bucketStart, first.bucketSizeMs),
    formatBucketLabel(middle.bucketStart, middle.bucketSizeMs),
    formatBucketLabel(last.bucketStart, last.bucketSizeMs),
  ]
}

function parseEngineTrendReport(source: any): EngineTrendReport {
  return {
    from: asNumber(source?.from),
    to: asNumber(source?.to),
    bucketSizeMs: asNumber(source?.bucketSizeMs),
    summary: {
      started: asNumber(source?.summary?.runs?.started),
      completed: asNumber(source?.summary?.runs?.completed),
      failed: asNumber(source?.summary?.runs?.failed),
      successRate: asNumber(source?.summary?.runs?.successRate),
      durationCount: asNumber(source?.summary?.runs?.duration?.count),
      avgDurationMs: asNumber(source?.summary?.runs?.duration?.avgMs),
      p95DurationMs: asNumber(source?.summary?.runs?.duration?.p95Ms),
    },
    buckets: Array.isArray(source?.buckets)
      ? source.buckets.map((bucket: any) => ({
          bucketStart: asNumber(bucket?.bucketStart) ?? 0,
          bucketSizeMs: asNumber(bucket?.bucketSizeMs) ?? 0,
          started: asNumber(bucket?.runs?.started) ?? 0,
          avgDurationMs: asNumber(bucket?.runs?.duration?.avgMs),
          p95DurationMs: asNumber(bucket?.runs?.duration?.p95Ms),
        }))
      : [],
  }
}

function VolumeTrendChart({ report }: { report: EngineTrendReport }) {
  const width = 960
  const height = 180
  const paddingX = 12
  const paddingTop = 8
  const paddingBottom = 20
  const maxValue = Math.max(1, ...report.buckets.map((bucket) => bucket.started))
  const slotWidth = report.buckets.length > 0 ? (width - paddingX * 2) / report.buckets.length : width - paddingX * 2
  const barWidth = Math.max(6, Math.min(24, slotWidth - 4))
  const chartHeight = height - paddingTop - paddingBottom

  if (report.buckets.length === 0) {
    return (
      <ChartCard title="Workflow Volume" labels={trendLabels(report)}>
        <div class="connector-chart-empty">No engine activity recorded in this window</div>
      </ChartCard>
    )
  }

  return (
    <ChartCard title="Workflow Volume" labels={trendLabels(report)}>
      <svg viewBox={`0 0 ${width} ${height}`} class="connector-chart-svg" role="img" aria-label="Workflow volume chart">
        <line x1={paddingX} y1={height - paddingBottom} x2={width - paddingX} y2={height - paddingBottom} stroke="var(--black)" strokeWidth="2" />
        {report.buckets.map((bucket, index) => {
          const x = paddingX + index * slotWidth + (slotWidth - barWidth) / 2
          const barHeight = (bucket.started / maxValue) * chartHeight
          return (
            <rect
              key={`${bucket.bucketStart}-${index}`}
              x={x}
              y={height - paddingBottom - barHeight}
              width={barWidth}
              height={barHeight}
              fill="var(--black)"
            >
              <title>{`${formatBucketLabel(bucket.bucketStart, bucket.bucketSizeMs)}: ${bucket.started} runs started`}</title>
            </rect>
          )
        })}
      </svg>
    </ChartCard>
  )
}

function DurationTrendChart({ report }: { report: EngineTrendReport }) {
  const width = 960
  const height = 180
  const paddingX = 12
  const paddingTop = 12
  const paddingBottom = 20
  const avgSeries = report.buckets.map((bucket) => bucket.avgDurationMs)
  const p95Series = report.buckets.map((bucket) => bucket.p95DurationMs)
  const maxValue = Math.max(1, ...avgSeries.map((value) => value ?? 0), ...p95Series.map((value) => value ?? 0))
  const avgLine = buildLinePoints(avgSeries, width, height, paddingX, paddingTop, paddingBottom, maxValue)
  const p95Line = buildLinePoints(p95Series, width, height, paddingX, paddingTop, paddingBottom, maxValue)

  if (report.buckets.length === 0 || (!avgLine && !p95Line)) {
    return (
      <ChartCard title="Run Duration" legend={[{ color: 'var(--black)', label: 'Average' }, { color: 'var(--accent)', label: 'P95' }]} labels={trendLabels(report)}>
        <div class="connector-chart-empty">No duration data recorded in this window</div>
      </ChartCard>
    )
  }

  return (
    <ChartCard title="Run Duration" legend={[{ color: 'var(--black)', label: 'Average' }, { color: 'var(--accent)', label: 'P95' }]} labels={trendLabels(report)}>
      <svg viewBox={`0 0 ${width} ${height}`} class="connector-chart-svg" role="img" aria-label="Run duration chart">
        <line x1={paddingX} y1={height - paddingBottom} x2={width - paddingX} y2={height - paddingBottom} stroke="var(--black)" strokeWidth="2" />
        <line x1={paddingX} y1={paddingTop} x2={width - paddingX} y2={paddingTop} stroke="var(--surface)" strokeWidth="2" />
        <line x1={paddingX} y1={height / 2} x2={width - paddingX} y2={height / 2} stroke="var(--surface)" strokeWidth="2" />
        {avgLine && <polyline fill="none" stroke="var(--black)" strokeWidth="3" points={avgLine} />}
        {p95Line && <polyline fill="none" stroke="var(--accent)" strokeWidth="3" points={p95Line} />}
      </svg>
    </ChartCard>
  )
}

function ConnectorOverviewSummary({ connectors, onOpen }: { connectors: any[]; onOpen: () => void }) {
  const statuses = connectors.map(connectorRuntimeStatus)
  const healthy = statuses.filter((status) => status === 'healthy').length
  const attention = statuses.filter((status) => status === 'degraded' || status === 'errored' || status === 'reconnecting').length
  const stopped = statuses.filter((status) => status === 'stopped').length
  const stats: Array<{ label: string; value: number; note: string }> = [
    { label: 'Installed', value: connectors.length, note: 'Registered connectors' },
    { label: 'Healthy', value: healthy, note: 'Operating normally' },
    { label: 'Attention', value: attention, note: 'Degraded, errored, reconnecting' },
    { label: 'Stopped', value: stopped, note: 'Not currently active' },
  ]

  return (
    <div>
      <div class="label mb-3">
        Connectors <span class="badge badge-idle">{connectors.length}</span>
      </div>
      <div class="grid grid-4 mb-3">
        {stats.map((stat) => (
          <div class="card card-flat" key={stat.label}>
            <div class="card-body">
              <span class="label-muted">{stat.label}</span>
              <div class="stat-value">{stat.value}</div>
              <div class="stat-note">{stat.note}</div>
            </div>
          </div>
        ))}
      </div>
      <button class="btn btn-sm" onClick={onOpen}>
        View Connectors
      </button>
    </div>
  )
}

function EngineTrendPanel({
  report,
  timeframeKey,
  onTimeframeChange,
  cronFires,
  activeCronCount,
}: {
  report?: any
  timeframeKey?: string
  onTimeframeChange?: (timeframe: OverviewTimeframeKey) => void
  cronFires?: number | null
  activeCronCount?: number
}) {
  const timeframe = normalizeOverviewTimeframeKey(timeframeKey) ?? DEFAULT_OVERVIEW_TIMEFRAME
  const parsedReport = report ? parseEngineTrendReport(report) : null

  const activeTimeframe = OVERVIEW_TIMEFRAMES.find((option) => option.key === timeframe)
    ?? OVERVIEW_TIMEFRAMES.find((option) => option.key === DEFAULT_OVERVIEW_TIMEFRAME)
    ?? OVERVIEW_TIMEFRAMES[0]
  const finishedRuns = (parsedReport?.summary.completed ?? 0) + (parsedReport?.summary.failed ?? 0)
  const coverage = parsedReport ? formatCoverage(parsedReport) : null

  return (
    <div class="overview-insights-block">
      <div class="connector-toolbar">
        <div>
          <div class="label">Engine Trends</div>
          <div class="connector-toolbar-note">{activeTimeframe.note}</div>
        </div>
        <div class="connector-timeframe-group">
          {OVERVIEW_TIMEFRAMES.map((option) => (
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

      <div class="grid grid-5 mb-4">
        <div class="card card-flat">
          <div class="card-body">
            <span class="label-muted">Runs Started</span>
            <div class="stat-value">{formatCount(parsedReport?.summary.started)}</div>
            <div class="stat-note">{activeTimeframe.note}</div>
            {coverage && <div class="overview-stat-meta">{coverage}</div>}
          </div>
        </div>
        <div class="card card-flat">
          <div class="card-body">
            <span class="label-muted">Run Success</span>
            <div class="stat-value">{formatPercent(parsedReport?.summary.successRate)}</div>
            <div class="stat-note">{activeTimeframe.note}</div>
            <div class="overview-stat-meta">
              {formatCount(parsedReport?.summary.completed)} completed / {formatCount(parsedReport?.summary.failed)} failed
            </div>
          </div>
        </div>
        <div class="card card-flat">
          <div class="card-body">
            <span class="label-muted">Avg Run</span>
            <div class="stat-value">{formatDurationMs(parsedReport?.summary.avgDurationMs)}</div>
            <div class="stat-note">Average execution time</div>
            <div class="overview-stat-meta">Across {formatCount(parsedReport?.summary.durationCount ?? finishedRuns)} finished runs</div>
          </div>
        </div>
        <div class="card card-flat">
          <div class="card-body">
            <span class="label-muted">P95 Run</span>
            <div class="stat-value">{formatDurationMs(parsedReport?.summary.p95DurationMs)}</div>
            <div class="stat-note">Tail execution time</div>
            <div class="overview-stat-meta">95th percentile, bucketed from finished runs</div>
          </div>
        </div>
        <div class="card card-flat">
          <div class="card-body">
            <span class="label-muted">Cron Fires</span>
            <div class="stat-value">{formatCount(cronFires)}</div>
            <div class="stat-note">{activeTimeframe.note}</div>
            <div class="overview-stat-meta">{activeCronCount ?? 0} active schedule{activeCronCount !== 1 ? 's' : ''}</div>
          </div>
        </div>
      </div>

      {parsedReport ? (
        <div class="overview-insights-stack">
          <VolumeTrendChart report={parsedReport} />
          <DurationTrendChart report={parsedReport} />
        </div>
      ) : (
        <div class="connector-chart-card">
          <div class="connector-chart-empty">Loading engine trends…</div>
        </div>
      )}
    </div>
  )
}

export function OverviewInsights({
  connectors,
  onOpenConnectors,
  report,
  timeframeKey,
  onTimeframeChange,
  cronFires,
  activeCronCount,
}: {
  connectors: any[]
  onOpenConnectors: () => void
  report?: any
  timeframeKey?: string
  onTimeframeChange?: (timeframe: OverviewTimeframeKey) => void
  cronFires?: number | null
  activeCronCount?: number
}) {
  return (
    <div class="overview-insights-stack">
      <EngineTrendPanel report={report} timeframeKey={timeframeKey} onTimeframeChange={onTimeframeChange} cronFires={cronFires} activeCronCount={activeCronCount} />
      {connectors.length > 0 && <ConnectorOverviewSummary connectors={connectors} onOpen={onOpenConnectors} />}
    </div>
  )
}
