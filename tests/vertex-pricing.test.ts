import { describe, expect, it } from 'vitest'
import { VertexUsageStore } from '../src/vertex/usage.js'
import { estimateVertexCost, parseVertexSkus, pricingForModel } from '../src/vertex/pricing.js'
import type { VertexPricingSnapshot } from '../src/vertex/pricing.js'

const sku = (description: string, nanos: number) => ({
  description,
  category: { usageType: 'OnDemand' },
  pricingInfo: [{ pricingExpression: { usageUnit: 'count', displayQuantity: 1000000, tieredRates: [{ startUsageAmount: 0, unitPrice: { currencyCode: 'USD', units: '0', nanos } }] } }],
})

describe('Vertex pricing catalog parsing', () => {
  it('extracts standard online text prices and ignores batch/cache/priority/long variants', () => {
    const { models, currency } = parseVertexSkus([
      sku('Gemini 3.7 Flash Global Text Input - Predictions', 1500),
      sku('Gemini 3.7 Flash Global Text Output - Predictions', 7500),
      sku('Gemini 3.7 Flash Global Text Input - Batch Predictions', 750),
      sku('Gemini 3.7 Flash Global Text Input Caching', 150),
      sku('Gemini 3.7 Flash Global Text Input Priority - Predictions', 2700),
      sku('Gemini 3.7 Flash Global Text Output (Long) - Predictions', 3750),
      sku('Gemini 2.5 Pro Text Input - Predictions', 1250),
      sku('Gemini 2.5 Pro Thinking Text Output - Predictions', 10000),
      sku('Gemini 3.7 Flash Regional Text Input - Predictions', 1650),
    ])
    expect(currency).toBe('USD')
    expect(models['gemini-3.7-flash|global']).toEqual({ inputPerMillion: 1.5, outputPerMillion: 7.5 })
    expect(models['gemini-3.7-flash|regional']!).toEqual({ inputPerMillion: 1.65, outputPerMillion: 0 })
    expect(models['gemini-2.5-pro|none']!).toEqual({ inputPerMillion: 1.25, outputPerMillion: 0, thinkingOutputPerMillion: 10 })
    expect(models['gemini-3.7-flash|global']!.outputPerMillion).toBe(7.5)
  })

  it('resolves model ids with marketing suffixes and location preferences', () => {
    const snapshot: VertexPricingSnapshot = {
      status: 'ok', fetchedAt: new Date().toISOString(), currency: 'USD', source: 'catalog',
      models: {
        'gemini-3.7-flash|global': { inputPerMillion: 1.5, outputPerMillion: 3.75 },
        'gemini-3.7-flash|regional': { inputPerMillion: 1.65, outputPerMillion: 8.25 },
        'gemini-2.5-pro|none': { inputPerMillion: 1.25, outputPerMillion: 10 },
      },
    }
    expect(pricingForModel(snapshot, 'gemini-3.7-flash-qcd', 'global')).toEqual({ inputPerMillion: 1.5, outputPerMillion: 3.75 })
    expect(pricingForModel(snapshot, 'gemini-3.7-flash-qcd', 'us-central1')).toEqual({ inputPerMillion: 1.65, outputPerMillion: 8.25 })
    expect(pricingForModel(snapshot, 'gemini-2.5-pro-preview', 'global')).toEqual({ inputPerMillion: 1.25, outputPerMillion: 10 })
    expect(pricingForModel(snapshot, 'unknown-model', 'global')).toBeUndefined()
  })

  it('estimates cost from local usage including reasoning tokens', () => {
    const store = new VertexUsageStore(() => 0)
    const snapshot: VertexPricingSnapshot = {
      status: 'ok', fetchedAt: new Date().toISOString(), currency: 'USD', source: 'catalog',
      models: { 'gemini-3.7-flash|global': { inputPerMillion: 1.5, outputPerMillion: 7.5 } },
    }
    const attempt = store.start('gemini-3.7-flash')
    store.reportUsage(attempt, 'gemini-3.7-flash', { inputTokens: 1_000_000, outputTokens: 500_000, reasoningTokens: 100_000, totalTokens: 1_600_000 })
    const usage = store.snapshot()
    const estimate = estimateVertexCost(snapshot, usage, 'global')
    expect(estimate.currency).toBe('USD')
    expect(estimate.missing).toEqual([])
    expect(estimate.models[0]?.cost).toBeCloseTo(1.5 + 0.5 * 7.5 + 0.1 * 7.5, 6)
    expect(estimate.total).toBeCloseTo(1.5 + 0.6 * 7.5, 6)
  })
})
