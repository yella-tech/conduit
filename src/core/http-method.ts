import type { ConnectorHttpMethodDefinition } from './connector.js'
import { createRequestClient, joinUrl, type OutboundAuth } from './outbound-auth.js'

interface TemplateScope {
  input: unknown
  config: Record<string, unknown>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function lookupPath(scope: TemplateScope, expression: string): unknown {
  const parts = expression.trim().split('.')
  let current: unknown = scope

  for (const part of parts) {
    if (!current || typeof current !== 'object' || !(part in current)) {
      return undefined
    }
    current = (current as Record<string, unknown>)[part]
  }

  return current
}

/**
 * Resolve `{{ expression }}` templates in a value against a scope of `{ input, config }`.
 *
 * Supports whole-value replacement (`"{{ input.id }}"` returns the raw value) and
 * inline interpolation (`"Hello {{ input.name }}"` returns a string).
 * Recursively processes objects and arrays.
 */
export function renderTemplateValue(template: unknown, scope: TemplateScope): unknown {
  if (typeof template === 'string') {
    const whole = template.match(/^{{\s*([^}]+)\s*}}$/)
    if (whole) {
      return lookupPath(scope, whole[1])
    }

    return template.replace(/{{\s*([^}]+)\s*}}/g, (_match, expression) => {
      const value = lookupPath(scope, expression)
      return value === undefined || value === null ? '' : String(value)
    })
  }

  if (Array.isArray(template)) {
    return template.map((item) => renderTemplateValue(item, scope))
  }

  if (isPlainObject(template)) {
    const rendered: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(template)) {
      const next = renderTemplateValue(value, scope)
      if (next !== undefined) {
        rendered[key] = next
      }
    }
    return rendered
  }

  return template
}

function applyQuery(url: string, query?: Record<string, unknown>): string {
  if (!query || Object.keys(query).length === 0) return url

  const next = new URL(url)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null) {
          next.searchParams.append(key, String(item))
        }
      }
      continue
    }
    next.searchParams.set(key, String(value))
  }
  return next.toString()
}

function normalizeHeaders(headers?: Record<string, unknown>): RequestInit['headers'] | undefined {
  if (!headers) return undefined

  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || value === null) continue
    next[key] = String(value)
  }
  return next
}

function normalizeBody(body: unknown, headers: Headers): NonNullable<RequestInit['body']> | undefined {
  if (body === undefined) return undefined
  if (typeof body === 'string' || body instanceof URLSearchParams || body instanceof FormData || body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    return body as NonNullable<RequestInit['body']>
  }

  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  return JSON.stringify(body)
}

/**
 * Execute a declarative HTTP method definition.
 *
 * Resolves templates in path, query, headers, body, and auth against input/config,
 * then makes the HTTP request. Returns parsed JSON, text, or undefined (for 204).
 * Throws on non-2xx responses.
 */
export async function executeHttpMethod(options: {
  definition: ConnectorHttpMethodDefinition
  input: unknown
  config: Record<string, unknown>
  auth?: OutboundAuth
  client?: { request(path: string, init?: RequestInit): Promise<Response> }
}): Promise<unknown> {
  const { definition, input, config, auth, client } = options
  const scope = { input, config }

  const renderedBaseUrl = renderTemplateValue(definition.baseUrl, scope)
  const renderedPath = renderTemplateValue(definition.path, scope)
  const renderedQuery = renderTemplateValue(definition.query, scope)
  const renderedHeaders = renderTemplateValue(definition.headers, scope)
  const renderedBody = renderTemplateValue(definition.body, scope)
  const renderedAuth = renderTemplateValue(definition.auth ?? auth, scope) as OutboundAuth | undefined

  if (typeof renderedPath !== 'string' || renderedPath.length === 0) {
    throw new Error('Connector HTTP method requires a string path')
  }

  const baseUrl = typeof renderedBaseUrl === 'string' && renderedBaseUrl.length > 0 ? renderedBaseUrl : undefined

  const targetUrl = baseUrl ? joinUrl(baseUrl, renderedPath) : renderedPath
  const urlWithQuery = applyQuery(targetUrl, isPlainObject(renderedQuery) ? renderedQuery : undefined)

  const headers = new Headers(normalizeHeaders(isPlainObject(renderedHeaders) ? renderedHeaders : undefined))
  const body = normalizeBody(renderedBody, headers)

  const requestInit: RequestInit = {
    method: definition.method,
    headers,
    ...(body !== undefined ? { body } : {}),
  }

  const response =
    renderedAuth || !client
      ? await createRequestClient({
          auth: renderedAuth,
        }).fetch(urlWithQuery, requestInit)
      : await client.request(urlWithQuery, requestInit)

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`Connector HTTP ${definition.method} ${renderedPath} failed (${response.status}): ${text}`)
  }

  if (response.status === 204) return undefined

  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    return response.json()
  }

  const text = await response.text()
  return text.length > 0 ? text : undefined
}
