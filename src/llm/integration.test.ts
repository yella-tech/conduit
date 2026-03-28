import { describe, it, expect } from 'vitest'
import { createConduit } from '../core/app.js'
import { defineConnector } from '../core/connector.js'
import type { ConnectorDefinition } from '../core/connector.js'
import type { LLMResponse, LLMRequest } from './types.js'

function createMockLLMConnector(respondWith: (req: LLMRequest) => LLMResponse): ConnectorDefinition {
  return defineConnector({
    name: 'mock-llm',
    version: '0.1.0',
    description: 'Mock LLM for testing',
    config: { apiKey: { required: true, secret: true } },
    methods: {
      complete: {
        description: 'Chat completion',
      },
    },
    setup: () => ({
      methods: {
        complete(payload: unknown) {
          return respondWith(payload as LLMRequest)
        },
      },
    }),
  })
}

describe('ctx.connector().complete()', () => {
  it('calls connector method directly', async () => {
    const app = createConduit()

    await app.connector(
      createMockLLMConnector(() => ({
        text: 'Hello from LLM!',
        usage: { input: 10, output: 5 },
      })),
      { config: { apiKey: 'test' } },
    )

    let result: any
    app.process({
      name: 'test-send',
      on: 'test:event',
      run: async (ctx) => {
        result = await (ctx.connector('mock-llm').complete as (input: unknown) => Promise<unknown>)({
          model: 'test-model',
          messages: [{ role: 'user', content: 'Hi' }],
        })
        return { success: true }
      },
    })

    app.emit('test:event', { msg: 'go' })
    await app.drain()

    expect(result.text).toBe('Hello from LLM!')
    expect(result.usage).toEqual({ input: 10, output: 5 })

    await app.stop()
  })

  it('throws on connector without complete()', async () => {
    const app = createConduit()

    await app.connector(
      defineConnector({
        name: 'no-send',
        version: '0.1.0',
      }),
    )

    let error: string | undefined
    app.process({
      name: 'test-no-send',
      on: 'test:event',
      run: async (ctx) => {
        try {
          await (ctx.connector('no-send').complete as (input: unknown) => Promise<unknown>)({})
          return { success: true }
        } catch (e: any) {
          error = e.message
          return { success: false, error: e.message }
        }
      },
    })

    app.emit('test:event', {})
    await app.drain()

    expect(error).toContain('complete')

    await app.stop()
  })
})

describe('ctx.decide()', () => {
  it('assembles context from emits, calls LLM with tools, returns decision', async () => {
    const app = createConduit()

    await app.connector(
      createMockLLMConnector(() => ({
        toolCalls: [{ name: 'ticket-bug', arguments: { severity: 'high' } }],
        usage: { input: 50, output: 20 },
      })),
      { config: { apiKey: 'test' } },
    )

    let decideResult: any
    app.process({
      name: 'classify',
      on: 'support:message',
      emits: [
        { event: 'ticket:bug', description: 'A software defect' },
        { event: 'ticket:feature', description: 'A feature request' },
      ],
      run: async (ctx) => {
        decideResult = await ctx.decide({
          connector: 'mock-llm',
          instruction: 'Classify this support ticket',
        })
        return decideResult
      },
    })

    app.emit('support:message', { text: 'App crashes on login' })
    await app.drain()

    expect(decideResult.success).toBe(true)
    expect(decideResult.triggerEvent).toBe('ticket:bug')

    await app.stop()
  })

  it('throws when LLM returns no tool call', async () => {
    const app = createConduit()

    await app.connector(
      createMockLLMConnector(() => ({
        text: 'I am not sure what to do',
        usage: { input: 10, output: 10 },
      })),
      { config: { apiKey: 'test' } },
    )

    let error: string | undefined
    app.process({
      name: 'classify',
      on: 'test:event',
      emits: ['action:a', 'action:b'],
      run: async (ctx) => {
        try {
          await ctx.decide({ connector: 'mock-llm', instruction: 'Pick one' })
          return { success: true }
        } catch (e: any) {
          error = e.message
          return { success: false, error: e.message }
        }
      },
    })

    app.emit('test:event', {})
    await app.drain()

    expect(error).toContain('did not return a tool call')

    await app.stop()
  })

  it('throws when LLM picks an emit not in the declared list', async () => {
    const app = createConduit()

    await app.connector(
      createMockLLMConnector(() => ({
        toolCalls: [{ name: 'ticket-unknown', arguments: {} }],
        usage: { input: 10, output: 10 },
      })),
      { config: { apiKey: 'test' } },
    )

    let error: string | undefined
    app.process({
      name: 'classify',
      on: 'test:event',
      emits: ['action:a', 'action:b'],
      run: async (ctx) => {
        try {
          await ctx.decide({ connector: 'mock-llm', instruction: 'Pick one' })
          return { success: true }
        } catch (e: any) {
          error = e.message
          return { success: false, error: e.message }
        }
      },
    })

    app.emit('test:event', {})
    await app.drain()

    expect(error).toContain('ticket-unknown')
    expect(error).toContain('not a declared emit')

    await app.stop()
  })

  it('throws when no connector specified', async () => {
    const app = createConduit()

    let error: string | undefined
    app.process({
      name: 'test',
      on: 'test:event',
      emits: ['action:a'],
      run: async (ctx) => {
        try {
          await ctx.decide({ connector: '', instruction: 'Pick one' })
          return { success: true }
        } catch (e: any) {
          error = e.message
          return { success: false, error: e.message }
        }
      },
    })

    app.emit('test:event', {})
    await app.drain()

    expect(error).toContain('requires a connector name')

    await app.stop()
  })
})

describe('ctx.describeContext()', () => {
  it('returns assembled context for manual use', async () => {
    const app = createConduit({
      skills: ['Always be polite.'],
    })

    await app.connector(
      createMockLLMConnector(() => ({
        text: 'ok',
        usage: { input: 1, output: 1 },
      })),
      { config: { apiKey: 'test' } },
    )

    let context: any
    app.process({
      name: 'test-context',
      on: 'test:event',
      emits: [{ event: 'do:thing', description: 'Do the thing' }],
      run: async (ctx) => {
        context = ctx.describeContext()
        return { success: true }
      },
    })

    app.emit('test:event', { data: 'hello' })
    await app.drain()

    expect(context.system).toContain('Do the thing')
    expect(context.skills).toEqual(['Always be polite.'])
    expect(context.availableActions).toEqual([{ event: 'do:thing', description: 'Do the thing' }])

    await app.stop()
  })
})
