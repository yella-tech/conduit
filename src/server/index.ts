import { Hono } from 'hono'
import type { Conduit } from '../core/app.js'
import { createConduitRouteServices } from './conduit-services.js'

export { createConduitRouteServices } from './conduit-services.js'

function parsePositiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined
  const parsed = Number.parseInt(value, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined
  return parsed
}

function parseWindowMs(value: string | undefined): number | undefined {
  if (!value) return undefined
  const match = value.trim().match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/)
  if (!match) return undefined
  const amount = Number(match[1])
  const unit = match[2]
  const multiplier = unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000
  return amount * multiplier
}

export function registerConduitRoutes<T extends Hono>(app: T, conduit: Conduit): T {
  const services = createConduitRouteServices(conduit)

  return (
    app
      // ── Connectors ──
      .get('/api/connectors', (c) => {
        return c.json(services.reads.connectors())
      })
      .get('/api/events', (c) => {
        return services.live.stream(c.req.raw.signal, {
          includeConnectors: c.req.query('connectors') === 'true',
          engineWindow: c.req.query('engineWindow'),
          engineWindowMs: parseWindowMs(c.req.query('engineWindow')),
          connectorName: c.req.query('connectorName'),
          connectorWindow: c.req.query('connectorWindow'),
          connectorWindowMs: parseWindowMs(c.req.query('connectorWindow')),
        })
      })
      .get('/api/connectors/:name/observability', (c) => {
        const name = c.req.param('name')
        if (!services.reads.connectorExists(name)) return c.json({ error: 'Connector not found' }, 404)

        return c.json(
          services.reads.connectorObservability(name, {
            to: parsePositiveInt(c.req.query('to')),
            from: parsePositiveInt(c.req.query('from')),
            windowMs: parseWindowMs(c.req.query('window')),
            bucketMs: parsePositiveInt(c.req.query('bucketMs')),
            errorLimit: parsePositiveInt(c.req.query('errorLimit')),
          }),
        )
      })
      .get('/api/audit', (c) => {
        return c.json(services.reads.audit())
      })

      // ── Cron ──
      .get('/api/cron', (c) => {
        return c.json(services.reads.cronJobs())
      })
      .put('/api/cron/:name/pause', (c) => {
        const result = services.commands.pauseCron(c.req.param('name'))
        if ('error' in result) return c.json(result, 404)
        return c.json(result)
      })
      .put('/api/cron/:name/resume', (c) => {
        const result = services.commands.resumeCron(c.req.param('name'))
        if ('error' in result) return c.json(result, 404)
        return c.json(result)
      })
      .get('/api/cron/observability', (c) => {
        return c.json(
          services.reads.connectorObservability('cron', {
            to: parsePositiveInt(c.req.query('to')),
            from: parsePositiveInt(c.req.query('from')),
            windowMs: parseWindowMs(c.req.query('window')),
            bucketMs: parsePositiveInt(c.req.query('bucketMs')),
            errorLimit: parsePositiveInt(c.req.query('errorLimit')),
          }),
        )
      })

      // ── Auth Config CRUD ──
      .get('/api/auth', (c) => {
        const result = services.reads.authConfigs()
        if ('error' in result) return c.json({ error: result.error }, 501)
        return c.json(result.data)
      })
      .post('/api/auth', async (c) => {
        const body = (await c.req.json()) as { name?: string; baseUrl?: string; authType?: string; authConfig?: Record<string, unknown> }
        const result = services.commands.createAuthConfig({
          name: body.name ?? '',
          baseUrl: body.baseUrl ?? '',
          authType: body.authType ?? '',
          authConfig: body.authConfig,
        })
        if ('error' in result) {
          if (result.error === 'No database configured') return c.json({ error: result.error }, 501)
          if (result.error === 'Missing required fields: name, baseUrl, authType') return c.json({ error: result.error }, 400)
          return c.json({ error: result.error }, 422)
        }
        return c.json(result.data, 201)
      })
      .delete('/api/auth/:name', (c) => {
        const result = services.commands.deleteAuthConfig(c.req.param('name'))
        if ('error' in result) {
          if (result.error === 'No database configured') return c.json({ error: result.error }, 501)
          return c.json({ error: result.error }, 404)
        }
        return c.json({ deleted: true })
      })

      // ── Connector Config ──
      .get('/api/connectors/:name/config', (c) => {
        const result = services.reads.connectorConfig(c.req.param('name'))
        if (!result) return c.json({ error: 'Connector not found' }, 404)
        return c.json(result)
      })
      .put('/api/connectors/:name/config', async (c) => {
        const name = c.req.param('name')
        if (!services.reads.connectorExists(name)) return c.json({ error: 'Connector not found' }, 404)

        let config: unknown
        try {
          config = await c.req.json()
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return c.json({ error: message }, 422)
        }
        if (!config || typeof config !== 'object' || Array.isArray(config)) {
          return c.json({ error: 'Body must be a JSON object' }, 400)
        }

        const result = await services.commands.saveConnectorConfig(name, config as Record<string, unknown>)
        if ('error' in result) {
          if (result.error === 'No database configured') return c.json({ error: result.error }, 501)
          return c.json({ error: result.error }, 422)
        }
        return c.json({ saved: true })
      })
  ) as T
}

export function createConduitRpcApp(conduit: Conduit): Hono {
  return registerConduitRoutes(new Hono(), conduit)
}

export type ConduitRpcApp = ReturnType<typeof createConduitRpcApp>
