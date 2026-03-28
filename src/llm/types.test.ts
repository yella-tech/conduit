import { describe, it, expect } from 'vitest'
import { normalizeEmit, emitToString } from './types.js'

describe('normalizeEmit', () => {
  it('converts a string to an EmitDefinition', () => {
    expect(normalizeEmit('user:created')).toEqual({ event: 'user:created' })
  })

  it('returns an EmitDefinition as-is', () => {
    const def = { event: 'user:created', description: 'New user' }
    expect(normalizeEmit(def)).toBe(def)
  })

  it('preserves schema in EmitDefinition', () => {
    const def = { event: 'order:placed', schema: { type: 'object' } }
    expect(normalizeEmit(def)).toEqual(def)
  })
})

describe('emitToString', () => {
  it('returns the string as-is', () => {
    expect(emitToString('user:created')).toBe('user:created')
  })

  it('extracts event from EmitDefinition', () => {
    expect(emitToString({ event: 'user:created', description: 'New user' })).toBe('user:created')
  })
})
