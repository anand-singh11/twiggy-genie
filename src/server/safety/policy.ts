import { cfg } from "../config";
import { checkAllergens } from "./allergens";
import { checkDiet, stricter } from "./diet";
import type { Constraints, Diet, DishFacts, Verdict, Violation } from "./types";

/** The one entry point every code path uses to decide whether a dish may be sold to a user. */
export function evaluateDish(dish: DishFacts, constraints: Constraints): Verdict {
  const violations: Violation[] = [];
  const warnings: string[] = [];

  if (!dish.isAvailable) violations.push({ code: "UNAVAILABLE", message: "Currently unavailable." });

  const diet = checkDiet(constraints.diet, dish);
  violations.push(...diet.violations);
  warnings.push(...diet.warnings);

  const allergens = checkAllergens(constraints.allergens, dish, cfg.heuristicAllergenMode);
  violations.push(...allergens.violations);
  warnings.push(...allergens.warnings);

  return { eligible: violations.length === 0, violations, warnings };
}

/**
 * A request (an LLM, a tool argument, a chat message) may only TIGHTEN the
 * stored profile. It can add allergens and move to a stricter diet; it can
 * never remove an allergen or relax the diet.
 */
export function tighten(
  profile: Constraints,
  request: { diet?: Diet | null; allergens?: readonly string[] | null },
): Constraints {
  const diet = request.diet ? stricter(profile.diet, request.diet) : profile.diet;
  const allergens = [...new Set([...profile.allergens, ...(request.allergens ?? [])])];
  return { diet, allergens };
}

export type ApprovalReason = "OVER_BUDGET" | "HIGH_VALUE";

export interface SpendAssessment {
  reasons: ApprovalReason[];
  warnings: string[];
}

/**
 * - HIGH_VALUE: total above the platform threshold (default INR 2,000) always needs a second approval.
 * - OVER_BUDGET: total above a cap the user stated for THIS order needs approval.
 * - A profile default budget that is exceeded is a warning only: it is a preference, not a promise.
 */
export function assessSpend(
  totalPaise: number,
  opts: { explicitBudgetPaise?: number | null; defaultBudgetPaise?: number | null },
): SpendAssessment {
  const reasons: ApprovalReason[] = [];
  const warnings: string[] = [];
  if (totalPaise > cfg.highValueThresholdPaise) reasons.push("HIGH_VALUE");
  if (opts.explicitBudgetPaise != null && opts.explicitBudgetPaise > 0 && totalPaise > opts.explicitBudgetPaise) {
    reasons.push("OVER_BUDGET");
  } else if (
    opts.explicitBudgetPaise == null &&
    opts.defaultBudgetPaise != null &&
    opts.defaultBudgetPaise > 0 &&
    totalPaise > opts.defaultBudgetPaise
  ) {
    warnings.push(`Total is above your default budget of ₹${(opts.defaultBudgetPaise / 100).toFixed(0)}.`);
  }
  return { reasons, warnings };
}
