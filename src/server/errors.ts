/**
 * Every business rule failure is a DomainError with a stable machine-readable
 * code, a human message, and (crucially for LLM clients) a recovery hint.
 */
export type ErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION"
  | "RATE_LIMITED"
  | "ALLERGEN_CONFLICT"
  | "DIET_CONFLICT"
  | "SAFETY_UNVERIFIED"
  | "RESTAURANT_CLOSED"
  | "DISH_UNAVAILABLE"
  | "CART_EMPTY"
  | "CART_RESTAURANT_CONFLICT"
  | "QUANTITY_LIMIT"
  | "OVER_BUDGET"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_USED"
  | "CART_CHANGED"
  | "OVER_LIMIT_APPROVAL_REQUIRED"
  | "ORDER_NOT_CANCELLABLE"
  | "AMBIGUOUS_ORDER"
  | "CONFLICT"
  | "INTERNAL";

export const HTTP_STATUS: Record<ErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION: 400,
  RATE_LIMITED: 429,
  ALLERGEN_CONFLICT: 422,
  DIET_CONFLICT: 422,
  SAFETY_UNVERIFIED: 422,
  RESTAURANT_CLOSED: 409,
  DISH_UNAVAILABLE: 409,
  CART_EMPTY: 409,
  CART_RESTAURANT_CONFLICT: 409,
  QUANTITY_LIMIT: 422,
  OVER_BUDGET: 409,
  CONFIRMATION_INVALID: 409,
  CONFIRMATION_EXPIRED: 409,
  CONFIRMATION_USED: 409,
  CART_CHANGED: 409,
  OVER_LIMIT_APPROVAL_REQUIRED: 409,
  ORDER_NOT_CANCELLABLE: 409,
  AMBIGUOUS_ORDER: 409,
  CONFLICT: 409,
  INTERNAL: 500,
};

/** Codes raised by the deterministic safety layer (counted as guardrail activations). */
export const SAFETY_CODES: ReadonlySet<ErrorCode> = new Set([
  "ALLERGEN_CONFLICT",
  "DIET_CONFLICT",
  "SAFETY_UNVERIFIED",
  "RESTAURANT_CLOSED",
  "OVER_BUDGET",
  "OVER_LIMIT_APPROVAL_REQUIRED",
  "QUANTITY_LIMIT",
  "CONFIRMATION_INVALID",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_USED",
  "CART_CHANGED",
]);

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    opts: { hint?: string; details?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.hint = opts.hint;
    this.details = opts.details;
  }

  get status(): number {
    return HTTP_STATUS[this.code];
  }

  toJSON() {
    return {
      ok: false as const,
      error: {
        code: this.code,
        message: this.message,
        ...(this.hint ? { hint: this.hint } : {}),
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

export function isDomainError(e: unknown): e is DomainError {
  return e instanceof DomainError;
}
