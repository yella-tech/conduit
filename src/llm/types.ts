/** A single message in an LLM conversation. */
export interface LLMMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** Tool definition passed to an LLM for function calling. */
export interface LLMToolDefinition {
  name: string
  description: string
  parameters?: Record<string, unknown>
}

/** A tool call returned by an LLM in response to a function-calling request. */
export interface LLMToolCall {
  name: string
  arguments: Record<string, unknown>
}

/** Request payload sent to an LLM connector's `complete()` method. */
export interface LLMRequest {
  model: string
  messages: LLMMessage[]
  tools?: LLMToolDefinition[]
  temperature?: number
  max_tokens?: number
}

/** Response from an LLM connector's `complete()` method. */
export interface LLMResponse {
  text?: string
  toolCalls?: LLMToolCall[]
  usage: { input: number; output: number }
}

/** Normalized emit declaration with optional description and JSON Schema. */
export interface EmitDefinition {
  event: string
  description?: string
  schema?: Record<string, unknown>
}

/** An emit declaration: either a plain event name string or a full {@link EmitDefinition}. */
export type EmitOption = string | EmitDefinition

/** Normalize an {@link EmitOption} to an {@link EmitDefinition}. Strings become `{ event: str }`. */
export function normalizeEmit(emit: EmitOption): EmitDefinition {
  return typeof emit === 'string' ? { event: emit } : emit
}

/** Extract the event name string from an {@link EmitOption}. */
export function emitToString(emit: EmitOption): string {
  return typeof emit === 'string' ? emit : emit.event
}

/** Options for `ctx.decide()`: LLM-assisted event selection. */
export interface DecideOptions {
  connector: string
  model?: string
  instruction: string
  history?: LLMMessage[]
  temperature?: number
}

/** Result of an LLM decision: which event to emit and with what payload. */
export interface DecideResult {
  emit: string
  payload: Record<string, unknown>
  reasoning?: string
}

/** Full context description for LLM consumption: system prompt, connectors, actions, and skills. */
export interface DescribeContextResult {
  system: string
  chain: { event: string; payload: unknown }[]
  availableActions: EmitDefinition[]
  skills: string[]
  connectors: {
    name: string
    description?: string
    methods?: {
      name: string
      description: string
      permissions?: string[]
      input?: Record<string, unknown>
      output?: Record<string, unknown>
    }[]
    events?: { name: string; description?: string; payload?: Record<string, unknown> }[]
  }[]
}
