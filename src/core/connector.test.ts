import { describe, it, expect } from 'vitest'
import { defineConnector, toConnectorManifest } from './connector.js'
import type { ConnectorDefinition } from './connector.js'

describe('toConnectorManifest', () => {
  it('extracts name, version, and description', () => {
    const def: ConnectorDefinition = {
      name: 'slack',
      version: '1.0.0',
      description: 'Slack connector',
      setup: () => ({}),
    }
    const manifest = toConnectorManifest(def)
    expect(manifest.name).toBe('slack')
    expect(manifest.version).toBe('1.0.0')
    expect(manifest.description).toBe('Slack connector')
  })

  it('strips implementation details from methods', () => {
    const def: ConnectorDefinition = {
      name: 'slack',
      version: '1.0.0',
      methods: {
        postMessage: {
          description: 'Post a message',
          permissions: ['write'],
          input: { type: 'object' },
          output: { type: 'object' },
          run: async () => ({ ok: true }),
        },
      },
    }
    const manifest = toConnectorManifest(def)
    expect(manifest.methods!.postMessage).toEqual({
      description: 'Post a message',
      permissions: ['write'],
      input: { type: 'object' },
      output: { type: 'object' },
    })
    expect((manifest.methods!.postMessage as any).run).toBeUndefined()
  })

  it('preserves events and config', () => {
    const def: ConnectorDefinition = {
      name: 'slack',
      version: '1.0.0',
      events: {
        message: { description: 'New message', payload: { type: 'object' } },
      },
      config: {
        token: { required: true, secret: true, description: 'Bot token' },
      },
    }
    const manifest = toConnectorManifest(def)
    expect(manifest.events!.message.description).toBe('New message')
    expect(manifest.config!.token.secret).toBe(true)
  })

  it('handles definition with no methods', () => {
    const def: ConnectorDefinition = {
      name: 'ticker',
      version: '0.1.0',
    }
    const manifest = toConnectorManifest(def)
    expect(manifest.methods).toBeUndefined()
  })

  it('handles definition with no events or config', () => {
    const def: ConnectorDefinition = {
      name: 'minimal',
      version: '0.0.1',
    }
    const manifest = toConnectorManifest(def)
    expect(manifest.events).toBeUndefined()
    expect(manifest.config).toBeUndefined()
  })
})

describe('defineConnector', () => {
  it('returns a definition as-is when passed a full definition', () => {
    const def: ConnectorDefinition = {
      name: 'echo',
      version: '1.0.0',
      setup: () => ({}),
    }
    const result = defineConnector(def)
    expect(result).toBe(def)
  })

  it('combines manifest and setup into a definition', () => {
    const manifest = { name: 'echo', version: '1.0.0' }
    const setup = () => ({})
    const result = defineConnector(manifest, setup)
    expect(result.name).toBe('echo')
    expect(result.version).toBe('1.0.0')
    expect(result.setup).toBe(setup)
  })

  it('preserves events/methods/config from manifest in two-arg form', () => {
    const manifest = {
      name: 'slack',
      version: '1.0.0',
      events: { message: { description: 'New message' } },
      methods: { send: { description: 'Send a message' } },
      config: { token: { required: true } },
    }
    const result = defineConnector(manifest, () => ({}))
    expect(result.events).toEqual(manifest.events)
    expect(result.methods).toEqual(manifest.methods)
    expect(result.config).toEqual(manifest.config)
  })
})
