import { EXTRA_CONFIRMATION_THRESHOLD_PAISE } from "@twiggy/shared";

export interface PricingConfig {
  deliveryFeePaise: number;
  gstRateBps: number;
}

export interface PricedItem {
  pricePaise: number;
  quantity: number;
}

export interface OrderPricing {
  subtotalPaise: number;
  taxPaise: number;
  deliveryFeePaise: number;
  totalPaise: number;
}

export interface OverBudgetWarning {
  budget_rupees: number;
  total_rupees: number;
  difference_rupees: number;
}

export function calculatePricing(
  items: readonly PricedItem[],
  config: PricingConfig,
): OrderPricing {
  if (!Number.isInteger(config.deliveryFeePaise) || config.deliveryFeePaise < 0) {
    throw new RangeError("deliveryFeePaise must be a nonnegative integer");
  }
  if (!Number.isInteger(config.gstRateBps) || config.gstRateBps < 0) {
    throw new RangeError("gstRateBps must be a nonnegative integer");
  }
  let subtotalPaise = 0;
  for (const item of items) {
    if (!Number.isInteger(item.pricePaise) || item.pricePaise < 0) {
      throw new RangeError("pricePaise must be a nonnegative integer");
    }
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new RangeError("quantity must be a positive integer");
    }
    subtotalPaise += item.pricePaise * item.quantity;
  }
  const taxPaise = Math.round((subtotalPaise * config.gstRateBps) / 10_000);
  const deliveryFeePaise = config.deliveryFeePaise;
  return {
    subtotalPaise,
    taxPaise,
    deliveryFeePaise,
    totalPaise: subtotalPaise + taxPaise + deliveryFeePaise,
  };
}

export function paiseToRupees(paise: number): number {
  return Math.round(paise) / 100;
}

export function pricingToRupees(pricing: OrderPricing) {
  return {
    subtotal_rupees: paiseToRupees(pricing.subtotalPaise),
    tax_rupees: paiseToRupees(pricing.taxPaise),
    delivery_fee_rupees: paiseToRupees(pricing.deliveryFeePaise),
    total_rupees: paiseToRupees(pricing.totalPaise),
  };
}

export function requiresExtraConfirmation(totalPaise: number): boolean {
  return totalPaise > EXTRA_CONFIRMATION_THRESHOLD_PAISE;
}

export function getOverBudgetWarning(
  totalPaise: number,
  budgetPaise: number,
): OverBudgetWarning | null {
  if (totalPaise <= budgetPaise) {
    return null;
  }
  return {
    budget_rupees: paiseToRupees(budgetPaise),
    total_rupees: paiseToRupees(totalPaise),
    difference_rupees: paiseToRupees(totalPaise - budgetPaise),
  };
}

export function isWithinMaxTotal(
  totalPaise: number,
  maxTotalPaise: number | null,
): boolean {
  return maxTotalPaise === null || totalPaise <= maxTotalPaise;
}
