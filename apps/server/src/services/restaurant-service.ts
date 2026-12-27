import {
  type RestaurantSearchInput,
  type City,
  type Diet,
  type VegType,
} from "@twiggy/shared";
import { asc, eq, inArray } from "drizzle-orm";
import { dishes, restaurants } from "../db/schema.js";
import { dietAllowsDish, evaluateDishForUser } from "../domain/diet.js";
import { etaBetweenPoints } from "../domain/eta.js";
import { isRestaurantOpen } from "../domain/hours.js";
import { paiseToRupees } from "../domain/pricing.js";
import { AppError } from "../http/errors.js";
import {
  loadUserCommerceContext,
  type CommerceDeps,
} from "./commerce-context.js";

interface RestaurantRow {
  id: string;
  name: string;
  city: City;
  cuisine: string;
  lat: number;
  lng: number;
  rating: string;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
}

interface DishRow {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  pricePaise: number;
  prepMinutes: number;
  rating: string;
}

export interface MenuDishView {
  dish_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price_rupees: number;
  prep_minutes: number;
  rating: number;
  eta_minutes: number;
  allowed: boolean;
  blocked_reasons: string[];
  unverified_allergens: string[];
}

export interface RestaurantSummaryView {
  restaurant_id: string;
  name: string;
  city: City;
  cuisine: string;
  rating: number;
  price_band: number;
  is_open: boolean;
  open_now: boolean;
  open_hours: string;
}

export interface SearchRestaurantView extends RestaurantSummaryView {
  eta_minutes_best: number;
  safe_dish_count: number;
  matching_dishes: MenuDishView[];
}

export interface SearchRestaurantsResponse {
  results: SearchRestaurantView[];
  applied_filters: Record<string, unknown>;
  used_profile_address: boolean;
}

export interface MenuResponse {
  restaurant: RestaurantSummaryView;
  dishes: MenuDishView[];
}

export interface MenuPagination {
  page: number;
  page_size: number;
  total_dishes: number;
  total_pages: number;
  has_more: boolean;
}

export interface MenuPageResponse extends MenuResponse {
  pagination: MenuPagination;
}

const restaurantSummaryColumns = {
  id: restaurants.id,
  name: restaurants.name,
  city: restaurants.city,
  cuisine: restaurants.cuisine,
  lat: restaurants.lat,
  lng: restaurants.lng,
  rating: restaurants.rating,
  openHours: restaurants.openHours,
  isOpen: restaurants.isOpen,
  priceBand: restaurants.priceBand,
};

const dishColumns = {
  id: dishes.id,
  restaurantId: dishes.restaurantId,
  name: dishes.name,
  vegType: dishes.vegType,
  jainFriendly: dishes.jainFriendly,
  spiceLevel: dishes.spiceLevel,
  allergens: dishes.allergens,
  pricePaise: dishes.pricePaise,
  prepMinutes: dishes.prepMinutes,
  rating: dishes.rating,
};

function toRestaurantSummary(
  row: RestaurantRow,
  now: Date,
): RestaurantSummaryView {
  return {
    restaurant_id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    rating: Number(row.rating),
    price_band: row.priceBand,
    is_open: row.isOpen,
    open_now: isRestaurantOpen(
      { isOpen: row.isOpen, openHours: row.openHours },
      now,
    ),
    open_hours: row.openHours,
  };
}

function toMenuDishView(
  dish: DishRow,
  restaurant: RestaurantRow,
  address: { lat: number; lng: number },
  profile: { diet: Diet; allergens: string[] },
  speedKmh: number,
): MenuDishView {
  const etaMinutes = etaBetweenPoints(
    dish.prepMinutes,
    { lat: restaurant.lat, lng: restaurant.lng },
    address,
    speedKmh,
  );
  const guardrail = evaluateDishForUser(
    {
      name: dish.name,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      allergens: dish.allergens,
    },
    profile,
    { cuisine: restaurant.cuisine },
  );
  return {
    dish_id: dish.id,
    name: dish.name,
    veg_type: dish.vegType,
    jain_friendly: dish.jainFriendly,
    spice_level: dish.spiceLevel,
    allergens: dish.allergens,
    price_rupees: paiseToRupees(dish.pricePaise),
    prep_minutes: dish.prepMinutes,
    rating: Number(dish.rating),
    eta_minutes: etaMinutes,
    allowed: guardrail.allowed,
    blocked_reasons: guardrail.blocked_reasons,
    unverified_allergens: guardrail.unverified_allergens,
  };
}

function matchesAllTokens(haystack: string, query: string): boolean {
  const tokens = query.split(/\s+/).filter((token) => token.length > 0);
  return tokens.length === 0 || tokens.every((token) => haystack.includes(token));
}

export async function searchRestaurants(
  deps: CommerceDeps,
  userId: string,
  input: RestaurantSearchInput,
): Promise<SearchRestaurantsResponse> {
  const { profile, address } = await loadUserCommerceContext(deps.db, userId);
  const now = deps.clock.now();
  const city = input.city ?? address.city;
  const q = (input.q ?? input.query)?.trim().toLowerCase();
  const cuisine = input.cuisine?.trim().toLowerCase();
  const dishQuery = input.dish_query?.trim().toLowerCase();
  const maxDishPricePaise =
    input.max_dish_price_rupees === undefined
      ? null
      : Math.round(input.max_dish_price_rupees * 100);

  const candidateRestaurants = await deps.db
    .select(restaurantSummaryColumns)
    .from(restaurants)
    .where(eq(restaurants.city, city))
    .orderBy(asc(restaurants.id));

  const filteredRestaurants = candidateRestaurants.filter((restaurant) => {
    if (
      cuisine !== undefined &&
      restaurant.cuisine.toLowerCase() !== cuisine
    ) {
      return false;
    }
    if (
      input.min_rating !== undefined &&
      Number(restaurant.rating) < input.min_rating
    ) {
      return false;
    }
    return true;
  });

  if (filteredRestaurants.length === 0) {
    return {
      results: [],
      applied_filters: buildAppliedFilters(city, input),
      used_profile_address: true,
    };
  }

  const restaurantIds = filteredRestaurants.map((restaurant) => restaurant.id);
  const restaurantDishes = await deps.db
    .select(dishColumns)
    .from(dishes)
    .where(inArray(dishes.restaurantId, restaurantIds))
    .orderBy(asc(dishes.id));
  const dishesByRestaurant = new Map<string, DishRow[]>();
  for (const dish of restaurantDishes) {
    const list = dishesByRestaurant.get(dish.restaurantId) ?? [];
    list.push(dish);
    dishesByRestaurant.set(dish.restaurantId, list);
  }

  const results: SearchRestaurantView[] = [];
  for (const restaurant of filteredRestaurants) {
    const restaurantDishesForSearch =
      dishesByRestaurant.get(restaurant.id) ?? [];
    const queryMatchesRestaurant =
      q === undefined ||
      restaurant.name.toLowerCase().includes(q) ||
      restaurant.cuisine.toLowerCase().includes(q);

    const matchingDishes: MenuDishView[] = [];
    for (const dish of restaurantDishesForSearch) {
      const lowerDishName = dish.name.toLowerCase();
      if (dishQuery !== undefined && !matchesAllTokens(lowerDishName, dishQuery)) {
        continue;
      }
      if (
        q !== undefined &&
        !queryMatchesRestaurant &&
        !matchesAllTokens(lowerDishName, q)
      ) {
        continue;
      }
      if (input.veg_only === true && dish.vegType !== "veg") {
        continue;
      }
      if (
        input.diet_filter !== undefined &&
        !dietAllowsDish(input.diet_filter, {
          name: dish.name,
          vegType: dish.vegType,
          jainFriendly: dish.jainFriendly,
          allergens: dish.allergens,
        })
      ) {
        continue;
      }
      if (maxDishPricePaise !== null && dish.pricePaise > maxDishPricePaise) {
        continue;
      }
      if (
        input.min_spice_level !== undefined &&
        dish.spiceLevel < input.min_spice_level
      ) {
        continue;
      }
      if (
        input.max_spice_level !== undefined &&
        dish.spiceLevel > input.max_spice_level
      ) {
        continue;
      }

      const view = toMenuDishView(
        dish,
        restaurant,
        address,
        profile,
        deps.config.travelSpeedKmh,
      );
      if (
        input.max_eta_minutes !== undefined &&
        view.eta_minutes > input.max_eta_minutes
      ) {
        continue;
      }
      matchingDishes.push(view);
    }

    const allowedDishes = matchingDishes.filter((dish) => dish.allowed);
    if (allowedDishes.length === 0) {
      continue;
    }

    matchingDishes.sort(
      (first, second) =>
        Number(second.allowed) - Number(first.allowed) ||
        first.eta_minutes - second.eta_minutes ||
        first.price_rupees - second.price_rupees ||
        first.dish_id.localeCompare(second.dish_id),
    );
    const summary = toRestaurantSummary(restaurant, now);
    results.push({
      ...summary,
      eta_minutes_best: Math.min(
        ...allowedDishes.map((dish) => dish.eta_minutes),
      ),
      safe_dish_count: allowedDishes.length,
      matching_dishes: matchingDishes,
    });
  }

  results.sort(
    (first, second) =>
      Number(second.open_now) - Number(first.open_now) ||
      second.safe_dish_count - first.safe_dish_count ||
      first.eta_minutes_best - second.eta_minutes_best ||
      second.rating - first.rating ||
      first.restaurant_id.localeCompare(second.restaurant_id),
  );

  return {
    results: results.slice(0, input.limit),
    applied_filters: buildAppliedFilters(city, input),
    used_profile_address: true,
  };
}

function buildAppliedFilters(
  city: City,
  input: RestaurantSearchInput,
): Record<string, unknown> {
  const filters: Record<string, unknown> = {
    city,
    limit: input.limit,
  };
  if (input.cuisine !== undefined) filters.cuisine = input.cuisine;
  if (input.q !== undefined) filters.q = input.q;
  if (input.query !== undefined) filters.query = input.query;
  if (input.dish_query !== undefined) filters.dish_query = input.dish_query;
  if (input.diet_filter !== undefined) filters.diet_filter = input.diet_filter;
  if (input.veg_only !== undefined) filters.veg_only = input.veg_only;
  if (input.max_dish_price_rupees !== undefined) {
    filters.max_dish_price_rupees = input.max_dish_price_rupees;
  }
  if (input.min_rating !== undefined) filters.min_rating = input.min_rating;
  if (input.max_eta_minutes !== undefined) {
    filters.max_eta_minutes = input.max_eta_minutes;
  }
  if (input.min_spice_level !== undefined) {
    filters.min_spice_level = input.min_spice_level;
  }
  if (input.max_spice_level !== undefined) {
    filters.max_spice_level = input.max_spice_level;
  }
  return filters;
}

export async function getRestaurantSummary(
  deps: CommerceDeps,
  restaurantId: string,
): Promise<RestaurantSummaryView> {
  const [restaurant] = await deps.db
    .select(restaurantSummaryColumns)
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  if (!restaurant) {
    throw new AppError(404, "NOT_FOUND", "Restaurant was not found");
  }
  return toRestaurantSummary(restaurant, deps.clock.now());
}

export async function getMenu(
  deps: CommerceDeps,
  userId: string,
  restaurantId: string,
): Promise<MenuResponse> {
  const { profile, address } = await loadUserCommerceContext(deps.db, userId);
  const [restaurant] = await deps.db
    .select(restaurantSummaryColumns)
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  if (!restaurant) {
    throw new AppError(404, "NOT_FOUND", "Restaurant was not found");
  }

  const dishRows = await deps.db
    .select(dishColumns)
    .from(dishes)
    .where(eq(dishes.restaurantId, restaurantId))
    .orderBy(asc(dishes.id));

  return {
    restaurant: toRestaurantSummary(restaurant, deps.clock.now()),
    dishes: dishRows.map((dish) =>
      toMenuDishView(
        dish,
        restaurant,
        address,
        profile,
        deps.config.travelSpeedKmh,
      ),
    ),
  };
}

export async function getMenuPage(
  deps: CommerceDeps,
  userId: string,
  restaurantId: string,
  pagination: { page: number; pageSize: number },
): Promise<MenuPageResponse> {
  const menu = await getMenu(deps, userId, restaurantId);
  const totalDishes = menu.dishes.length;
  const totalPages =
    totalDishes === 0 ? 0 : Math.ceil(totalDishes / pagination.pageSize);
  const start = (pagination.page - 1) * pagination.pageSize;
  const dishes = menu.dishes.slice(start, start + pagination.pageSize);

  return {
    ...menu,
    dishes,
    pagination: {
      page: pagination.page,
      page_size: pagination.pageSize,
      total_dishes: totalDishes,
      total_pages: totalPages,
      has_more: pagination.page < totalPages,
    },
  };
}
