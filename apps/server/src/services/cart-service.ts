import type {
  AddCartItemInput,
  City,
  UpdateCartItemInput,
  VegType,
} from "@twiggy/shared";
import { and, asc, eq } from "drizzle-orm";
import type { AppDatabase } from "../db/client.js";
import {
  cartItems,
  carts,
  dishes,
  restaurants,
  type CartStatus,
} from "../db/schema.js";
import { evaluateDishForUser, normalizeAllergens } from "../domain/diet.js";
import { isRestaurantOpen } from "../domain/hours.js";
import {
  calculatePricing,
  getOverBudgetWarning,
  isWithinMaxTotal,
  paiseToRupees,
  pricingToRupees,
  requiresExtraConfirmation,
} from "../domain/pricing.js";
import { AppError } from "../http/errors.js";
import {
  loadUserCommerceContext,
  type CommerceDeps,
} from "./commerce-context.js";

export interface CartRestaurantView {
  restaurant_id: string;
  name: string;
  city: City;
  cuisine: string;
  is_open: boolean;
  open_now: boolean;
}

export interface CartItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price_rupees: number;
  line_total_rupees: number;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: string[];
  unverified_allergens: string[];
}

export interface CartView {
  cart_id: string | null;
  empty: boolean;
  restaurant: CartRestaurantView | null;
  items: CartItemView[];
  pricing: {
    subtotal_rupees: number;
    tax_rupees: number;
    delivery_fee_rupees: number;
    total_rupees: number;
  } | null;
  max_total_rupees: number | null;
  max_total_ok: boolean;
  over_budget: {
    budget_rupees: number;
    total_rupees: number;
    difference_rupees: number;
  } | null;
  requires_extra_confirmation_if_placed: boolean;
  warnings: string[];
}

interface ActiveCartRow {
  id: string;
  userId: string;
  restaurantId: string;
  status: CartStatus;
  maxTotalPaise: number | null;
}

interface DishWithRestaurantRow {
  dishId: string;
  dishName: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: string[];
  restaurantId: string;
  restaurantCity: City;
  restaurantCuisine: string;
  restaurantOpenHours: string;
  restaurantIsOpen: boolean;
}

function emptyCartView(): CartView {
  return {
    cart_id: null,
    empty: true,
    restaurant: null,
    items: [],
    pricing: null,
    max_total_rupees: null,
    max_total_ok: true,
    over_budget: null,
    requires_extra_confirmation_if_placed: false,
    warnings: [],
  };
}

function capToPaise(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100);
}

async function loadActiveCart(
  db: AppDatabase,
  userId: string,
): Promise<ActiveCartRow | null> {
  const [cart] = await db
    .select({
      id: carts.id,
      userId: carts.userId,
      restaurantId: carts.restaurantId,
      status: carts.status,
      maxTotalPaise: carts.maxTotalPaise,
    })
    .from(carts)
    .where(and(eq(carts.userId, userId), eq(carts.status, "ACTIVE")))
    .limit(1);
  return cart ?? null;
}

export async function getCartView(
  deps: CommerceDeps,
  userId: string,
): Promise<CartView> {
  const { profile } = await loadUserCommerceContext(deps.db, userId);
  const cart = await loadActiveCart(deps.db, userId);
  if (!cart) {
    return emptyCartView();
  }

  const [restaurant] = await deps.db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      city: restaurants.city,
      cuisine: restaurants.cuisine,
      openHours: restaurants.openHours,
      isOpen: restaurants.isOpen,
    })
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurantId))
    .limit(1);
  if (!restaurant) {
    throw new AppError(404, "NOT_FOUND", "Cart restaurant was not found");
  }

  const itemRows = await deps.db
    .select({
      dishId: cartItems.dishId,
      quantity: cartItems.quantity,
      name: dishes.name,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      allergens: dishes.allergens,
      pricePaise: dishes.pricePaise,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id))
    .orderBy(asc(cartItems.createdAt), asc(cartItems.dishId));

  const now = deps.clock.now();
  const openNow = isRestaurantOpen(
    { isOpen: restaurant.isOpen, openHours: restaurant.openHours },
    now,
  );
  const warnings = new Set<string>();
  if (!openNow) {
    warnings.add("RESTAURANT_CLOSED");
  }

  const unverified = new Set<string>();
  let guardrailBlocked = false;
  const items: CartItemView[] = itemRows.map((item) => {
    const guardrail = evaluateDishForUser(
      {
        name: item.name,
        vegType: item.vegType,
        jainFriendly: item.jainFriendly,
        allergens: item.allergens,
      },
      profile,
      { cuisine: restaurant.cuisine },
    );
    if (!guardrail.allowed) {
      guardrailBlocked = true;
    }
    for (const allergen of guardrail.unverified_allergens) {
      unverified.add(allergen);
    }
    return {
      dish_id: item.dishId,
      name: item.name,
      quantity: item.quantity,
      unit_price_rupees: paiseToRupees(item.pricePaise),
      line_total_rupees: paiseToRupees(item.pricePaise * item.quantity),
      veg_type: item.vegType,
      jain_friendly: item.jainFriendly,
      allergens: item.allergens,
      unverified_allergens: guardrail.unverified_allergens,
    };
  });
  if (guardrailBlocked) {
    warnings.add("GUARDRAIL_VIOLATION");
  }
  if (unverified.size > 0) {
    warnings.add("UNVERIFIED_ALLERGENS");
  }

  const restaurantView: CartRestaurantView = {
    restaurant_id: restaurant.id,
    name: restaurant.name,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    is_open: restaurant.isOpen,
    open_now: openNow,
  };

  if (itemRows.length === 0) {
    return {
      cart_id: cart.id,
      empty: true,
      restaurant: restaurantView,
      items: [],
      pricing: null,
      max_total_rupees:
        cart.maxTotalPaise === null ? null : paiseToRupees(cart.maxTotalPaise),
      max_total_ok: true,
      over_budget: null,
      requires_extra_confirmation_if_placed: false,
      warnings: [...warnings],
    };
  }

  const pricing = calculatePricing(
    itemRows.map((item) => ({
      pricePaise: item.pricePaise,
      quantity: item.quantity,
    })),
    deps.config.pricing,
  );
  const maxTotalOk = isWithinMaxTotal(pricing.totalPaise, cart.maxTotalPaise);
  if (!maxTotalOk) {
    warnings.add("MAX_TOTAL_EXCEEDED");
  }
  const overBudget = getOverBudgetWarning(
    pricing.totalPaise,
    profile.defaultBudgetPaise,
  );
  if (overBudget) {
    warnings.add("OVER_BUDGET");
  }
  const needsExtra = requiresExtraConfirmation(pricing.totalPaise);

  return {
    cart_id: cart.id,
    empty: false,
    restaurant: restaurantView,
    items,
    pricing: pricingToRupees(pricing),
    max_total_rupees:
      cart.maxTotalPaise === null ? null : paiseToRupees(cart.maxTotalPaise),
    max_total_ok: maxTotalOk,
    over_budget: overBudget,
    requires_extra_confirmation_if_placed: needsExtra,
    warnings: [...warnings],
  };
}

async function loadDishWithRestaurant(
  db: AppDatabase,
  dishId: string,
): Promise<DishWithRestaurantRow> {
  const [row] = await db
    .select({
      dishId: dishes.id,
      dishName: dishes.name,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      allergens: dishes.allergens,
      restaurantId: restaurants.id,
      restaurantCity: restaurants.city,
      restaurantCuisine: restaurants.cuisine,
      restaurantOpenHours: restaurants.openHours,
      restaurantIsOpen: restaurants.isOpen,
    })
    .from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(eq(dishes.id, dishId))
    .limit(1);
  if (!row) {
    throw new AppError(404, "NOT_FOUND", "Dish was not found");
  }
  return row;
}

export async function addCartItem(
  deps: CommerceDeps,
  userId: string,
  input: AddCartItemInput,
): Promise<CartView> {
  const dish = await loadDishWithRestaurant(deps.db, input.dish_id);
  const now = deps.clock.now();

  if (
    !isRestaurantOpen(
      {
        isOpen: dish.restaurantIsOpen,
        openHours: dish.restaurantOpenHours,
      },
      now,
    )
  ) {
    throw new AppError(
      409,
      "RESTAURANT_CLOSED",
      "This restaurant is currently closed",
    );
  }

  const requestedSessionAllergens = normalizeAllergens(
    input.session_allergens ?? [],
  );

  await deps.db.transaction(async (tx) => {
    const [activeCart] = await tx
      .select({
        id: carts.id,
        restaurantId: carts.restaurantId,
        maxTotalPaise: carts.maxTotalPaise,
        sessionAllergens: carts.sessionAllergens,
      })
      .from(carts)
      .where(and(eq(carts.userId, userId), eq(carts.status, "ACTIVE")))
      .limit(1)
      .for("update");

    const { profile, address } = await loadUserCommerceContext(tx, userId);
    if (dish.restaurantCity !== address.city) {
      throw new AppError(
        409,
        "CROSS_CITY_NOT_ALLOWED",
        `Cannot order from a restaurant in ${dish.restaurantCity} when your delivery address is in ${address.city}`,
        {
          restaurant_city: dish.restaurantCity,
          user_city: address.city,
        },
      );
    }
    const mergedSessionAllergens = normalizeAllergens([
      ...(activeCart?.sessionAllergens ?? []),
      ...requestedSessionAllergens,
    ]);
    const effectiveProfile = {
      ...profile,
      allergens: normalizeAllergens([
        ...profile.allergens,
        ...mergedSessionAllergens,
      ]),
    };

    const guardrail = evaluateDishForUser(
      {
        name: dish.dishName,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
        allergens: dish.allergens,
      },
      effectiveProfile,
      { cuisine: dish.restaurantCuisine },
    );
    if (!guardrail.allowed) {
      throw new AppError(
        422,
        "GUARDRAIL_VIOLATION",
        "This dish is not allowed for the user's profile",
        {
          dish_id: dish.dishId,
          blocked_reasons: guardrail.blocked_reasons,
        },
      );
    }

    if (
      requestedSessionAllergens.length > 0 &&
      activeCart &&
      activeCart.restaurantId === dish.restaurantId
    ) {
      const existingItems = await tx
        .select({
          dishId: dishes.id,
          dishName: dishes.name,
          vegType: dishes.vegType,
          jainFriendly: dishes.jainFriendly,
          allergens: dishes.allergens,
        })
        .from(cartItems)
        .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
        .where(eq(cartItems.cartId, activeCart.id));
      const blockedItems = existingItems
        .map((item) => ({
          dish_id: item.dishId,
          guardrail: evaluateDishForUser(
            {
              name: item.dishName,
              vegType: item.vegType,
              jainFriendly: item.jainFriendly,
              allergens: item.allergens,
            },
            effectiveProfile,
            { cuisine: dish.restaurantCuisine },
          ),
        }))
        .filter((entry) => !entry.guardrail.allowed)
        .map((entry) => ({
          dish_id: entry.dish_id,
          blocked_reasons: entry.guardrail.blocked_reasons,
        }));
      if (blockedItems.length > 0) {
        throw new AppError(
          422,
          "GUARDRAIL_VIOLATION",
          "Existing cart items are not allowed with the added session allergen exclusions",
          { items: blockedItems },
        );
      }
    }

    let cartId: string;
    if (activeCart && activeCart.restaurantId !== dish.restaurantId) {
      if (!input.replace_cart) {
        throw new AppError(
          409,
          "CART_RESTAURANT_MISMATCH",
          "Your active cart belongs to another restaurant",
          { active_restaurant_id: activeCart.restaurantId },
        );
      }
      await tx
        .update(carts)
        .set({ status: "ABANDONED", updatedAt: now })
        .where(and(eq(carts.id, activeCart.id), eq(carts.status, "ACTIVE")));
      const [created] = await tx
        .insert(carts)
        .values({
          userId,
          restaurantId: dish.restaurantId,
          status: "ACTIVE",
          maxTotalPaise:
            input.max_total_rupees === undefined
              ? null
              : capToPaise(input.max_total_rupees),
          sessionAllergens: mergedSessionAllergens,
          updatedAt: now,
        })
        .returning({ id: carts.id });
      if (!created) {
        throw new Error("Failed to create cart");
      }
      cartId = created.id;
    } else if (activeCart) {
      const nextMaxTotal =
        input.max_total_rupees === undefined
          ? activeCart.maxTotalPaise
          : capToPaise(input.max_total_rupees);
      await tx
        .update(carts)
        .set({
          maxTotalPaise: nextMaxTotal,
          sessionAllergens: mergedSessionAllergens,
          updatedAt: now,
        })
        .where(and(eq(carts.id, activeCart.id), eq(carts.status, "ACTIVE")));
      cartId = activeCart.id;
    } else {
      const [created] = await tx
        .insert(carts)
        .values({
          userId,
          restaurantId: dish.restaurantId,
          status: "ACTIVE",
          maxTotalPaise:
            input.max_total_rupees === undefined
              ? null
              : capToPaise(input.max_total_rupees),
          sessionAllergens: mergedSessionAllergens,
          updatedAt: now,
        })
        .returning({ id: carts.id });
      if (!created) {
        throw new Error("Failed to create cart");
      }
      cartId = created.id;
    }

    const [existingItem] = await tx
      .select({ id: cartItems.id, quantity: cartItems.quantity })
      .from(cartItems)
      .where(
        and(eq(cartItems.cartId, cartId), eq(cartItems.dishId, dish.dishId)),
      )
      .limit(1);

    if (existingItem) {
      const nextQuantity =
        input.mode === "set"
          ? input.quantity
          : existingItem.quantity + input.quantity;
      if (nextQuantity > 20) {
        throw new AppError(
          409,
          "QUANTITY_LIMIT_EXCEEDED",
          "Cart item quantity cannot exceed 20",
          { current_quantity: existingItem.quantity, requested: input.quantity },
        );
      }
      await tx
        .update(cartItems)
        .set({ quantity: nextQuantity, updatedAt: now })
        .where(eq(cartItems.id, existingItem.id));
    } else {
      await tx.insert(cartItems).values({
        cartId,
        dishId: dish.dishId,
        quantity: input.quantity,
        updatedAt: now,
      });
    }

    await tx
      .update(carts)
      .set({ updatedAt: now })
      .where(eq(carts.id, cartId));
  });

  return getCartView(deps, userId);
}

export async function updateCartItemQuantity(
  deps: CommerceDeps,
  userId: string,
  dishId: string,
  input: UpdateCartItemInput,
): Promise<CartView> {
  const now = deps.clock.now();
  await deps.db.transaction(async (tx) => {
    const [cart] = await tx
      .select({ id: carts.id })
      .from(carts)
      .where(and(eq(carts.userId, userId), eq(carts.status, "ACTIVE")))
      .limit(1)
      .for("update");
    if (!cart) {
      throw new AppError(404, "NOT_FOUND", "Active cart was not found");
    }
    const [item] = await tx
      .select({ id: cartItems.id })
      .from(cartItems)
      .where(
        and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)),
      )
      .limit(1);
    if (!item) {
      throw new AppError(404, "NOT_FOUND", "Cart item was not found");
    }
    await tx
      .update(cartItems)
      .set({ quantity: input.quantity, updatedAt: now })
      .where(eq(cartItems.id, item.id));
    await tx
      .update(carts)
      .set({ updatedAt: now })
      .where(eq(carts.id, cart.id));
  });
  return getCartView(deps, userId);
}

export async function removeCartItem(
  deps: CommerceDeps,
  userId: string,
  dishId: string,
): Promise<CartView> {
  const now = deps.clock.now();
  await deps.db.transaction(async (tx) => {
    const [cart] = await tx
      .select({ id: carts.id })
      .from(carts)
      .where(and(eq(carts.userId, userId), eq(carts.status, "ACTIVE")))
      .limit(1)
      .for("update");
    if (!cart) {
      throw new AppError(404, "NOT_FOUND", "Active cart was not found");
    }
    const [item] = await tx
      .select({ id: cartItems.id })
      .from(cartItems)
      .where(
        and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)),
      )
      .limit(1);
    if (!item) {
      throw new AppError(404, "NOT_FOUND", "Cart item was not found");
    }
    await tx.delete(cartItems).where(eq(cartItems.id, item.id));
    const remaining = await tx
      .select({ id: cartItems.id })
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id));
    if (remaining.length === 0) {
      await tx
        .update(carts)
        .set({ status: "ABANDONED", updatedAt: now })
        .where(and(eq(carts.id, cart.id), eq(carts.status, "ACTIVE")));
    } else {
      await tx
        .update(carts)
        .set({ updatedAt: now })
        .where(eq(carts.id, cart.id));
    }
  });
  return getCartView(deps, userId);
}

export async function abandonActiveCart(
  deps: CommerceDeps,
  userId: string,
): Promise<{ ok: true; abandoned: boolean }> {
  const now = deps.clock.now();
  return deps.db.transaction(async (tx) => {
    const [cart] = await tx
      .select({ id: carts.id })
      .from(carts)
      .where(and(eq(carts.userId, userId), eq(carts.status, "ACTIVE")))
      .limit(1)
      .for("update");
    if (!cart) {
      return { ok: true, abandoned: false };
    }
    await tx
      .update(carts)
      .set({ status: "ABANDONED", updatedAt: now })
      .where(and(eq(carts.id, cart.id), eq(carts.status, "ACTIVE")));
    return { ok: true, abandoned: true };
  });
}
