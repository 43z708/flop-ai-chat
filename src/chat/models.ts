// The live model list as the credits screen shows it (pure; the screen is components/ModelChoice.tsx).
// Basis (docs/flop/endpoints.md, "Choosing a model", 2026-11-23): the free credits (wallet enroll) take no model. The only choice is
// the purpose: with `hermes-tools-v1` FLOP may grant "any currently compatible model" (offer only previews one; it is not a
// reservation), without it FLOP gives "the first registered model", which cannot be previewed. So the list is shown for what it is,
// the models running now, and never as "the model you will get".
import type { LiveModel } from '../lib/flop/gateway';
import type { LiveModels } from './upstream';

export type ModelListView =
  | { kind: 'checking' }
  /** Could not be read (never taken to mean "no model runs") */
  | { kind: 'unknown' }
  /** Read, and nothing is listed: no miner serves a model right now */
  | { kind: 'none' }
  /** Models that support tools first, then by name */
  | { kind: 'listed'; models: LiveModel[] };

export function modelListView(models: LiveModels): ModelListView {
  if (models.kind !== 'listed') return { kind: models.kind };
  if (models.models.length === 0) return { kind: 'none' };
  return {
    kind: 'listed',
    models: [...models.models].sort((a, b) => Number(b.tools) - Number(a.tools) || a.id.localeCompare(b.id)),
  };
}
