export interface ConnectorConfigResponse {
  manifest: Record<string, { required?: boolean; secret?: boolean; description?: string }>
  values: Record<string, string>
}

export interface SaveConnectorConfigResponse {
  saved?: boolean
  error?: string
}

export interface AuditReportResponse {
  generatedAt: string
  disclaimers: string[]
  summary: {
    totalRoutes: number
    operatorRoutes: number
    ingressRoutes: number
    publicRoutes: number
    unknownRoutes: number
    rawRoutes: number
    riskyRoutes: number
  }
  routes: Array<{
    method: string
    path: string
    surface: string
    origin: string
    guards: string[]
    coverage: string
    protection: string
    note?: string
    riskFlags: string[]
  }>
}

function stringQuery(values: Record<string, string | undefined>) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue
    query.set(key, value)
  }
  const search = query.toString()
  return search ? `?${search}` : ''
}

async function readJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  return response.json() as Promise<T>
}

export const conduitRpc = {
  async listConnectors(): Promise<any[]> {
    return readJson<any[]>('/api/connectors')
  },

  async listAuthConfigs(): Promise<any[]> {
    return readJson<any[]>('/api/auth')
  },

  async getConnectorConfig(connectorName: string): Promise<ConnectorConfigResponse> {
    return readJson<ConnectorConfigResponse>(`/api/connectors/${connectorName}/config`)
  },

  async saveConnectorConfig(connectorName: string, values: Record<string, unknown>): Promise<SaveConnectorConfigResponse> {
    return readJson<SaveConnectorConfigResponse>(`/api/connectors/${connectorName}/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    })
  },

  async getConnectorObservability(
    connectorName: string,
    query: { window?: string; from?: string; to?: string; bucketMs?: string; errorLimit?: string } = {},
  ): Promise<any> {
    return readJson<any>(`/api/connectors/${connectorName}/observability${stringQuery(query)}`)
  },

  async getAuditReport(): Promise<AuditReportResponse> {
    return readJson<AuditReportResponse>('/api/audit')
  },

  async getCronObservability(
    query: { window?: string; from?: string; to?: string; bucketMs?: string; errorLimit?: string } = {},
  ): Promise<any> {
    return readJson<any>(`/api/cron/observability${stringQuery(query)}`)
  },

  async listCronJobs(): Promise<any[]> {
    return readJson<any[]>('/api/cron')
  },

  async pauseCronJob(name: string): Promise<{ ok?: boolean; error?: string }> {
    return readJson(`/api/cron/${encodeURIComponent(name)}/pause`, { method: 'PUT' })
  },

  async resumeCronJob(name: string): Promise<{ ok?: boolean; error?: string }> {
    return readJson(`/api/cron/${encodeURIComponent(name)}/resume`, { method: 'PUT' })
  },
}
