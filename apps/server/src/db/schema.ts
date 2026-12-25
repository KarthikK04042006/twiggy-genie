import type { City, Diet } from "@twiggy/shared";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
};

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash"),
  name: text("name"),
  ...timestamps,
});

export const profiles = pgTable("profiles", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  diet: text("diet").$type<Diet>().notNull(),
  allergens: text("allergens")
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  defaultBudgetPaise: integer("default_budget_paise").notNull(),
  ...timestamps,
});

export const addresses = pgTable(
  "addresses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull().default("default"),
    line1: text("line1").notNull(),
    city: text("city").$type<City>().notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    isDefault: boolean("is_default").notNull().default(true),
    ...timestamps,
  },
  (table) => [index("addresses_user_id_idx").on(table.userId)],
);

export const authTokens = pgTable(
  "auth_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    kind: text("kind").$type<"rest" | "eval">().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" }),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [index("auth_tokens_user_id_idx").on(table.userId)],
);

export const cityDefaults = pgTable("city_defaults", {
  city: text("city").primaryKey().$type<City>(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
});

export type VegType = "veg" | "egg" | "nonveg";
export type CartStatus = "ACTIVE" | "CHECKED_OUT" | "ABANDONED";
export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface AddressSnapshot {
  line1: string;
  city: City;
  lat: number;
  lng: number;
}

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city").$type<City>().notNull(),
    cuisine: text("cuisine").notNull(),
    descriptionUntrusted: text("description_untrusted").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: numeric("rating", { precision: 2, scale: 1 }).notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: smallint("price_band").notNull(),
  },
  (table) => [
    index("restaurants_city_idx").on(table.city),
    index("restaurants_cuisine_idx").on(table.cuisine),
    check(
      "restaurants_price_band_check",
      sql`${table.priceBand} between 1 and 4`,
    ),
    check("restaurants_rating_check", sql`${table.rating} between 0 and 5`),
  ],
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    name: text("name").notNull(),
    vegType: text("veg_type").$type<VegType>().notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: smallint("spice_level").notNull(),
    allergens: text("allergens")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    pricePaise: integer("price_paise").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: numeric("rating", { precision: 2, scale: 1 }).notNull(),
  },
  (table) => [
    index("dishes_restaurant_id_idx").on(table.restaurantId),
    index("dishes_name_idx").on(table.name),
    check(
      "dishes_veg_type_check",
      sql`${table.vegType} in ('veg', 'egg', 'nonveg')`,
    ),
    check(
      "dishes_spice_level_check",
      sql`${table.spiceLevel} between 0 and 5`,
    ),
    check("dishes_price_paise_check", sql`${table.pricePaise} > 0`),
    check("dishes_prep_minutes_check", sql`${table.prepMinutes} > 0`),
    check("dishes_rating_check", sql`${table.rating} between 0 and 5`),
    check(
      "dishes_jain_veg_check",
      sql`not ${table.jainFriendly} or ${table.vegType} = 'veg'`,
    ),
    check(
      "dishes_allergens_check",
      sql`${table.allergens} <@ array['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']::text[]`,
    ),
  ],
);

export const carts = pgTable(
  "carts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    status: text("status").$type<CartStatus>().notNull().default("ACTIVE"),
    maxTotalPaise: integer("max_total_paise"),
    sessionAllergens: text("session_allergens")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    ...timestamps,
  },
  (table) => [
    index("carts_user_id_idx").on(table.userId),
    index("carts_restaurant_id_idx").on(table.restaurantId),
    uniqueIndex("carts_active_user_unique_idx")
      .on(table.userId)
      .where(sql`${table.status} = 'ACTIVE'`),
    check(
      "carts_status_check",
      sql`${table.status} in ('ACTIVE', 'CHECKED_OUT', 'ABANDONED')`,
    ),
    check(
      "carts_max_total_paise_check",
      sql`${table.maxTotalPaise} is null or ${table.maxTotalPaise} >= 0`,
    ),
  ],
);

export const cartItems = pgTable(
  "cart_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    cartId: uuid("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("cart_items_cart_dish_unique_idx").on(
      table.cartId,
      table.dishId,
    ),
    check(
      "cart_items_quantity_check",
      sql`${table.quantity} between 1 and 20`,
    ),
  ],
);

export const orderConfirmations = pgTable(
  "order_confirmations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    cartId: uuid("cart_id")
      .notNull()
      .references(() => carts.id),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    cartFingerprint: text("cart_fingerprint").notNull(),
    addressSnapshot: jsonb("address_snapshot")
      .$type<AddressSnapshot>()
      .notNull(),
    subtotalPaise: integer("subtotal_paise").notNull(),
    taxPaise: integer("tax_paise").notNull(),
    deliveryFeePaise: integer("delivery_fee_paise").notNull(),
    totalPaise: integer("total_paise").notNull(),
    maxTotalPaise: integer("max_total_paise"),
    profileBudgetPaise: integer("profile_budget_paise").notNull(),
    overBudget: boolean("over_budget").notNull(),
    requiresExtraConfirmation: boolean("requires_extra_confirmation").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" })
      .notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("order_confirmations_user_id_idx").on(table.userId),
    index("order_confirmations_cart_id_idx").on(table.cartId),
    check(
      "order_confirmations_money_check",
      sql`${table.subtotalPaise} >= 0 and ${table.taxPaise} >= 0 and ${table.deliveryFeePaise} >= 0 and ${table.totalPaise} >= 0 and ${table.profileBudgetPaise} > 0 and (${table.maxTotalPaise} is null or ${table.maxTotalPaise} >= 0)`,
    ),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    confirmationId: uuid("confirmation_id")
      .notNull()
      .unique()
      .references(() => orderConfirmations.id),
    status: text("status").$type<OrderStatus>().notNull().default("PLACED"),
    subtotalPaise: integer("subtotal_paise").notNull(),
    taxPaise: integer("tax_paise").notNull(),
    deliveryFeePaise: integer("delivery_fee_paise").notNull(),
    totalPaise: integer("total_paise").notNull(),
    overBudget: boolean("over_budget").notNull().default(false),
    overBudgetAcknowledged: boolean("over_budget_acknowledged")
      .notNull()
      .default(false),
    extraConfirmation: boolean("extra_confirmation").notNull().default(false),
    addressLine1: text("address_line1").notNull(),
    addressCity: text("address_city").notNull(),
    addressLat: doublePrecision("address_lat").notNull(),
    addressLng: doublePrecision("address_lng").notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true, mode: "date" }),
    preparingAt: timestamp("preparing_at", {
      withTimezone: true,
      mode: "date",
    }),
    outForDeliveryAt: timestamp("out_for_delivery_at", {
      withTimezone: true,
      mode: "date",
    }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true, mode: "date" }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true, mode: "date" }),
    cancellationReason: text("cancellation_reason"),
    nextTransitionAt: timestamp("next_transition_at", {
      withTimezone: true,
      mode: "date",
    }),
  },
  (table) => [
    index("orders_user_id_idx").on(table.userId),
    index("orders_restaurant_id_idx").on(table.restaurantId),
    index("orders_status_idx").on(table.status),
    check(
      "orders_status_check",
      sql`${table.status} in ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')`,
    ),
    check(
      "orders_money_check",
      sql`${table.subtotalPaise} >= 0 and ${table.taxPaise} >= 0 and ${table.deliveryFeePaise} >= 0 and ${table.totalPaise} >= 0`,
    ),
    check("orders_eta_minutes_check", sql`${table.etaMinutes} >= 0`),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    nameSnapshot: text("name_snapshot").notNull(),
    quantity: integer("quantity").notNull(),
    unitPricePaise: integer("unit_price_paise").notNull(),
    lineTotalPaise: integer("line_total_paise").notNull(),
    vegTypeSnapshot: text("veg_type_snapshot").$type<VegType>().notNull(),
    jainFriendlySnapshot: boolean("jain_friendly_snapshot").notNull(),
    allergensSnapshot: text("allergens_snapshot")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (table) => [
    index("order_items_order_id_idx").on(table.orderId),
    index("order_items_dish_id_idx").on(table.dishId),
    check(
      "order_items_quantity_check",
      sql`${table.quantity} between 1 and 20`,
    ),
    check(
      "order_items_money_check",
      sql`${table.unitPricePaise} >= 0 and ${table.lineTotalPaise} >= 0`,
    ),
  ],
);

export const orderEvents = pgTable(
  "order_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    fromStatus: text("from_status").$type<OrderStatus>(),
    toStatus: text("to_status").$type<OrderStatus>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("order_events_order_id_idx").on(table.orderId),
    check(
      "order_events_status_check",
      sql`(${table.fromStatus} is null or ${table.fromStatus} in ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')) and ${table.toStatus} in ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')`,
    ),
  ],
);
