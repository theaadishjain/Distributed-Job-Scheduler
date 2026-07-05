import { describe, expect, it } from "vitest";
import { computeRetryDelaySeconds } from "../../api/src/core/retry.js";

describe("retry backoff", () => {
  it("uses fixed delay", () => {
    expect(computeRetryDelaySeconds({ strategy: "fixed", base_delay_seconds: 5, max_delay_seconds: 30 }, 3)).toBe(5);
  });

  it("uses linear delay capped by max", () => {
    expect(computeRetryDelaySeconds({ strategy: "linear", base_delay_seconds: 10, max_delay_seconds: 25 }, 3)).toBe(25);
  });

  it("uses exponential delay capped by max", () => {
    expect(computeRetryDelaySeconds({ strategy: "exponential", base_delay_seconds: 2, max_delay_seconds: 30 }, 4)).toBe(16);
    expect(computeRetryDelaySeconds({ strategy: "exponential", base_delay_seconds: 10, max_delay_seconds: 30 }, 4)).toBe(30);
  });
});
