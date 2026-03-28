import fs from 'node:fs'
import { createConduit } from '../src/index.js'
import { createCronConnector } from '../../connectors/cron/src/index.js'

fs.mkdirSync('_db', { recursive: true })

const app = createConduit({ db: './_db/demo.db' })

// ── Register a cron that generates orders every 10 seconds ──
async function main() {
  await app.connector(
    createCronConnector({
      jobs: [{ name: 'new-order', pattern: '*/10 * * * * *' }],
    }),
  )

  // ── Step 1: Order received → validate → defer for approval ──
  app.process({
    name: 'validate-order',
    on: 'cron:new-order',
    run: async () => {
      const orderId = `ORD-${Date.now().toString(36).toUpperCase()}`
      console.log(`[validate-order] Order ${orderId} received, awaiting approval...`)
      return {
        success: true,
        triggerEvent: 'order:approved',
        deferred: true,
        payload: { orderId, amount: Math.floor(Math.random() * 500) + 50 },
      }
    },
  })

  // ── Step 2: After approval → fulfill ──
  app.process({
    name: 'fulfill-order',
    on: 'order:approved',
    run: async (ctx) => {
      const data = (ctx.payload as any)?.data ?? ctx.payload
      console.log(
        `[fulfill-order] Fulfilling order ${data?.orderId} (amount: $${data?.amount})`,
      )
      return {
        success: true,
        triggerEvent: 'order:shipped',
        payload: { orderId: data?.orderId, tracking: `TRK-${Date.now().toString(36)}` },
      }
    },
  })

  // ── Step 3: Shipped → notify ──
  app.process({
    name: 'notify-shipped',
    on: 'order:shipped',
    run: async (ctx) => {
      const data = (ctx.payload as any)?.data ?? ctx.payload
      console.log(
        `[notify-shipped] Order ${data?.orderId} shipped! Tracking: ${data?.tracking}`,
      )
      return { success: true }
    },
  })

  await app.listen(3000)
  console.log(`
╔══════════════════════════════════════════════════════════════╗
║  Conduit demo running on http://localhost:3000               ║
╠══════════════════════════════════════════════════════════════╣
║                                                              ║
║  Orders are created every 10 seconds via cron.               ║
║  Each order pauses at "awaiting approval" (deferred).        ║
║                                                              ║
║  Endpoints:                                                  ║
║    GET  /api/connectors          → installed connectors      ║
║    POST /runs/:id/resume         → approve an order          ║
║    GET  /runs                    → all runs                  ║
║    GET  /runs/:id/trace          → run trace                 ║
║    POST /emit                    → emit an event             ║
║    GET  /health                  → health check              ║
║                                                              ║
╚══════════════════════════════════════════════════════════════╝
`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
