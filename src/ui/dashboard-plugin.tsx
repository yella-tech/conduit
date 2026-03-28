import { useCallback } from 'preact/hooks'
import {
  buildHashPath,
  createDashboardConfigFromPlugins,
  createEngineDashboardPlugin,
  icons,
  rpc,
  useDashboardQuery,
  type DashboardConfig,
  type DashboardContext,
  type DashboardPlugin,
  type TabDef,
} from '@yellatech/engine/ui'
import type { TimeframeKey } from './components/observability-charts'
import { OverviewInsights } from './components/OverviewInsights'
import { ConnectorsPanel, ConnectorDetail } from './components/ConnectorsPanel'
import { SecurityPanel } from './components/SecurityPanel'
import { CronPanel } from './components/CronPanel'
import { conduitRpc } from './lib/rpc'

const securityIcon = (
  <svg viewBox="0 0 24 24">
    <path d="M12 2l7 3v6c0 5-3.2 8.8-7 11-3.8-2.2-7-6-7-11V5l7-3z" />
    <path d="M9 12l2 2 4-4" />
  </svg>
)

const cronIcon = (
  <svg viewBox="0 0 20 20" fill="currentColor" width="16" height="16">
    <path d="M10 2a8 8 0 100 16 8 8 0 000-16zm0 1.5a6.5 6.5 0 110 13 6.5 6.5 0 010-13zM10 5a.75.75 0 01.75.75v3.94l2.53 2.53a.75.75 0 11-1.06 1.06l-2.78-2.78a.75.75 0 01-.19-.5V5.75A.75.75 0 0110 5z" />
  </svg>
)

const CONDUIT_TABS: TabDef[] = [
  { id: 'connectors', label: 'Connectors', icon: icons.connectors, path: '/connectors' },
  { id: 'connector-detail', label: 'Connector', icon: icons.connectors, path: '/connectors/:connectorName', hidden: true },
  { id: 'cron', label: 'Cron', icon: cronIcon, path: '/cron' },
  { id: 'security', label: 'Security', icon: securityIcon, path: '/security' },
]

const CONDUIT_TAB_IDS = new Set(CONDUIT_TABS.map((tab) => tab.id))

export function normalizeConduitWindow(value: string | undefined, fallback: string): string {
  if (!value) return fallback
  return value === '1h' ? '2h' : value
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

export function reorderConduitTabs(tabs: TabDef[]): TabDef[] {
  const conduitTabs = tabs.filter((tab) => CONDUIT_TAB_IDS.has(tab.id))
  const baseTabs = tabs.filter((tab) => !CONDUIT_TAB_IDS.has(tab.id))
  const overviewIndex = baseTabs.findIndex((tab) => tab.id === 'overview')

  if (conduitTabs.length === 0 || overviewIndex < 0) return tabs

  return [...baseTabs.slice(0, overviewIndex + 1), ...conduitTabs, ...baseTabs.slice(overviewIndex + 1)]
}

function useConnectorsQuery(enabled = true) {
  const fetcher = useCallback(() => conduitRpc.listConnectors(), [])
  return useDashboardQuery({
    key: ['conduit', 'connectors'],
    fetcher,
    enabled,
    pollMs: enabled ? 10_000 : undefined,
  })
}

function useAuthConfigsQuery(enabled = true) {
  const fetcher = useCallback(() => conduitRpc.listAuthConfigs(), [])
  return useDashboardQuery({
    key: ['conduit', 'auth-configs'],
    fetcher,
    enabled,
    pollMs: enabled ? 120_000 : undefined,
  })
}

function useAuditQuery(enabled = true) {
  const fetcher = useCallback(() => conduitRpc.getAuditReport(), [])
  return useDashboardQuery({
    key: ['conduit', 'audit'],
    fetcher,
    enabled,
    pollMs: enabled ? 15_000 : undefined,
  })
}

let _cachedActiveCronCount = 0

function useCronJobsQuery() {
  const fetcher = useCallback(() => conduitRpc.listCronJobs(), [])
  const query = useDashboardQuery({
    key: ['conduit', 'cron'],
    fetcher,
    pollMs: 5_000,
  })
  if (Array.isArray(query.data)) {
    _cachedActiveCronCount = query.data.filter((job: any) => !job.paused).length
  }
  return query
}

function useEngineTrendQuery(timeframeKey: string | undefined, enabled = true) {
  const window = normalizeConduitWindow(timeframeKey, '7d')
  const fetcher = useCallback(() => rpc.observability.get({ window }), [window])
  return useDashboardQuery({
    key: ['conduit', 'engine-observability', window],
    fetcher,
    enabled,
    pollMs: enabled ? 15_000 : undefined,
  })
}

function useConnectorObservabilityQuery(connectorName: string | undefined, timeframeKey: string | undefined, enabled = true) {
  const window = normalizeConduitWindow(timeframeKey, '24h')
  const fetcher = useCallback(() => conduitRpc.getConnectorObservability(connectorName!, { window }), [connectorName, window])

  return useDashboardQuery({
    key: ['conduit', 'connector-observability', connectorName ?? null, window],
    fetcher,
    enabled: enabled && !!connectorName,
    pollMs: enabled && connectorName ? 15_000 : undefined,
  })
}

function ConduitOverviewStats({ ctx }: { ctx: DashboardContext }) {
  const connectorsQuery = useConnectorsQuery()
  const trendQuery = useEngineTrendQuery(ctx.route.query.window)
  const cronQuery = useCronJobsQuery()
  const cronJobs = asArray<{ paused?: boolean }>(cronQuery.data)
  const activeCronCount = cronJobs.filter((job) => !job.paused).length

  return (
    <OverviewInsights
      connectors={asArray(connectorsQuery.data)}
      report={trendQuery.error ? null : trendQuery.data}
      timeframeKey={ctx.route.query.window}
      onTimeframeChange={(timeframe) => ctx.navigate(buildHashPath('/', { ...ctx.route.query, window: timeframe }))}
      onOpenConnectors={() => ctx.navigate('/connectors')}
      cronFires={cronJobs.length > 0 ? cronJobs.length : null}
      activeCronCount={activeCronCount}
    />
  )
}

function ConduitConnectorsRoutePanel({ ctx }: { ctx: DashboardContext }) {
  const connectorsQuery = useConnectorsQuery()
  const authQuery = useAuthConfigsQuery()
  const connectors = asArray(connectorsQuery.data)
  const hasDb = Array.isArray(authQuery.data)

  if (connectorsQuery.status === 'loading' && connectors.length === 0) {
    return <div class="empty">Loading connectors…</div>
  }

  return <ConnectorsPanel connectors={connectors} hasDb={hasDb} onSelect={(name) => ctx.navigate(`/connectors/${name}`)} />
}

function ConduitConnectorDetailRoutePanel({ ctx }: { ctx: DashboardContext }) {
  const connectorName = ctx.route.params.connectorName ?? ''
  const connectorsQuery = useConnectorsQuery()
  const authQuery = useAuthConfigsQuery(!!connectorName)
  const observabilityQuery = useConnectorObservabilityQuery(connectorName, ctx.route.query.window, !!connectorName)
  const connectors = asArray(connectorsQuery.data)
  const hasDb = Array.isArray(authQuery.data)
  const observabilityReport = observabilityQuery.data && typeof observabilityQuery.data === 'object' && 'error' in observabilityQuery.data ? undefined : observabilityQuery.data

  return (
    <ConnectorDetail
      connectorName={connectorName}
      connectors={connectors}
      hasDb={hasDb}
      observabilityReport={observabilityReport}
      loadingObservability={observabilityQuery.status === 'loading' || (observabilityQuery.isFetching && !observabilityQuery.data)}
      timeframeKey={ctx.route.query.window}
      onTimeframeChange={(timeframe) => ctx.navigate(buildHashPath(`/connectors/${connectorName}`, { ...ctx.route.query, window: timeframe }))}
      onBack={() => ctx.navigate('/connectors')}
    />
  )
}

function ConduitSecurityRoutePanel() {
  const auditQuery = useAuditQuery()

  if (auditQuery.status === 'loading' && !auditQuery.data) {
    return <div class="empty">Loading security audit…</div>
  }

  if (!auditQuery.data) {
    return <div class="empty">Security audit unavailable</div>
  }

  return <SecurityPanel report={auditQuery.data as any} />
}

function useCronRunsQuery(jobs: Array<{ name: string }>) {
  const jobNames = jobs
    .map((j) => j.name)
    .sort()
    .join(',')
  const fetcher = useCallback(async () => {
    if (!jobNames) return []
    const results = await Promise.all(jobNames.split(',').map((name) => rpc.runs.list({ limit: 10, eventName: `cron:${name}` })))
    const allRuns = results.flatMap((r) => r.runs ?? [])
    allRuns.sort((a: any, b: any) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
    return allRuns.slice(0, 50)
  }, [jobNames])
  return useDashboardQuery({
    key: ['conduit', 'cron-runs', jobNames],
    fetcher,
    enabled: jobs.length > 0,
    pollMs: 10_000,
  })
}

function useCronObservabilityQuery(timeframeKey: string | undefined) {
  const window = normalizeConduitWindow(timeframeKey, '24h')
  const fetcher = useCallback(
    () => conduitRpc.getCronObservability({ window }),
    [window],
  )
  return useDashboardQuery({
    key: ['conduit', 'cron', 'observability', window],
    fetcher,
    pollMs: 15_000,
  })
}

function ConduitCronRoutePanel({ ctx }: { ctx: DashboardContext }) {
  const query = useCronJobsQuery()
  const jobs = (query.data ?? []) as Array<{
    name: string
    pattern: string
    timezone: string | null
    paused: boolean
    nextRun: string | null
    lastFiredAt: string | null
  }>
  const runsQuery = useCronRunsQuery(jobs)
  const cronRuns = asArray<any>(runsQuery.data)
  const observabilityQuery = useCronObservabilityQuery(ctx.route.query.window)
  const observabilityReport = observabilityQuery.data && typeof observabilityQuery.data === 'object' && 'error' in observabilityQuery.data ? undefined : observabilityQuery.data

  const handlePause = async (name: string) => {
    await conduitRpc.pauseCronJob(name)
  }
  const handleResume = async (name: string) => {
    await conduitRpc.resumeCronJob(name)
  }

  return (
    <CronPanel
      jobs={jobs}
      recentRuns={cronRuns}
      observabilityReport={observabilityReport}
      loadingObservability={observabilityQuery.status === 'loading' || (observabilityQuery.isFetching && !observabilityQuery.data)}
      timeframeKey={ctx.route.query.window}
      onTimeframeChange={(timeframe: TimeframeKey) => ctx.navigate(buildHashPath('/cron', { ...ctx.route.query, window: timeframe }))}
      onPause={handlePause}
      onResume={handleResume}
    />
  )
}

export function createConduitDashboardPlugin(): DashboardPlugin {
  return {
    id: 'conduit',
    tabs: CONDUIT_TABS,
    panels: {
      connectors: (ctx) => <ConduitConnectorsRoutePanel ctx={ctx} />,
      'connector-detail': (ctx) => <ConduitConnectorDetailRoutePanel ctx={ctx} />,
      cron: (ctx) => <ConduitCronRoutePanel ctx={ctx} />,
      security: () => <ConduitSecurityRoutePanel />,
    },
  }
}

export function createConduitDashboardConfig(): DashboardConfig {
  const config = createDashboardConfigFromPlugins({
    brand: 'CONDUIT',
    includeOverviewObservability: false,
    plugins: [
      createEngineDashboardPlugin({
        renderOverviewStats: (ctx) => <ConduitOverviewStats ctx={ctx} />,
        statsGridExtra: () => [{ label: 'Scheduled', value: _cachedActiveCronCount }],
      }),
      createConduitDashboardPlugin(),
    ],
  })

  return {
    ...config,
    tabs: reorderConduitTabs(config.tabs),
  }
}
