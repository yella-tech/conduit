# @yellatech/conduit

Connector framework for `@yellatech/engine`. Provides a unified interface for integrating external services (webhooks, messaging, cron, etc.) into the engine's event-driven runtime.

## Install

```bash
npm install @yellatech/conduit
```

Conduit depends on `@yellatech/engine` as a peer.

## Quick Start

```typescript
import { createConduit, defineConnector } from '@yellatech/conduit'
import { createCronConnector } from '@yellatech/conduit-cron'

const app = createConduit({
  db: './app.db',
})

// Register connectors
await app.connector(
  createCronConnector({
    jobs: [{ name: 'hourly-sync', pattern: '0 * * * *' }],
  }),
)

// Handle connector events (prefixed as connectorName:eventName)
app.process({
  name: 'sync',
  on: 'cron:hourly-sync',
  run: async (ctx) => {
    const data = await ctx.effect({
      key: 'fetch-data',
      run: () => fetchExternalData(),
    })
    return ctx.ok({ synced: data.length })
  },
})

await app.listen(3000)
```

## Outbound Auth

Conduit exposes a shared async outbound-auth helper for connectors and app code. There is no registry requirement: pass an auth object when you need to make a request, and the client will shape the request for `none`, `api_key`, `basic`, or `oauth2`.

```typescript
import { createRequestClient, type OutboundAuth } from '@yellatech/conduit'

const auth: OutboundAuth = {
  type: 'oauth2',
  tokenUrl: 'https://login.example.com/oauth/token',
  clientId: process.env.CLIENT_ID!,
  clientSecret: process.env.CLIENT_SECRET!,
  scopes: ['https://graph.microsoft.com/.default'],
}

const client = createRequestClient({
  baseUrl: 'https://graph.microsoft.com/v1.0',
  auth,
})

const res = await client.request('/me')
```

For unusual enterprise auth, built-in auth objects can add an async `prepare(request, ctx)` hook to rewrite the URL or request init after the standard auth has been applied:

```typescript
const auth: OutboundAuth = {
  type: 'oauth2',
  tokenUrl: 'https://login.example.com/oauth/token',
  clientId: process.env.CLIENT_ID!,
  clientSecret: process.env.CLIENT_SECRET!,
  prepare(request) {
    const headers = new Headers(request.init.headers)
    headers.set('Ocp-Apim-Subscription-Key', process.env.APIM_KEY!)
    return {
      url: `${request.url}?api-version=2026-01-01`,
      init: { ...request.init, headers },
    }
  },
}
```

Simple connectors can still offer shorthands like `token` or `apiKey`; they should normalize those into an `OutboundAuth` object internally.

## Connectors

A connector is defined as a declarative contract with optional lifecycle/setup code:

```typescript
import { defineConnector } from '@yellatech/conduit'

const myConnector = defineConnector({
  name: 'my-svc',
  version: '0.1.0',
  description: 'My external service',
  config: {
    channelId: { required: true, description: 'Default channel' },
  },
  events: {
    messageReceived: {
      description: 'Incoming message from the service',
      payload: { type: 'object' },
    },
  },
  methods: {
    sendMessage: {
      description: 'Send a message',
      input: {
        type: 'object',
        properties: {
          content: { type: 'string' },
        },
        required: ['content'],
      },
      http: {
        method: 'POST',
        baseUrl: 'https://api.example.com',
        path: '/messages',
        body: {
          channelId: '{{config.channelId}}',
          content: '{{input.content}}',
        },
      },
    },
  },
  setup(ctx) {
    // ctx.emit(event, payload), emit events into the engine
    // ctx.config, connector config (from DB + registration opts)
    // ctx.auth, named auth client (if configured)
    // ctx.routes, Hono instance for custom HTTP routes

    return {
      async start() {
        // Begin listening for external events
      },
      async stop() {
        // Clean shutdown
      },
    }
  },
})
```

`setup()` can be async, and the returned runtime may expose `start()`, `stop()`, and method overrides for imperative escape hatches.

Connector events are forwarded to the engine as `connectorName:eventName`. Handlers call connector methods directly:

```typescript
await ctx.connector('my-svc').sendMessage({ content: 'hello' })
```

For simple REST connectors, prefer declarative `methods.*.http` definitions so Conduit can validate inputs, resolve auth at request time, and dispatch centrally. Use `methods.*.run` or runtime method overrides only for non-HTTP or unusual cases.

### Available Connectors

| Package | Description |
|---------|-------------|
| `@yellatech/conduit-cron` | Cron-based scheduling via `croner` |

## Dev Dashboard

Conduit serves a dashboard at the listening port. It extends the engine's dashboard with:

- **Connectors** panel showing registered connectors and their config
- **Deferred run** resume UI for paused event chains

All standard engine panels (Overview, Processes, Runs, Trace, Graph, Emit) are included.

### Developing the Dashboard

```bash
# Terminal 1: run your conduit app on port 3000
npm run dev

# Terminal 2: Vite dev server with HMR
npm run dev:ui
```

The Vite dev server runs on port 5173 with hot module replacement, proxying API calls to port 3000.

## Commands

```bash
npm run build          # TypeScript compile + Vite UI build
npm run build:ui       # Vite UI build only
npm run dev:ui         # Vite dev server with HMR
npm test               # Run all tests (vitest)
npm run format         # Prettier format
npm run format:check   # Prettier check
```

## License

ISC
