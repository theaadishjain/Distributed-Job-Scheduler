export type RetryStrategy = "fixed" | "linear" | "exponential";

export type RetryPolicy = {
  strategy: RetryStrategy;
  base_delay_seconds: number;
  max_delay_seconds: number;
};

export function computeRetryDelaySeconds(policy: RetryPolicy, attempt: number): number {
  const base = Math.max(0, policy.base_delay_seconds);
  const cap = Math.max(base, policy.max_delay_seconds);

  if (policy.strategy === "fixed") {
    return Math.min(base, cap);
  }

  if (policy.strategy === "linear") {
    return Math.min(base * attempt, cap);
  }

  return Math.min(base * 2 ** Math.max(0, attempt - 1), cap);
}
