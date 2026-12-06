import { describe, expect, it } from 'vitest';
import { shouldShowAdSlot } from '../policy/adSlot';
import type { AdSlotConfig } from '../types/engine';

const baseConfig: AdSlotConfig = {
  enabled: true,
  delay_ms: 1500,
  consent_required: true,
  payload_ready: true,
};

describe('Non-intrusive Ad Slot state machine', () => {
  it('never shows ads inside reading viewport', () => {
    expect(
      shouldShowAdSlot({
        tier: 'free',
        viewport: 'reading_viewport',
        elapsedSinceFirstFrameMs: 5000,
        consentGranted: true,
        config: baseConfig,
      }),
    ).toBe(false);
  });

  it('hides ads before 1500ms first-frame delay', () => {
    expect(
      shouldShowAdSlot({
        tier: 'free',
        viewport: 'home_empty',
        elapsedSinceFirstFrameMs: 1499,
        consentGranted: true,
        config: baseConfig,
      }),
    ).toBe(false);
  });

  it('hides ads for Pro / ProAiAddon tiers', () => {
    expect(
      shouldShowAdSlot({
        tier: 'pro',
        viewport: 'home_empty',
        elapsedSinceFirstFrameMs: 3000,
        consentGranted: true,
        config: baseConfig,
      }),
    ).toBe(false);
  });

  it('hides ads when consent is missing or remote payload failed', () => {
    expect(
      shouldShowAdSlot({
        tier: 'free',
        viewport: 'home_empty',
        elapsedSinceFirstFrameMs: 3000,
        consentGranted: false,
        config: baseConfig,
      }),
    ).toBe(false);

    expect(
      shouldShowAdSlot({
        tier: 'free',
        viewport: 'home_empty',
        elapsedSinceFirstFrameMs: 3000,
        consentGranted: true,
        config: { ...baseConfig, payload_ready: false },
      }),
    ).toBe(false);
  });

  it('shows static slot only when all conditions are satisfied', () => {
    expect(
      shouldShowAdSlot({
        tier: 'free',
        viewport: 'home_empty',
        elapsedSinceFirstFrameMs: 1500,
        consentGranted: true,
        config: baseConfig,
      }),
    ).toBe(true);
  });
});
