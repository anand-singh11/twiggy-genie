import { cfg } from "../config";

export interface PriceLine {
  unitPricePaise: number;
  quantity: number;
}

export interface Pricing {
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  discountPaise: number;
  totalPaise: number;
}

/**
 * The single pricing function. Cart views, previews and orders all call this, so
 * what the user is shown is by construction what they are charged.
 * The brief defines no fees or taxes, so both default to zero (see DELIVERY_FEE_RUPEES / TAX_PERCENT).
 */
export function priceLines(lines: readonly PriceLine[]): Pricing {
  const subtotalPaise = lines.reduce((s, l) => s + l.unitPricePaise * l.quantity, 0);
  const deliveryFeePaise = subtotalPaise > 0 ? cfg.deliveryFeePaise : 0;
  const taxPaise = Math.round((subtotalPaise * cfg.taxPercent) / 100);
  const discountPaise = 0;
  return { subtotalPaise, deliveryFeePaise, taxPaise, discountPaise, totalPaise: subtotalPaise + deliveryFeePaise + taxPaise - discountPaise };
}
