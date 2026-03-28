import { describe, it, expect } from 'vitest'
import { normalizeConduitWindow, reorderConduitTabs, createConduitDashboardConfig, createConduitDashboardPlugin } from './dashboard-plugin'
import type { TabDef } from '@yellatech/engine/ui'

function makeTabs(ids: string[]): TabDef[] {
  return ids.map((id) => ({ id, label: id, icon: null as any, path: `/${id}` }))
}

describe('normalizeConduitWindow', () => {
  it('maps "1h" to "2h"', () => {
    expect(normalizeConduitWindow('1h', '7d')).toBe('2h')
  })

  it('passes through other values unchanged', () => {
    expect(normalizeConduitWindow('24h', '7d')).toBe('24h')
    expect(normalizeConduitWindow('7d', '24h')).toBe('7d')
    expect(normalizeConduitWindow('30d', '7d')).toBe('30d')
  })

  it('returns fallback when value is undefined', () => {
    expect(normalizeConduitWindow(undefined, '7d')).toBe('7d')
    expect(normalizeConduitWindow(undefined, '24h')).toBe('24h')
  })

  it('returns fallback when value is empty string', () => {
    expect(normalizeConduitWindow('', '7d')).toBe('7d')
  })
})

describe('reorderConduitTabs', () => {
  it('inserts connector tabs after the overview tab', () => {
    const tabs = [
      ...makeTabs(['overview', 'processes', 'runs']),
      { id: 'connectors', label: 'Connectors', icon: null as any, path: '/connectors' },
    ]
    const result = reorderConduitTabs(tabs)
    const ids = result.map((t) => t.id)
    expect(ids).toEqual(['overview', 'connectors', 'processes', 'runs'])
  })

  it('also moves connector-detail tab along with connectors', () => {
    const tabs = [
      ...makeTabs(['overview', 'processes', 'runs']),
      { id: 'connectors', label: 'Connectors', icon: null as any, path: '/connectors' },
      { id: 'connector-detail', label: 'Connector', icon: null as any, path: '/connectors/:connectorName' },
    ]
    const result = reorderConduitTabs(tabs)
    const ids = result.map((t) => t.id)
    expect(ids).toEqual(['overview', 'connectors', 'connector-detail', 'processes', 'runs'])
  })

  it('returns tabs unchanged when no overview tab exists', () => {
    const tabs = [
      ...makeTabs(['processes', 'runs']),
      { id: 'connectors', label: 'Connectors', icon: null as any, path: '/connectors' },
    ]
    const result = reorderConduitTabs(tabs)
    expect(result).toEqual(tabs)
  })

  it('returns tabs unchanged when no connector tabs exist', () => {
    const tabs = makeTabs(['overview', 'processes', 'runs'])
    const result = reorderConduitTabs(tabs)
    expect(result).toEqual(tabs)
  })
})

describe('createConduitDashboardPlugin', () => {
  it('returns a plugin with id "conduit"', () => {
    const plugin = createConduitDashboardPlugin()
    expect(plugin.id).toBe('conduit')
  })

  it('has connectors and connector-detail tabs', () => {
    const plugin = createConduitDashboardPlugin()
    const tabIds = plugin.tabs.map((t) => t.id)
    expect(tabIds).toContain('connectors')
    expect(tabIds).toContain('connector-detail')
    expect(tabIds).toContain('security')
  })

  it('has connector-detail tab marked as hidden', () => {
    const plugin = createConduitDashboardPlugin()
    const detailTab = plugin.tabs.find((t) => t.id === 'connector-detail')
    expect(detailTab?.hidden).toBe(true)
  })

  it('has panel renderers for connectors and connector-detail', () => {
    const plugin = createConduitDashboardPlugin()
    expect(plugin.panels).toHaveProperty('connectors')
    expect(plugin.panels).toHaveProperty('connector-detail')
    expect(plugin.panels).toHaveProperty('security')
    expect(typeof plugin.panels.connectors).toBe('function')
    expect(typeof plugin.panels['connector-detail']).toBe('function')
    expect(typeof plugin.panels.security).toBe('function')
  })
})

describe('createConduitDashboardConfig', () => {
  it('sets brand to "CONDUIT"', () => {
    const config = createConduitDashboardConfig()
    expect(config.brand).toBe('CONDUIT')
  })

  it('includes both engine and conduit tabs', () => {
    const config = createConduitDashboardConfig()
    const tabIds = config.tabs.map((t) => t.id)
    expect(tabIds).toContain('overview')
    expect(tabIds).toContain('connectors')
    expect(tabIds).toContain('security')
    expect(tabIds).toContain('processes')
    expect(tabIds).toContain('runs')
  })

  it('places connector tabs immediately after overview', () => {
    const config = createConduitDashboardConfig()
    const tabIds = config.tabs.map((t) => t.id)
    const overviewIdx = tabIds.indexOf('overview')
    const connectorsIdx = tabIds.indexOf('connectors')
    expect(connectorsIdx).toBe(overviewIdx + 1)
  })

  it('has a renderPanel function', () => {
    const config = createConduitDashboardConfig()
    expect(typeof config.renderPanel).toBe('function')
  })
})
