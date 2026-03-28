import { describe, it, expect } from 'vitest'
import { createConduit } from '../core/app.js'
import { defineConnector } from '../core/connector.js'
import type { ConnectorDefinition } from '../core/connector.js'
import type { LLMRequest } from './types.js'

function createMockLLMConnector(handler: (req: LLMRequest) => any): ConnectorDefinition {
  return defineConnector({
    name: 'mock-llm',
    version: '0.1.0',
    methods: {
      complete: {
        description: 'Chat completion',
      },
    },
    setup: () => ({
      methods: {
        complete(payload: unknown) {
          return handler(payload as LLMRequest)
        },
      },
    }),
  })
}

describe('LLM pipeline', () => {
  it('runs a classify → respond pipeline using ctx.decide() and ctx.connector().complete()', async () => {
    const steps: string[] = []

    const app = createConduit({
      skills: ['Always be helpful and concise.'],
    })

    await app.connector(
      createMockLLMConnector((req) => {
        // Classification step, pick based on instruction
        if (req.messages.some((m) => m.content.includes('Classify'))) {
          return {
            toolCalls: [{ name: 'ticket-question', arguments: { topic: 'billing' } }],
            usage: { input: 20, output: 5 },
          }
        }
        // Response step, generate text
        return {
          text: 'Your billing cycle resets on the 1st of each month.',
          usage: { input: 30, output: 15 },
        }
      }),
      { config: { apiKey: 'test' } },
    )

    app.process({
      name: 'classify',
      on: 'support:message',
      emits: [
        { event: 'ticket:question', description: 'A user question' },
        { event: 'ticket:bug', description: 'A bug report' },
        { event: 'ticket:spam', description: 'Spam message' },
      ],
      run: async (ctx) => {
        steps.push('classify')
        return ctx.decide({ connector: 'mock-llm', instruction: 'Classify this support message' })
      },
    })

    app.process({
      name: 'answer-question',
      on: 'ticket:question',
      emits: ['support:replied'],
      run: async (ctx) => {
        steps.push('answer')
        const response = (await (ctx.connector('mock-llm').complete as (input: unknown) => Promise<unknown>)({
          model: 'sonnet',
          messages: [
            { role: 'system', content: 'You are a helpful support agent.' },
            { role: 'user', content: 'When does my billing cycle reset?' },
          ],
        })) as { text: string }
        return {
          success: true,
          triggerEvent: 'support:replied',
          payload: { reply: response.text },
        }
      },
    })

    app.process({
      name: 'send-reply',
      on: 'support:replied',
      run: async (ctx) => {
        steps.push('send-reply')
        return { success: true }
      },
    })

    await app.emitAndWait('support:message', { text: 'When does my billing cycle reset?' })

    expect(steps).toEqual(['classify', 'answer', 'send-reply'])

    await app.stop()
  })

  it('errors run when LLM returns no tool call', async () => {
    const app = createConduit()

    await app.connector(
      createMockLLMConnector(() => ({
        text: 'I am not sure what to do.',
        usage: { input: 10, output: 5 },
      })),
    )

    app.process({
      name: 'classify',
      on: 'incoming',
      emits: ['route:a', 'route:b'],
      run: async (ctx) => ctx.decide({ connector: 'mock-llm', instruction: 'Pick one' }),
    })

    const runs = await app.emitAndWait('incoming', { text: 'hello' })
    expect(runs[0].state).toBe('errored')
    expect(runs[0].timeline.find((t: any) => t.error)?.error).toMatch(/did not return a tool call/)

    await app.stop()
  })

  it('errors run when LLM picks a non-declared emit', async () => {
    const app = createConduit()

    await app.connector(
      createMockLLMConnector(() => ({
        toolCalls: [{ name: 'unknown-action', arguments: { payload: {} } }],
        usage: { input: 10, output: 5 },
      })),
    )

    app.process({
      name: 'classify',
      on: 'incoming',
      emits: ['route:a', 'route:b'],
      run: async (ctx) => ctx.decide({ connector: 'mock-llm', instruction: 'Pick one' }),
    })

    const runs = await app.emitAndWait('incoming', { text: 'hello' })
    expect(runs[0].state).toBe('errored')
    expect(runs[0].timeline.find((t: any) => t.error)?.error).toMatch(/not a declared emit/)

    await app.stop()
  })

  it('errors run when ctx.decide() is called without a connector', async () => {
    const app = createConduit()

    app.process({
      name: 'classify',
      on: 'incoming',
      emits: ['route:a'],
      run: async (ctx) => ctx.decide({ connector: '', instruction: 'Pick one' }),
    })

    const runs = await app.emitAndWait('incoming', { text: 'hello' })
    expect(runs[0].state).toBe('errored')
    expect(runs[0].timeline.find((t: any) => t.error)?.error).toMatch(/requires a connector/)

    await app.stop()
  })

  it('errors run when ctx.decide() is called without emits declared', async () => {
    const app = createConduit()

    await app.connector(
      createMockLLMConnector(() => ({
        toolCalls: [{ name: 'anything', arguments: {} }],
        usage: { input: 10, output: 5 },
      })),
    )

    app.process({
      name: 'no-emits',
      on: 'incoming',
      // No emits declared
      run: async (ctx) => ctx.decide({ connector: 'mock-llm', instruction: 'Pick one' }),
    })

    const runs = await app.emitAndWait('incoming', { text: 'hello' })
    expect(runs[0].state).toBe('errored')
    expect(runs[0].timeline.find((t: any) => t.error)?.error).toMatch(/requires emits/)

    await app.stop()
  })

  it('errors run when connector does not have complete() method', async () => {
    const app = createConduit()

    await app.connector(
      defineConnector({
        name: 'no-complete',
        version: '0.1.0',
        methods: {
          send: { description: 'Send something' },
        },
        setup: () => ({
          methods: {
            send: async () => ({ ok: true }),
          },
        }),
      }),
    )

    app.process({
      name: 'classify',
      on: 'incoming',
      emits: ['route:a'],
      run: async (ctx) => ctx.decide({ connector: 'no-complete', instruction: 'Pick one' }),
    })

    const runs = await app.emitAndWait('incoming', { text: 'hello' })
    expect(runs[0].state).toBe('errored')
    expect(runs[0].timeline.find((t: any) => t.error)?.error).toMatch(/does not implement complete/)

    await app.stop()
  })

  it('ctx.describeContext() returns assembled context', async () => {
    const app = createConduit({
      skills: ['Always be helpful.'],
    })

    await app.connector(
      defineConnector({
        name: 'slack',
        version: '1.0.0',
        description: 'Slack integration',
        events: { message: { description: 'New message' } },
        methods: {
          postMessage: { description: 'Post a message' },
        },
      }),
    )

    let context: any = null

    app.process({
      name: 'inspect',
      on: 'test',
      emits: ['output:a', { event: 'output:b', description: 'Option B' }],
      run: async (ctx) => {
        context = ctx.describeContext()
        return { success: true }
      },
    })

    await app.emitAndWait('test', {})

    expect(context).toBeTruthy()
    expect(context.system).toContain('slack')
    expect(context.system).toContain('Always be helpful.')
    expect(context.availableActions).toHaveLength(2)
    expect(context.skills).toHaveLength(1)
    expect(context.connectors[0].name).toBe('slack')

    await app.stop()
  })
})
