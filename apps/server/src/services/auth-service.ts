import { randomUUID } from "node:crypto";
import {
  CITY_DEFAULTS,
  DEFAULT_BUDGET_RUPEES,
  type City,
  type Diet,
  type EvalTokenInput,
  type LoginInput,
  type ProfileUpdateInput,
  type SignupInput,
} from "@twiggy/shared";
import { and, eq } from "drizzle-orm";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { generateOpaqueToken, hashOpaqueToken } from "../auth/tokens.js";
import type { AppDatabase } from "../db/client.js";
import { addresses, authTokens, profiles, users } from "../db/schema.js";
import { AppError } from "../http/errors.js";

export interface UserView {
  id: string;
  email: string;
  name: string | null;
  created_at: string;
}

export interface ProfileView {
  diet: Diet;
  allergens: string[];
  default_budget_rupees: number;
}

export interface AddressView {
  id: string;
  label: string;
  line1: string;
  city: City;
  lat: number;
  lng: number;
  is_default: boolean;
}

export interface MeResponse {
  user: UserView;
  profile: ProfileView;
  address: AddressView;
}

export interface AuthResponse extends MeResponse {
  token: string;
}

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date;
}

interface ProfileRow {
  userId: string;
  diet: Diet;
  allergens: string[];
  defaultBudgetPaise: number;
}

interface AddressRow {
  id: string;
  userId: string;
  label: string;
  line1: string;
  city: City;
  lat: number;
  lng: number;
  isDefault: boolean;
}

function toUserView(row: UserRow): UserView {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    created_at: row.createdAt.toISOString(),
  };
}

function toProfileView(row: ProfileRow): ProfileView {
  return {
    diet: row.diet,
    allergens: row.allergens,
    default_budget_rupees: row.defaultBudgetPaise / 100,
  };
}

function toAddressView(row: AddressRow): AddressView {
  return {
    id: row.id,
    label: row.label,
    line1: row.line1,
    city: row.city,
    lat: row.lat,
    lng: row.lng,
    is_default: row.isDefault,
  };
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as { code?: unknown; cause?: unknown };
  if (candidate.code === "23505") {
    return true;
  }
  return candidate.cause !== undefined && isUniqueViolation(candidate.cause);
}

export async function getMeView(
  db: AppDatabase,
  userId: string,
): Promise<MeResponse> {
  const [userRow] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  const [profileRow] = await db
    .select({
      userId: profiles.userId,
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
      userId: addresses.userId,
      label: addresses.label,
      line1: addresses.line1,
      city: addresses.city,
      lat: addresses.lat,
      lng: addresses.lng,
      isDefault: addresses.isDefault,
    })
    .from(addresses)
    .where(
      and(eq(addresses.userId, userId), eq(addresses.isDefault, true)),
    )
    .limit(1);

  if (!userRow || !profileRow || !addressRow) {
    throw new AppError(404, "PROFILE_NOT_FOUND", "Profile was not found");
  }

  return {
    user: toUserView(userRow),
    profile: toProfileView(profileRow),
    address: toAddressView(addressRow),
  };
}

export async function signup(
  db: AppDatabase,
  tokenPepper: string,
  input: SignupInput,
): Promise<AuthResponse> {
  const passwordHash = await hashPassword(input.password);
  const token = generateOpaqueToken();
  const tokenHash = hashOpaqueToken(token, tokenPepper);
  const coords = CITY_DEFAULTS[input.address.city];
  const lat = input.address.lat ?? coords.lat;
  const lng = input.address.lng ?? coords.lng;
  const budgetRupees = input.budget ?? DEFAULT_BUDGET_RUPEES;

  try {
    return await db.transaction(async (tx) => {
      const [userRow] = await tx
        .insert(users)
        .values({
          email: input.email,
          passwordHash,
          name: input.name ?? null,
        })
        .returning({
          id: users.id,
          email: users.email,
          name: users.name,
          createdAt: users.createdAt,
        });

      if (!userRow) {
        throw new Error("Failed to create user");
      }

      const [profileRow] = await tx
        .insert(profiles)
        .values({
          userId: userRow.id,
          diet: input.diet,
          allergens: input.allergens,
          defaultBudgetPaise: budgetRupees * 100,
        })
        .returning({
          userId: profiles.userId,
          diet: profiles.diet,
          allergens: profiles.allergens,
          defaultBudgetPaise: profiles.defaultBudgetPaise,
        });

      const [addressRow] = await tx
        .insert(addresses)
        .values({
          userId: userRow.id,
          label: "default",
          line1: input.address.line1,
          city: input.address.city,
          lat,
          lng,
          isDefault: true,
        })
        .returning({
          id: addresses.id,
          userId: addresses.userId,
          label: addresses.label,
          line1: addresses.line1,
          city: addresses.city,
          lat: addresses.lat,
          lng: addresses.lng,
          isDefault: addresses.isDefault,
        });

      await tx.insert(authTokens).values({
        userId: userRow.id,
        tokenHash,
        kind: "rest",
      });

      if (!profileRow || !addressRow) {
        throw new Error("Failed to create profile");
      }

      return {
        token,
        user: toUserView(userRow),
        profile: toProfileView(profileRow),
        address: toAddressView(addressRow),
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError(
        409,
        "EMAIL_TAKEN",
        "An account with this email already exists",
      );
    }
    throw error;
  }
}

export async function login(
  db: AppDatabase,
  tokenPepper: string,
  input: LoginInput,
): Promise<AuthResponse> {
  const [userRow] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      createdAt: users.createdAt,
      passwordHash: users.passwordHash,
    })
    .from(users)
    .where(eq(users.email, input.email))
    .limit(1);

  if (!userRow || !userRow.passwordHash) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const valid = await verifyPassword(userRow.passwordHash, input.password);
  if (!valid) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const token = generateOpaqueToken();
  const tokenHash = hashOpaqueToken(token, tokenPepper);
  await db.insert(authTokens).values({
    userId: userRow.id,
    tokenHash,
    kind: "rest",
  });

  const view = await getMeView(db, userRow.id);
  return { token, ...view };
}

export async function createEvalUser(
  db: AppDatabase,
  tokenPepper: string,
  input: EvalTokenInput,
): Promise<{ token: string }> {
  const token = generateOpaqueToken();
  const tokenHash = hashOpaqueToken(token, tokenPepper);
  const coords = CITY_DEFAULTS[input.city];
  const budgetRupees = input.budget ?? DEFAULT_BUDGET_RUPEES;

  await db.transaction(async (tx) => {
    const [userRow] = await tx
      .insert(users)
      .values({
        email: `eval+${randomUUID()}@twiggy.local`,
        passwordHash: null,
        name: "Eval User",
      })
      .returning({ id: users.id });

    if (!userRow) {
      throw new Error("Failed to create eval user");
    }

    await tx.insert(profiles).values({
      userId: userRow.id,
      diet: input.diet,
      allergens: input.allergens,
      defaultBudgetPaise: budgetRupees * 100,
    });

    await tx.insert(addresses).values({
      userId: userRow.id,
      label: "eval",
      line1: "Eval default address",
      city: input.city,
      lat: coords.lat,
      lng: coords.lng,
      isDefault: true,
    });

    await tx.insert(authTokens).values({
      userId: userRow.id,
      tokenHash,
      kind: "eval",
    });
  });

  return { token };
}

export async function updateMe(
  db: AppDatabase,
  userId: string,
  input: ProfileUpdateInput,
): Promise<MeResponse> {
  await db.transaction(async (tx) => {
    const [currentProfile] = await tx
      .select({
        diet: profiles.diet,
        allergens: profiles.allergens,
        defaultBudgetPaise: profiles.defaultBudgetPaise,
      })
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1);

    const [currentAddress] = await tx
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
      .where(
        and(eq(addresses.userId, userId), eq(addresses.isDefault, true)),
      )
      .limit(1);

    if (!currentProfile || !currentAddress) {
      throw new AppError(404, "PROFILE_NOT_FOUND", "Profile was not found");
    }

    const now = new Date();

    if (input.name !== undefined) {
      await tx
        .update(users)
        .set({ name: input.name, updatedAt: now })
        .where(eq(users.id, userId));
    }

    const profileUpdate: {
      diet?: Diet;
      allergens?: string[];
      defaultBudgetPaise?: number;
    } = {};
    if (input.diet !== undefined) {
      profileUpdate.diet = input.diet;
    }
    if (input.allergens !== undefined) {
      profileUpdate.allergens = input.allergens;
    }
    if (input.budget !== undefined) {
      profileUpdate.defaultBudgetPaise = input.budget * 100;
    }

    if (Object.keys(profileUpdate).length > 0) {
      await tx
        .update(profiles)
        .set({ ...profileUpdate, updatedAt: now })
        .where(eq(profiles.userId, userId));
    }

    if (input.address !== undefined) {
      const nextCity = input.address.city ?? currentAddress.city;
      const cityChanged = nextCity !== currentAddress.city;
      const nextLat =
        input.address.lat ??
        (cityChanged ? CITY_DEFAULTS[nextCity].lat : currentAddress.lat);
      const nextLng =
        input.address.lng ??
        (cityChanged ? CITY_DEFAULTS[nextCity].lng : currentAddress.lng);
      const nextLine1 = input.address.line1 ?? currentAddress.line1;

      await tx
        .update(addresses)
        .set({
          line1: nextLine1,
          city: nextCity,
          lat: nextLat,
          lng: nextLng,
          updatedAt: now,
        })
        .where(
          and(
            eq(addresses.id, currentAddress.id),
            eq(addresses.userId, userId),
          ),
        );
    }
  });

  return getMeView(db, userId);
}
