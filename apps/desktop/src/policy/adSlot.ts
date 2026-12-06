import type { AdSlotConfig, EntitlementTier } from '../types/engine';

export type ActiveViewport = 'home_empty' | 'sidebar_footer' | 'reading_viewport';

export interface AdVisibilityInput {
  tier: EntitlementTier;
  viewport: ActiveViewport;
  elapsedSinceFirstFrameMs: number;
  consentGranted: boolean;
  config: AdSlotConfig;
}

/**
 * Pure state-machine evaluation matching `architecture.md §6.2`:
 * Reading viewports NEVER display ads; Free-only delayed non-intrusive static slot.
 */
export function shouldShowAdSlot(input: AdVisibilityInput): boolean {
  if (input.tier !== 'free') return false;
  if (input.viewport === 'reading_viewport') return false;
  if (!input.config.enabled || !input.config.payload_ready) return false;
  if (input.elapsedSinceFirstFrameMs < input.config.delay_ms) return false;
  if (input.config.consent_required && !input.consentGranted) return false;
  return true;
}
