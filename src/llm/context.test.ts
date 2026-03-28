import { describe, it, expect } from 'vitest'
import { assembleContext, emitsToTools, toToolName, fromToolName } from './context.js'
import type { ConnectorManifest } from '../core/connector.js'
import type { EmitDefinition } from './types.js'

describe('toToolName / fromToolName', () => {
  it('sanitizes colons to hyphens', () => {
    expect(toToolName('ticket:bug')).toBe('ticket-bug')
    expect(toToolName('message:greeting')).toBe('message-greeting')
  })

  it('passes through already-valid names', () => {
    expect(toToolName('valid-name_123')).toBe('valid-name_123')
  })

  it('maps sanitized name back to original event', () => {
    const emits: EmitDefinition[] = [{ event: 'ticket:bug' }, { event: 'ticket:feature' }]
    expect(fromToolName('ticket-bug', emits)).toBe('ticket:bug')
    expect(fromToolName('ticket-feature', emits)).toBe('ticket:feature')
    expect(fromToolName('unknown', emits)).toBeUndefined()
  })
})

describe('emitsToTools', () => {
  it('converts emit definitions to LLM tool definitions with sanitized names', () => {
    const emits: EmitDefinition[] = [
      { event: 'ticket:bug', description: 'A software defect report' },
      { event: 'ticket:feature', description: 'A feature request' },
    ]

    const tools = emitsToTools(emits)
    expect(tools).toEqual([
      {
        name: 'ticket-bug',
        description: 'A software defect report',
        parameters: {
          type: 'object',
          properties: { payload: { type: 'object', description: 'Data to pass with this event' } },
        },
      },
      {
        name: 'ticket-feature',
        description: 'A feature request',
        parameters: {
          type: 'object',
          properties: { payload: { type: 'object', description: 'Data to pass with this event' } },
        },
      },
    ])
  })

  it('uses event name as description when none provided', () => {
    const emits: EmitDefinition[] = [{ event: 'ticket:spam' }]
    const tools = emitsToTools(emits)
    expect(tools[0].description).toBe('Emit ticket:spam')
  })

  it('throws on tool name collision', () => {
    const emits: EmitDefinition[] = [
      { event: 'user:created', description: 'From webhook' },
      { event: 'user-created', description: 'From API' },
    ]
    expect(() => emitsToTools(emits)).toThrow('Tool name collision: "user-created" and "user:created" both normalize to "user-created"')
  })

  it('uses custom schema when provided', () => {
    const emits: EmitDefinition[] = [
      {
        event: 'ticket:respond',
        description: 'Send a response',
        schema: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] },
      },
    ]
    const tools = emitsToTools(emits)
    expect(tools[0].parameters).toEqual({
      type: 'object',
      properties: { message: { type: 'string' } },
      required: ['message'],
    })
  })
})

describe('assembleContext', () => {
  it('builds system prompt from connectors and skills', () => {
    const connectors: ConnectorManifest[] = [
      {
        name: 'discord',
        version: '0.1.0',
        methods: {
          sendMessage: {
            description: 'Send a Discord message',
            input: { type: 'object' },
          },
        },
      },
    ]
    const skills = ['Always check customer tier first.']
    const emits: EmitDefinition[] = [{ event: 'ticket:bug', description: 'A bug report' }]

    const result = assembleContext({
      event: 'support:message',
      payload: { text: 'Help!' },
      connectors,
      skills,
      emits,
      llmConnector: 'openrouter',
    })

    expect(result.system).toContain('discord')
    expect(result.system).toContain('sendMessage')
    expect(result.system).toContain('Always check customer tier first.')
    expect(result.system).toContain('ticket:bug')
    expect(result.availableActions).toEqual(emits)
    expect(result.skills).toEqual(skills)
    // LLM connector should be excluded from capabilities
    expect(result.system).not.toContain('openrouter')
    expect(result.connectors).not.toContainEqual(expect.objectContaining({ name: 'openrouter' }))
  })

  it('works with no skills or connectors', () => {
    const result = assembleContext({
      event: 'test:event',
      payload: {},
      connectors: [],
      skills: [],
      emits: [],
    })

    expect(result.system).toBeTruthy()
    expect(result.availableActions).toEqual([])
  })
})
