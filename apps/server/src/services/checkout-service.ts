import { randomUUID } from "node:crypto";
import {
  UUID_PATTERN,
  type PlaceOrderInput,
  type PreviewOrderInput,
} from "@twiggy/shared";
import { and, asc, eq, isNull } from "drizzle-orm";
import {
  cartItems,
  carts,
  dishes,
  orderConfirmations,
  orderEvents,
  orderItems,
  orders,
  restaurants,
  type AddressSnapshot,
  type VegType,
} from "../db/schema.js";
import { computeCartFingerprint } from "../domain/confirmations.js";
import { evaluateDishForUser, normalizeAllergens } from "../domain/diet.js";
import { etaBetweenPoints } from "../domain/eta.js";
import { isRestaurantOpen } from "../domain/hours.js";
import {
  calculatePricing,
  getOverBudgetWarning,
  isWithinMaxTotal,
  paiseToRupees,
  pricingToRupees,
  requiresExtraConfirmation,
  type OrderPricing,
  type OverBudgetWarning,
} from "../domain/pricing.js";
import { nextTransitionAtForStatus } from "../domain/simulator.js";
import { AppError } from "../http/errors.js";
import type {
  CartItemView,
  CartRestaurantView,
} from "./cart-service.js";
import {
  loadUserCommerceContext,
  type CommerceDb,
  type CommerceDeps,
  type UserAddressContext,
  type UserProfileContext,
} from "./commerce-context.js";
import { loadOrderDetails, type OrderDetail } from "./order-service.js";

export interface PreviewOrderResult {
  ok: true;
  confirmation_id: string;
  expires_at: string;
  restaurant: CartRestaurantView;
  items: CartItemView[];
  pricing: {
    subtotal_rupees: number;
    tax_rupees: number;
    delivery_fee_rupees: number;
    total_rupees: number;
  };
  eta_minutes: number;
  max_total_rupees: number | null;
  max_total_ok: boolean;
  over_budget: OverBudgetWarning | null;
  requires_extra_confirmation: boolean;
  unverified_allergens: string[];
  warnings: string[];
}

export interface PlaceOrderResult {
  ok: true;
  order: OrderDetail;
  confirmation_consumed: true;
}

interface CartSnapshot {
  cart: {
    id: string;
    restaurantId: string;
    maxTotalPaise: number | null;
  };
  restaurant: {
    id: string;
    name: string;
    city: CartRestaurantView["city"];
    cuisine: string;
    lat: number;
    lng: number;
    openHours: string;
    isOpen: boolean;
  };
  items: CartDishSnapshot[];
}

interface CartDishSnapshot {
  dishId: string;
  dishName: string;
  dishRestaurantId: string;
  quantity: number;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: string[];
  pricePaise: number;
  prepMinutes: number;
}

interface EvaluatedCart {
  restaurant: CartRestaurantView;
  items: CartItemView[];
  pricing: OrderPricing;
  etaMinutes: number;
  overBudget: OverBudgetWarning | null;
  requiresExtra: boolean;
  fingerprint: string;
  unverifiedAllergens: string[];
  warnings: string[];
}

function rupeesToPaise(value: number): number {
  return Math.round(value * 100);
}

function buildActiveCartQuery(db: CommerceDb, userId: string) {
  return db
    .select({
      id: carts.id,
      restaurantId: carts.restaurantId,
      maxTotalPaise: carts.maxTotalPaise,
    })
    .from(carts)
    .where(and(eq(carts.userId, userId), eq(carts.status, "ACTIVE")))
    .limit(1);
}

async function loadActiveCartSnapshot(
  db: CommerceDb,
  userId: string,
  lock: boolean,
): Promise<CartSnapshot | null> {
  const cartRows = lock
    ? await buildActiveCartQuery(db, userId).for("update")
    : await buildActiveCartQuery(db, userId);
  const cart = cartRows[0];
  if (!cart) {
    return null;
  }

  const [restaurant] = await db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      city: restaurants.city,
      cuisine: restaurants.cuisine,
      lat: restaurants.lat,
      lng: restaurants.lng,
      openHours: restaurants.openHours,
      isOpen: restaurants.isOpen,
    })
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurantId))
    .limit(1);
  if (!restaurant) {
    throw new AppError(404, "NOT_FOUND", "Cart restaurant was not found");
  }

  const items = await db
    .select({
      dishId: dishes.id,
      dishName: dishes.name,
      dishRestaurantId: dishes.restaurantId,
      quantity: cartItems.quantity,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      allergens: dishes.allergens,
      pricePaise: dishes.pricePaise,
      prepMinutes: dishes.prepMinutes,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id))
    .orderBy(asc(dishes.id));

  return {
    cart,
    restaurant,
    items,
  };
}

function buildFingerprint(
  deps: CommerceDeps,
  snapshot: CartSnapshot,
  profile: UserProfileContext,
  address: UserAddressContext,
): string {
  return computeCartFingerprint({
    restaurantId: snapshot.restaurant.id,
    items: snapshot.items.map((item) => ({
      dishId: item.dishId,
      quantity: item.quantity,
    })),
    address: {
      id: address.id,
      line1: address.line1,
      city: address.city,
      lat: address.lat,
      lng: address.lng,
    },
    pricingConfig: deps.config.pricing,
    maxTotalPaise: snapshot.cart.maxTotalPaise,
    profileBudgetPaise: profile.defaultBudgetPaise,
    diet: profile.diet,
    allergens: normalizeAllergens(profile.allergens),
  });
}

function evaluateCart(
  deps: CommerceDeps,
  snapshot: CartSnapshot,
  profile: UserProfileContext,
  address: UserAddressContext,
  now: Date,
): EvaluatedCart {
  const restaurant = snapshot.restaurant;
  if (restaurant.city !== address.city) {
    throw new AppError(
      409,
      "CROSS_CITY_NOT_ALLOWED",
      `Cannot order from a restaurant in ${restaurant.city} when your delivery address is in ${address.city}`,
      {
        restaurant_city: restaurant.city,
        user_city: address.city,
      },
    );
  }
  if (
    !isRestaurantOpen(
      { isOpen: restaurant.isOpen, openHours: restaurant.openHours },
      now,
    )
  ) {
    throw new AppError(
      409,
      "RESTAURANT_CLOSED",
      "This restaurant is currently closed",
    );
  }

  const blockedItems: { dish_id: string; blocked_reasons: string[] }[] = [];
  const unverified = new Set<string>();
  const items: CartItemView[] = snapshot.items.map((item) => {
    const guardrail = evaluateDishForUser(
      {
        name: item.dishName,
        vegType: item.vegType,
        jainFriendly: item.jainFriendly,
        allergens: item.allergens,
      },
      profile,
      { cuisine: restaurant.cuisine },
    );
    if (!guardrail.allowed) {
      blockedItems.push({
        dish_id: item.dishId,
        blocked_reasons: guardrail.blocked_reasons,
      });
    }
    for (const allergen of guardrail.unverified_allergens) {
      unverified.add(allergen);
    }
    return {
      dish_id: item.dishId,
      name: item.dishName,
      quantity: item.quantity,
      unit_price_rupees: paiseToRupees(item.pricePaise),
      line_total_rupees: paiseToRupees(item.pricePaise * item.quantity),
      veg_type: item.vegType,
      jain_friendly: item.jainFriendly,
      allergens: item.allergens,
      unverified_allergens: guardrail.unverified_allergens,
    };
  });
  if (blockedItems.length > 0) {
    throw new AppError(
      422,
      "GUARDRAIL_VIOLATION",
      "One or more cart items are not allowed for the user's profile",
      { items: blockedItems },
    );
  }

  const pricing = calculatePricing(
    snapshot.items.map((item) => ({
      pricePaise: item.pricePaise,
      quantity: item.quantity,
    })),
    deps.config.pricing,
  );
  if (!isWithinMaxTotal(pricing.totalPaise, snapshot.cart.maxTotalPaise)) {
    throw new AppError(
      409,
      "MAX_TOTAL_EXCEEDED",
      "Order total exceeds the spoken maximum",
      {
        max_total_rupees:
          snapshot.cart.maxTotalPaise === null
            ? null
            : paiseToRupees(snapshot.cart.maxTotalPaise),
        total_rupees: paiseToRupees(pricing.totalPaise),
      },
    );
  }

  const overBudget = getOverBudgetWarning(
    pricing.totalPaise,
    profile.defaultBudgetPaise,
  );
  const requiresExtra = requiresExtraConfirmation(pricing.totalPaise);
  const etaMinutes = Math.max(
    ...snapshot.items.map((item) =>
      etaBetweenPoints(
        item.prepMinutes,
        { lat: restaurant.lat, lng: restaurant.lng },
        address,
        deps.config.travelSpeedKmh,
      ),
    ),
  );
  const unverifiedAllergens = [...unverified].sort();
  const warnings: string[] = [];
  if (overBudget !== null) {
    warnings.push("OVER_BUDGET");
  }
  if (unverifiedAllergens.length > 0) {
    warnings.push("UNVERIFIED_ALLERGENS");
  }
  if (requiresExtra) {
    warnings.push("REQUIRES_EXTRA_CONFIRMATION");
  }

  return {
    restaurant: {
      restaurant_id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      is_open: restaurant.isOpen,
      open_now: true,
    },
    items,
    pricing,
    etaMinutes,
    overBudget,
    requiresExtra,
    fingerprint: buildFingerprint(deps, snapshot, profile, address),
    unverifiedAllergens,
    warnings,
  };
}

function pricingMatchesConfirmation(
  pricing: OrderPricing,
  confirmation: {
    subtotalPaise: number;
    taxPaise: number;
    deliveryFeePaise: number;
    totalPaise: number;
  },
): boolean {
  return (
    pricing.subtotalPaise === confirmation.subtotalPaise &&
    pricing.taxPaise === confirmation.taxPaise &&
    pricing.deliveryFeePaise === confirmation.deliveryFeePaise &&
    pricing.totalPaise === confirmation.totalPaise
  );
}

function addressMatchesConfirmation(
  address: UserAddressContext,
  snapshot: AddressSnapshot,
): boolean {
  return (
    address.line1 === snapshot.line1 &&
    address.city === snapshot.city &&
    address.lat === snapshot.lat &&
    address.lng === snapshot.lng
  );
}

export async function previewOrder(
  deps: CommerceDeps,
  userId: string,
  input: PreviewOrderInput = {},
): Promise<PreviewOrderResult> {
  const now = deps.clock.now();

  return deps.db.transaction(async (tx) => {
    const { profile, address } = await loadUserCommerceContext(tx, userId);
    const snapshot = await loadActiveCartSnapshot(tx, userId, true);
    if (!snapshot || snapshot.items.length === 0) {
      throw new AppError(409, "CART_EMPTY", "Your cart is empty");
    }
    if (
      snapshot.items.some(
        (item) => item.dishRestaurantId !== snapshot.cart.restaurantId,
      )
    ) {
      throw new AppError(
        409,
        "CONFIRMATION_STALE",
        "Cart items do not match the cart restaurant",
      );
    }

    if (input.max_total_rupees !== undefined) {
      const capPaise =
        input.max_total_rupees === null
          ? null
          : rupeesToPaise(input.max_total_rupees);
      const [updated] = await tx
        .update(carts)
        .set({ maxTotalPaise: capPaise, updatedAt: now })
        .where(
          and(eq(carts.id, snapshot.cart.id), eq(carts.status, "ACTIVE")),
        )
        .returning({ id: carts.id });
      if (!updated) {
        throw new AppError(
          409,
          "CONFIRMATION_STALE",
          "Cart changed while preparing the preview",
        );
      }
      snapshot.cart.maxTotalPaise = capPaise;
    }

    const evaluated = evaluateCart(deps, snapshot, profile, address, now);
    const confirmationId = randomUUID();
    const expiresAt = new Date(
      now.getTime() + deps.config.confirmationTtlSeconds * 1000,
    );

    await tx.insert(orderConfirmations).values({
      id: confirmationId,
      userId,
      cartId: snapshot.cart.id,
      restaurantId: snapshot.restaurant.id,
      cartFingerprint: evaluated.fingerprint,
      addressSnapshot: {
        line1: address.line1,
        city: address.city,
        lat: address.lat,
        lng: address.lng,
      },
      subtotalPaise: evaluated.pricing.subtotalPaise,
      taxPaise: evaluated.pricing.taxPaise,
      deliveryFeePaise: evaluated.pricing.deliveryFeePaise,
      totalPaise: evaluated.pricing.totalPaise,
      maxTotalPaise: snapshot.cart.maxTotalPaise,
      profileBudgetPaise: profile.defaultBudgetPaise,
      overBudget: evaluated.overBudget !== null,
      requiresExtraConfirmation: evaluated.requiresExtra,
      expiresAt,
      consumedAt: null,
      createdAt: now,
    });

    return {
      ok: true,
      confirmation_id: confirmationId,
      expires_at: expiresAt.toISOString(),
      restaurant: evaluated.restaurant,
      items: evaluated.items,
      pricing: pricingToRupees(evaluated.pricing),
      eta_minutes: evaluated.etaMinutes,
      max_total_rupees:
        snapshot.cart.maxTotalPaise === null
          ? null
          : paiseToRupees(snapshot.cart.maxTotalPaise),
      max_total_ok: true,
      over_budget: evaluated.overBudget,
      requires_extra_confirmation: evaluated.requiresExtra,
      unverified_allergens: evaluated.unverifiedAllergens,
      warnings: evaluated.warnings,
    };
  });
}

export async function placeOrder(
  deps: CommerceDeps,
  userId: string,
  input: PlaceOrderInput,
): Promise<PlaceOrderResult> {
  if (!UUID_PATTERN.test(input.confirmation_id)) {
    throw new AppError(
      404,
      "CONFIRMATION_INVALID",
      "Order confirmation is invalid",
    );
  }

  const now = deps.clock.now();
  const orderId = await deps.db.transaction(async (tx) => {
    const [confirmation] = await tx
      .select({
        id: orderConfirmations.id,
        cartId: orderConfirmations.cartId,
        restaurantId: orderConfirmations.restaurantId,
        cartFingerprint: orderConfirmations.cartFingerprint,
        addressSnapshot: orderConfirmations.addressSnapshot,
        subtotalPaise: orderConfirmations.subtotalPaise,
        taxPaise: orderConfirmations.taxPaise,
        deliveryFeePaise: orderConfirmations.deliveryFeePaise,
        totalPaise: orderConfirmations.totalPaise,
        maxTotalPaise: orderConfirmations.maxTotalPaise,
        profileBudgetPaise: orderConfirmations.profileBudgetPaise,
        overBudget: orderConfirmations.overBudget,
        requiresExtraConfirmation:
          orderConfirmations.requiresExtraConfirmation,
        expiresAt: orderConfirmations.expiresAt,
        consumedAt: orderConfirmations.consumedAt,
      })
      .from(orderConfirmations)
      .where(
        and(
          eq(orderConfirmations.id, input.confirmation_id),
          eq(orderConfirmations.userId, userId),
        ),
      )
      .limit(1)
      .for("update");
    if (!confirmation) {
      throw new AppError(
        404,
        "CONFIRMATION_INVALID",
        "Order confirmation is invalid",
      );
    }
    if (confirmation.consumedAt !== null) {
      throw new AppError(
        409,
        "CONFIRMATION_USED",
        "Order confirmation has already been used",
      );
    }
    if (confirmation.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(
        409,
        "CONFIRMATION_EXPIRED",
        "Order confirmation has expired",
      );
    }

    const { profile, address } = await loadUserCommerceContext(tx, userId);
    const snapshot = await loadActiveCartSnapshot(tx, userId, true);
    if (!snapshot || snapshot.items.length === 0) {
      throw new AppError(
        409,
        "CONFIRMATION_STALE",
        "Your cart changed; please preview again",
      );
    }
    if (
      snapshot.cart.id !== confirmation.cartId ||
      snapshot.restaurant.id !== confirmation.restaurantId ||
      snapshot.items.some(
        (item) => item.dishRestaurantId !== snapshot.cart.restaurantId,
      )
    ) {
      throw new AppError(
        409,
        "CONFIRMATION_STALE",
        "Your cart changed; please preview again",
      );
    }

    const currentFingerprint = buildFingerprint(
      deps,
      snapshot,
      profile,
      address,
    );
    if (currentFingerprint !== confirmation.cartFingerprint) {
      throw new AppError(
        409,
        "CONFIRMATION_STALE",
        "Your cart or profile changed; please preview again",
      );
    }

    const evaluated = evaluateCart(deps, snapshot, profile, address, now);
    if (
      evaluated.fingerprint !== confirmation.cartFingerprint ||
      !pricingMatchesConfirmation(evaluated.pricing, confirmation) ||
      confirmation.maxTotalPaise !== snapshot.cart.maxTotalPaise ||
      confirmation.profileBudgetPaise !== profile.defaultBudgetPaise ||
      confirmation.overBudget !== (evaluated.overBudget !== null) ||
      confirmation.requiresExtraConfirmation !== evaluated.requiresExtra ||
      !addressMatchesConfirmation(address, confirmation.addressSnapshot)
    ) {
      throw new AppError(
        409,
        "CONFIRMATION_STALE",
        "Your cart or profile changed; please preview again",
      );
    }

    const missingAcknowledgements: string[] = [];
    if (
      evaluated.requiresExtra &&
      input.extra_confirmation !== true
    ) {
      missingAcknowledgements.push("extra_confirmation");
    }
    if (
      evaluated.overBudget !== null &&
      input.over_budget_acknowledged !== true
    ) {
      missingAcknowledgements.push("over_budget_acknowledged");
    }
    if (missingAcknowledgements.length > 0) {
      const details = {
        total_rupees: paiseToRupees(evaluated.pricing.totalPaise),
        ...(evaluated.overBudget === null
          ? {}
          : { over_budget: evaluated.overBudget }),
        missing_acknowledgements: missingAcknowledgements,
      };
      if (evaluated.requiresExtra && input.extra_confirmation !== true) {
        throw new AppError(
          409,
          "EXTRA_CONFIRMATION_REQUIRED",
          "Orders above Rs 2000 require extra confirmation",
          details,
        );
      }
      throw new AppError(
        409,
        "OVER_BUDGET_ACKNOWLEDGEMENT_REQUIRED",
        "This order exceeds the profile budget and requires acknowledgement",
        details,
      );
    }

    const [consumed] = await tx
      .update(orderConfirmations)
      .set({ consumedAt: now })
      .where(
        and(
          eq(orderConfirmations.id, confirmation.id),
          eq(orderConfirmations.userId, userId),
          isNull(orderConfirmations.consumedAt),
        ),
      )
      .returning({ id: orderConfirmations.id });
    if (!consumed) {
      throw new AppError(
        409,
        "CONFIRMATION_USED",
        "Order confirmation has already been used",
      );
    }

    const [order] = await tx
      .insert(orders)
      .values({
        userId,
        restaurantId: snapshot.restaurant.id,
        confirmationId: confirmation.id,
        status: "PLACED",
        subtotalPaise: evaluated.pricing.subtotalPaise,
        taxPaise: evaluated.pricing.taxPaise,
        deliveryFeePaise: evaluated.pricing.deliveryFeePaise,
        totalPaise: evaluated.pricing.totalPaise,
        overBudget: evaluated.overBudget !== null,
        overBudgetAcknowledged: input.over_budget_acknowledged === true,
        extraConfirmation: input.extra_confirmation === true,
        addressLine1: address.line1,
        addressCity: address.city,
        addressLat: address.lat,
        addressLng: address.lng,
        etaMinutes: evaluated.etaMinutes,
        placedAt: now,
        nextTransitionAt: nextTransitionAtForStatus(
          now,
          "PLACED",
          deps.config.simulator,
        ),
      })
      .returning({ id: orders.id });
    if (!order) {
      throw new Error("Failed to create order");
    }

    await tx.insert(orderItems).values(
      snapshot.items.map((item) => ({
        orderId: order.id,
        dishId: item.dishId,
        nameSnapshot: item.dishName,
        quantity: item.quantity,
        unitPricePaise: item.pricePaise,
        lineTotalPaise: item.pricePaise * item.quantity,
        vegTypeSnapshot: item.vegType,
        jainFriendlySnapshot: item.jainFriendly,
        allergensSnapshot: item.allergens,
      })),
    );

    await tx.insert(orderEvents).values({
      orderId: order.id,
      fromStatus: null,
      toStatus: "PLACED",
      createdAt: now,
    });

    const [checkedOut] = await tx
      .update(carts)
      .set({ status: "CHECKED_OUT", updatedAt: now })
      .where(
        and(eq(carts.id, snapshot.cart.id), eq(carts.status, "ACTIVE")),
      )
      .returning({ id: carts.id });
    if (!checkedOut) {
      throw new AppError(
        409,
        "CONFIRMATION_STALE",
        "Your cart changed; please preview again",
      );
    }

    return order.id;
  });

  const [order] = await loadOrderDetails(deps, userId, orderId);
  if (!order) {
    throw new Error("Failed to load created order");
  }
  return {
    ok: true,
    order,
    confirmation_consumed: true,
  };
}
