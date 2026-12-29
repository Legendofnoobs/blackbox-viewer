/**
 * Legacy helper intentionally left unreferenced to demo dead-file detection.
 */
export function formatLegacyCurrency(cents: number): string {
  return `USD ${(cents / 100).toFixed(2)}`;
}
