import { describe, expect, it } from 'vitest'
import { locationServesModel, modelsForLocation } from '../src/vertex/location-models.js'

describe('Vertex location model table', () => {
  it('serves the whole catalog at global and when the location is blank', () => {
    expect(locationServesModel('global', 'gemini-4-neon')).toBe(true)
    expect(locationServesModel('', 'gemini-2.5-pro')).toBe(true)
    expect(locationServesModel('us-central1', 'gemini-4-neon')).toBe(false)
  })

  it('serves the Flash line and Gemini 4 at the us and eu multi-regions', () => {
    for (const location of ['us', 'eu', 'US']) {
      expect(locationServesModel(location, 'gemini-4-neon')).toBe(true)
      expect(locationServesModel(location, 'gemini-3.8-flash')).toBe(true)
      expect(locationServesModel(location, 'gemini-3.1-pro-preview')).toBe(false)
      expect(locationServesModel(location, 'gemini-2.5-pro')).toBe(false)
    }
  })

  it('serves only the 2.5 line at a single region', () => {
    for (const model of ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']) {
      expect(locationServesModel('asia-southeast1', model)).toBe(true)
    }
    expect(locationServesModel('asia-southeast1', 'gemini-3.5-flash')).toBe(false)
    expect(locationServesModel('asia-southeast1', 'gemini-4-hydrogen')).toBe(false)
  })

  it('keeps the caller order and drops ids that are not publisher models', () => {
    expect(modelsForLocation('us', ['gemini-4-neon', 'invalid/model', 'gemini-2.5-pro', 'gemini-3.8-flash']))
      .toEqual(['gemini-4-neon', 'gemini-3.8-flash'])
    expect(modelsForLocation('global', ['gemini-4-neon', 'gemini-2.5-pro'])).toEqual(['gemini-4-neon', 'gemini-2.5-pro'])
  })
})