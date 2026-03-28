/**
 * @yellatech/conduit: an integration toolkit built on the Yella engine.
 *
 * Provides connectors (external service integrations), webhook helpers,
 * outbound auth abstractions, cron scheduling, LLM-assisted decision-making,
 * and a Hono HTTP server with an operator dashboard.
 *
 * @example
 * ```ts
 * import { createConduit, defineConnector } from '@yellatech/conduit'
 *
 * const app = createConduit({ db: './state.db' })
 * app.on('ping', async () => ({ success: true }))
 * await app.listen(3000)
 * ```
 *
 * @packageDocumentation
 */
export * from './core/index.js'
