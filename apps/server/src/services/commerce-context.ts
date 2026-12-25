import type { City, Diet } from "@twiggy/shared";
import { and, eq } from "drizzle-orm";
import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { AppConfig } from "../config/env.js";
import type { AppDatabase } from "../db/client.js";
import type * as schema from "../db/schema.js";
import { addresses, carts, profiles } from "../db/schema.js";
import type { Clock } from "../domain/clock.js";
import { normalizeAllergens } from "../domain/diet.js";
import { AppError } from "../http/errors.js";

export type CommerceDb = PgDatabase<NodePgQueryResultHKT, typeof schema>;

export interface CommerceDeps {
  db: AppDatabase;
  config: AppConfig;
  clock: Clock;
}

export interface UserProfileContext {
  diet: Diet;
  allergens: string[];
  defaultBudgetPaise: number;
}

export interface UserAddressContext {
  id: string;
  label: string;
  line1: string;
  city: City;
  lat: number;
  lng: number;
  isDefault: boolean;
}

export interface UserCommerceContext {
  profile: UserProfileContext;
  address: UserAddressContext;
}

export async function loadUserCommerceContext(
  db: CommerceDb,
  userId: string,
): Promise<UserCommerceContext> {
  const [profileRow] = await db
    .select({
      diet: profiles.diet,
      allergens: profiles.allergens,
      defaultBudgetPaise: profiles.defaultBudgetPaise,
    })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);

  const [addressRow] = await db
    .select({
      id: addresses.id,
      label: addresses.label,
      line1: addresses.line1,
      city: addresses.city,
      lat: addresses.lat,
      lng: addresses.lng,
      isDefault: addresses.isDefault,
    })
    .from(addresses)
    .where(and(eq(addresses.userId, userId), eq(addresses.isDefault, true)))
    .limit(1);

  if (!profileRow || !addressRow) {
    throw new AppError(404, "PROFILE_NOT_FOUND", "Profile was not found");
  }

  const [activeCart] = await db
    .select({ sessionAllergens: carts.sessionAllergens })
    .from(carts)
    .where(and(eq(carts.userId, userId), eq(carts.status, "ACTIVE")))
    .limit(1);

  return {
    profile: {
      diet: profileRow.diet,
      allergens: normalizeAllergens([
        ...profileRow.allergens,
        ...(activeCart?.sessionAllergens ?? []),
      ]),
      defaultBudgetPaise: profileRow.defaultBudgetPaise,
    },
    address: addressRow,
  };
}
