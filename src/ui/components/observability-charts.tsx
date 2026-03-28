import { formatDurationMs, formatPercent, timeAgo } from '@yellatech/engine/ui'
import { ChartCard, buildLinePoints } from './chart-utils.js'

export interface ConnectorStatusData {
  status: string | null
  lastSeenAt: string | number | null
  lastErrorAt: string | number | null
  lastErrorMessage: string | null
}

export interface ConnectorSummaryData {
  events: number | null
  methodCalls: number | null
  successRate: number | null
  p95DurationMs: number | null
  avgDurationMs: number | null
  recentErrorCount: number | null
}

export interface ConnectorBucketData {
  bucketStart: number
  bucketSizeMs: number
  events: number
  methodCalls: number
  methodSuccesses: number
  methodFailures: number
  avgDurationMs: number | null
  p95DurationMs: number | null
}

export interface ConnectorObservabilityData {
  status: ConnectorStatusData
  summary: ConnectorSummaryData
  from: number | null
  to: number | null
  bucketSizeMs: number | null
  buckets: ConnectorBucketData[]
  recentErrors: Array<{
    createdAt?: string | number | null
    kind?: string | null
    phase?: string | null
    methodName?: string | null
    message?: string | null
  }>
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const numeric = Number(value)
    if (Number.isFinite(numeric) && value.trim() !== '') return numeric
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export function safeTimeAgo(value: unknown): string | null {
  const timestamp = parseTimestamp(value)
  if (timestamp === null) return null
  return timeAgo(timestamp)
}

export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--'
  return `${Math.round(value)}`
}

export function formatShortBucketLabel(timestamp: number, bucketSizeMs: number | null | undefined): string {
  const date = new Date(timestamp)
  if (!bucketSizeMs || bucketSizeMs <= 60 * 60_000) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  if (bucketSizeMs <= 24 * 60 * 60_000) {
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

export function chartLabelSet(observability: Pick<ConnectorObservabilityData, 'buckets' | 'from' | 'to' | 'bucketSizeMs'>): string[] {
  const { buckets, from, to, bucketSizeMs } = observability
  if (buckets.length === 0) {
    return [
      from ? formatShortBucketLabel(from, bucketSizeMs) : 'Start',
      'No data',
      to ? formatShortBucketLabel(to, bucketSizeMs) : 'Now',
    ]
  }
  if (buckets.length === 1) {
    const only = buckets[0]
    return [
      from ? formatShortBucketLabel(from, bucketSizeMs) : 'Start',
      formatShortBucketLabel(only.bucketStart, only.bucketSizeMs),
      to ? formatShortBucketLabel(to, bucketSizeMs) : 'Now',
    ]
  }
  const first = buckets[0]
  const middle = buckets[Math.floor(buckets.length / 2)]
  const last = buckets[buckets.length - 1]
  return [
    formatShortBucketLabel(first.bucketStart, first.bucketSizeMs),
    formatShortBucketLabel(middle.bucketStart, middle.bucketSizeMs),
    formatShortBucketLabel(last.bucketStart, last.bucketSizeMs),
  ]
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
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

function getConnectorSummaryData(source: any): ConnectorSummaryData {
  const summary = source?.summary ?? source?.observability?.summary ?? {}
  const methodCalls = asNumber(summary.methodCalls ?? summary.methods?.calls ?? summary.methods?.count)
  const methodSuccesses = asNumber(summary.methodSuccesses ?? summary.methods?.successes ?? summary.methods?.successCount)
  const methodFailures = asNumber(summary.methodFailures ?? summary.methods?.failures ?? summary.methods?.failureCount)
  const derivedSuccessRate =
    methodSuccesses !== null && methodFailures !== null && methodSuccesses + methodFailures > 0
      ? methodSuccesses / (methodSuccesses + methodFailures)
      : null

  return {
    events: asNumber(summary.events?.emitted ?? summary.events ?? summary.eventCount ?? summary.eventsEmitted),
    methodCalls,
    successRate: asNumber(summary.successRate ?? summary.methods?.successRate) ?? derivedSuccessRate,
    p95DurationMs: asNumber(summary.p95DurationMs ?? summary.methods?.p95DurationMs ?? summary.methods?.duration?.p95Ms),
    avgDurationMs: asNumber(summary.avgDurationMs ?? summary.methods?.avgDurationMs ?? summary.methods?.duration?.avgMs),
    recentErrorCount: asNumber(summary.recentErrorCount ?? summary.errors ?? summary.lifecycle?.recentErrorCount ?? source?.recentErrors?.length),
  }
}

export function getConnectorObservabilityData(source: any): ConnectorObservabilityData {
  const buckets = Array.isArray(source?.buckets)
    ? source.buckets.map((bucket: any) => ({
        bucketStart: asNumber(bucket?.bucketStart) ?? 0,
        bucketSizeMs: asNumber(bucket?.bucketSizeMs) ?? 0,
        events: asNumber(bucket?.events?.emitted) ?? 0,
        methodCalls: asNumber(bucket?.methods?.calls) ?? 0,
        methodSuccesses: asNumber(bucket?.methods?.succeeded) ?? 0,
        methodFailures: asNumber(bucket?.methods?.failed) ?? 0,
        avgDurationMs: asNumber(bucket?.methods?.duration?.avgMs),
        p95DurationMs: asNumber(bucket?.methods?.duration?.p95Ms),
      }))
    : []

  return {
    status: getConnectorStatusData(source),
    summary: getConnectorSummaryData(source),
    from: asNumber(source?.from),
    to: asNumber(source?.to),
    bucketSizeMs: asNumber(source?.bucketSizeMs),
    buckets,
    recentErrors: Array.isArray(source?.recentErrors) ? source.recentErrors : [],
  }
}

export function DetailStatCard({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div class="connector-observability-card">
      <span class="label-muted">{label}</span>
      <div class="connector-observability-value">{value}</div>
      <div class="connector-observability-note">{note}</div>
    </div>
  )
}

export function ActivityChart({ observability }: { observability: ConnectorObservabilityData }) {
  const { buckets } = observability
  const width = 640
  const height = 160
  const paddingX = 12
  const paddingTop = 8
  const paddingBottom = 20
  const maxValue = Math.max(1, ...buckets.map((bucket) => Math.max(bucket.events, bucket.methodCalls)))
  const slotWidth = buckets.length > 0 ? (width - paddingX * 2) / buckets.length : width - paddingX * 2
  const barWidth = Math.max(4, Math.min(18, (slotWidth - 4) / 2))
  const chartHeight = height - paddingTop - paddingBottom

  if (buckets.length === 0) {
    return (
      <ChartCard title="Activity" legend={[{ color: 'var(--accent)', label: 'Events' }, { color: 'var(--black)', label: 'Method calls' }]} labels={chartLabelSet(observability)}>
        <div class="connector-chart-empty">No activity recorded in this window</div>
      </ChartCard>
    )
  }

  return (
    <ChartCard title="Activity" legend={[{ color: 'var(--accent)', label: 'Events' }, { color: 'var(--black)', label: 'Method calls' }]} labels={chartLabelSet(observability)}>
      <svg viewBox={`0 0 ${width} ${height}`} class="connector-chart-svg" role="img" aria-label="Connector activity chart">
        <line x1={paddingX} y1={height - paddingBottom} x2={width - paddingX} y2={height - paddingBottom} stroke="var(--black)" strokeWidth="2" />
        {buckets.map((bucket, index) => {
          const x = paddingX + index * slotWidth + (slotWidth - barWidth * 2 - 2) / 2
          const eventHeight = (bucket.events / maxValue) * chartHeight
          const methodHeight = (bucket.methodCalls / maxValue) * chartHeight
          return (
            <g key={`${bucket.bucketStart}-${index}`}>
              <rect
                x={x}
                y={height - paddingBottom - eventHeight}
                width={barWidth}
                height={eventHeight}
                fill="var(--accent)"
                stroke="var(--black)"
                strokeWidth="1"
              >
                <title>{`${formatShortBucketLabel(bucket.bucketStart, bucket.bucketSizeMs)}: ${bucket.events} events`}</title>
              </rect>
              <rect
                x={x + barWidth + 2}
                y={height - paddingBottom - methodHeight}
                width={barWidth}
                height={methodHeight}
                fill="var(--black)"
              >
                <title>{`${formatShortBucketLabel(bucket.bucketStart, bucket.bucketSizeMs)}: ${bucket.methodCalls} method calls`}</title>
              </rect>
            </g>
          )
        })}
      </svg>
    </ChartCard>
  )
}

export function SuccessFailureChart({ observability }: { observability: ConnectorObservabilityData }) {
  const { buckets } = observability
  const width = 640
  const height = 160
  const paddingX = 12
  const paddingTop = 8
  const paddingBottom = 20
  const maxValue = Math.max(1, ...buckets.map((bucket) => bucket.methodCalls))
  const slotWidth = buckets.length > 0 ? (width - paddingX * 2) / buckets.length : width - paddingX * 2
  const barWidth = Math.max(8, Math.min(26, slotWidth - 6))
  const chartHeight = height - paddingTop - paddingBottom

  if (buckets.length === 0) {
    return (
      <ChartCard title="Success / Failure" legend={[{ color: 'var(--accent)', label: 'Success' }, { color: 'var(--black)', label: 'Failure' }]} labels={chartLabelSet(observability)}>
        <div class="connector-chart-empty">No method calls recorded in this window</div>
      </ChartCard>
    )
  }

  return (
    <ChartCard title="Success / Failure" legend={[{ color: 'var(--accent)', label: 'Success' }, { color: 'var(--black)', label: 'Failure' }]} labels={chartLabelSet(observability)}>
      <svg viewBox={`0 0 ${width} ${height}`} class="connector-chart-svg" role="img" aria-label="Connector success and failure chart">
        <line x1={paddingX} y1={height - paddingBottom} x2={width - paddingX} y2={height - paddingBottom} stroke="var(--black)" strokeWidth="2" />
        {buckets.map((bucket, index) => {
          const x = paddingX + index * slotWidth + (slotWidth - barWidth) / 2
          const successHeight = (bucket.methodSuccesses / maxValue) * chartHeight
          const failureHeight = (bucket.methodFailures / maxValue) * chartHeight
          const failureY = height - paddingBottom - failureHeight
          const successY = failureY - successHeight
          return (
            <g key={`${bucket.bucketStart}-${index}`}>
              {successHeight > 0 && (
                <rect
                  x={x}
                  y={successY}
                  width={barWidth}
                  height={successHeight}
                  fill="var(--accent)"
                  stroke="var(--black)"
                  strokeWidth="1"
                >
                  <title>{`${formatShortBucketLabel(bucket.bucketStart, bucket.bucketSizeMs)}: ${bucket.methodSuccesses} successful calls`}</title>
                </rect>
              )}
              {failureHeight > 0 && (
                <rect
                  x={x}
                  y={failureY}
                  width={barWidth}
                  height={failureHeight}
                  fill="var(--black)"
                >
                  <title>{`${formatShortBucketLabel(bucket.bucketStart, bucket.bucketSizeMs)}: ${bucket.methodFailures} failed calls`}</title>
                </rect>
              )}
            </g>
          )
        })}
      </svg>
    </ChartCard>
  )
}

export function LatencyChart({ observability }: { observability: ConnectorObservabilityData }) {
  const { buckets } = observability
  const width = 640
  const height = 180
  const paddingX = 12
  const paddingTop = 12
  const paddingBottom = 20
  const avgSeries = buckets.map((bucket) => bucket.avgDurationMs)
  const p95Series = buckets.map((bucket) => bucket.p95DurationMs)
  const maxValue = Math.max(1, ...avgSeries.map((value) => value ?? 0), ...p95Series.map((value) => value ?? 0))
  const avgLine = buildLinePoints(avgSeries, width, height, paddingX, paddingTop, paddingBottom, maxValue)
  const p95Line = buildLinePoints(p95Series, width, height, paddingX, paddingTop, paddingBottom, maxValue)

  if (buckets.length === 0 || (!avgLine && !p95Line)) {
    return (
      <ChartCard title="Latency" legend={[{ color: 'var(--black)', label: 'Average' }, { color: 'var(--accent)', label: 'P95' }]} labels={chartLabelSet(observability)}>
        <div class="connector-chart-empty">No latency data recorded in this window</div>
      </ChartCard>
    )
  }

  return (
    <ChartCard title="Latency" legend={[{ color: 'var(--black)', label: 'Average' }, { color: 'var(--accent)', label: 'P95' }]} labels={chartLabelSet(observability)}>
      <svg viewBox={`0 0 ${width} ${height}`} class="connector-chart-svg" role="img" aria-label="Connector latency chart">
        <line x1={paddingX} y1={height - paddingBottom} x2={width - paddingX} y2={height - paddingBottom} stroke="var(--black)" strokeWidth="2" />
        <line x1={paddingX} y1={paddingTop} x2={width - paddingX} y2={paddingTop} stroke="var(--surface)" strokeWidth="2" />
        <line x1={paddingX} y1={height / 2} x2={width - paddingX} y2={height / 2} stroke="var(--surface)" strokeWidth="2" />
        {avgLine && <polyline fill="none" stroke="var(--black)" strokeWidth="3" points={avgLine} />}
        {p95Line && <polyline fill="none" stroke="var(--accent)" strokeWidth="3" points={p95Line} />}
      </svg>
    </ChartCard>
  )
}

export const TIMEFRAME_OPTIONS = [
  { key: '2h', label: '2H', window: '2h', note: 'Last 2 hours' },
  { key: '24h', label: '24H', window: '24h', note: 'Last 24 hours' },
  { key: '7d', label: '7D', window: '7d', note: 'Last 7 days' },
  { key: '30d', label: '30D', window: '30d', note: 'Last 30 days' },
] as const

export type TimeframeKey = (typeof TIMEFRAME_OPTIONS)[number]['key']

export function isTimeframeKey(value: string | undefined): value is TimeframeKey {
  return TIMEFRAME_OPTIONS.some((option) => option.key === value)
}

export function normalizeTimeframeKey(value: string | undefined): TimeframeKey | undefined {
  if (value === '1h') return '2h'
  return isTimeframeKey(value) ? value : undefined
}

export function ObservabilityStatsGrid({
  observability,
  timeframeNote,
}: {
  observability: ConnectorObservabilityData
  timeframeNote: string
}) {
  return (
    <div class="connector-observability-grid">
      <DetailStatCard label="Events" value={formatCount(observability.summary.events)} note={timeframeNote} />
      <DetailStatCard label="Success Rate" value={formatPercent(observability.summary.successRate)} note="Method success" />
      <DetailStatCard label="Avg Duration" value={formatDurationMs(observability.summary.avgDurationMs)} note="Method latency" />
      <DetailStatCard label="P95 Duration" value={formatDurationMs(observability.summary.p95DurationMs)} note="Tail latency" />
      <DetailStatCard
        label="Recent Errors"
        value={formatCount(observability.summary.recentErrorCount ?? observability.recentErrors.length)}
        note={observability.status.lastErrorAt ? `Last ${safeTimeAgo(observability.status.lastErrorAt) ?? 'recently'}` : 'Observed errors'}
      />
    </div>
  )
}
