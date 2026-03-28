import { describe, it, expect, vi } from 'vitest'
import { renderTemplateValue, executeHttpMethod } from './http-method.js'

describe('renderTemplateValue', () => {
  const scope = {
    input: { name: 'Alice', id: 42, nested: { key: 'val' } },
    config: { apiKey: 'sk-123', region: 'us-east-1' },
  }

  it('resolves whole-value templates to raw values', () => {
    expect(renderTemplateValue('{{ input.id }}', scope)).toBe(42)
    expect(renderTemplateValue('{{ input.nested }}', scope)).toEqual({ key: 'val' })
  })

  it('interpolates templates in strings', () => {
    expect(renderTemplateValue('Hello {{ input.name }}!', scope)).toBe('Hello Alice!')
  })

  it('resolves config values', () => {
    expect(renderTemplateValue('{{ config.region }}', scope)).toBe('us-east-1')
  })

  it('returns empty string for missing values in interpolation', () => {
    expect(renderTemplateValue('Key: {{ input.missing }}', scope)).toBe('Key: ')
  })

  it('returns undefined for missing whole-value templates', () => {
    expect(renderTemplateValue('{{ input.missing }}', scope)).toBeUndefined()
  })

  it('passes through non-template strings', () => {
    expect(renderTemplateValue('plain text', scope)).toBe('plain text')
  })

  it('passes through non-string primitives', () => {
    expect(renderTemplateValue(42, scope)).toBe(42)
    expect(renderTemplateValue(true, scope)).toBe(true)
    expect(renderTemplateValue(null, scope)).toBe(null)
  })

  it('recursively renders arrays', () => {
    expect(renderTemplateValue(['{{ input.name }}', 'static'], scope)).toEqual(['Alice', 'static'])
  })

  it('recursively renders objects', () => {
    const template = { user: '{{ input.name }}', key: '{{ config.apiKey }}' }
    expect(renderTemplateValue(template, scope)).toEqual({ user: 'Alice', key: 'sk-123' })
  })

  it('strips undefined keys from rendered objects', () => {
    const template = { exists: '{{ input.name }}', missing: '{{ input.nope }}' }
    const result = renderTemplateValue(template, scope) as Record<string, unknown>
    expect(result.exists).toBe('Alice')
    expect('missing' in result).toBe(false)
  })
})

describe('executeHttpMethod', () => {
  function mockFetch(body: unknown, status = 200, contentType = 'application/json') {
    return vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ 'content-type': contentType }),
      json: async () => body,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    })
  }

  it('makes a GET request with resolved path', async () => {
    const fetch = mockFetch({ users: [] })
    globalThis.fetch = fetch

    const result = await executeHttpMethod({
      definition: { method: 'GET', path: 'https://api.example.com/users' },
      input: {},
      config: {},
    })

    expect(fetch).toHaveBeenCalledOnce()
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://api.example.com/users')
    expect(init.method).toBe('GET')
    expect(result).toEqual({ users: [] })
  })

  it('resolves template values in path', async () => {
    const fetch = mockFetch({ id: 42 })
    globalThis.fetch = fetch

    await executeHttpMethod({
      definition: { method: 'GET', path: 'https://api.example.com/users/{{ input.userId }}' },
      input: { userId: 42 },
      config: {},
    })

    expect(fetch.mock.calls[0][0]).toBe('https://api.example.com/users/42')
  })

  it('applies query parameters', async () => {
    const fetch = mockFetch([])
    globalThis.fetch = fetch

    await executeHttpMethod({
      definition: {
        method: 'GET',
        path: 'https://api.example.com/search',
        query: { q: '{{ input.query }}', limit: '{{ input.limit }}' },
      },
      input: { query: 'test', limit: 10 },
      config: {},
    })

    const url = new URL(fetch.mock.calls[0][0])
    expect(url.searchParams.get('q')).toBe('test')
    expect(url.searchParams.get('limit')).toBe('10')
  })

  it('sends JSON body with content-type header', async () => {
    const fetch = mockFetch({ id: 1 })
    globalThis.fetch = fetch

    await executeHttpMethod({
      definition: {
        method: 'POST',
        path: 'https://api.example.com/users',
        body: { name: '{{ input.name }}' },
      },
      input: { name: 'Alice' },
      config: {},
    })

    const init = fetch.mock.calls[0][1]
    expect(init.body).toBe('{"name":"Alice"}')
  })

  it('throws on non-2xx responses', async () => {
    globalThis.fetch = mockFetch('Not Found', 404)

    await expect(
      executeHttpMethod({
        definition: { method: 'GET', path: 'https://api.example.com/nope' },
        input: {},
        config: {},
      }),
    ).rejects.toThrow(/failed \(404\)/)
  })

  it('returns undefined for 204 No Content', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 204,
      headers: new Headers(),
    })

    const result = await executeHttpMethod({
      definition: { method: 'DELETE', path: 'https://api.example.com/items/1' },
      input: {},
      config: {},
    })

    expect(result).toBeUndefined()
  })

  it('returns text for non-JSON responses', async () => {
    globalThis.fetch = mockFetch('plain text', 200, 'text/plain')

    const result = await executeHttpMethod({
      definition: { method: 'GET', path: 'https://api.example.com/text' },
      input: {},
      config: {},
    })

    expect(result).toBe('plain text')
  })

  it('throws if rendered path is empty', async () => {
    await expect(
      executeHttpMethod({
        definition: { method: 'GET', path: '{{ input.missing }}' },
        input: {},
        config: {},
      }),
    ).rejects.toThrow('requires a string path')
  })

  it('uses baseUrl from definition', async () => {
    const fetch = mockFetch({ ok: true })
    globalThis.fetch = fetch

    await executeHttpMethod({
      definition: {
        method: 'GET',
        path: '/items',
        baseUrl: 'https://api.example.com',
      },
      input: {},
      config: {},
    })

    expect(fetch.mock.calls[0][0]).toBe('https://api.example.com/items')
  })
})
