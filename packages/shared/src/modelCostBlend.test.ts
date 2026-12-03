import { describe, expect, it } from "vite-plus/test";

import { blendedInputCostPerMillionTokens } from "./modelCostBlend.ts";

describe("blendedInputCostPerMillionTokens", () => {
  it("prices fresh tokens as cache writes and the rest as cache reads", () => {
    // Anthropic-shaped rates: input 5, write 6.25, read 0.5.
    expect(
      blendedInputCostPerMillionTokens({
        cacheReadCostPerMillionTokens: 0.5,
        cacheWriteCostPerMillionTokens: 6.25,
      }),
    ).toBeCloseTo(6.25 * 0.027 + 0.5 * 0.973, 10);
  });

  it("charges the full rate when a model has no cache discount", () => {
    expect(
      blendedInputCostPerMillionTokens({
        cacheReadCostPerMillionTokens: 3,
        cacheWriteCostPerMillionTokens: 3,
      }),
    ).toBeCloseTo(3, 10);
  });
});
