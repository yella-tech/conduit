import { createConduit } from './src/index.js'
import { createCronConnector } from '../connectors/cron/src/index.js'

const app = createConduit({
  db: './_db/example.db',
})

async function main() {
  await app.connector(
    createCronConnector({
      jobs: [{ name: 'heartbeat', pattern: '*/5 * * * * *' }],
    }),
  )

  app.process({
    name: 'log-heartbeat',
    on: 'cron:heartbeat',
    run: async (ctx) => {
      const payload = (ctx.payload as { data?: { id?: string } })?.data
      console.log('heartbeat:', payload?.id)
      return { success: true, payload: { tick: payload?.id } }
    },
  })

  app.process({
    name: 'step-1',
    on: 'pipeline:start',
    run: async (ctx) => {
      console.log('step-1: received', ctx.payload)
      return {
        success: true,
        payload: { stage: 'extracted' },
        triggerEvent: 'pipeline:middle',
      }
    },
  })

  app.process({
    name: 'step-2',
    on: 'pipeline:middle',
    run: async () => {
      console.log('step-2: processing')
      return {
        success: true,
        payload: { stage: 'classified' },
        triggerEvent: 'pipeline:end',
      }
    },
  })

  app.process({
    name: 'step-3',
    on: 'pipeline:end',
    run: async () => {
      console.log('step-3: done')
      return { success: true, payload: { stage: 'complete' } }
    },
  })

  await app.listen(3000)
  console.log('Dev UI: http://localhost:3000')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
