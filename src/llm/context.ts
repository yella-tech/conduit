import type { ConnectorManifest } from '../core/connector.js'
import type { LLMToolDefinition, EmitDefinition, DescribeContextResult } from './types.js'

/** Sanitize event names to valid tool names (alphanumeric, underscore, hyphen only) */
export function toToolName(event: string): string {
  return event.replace(/[^a-zA-Z0-9_-]/g, '-')
}

/** Reverse: map a sanitized tool name back to the original event name */
export function fromToolName(toolName: string, emits: EmitDefinition[]): string | undefined {
  return emits.find((e) => toToolName(e.event) === toolName)?.event
}

/**
 * Convert emit declarations into LLM tool definitions.
 *
 * Each emit becomes a tool the LLM can call. Throws if two emits normalize
 * to the same tool name (e.g. `foo:bar` and `foo-bar` both become `foo-bar`).
 */
export function emitsToTools(emits: EmitDefinition[]): LLMToolDefinition[] {
  const seen = new Map<string, string>()
  return emits.map((emit) => {
    const toolName = toToolName(emit.event)
    const existing = seen.get(toolName)
    if (existing) {
      throw new Error(`Tool name collision: "${emit.event}" and "${existing}" both normalize to "${toolName}"`)
    }
    seen.set(toolName, emit.event)
    return {
      name: toolName,
      description: emit.description ?? `Emit ${emit.event}`,
      parameters: emit.schema ?? {
        type: 'object',
        properties: { payload: { type: 'object', description: 'Data to pass with this event' } },
      },
    }
  })
}

/** Input for building the LLM system prompt and context. */
export interface AssembleContextInput {
  event: string
  payload: unknown
  connectors: ConnectorManifest[]
  skills: string[]
  emits: EmitDefinition[]
  llmConnector?: string
}

/**
 * Build a complete LLM context from the current event, registered connectors, skills, and emits.
 *
 * Generates a system prompt describing available integrations, allowed next events,
 * and domain knowledge. Filters out the LLM connector itself from the capabilities list.
 */
export function assembleContext(input: AssembleContextInput): DescribeContextResult {
  const { event, payload, connectors, skills, emits, llmConnector } = input

  // Filter out the LLM connector from capabilities, the LLM doesn't need to know about itself
  const visibleConnectors = connectors
    .filter((c) => c.name !== llmConnector)
    .map((c) => ({
      name: c.name,
      description: c.description,
      methods: c.methods
        ? Object.entries(c.methods).map(([name, method]) => ({
            name,
            description: method.description,
            permissions: method.permissions,
            input: method.input,
            output: method.output,
          }))
        : undefined,
      events: c.events
        ? Object.entries(c.events).map(([name, event]) => ({
            name,
            description: event.description,
            payload: event.payload,
          }))
        : undefined,
    }))

  const sections: string[] = []

  sections.push('You are an operational agent in a pipeline. Pick the best action from the available options based on the current event and context.')

  if (visibleConnectors.length > 0) {
    sections.push('\n## Available Integrations\n')
    for (const conn of visibleConnectors) {
      const parts = [`- **${conn.name}**`]
      if (conn.description) parts[0] += `: ${conn.description}`
      if (conn.methods?.length) {
        parts.push(`  Methods: ${conn.methods.map((method) => `${method.name}${method.description ? ` (${method.description})` : ''}`).join(', ')}`)
      }
      if (conn.events?.length) {
        parts.push(`  Events: ${conn.events.map((event) => `${event.name}${event.description ? ` (${event.description})` : ''}`).join(', ')}`)
      }
      sections.push(parts.join('\n'))
    }
  }

  if (emits.length > 0) {
    sections.push('\n## Allowed Next Events\n')
    sections.push('You MUST choose one of these next events by calling the corresponding tool:\n')
    for (const emit of emits) {
      sections.push(`- **${emit.event}**${emit.description ? `: ${emit.description}` : ''}`)
    }
  }

  if (skills.length > 0) {
    sections.push('\n## Domain Knowledge\n')
    for (const skill of skills) {
      sections.push(skill)
    }
  }

  return {
    system: sections.join('\n'),
    chain: [{ event, payload }],
    availableActions: emits,
    skills,
    connectors: visibleConnectors,
  }
}
