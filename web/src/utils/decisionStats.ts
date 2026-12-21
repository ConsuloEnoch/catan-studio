import type { ReviewedDecision } from "./api.types";

export function decisionStats(decisions: readonly Pick<ReviewedDecision, "grade" | "loss">[]) {
  const counts = { best: 0, "near-tie": 0, mistake: 0, blunder: 0 };
  let totalLoss = 0;
  for (const decision of decisions) {
    counts[decision.grade] += 1;
    totalLoss += decision.loss;
  }
  const avgLoss = decisions.length ? totalLoss / decisions.length : 0;
  const accuracy = Math.max(0, Math.min(100, 100 - avgLoss * 240));
  return { counts, avgLoss, accuracy };
}
