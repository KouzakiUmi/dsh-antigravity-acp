import { isVertexPublisherModel } from './endpoints.js'

/**
 * The publisher models each Vertex AI location serves.
 *
 * Vertex has no API that lists a location's models, so this is an observed
 * snapshot: `global` serves the whole catalog, the `us` and `eu` multi-regions
 * serve the Flash line plus Gemini 4, and a single region serves the 2.5 line
 * only. A model typed in by hand still routes; this table only decides what a
 * catalog read offers and what the selector lists.
 */
const MULTI_REGION_MODELS: readonly string[] = [
  'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite',
  'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-argon', 'gemini-3.1-flash-lite',
]

const REGION_MODELS: readonly string[] = ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']

/** Whether a location serves a publisher model; blank and `global` serve everything. */
export function locationServesModel(location: string, model: string): boolean {
  const id = model.trim()
  if (!isVertexPublisherModel(id)) return false
  const loc = location.trim().toLowerCase() || 'global'
  if (loc === 'global') return true
  if (loc === 'us' || loc === 'eu') return MULTI_REGION_MODELS.includes(id)
  return REGION_MODELS.includes(id)
}

/** The configured models a location serves, keeping the caller's order. */
export function modelsForLocation(location: string, models: readonly string[]): readonly string[] {
  return models.filter(model => locationServesModel(location, model))
}