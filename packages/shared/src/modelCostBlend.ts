/**
 * Share of input tokens served from the prompt cache in agent turns. Measured
 * 2026-11 from this fork's usage scan (35B input tokens, Claude and Codex):
 * 97.3% cache reads, the rest fresh. Output was 0.36% of input, so it stays a
 * separate rate rather than part of the blend.
 */
const CACHED_INPUT_SHARE = 0.973;

interface BlendRates {
  readonly cacheReadCostPerMillionTokens: number;
  readonly cacheWriteCostPerMillionTokens: number;
}

/**
 * Expected USD per 1M input tokens. Fresh tokens are priced as cache writes
 * because agent harnesses cache every prompt; providers without a write price
 * report the input rate there.
 */
export function blendedInputCostPerMillionTokens(pricing: BlendRates): number {
  return (
    pricing.cacheWriteCostPerMillionTokens * (1 - CACHED_INPUT_SHARE) +
    pricing.cacheReadCostPerMillionTokens * CACHED_INPUT_SHARE
  );
}

/** Tooltip label for the blend, e.g. "97% cached". */
export const CACHED_INPUT_SHARE_LABEL = `${Math.round(CACHED_INPUT_SHARE * 100)}% cached`;
