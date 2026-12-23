import { createHash } from "node:crypto";

export interface FingerprintAddress {
  id: string;
  line1: string;
  city: string;
  lat: number;
  lng: number;
}

export interface FingerprintPricingConfig {
  deliveryFeePaise: number;
  gstRateBps: number;
}

export interface CartFingerprintInput {
  restaurantId: string;
  items: readonly { dishId: string; quantity: number }[];
  address: FingerprintAddress;
  pricingConfig: FingerprintPricingConfig;
  maxTotalPaise: number | null;
  profileBudgetPaise: number;
}

export function computeCartFingerprint(input: CartFingerprintInput): string {
  const canonical = {
    restaurant_id: input.restaurantId,
    items: [...input.items]
      .map((item) => ({ dish_id: item.dishId, quantity: item.quantity }))
      .sort((first, second) =>
        first.dish_id.localeCompare(second.dish_id) ||
        first.quantity - second.quantity,
      ),
    address: {
      id: input.address.id,
      line1: input.address.line1,
      city: input.address.city,
      lat: input.address.lat,
      lng: input.address.lng,
    },
    pricing_config: {
      delivery_fee_paise: input.pricingConfig.deliveryFeePaise,
      gst_rate_bps: input.pricingConfig.gstRateBps,
    },
    max_total_paise: input.maxTotalPaise,
    profile_budget_paise: input.profileBudgetPaise,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
