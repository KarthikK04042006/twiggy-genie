import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CITIES,
  CITY_DEFAULTS,
  DISH_ID_PATTERN,
  RESTAURANT_ID_PATTERN,
  dishDatasetSchema,
  restaurantDatasetSchema,
  type City,
  type DishDatasetRow,
  type RestaurantDatasetRow,
} from "@twiggy/shared";
import { sql } from "drizzle-orm";
import type { ZodType } from "zod";
import type { AppDatabase } from "./client.js";
import { cityDefaults, dishes, restaurants } from "./schema.js";

const defaultDataDir = fileURLToPath(
  new URL("../../../../data", import.meta.url),
);
const BATCH_SIZE = 500;
const CITY_AVERAGE_TOLERANCE = 0.00001;

export type DatasetName = "restaurants" | "dishes";

export interface DatasetIssue {
  dataset: DatasetName;
  index: number | null;
  id: string | null;
  path: string;
  message: string;
}

export interface ValidatedDataset {
  restaurants: RestaurantDatasetRow[];
  dishes: DishDatasetRow[];
}

export interface DatasetValidationResult {
  dataset: ValidatedDataset;
  issues: DatasetIssue[];
}

export class DatasetValidationError extends Error {
  readonly issues: DatasetIssue[];

  constructor(issues: DatasetIssue[]) {
    super(`Dataset validation failed with ${issues.length} issue(s)`);
    this.name = "DatasetValidationError";
    this.issues = issues;
  }
}

export interface SeedRawData {
  restaurants: unknown;
  dishes: unknown;
}

export interface SeedOptions {
  dataDir?: string;
  rawData?: SeedRawData;
}

export interface TableCount {
  table: string;
  rows: number;
}

export interface CityCount {
  city: City;
  restaurants: number;
  dishes: number;
}

export interface DatabaseCounts {
  tables: TableCount[];
  perCity: CityCount[];
}

export interface SeedReport extends DatabaseCounts {
  inputCounts: {
    restaurants: number;
    dishes: number;
  };
}

interface RowWithIndex<T> {
  row: T;
  index: number;
}

const TABLE_NAMES = [
  "users",
  "profiles",
  "addresses",
  "auth_tokens",
  "city_defaults",
  "restaurants",
  "dishes",
  "carts",
  "cart_items",
  "order_confirmations",
  "orders",
  "order_items",
  "order_events",
] as const;

function excluded(columnName: string) {
  return sql.raw(`excluded.${columnName}`);
}

export function formatDatasetIssue(issue: DatasetIssue): string {
  const location = issue.index === null ? "" : ` row=${issue.index + 1}`;
  const id = issue.id === null ? "" : ` id=${issue.id}`;
  const field = issue.path.length > 0 ? ` field=${issue.path}` : "";
  return `${issue.dataset}:${location}${id}${field}: ${issue.message}`;
}

function rowId(
  value: unknown,
  pattern: RegExp,
): string | null {
  if (typeof value !== "object" || value === null || !("id" in value)) {
    return null;
  }
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" && pattern.test(id) ? id : null;
}

function validateRows<T>(
  dataset: DatasetName,
  raw: unknown,
  schema: ZodType<T>,
  idPattern: RegExp,
  issues: DatasetIssue[],
): RowWithIndex<T>[] {
  if (!Array.isArray(raw)) {
    issues.push({
      dataset,
      index: null,
      id: null,
      path: "",
      message: "dataset must be a JSON array",
    });
    return [];
  }

  const rows: RowWithIndex<T>[] = [];
  raw.forEach((value, index) => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      const id = rowId(value, idPattern);
      for (const issue of parsed.error.issues) {
        issues.push({
          dataset,
          index,
          id,
          path: issue.path.join("."),
          message: issue.message,
        });
      }
      return;
    }
    rows.push({ row: parsed.data, index });
  });
  return rows;
}

function addDuplicateIdIssues<T extends { id: string }>(
  dataset: DatasetName,
  rows: RowWithIndex<T>[],
  issues: DatasetIssue[],
): void {
  const ids = new Map<string, number[]>();
  for (const { row, index } of rows) {
    const existing = ids.get(row.id) ?? [];
    existing.push(index);
    ids.set(row.id, existing);
  }
  for (const [id, indexes] of ids) {
    if (indexes.length > 1) {
      for (const index of indexes) {
        issues.push({
          dataset,
          index,
          id,
          path: "id",
          message: "duplicate id",
        });
      }
    }
  }
}

function addCityAverageIssues(
  rows: RowWithIndex<RestaurantDatasetRow>[],
  issues: DatasetIssue[],
): void {
  const sums = new Map<City, { lat: number; lng: number; count: number }>();
  for (const { row } of rows) {
    const current = sums.get(row.city) ?? { lat: 0, lng: 0, count: 0 };
    current.lat += row.lat;
    current.lng += row.lng;
    current.count += 1;
    sums.set(row.city, current);
  }

  for (const city of CITIES) {
    const current = sums.get(city);
    if (!current) {
      issues.push({
        dataset: "restaurants",
        index: null,
        id: city,
        path: "city",
        message: "no restaurants found for city",
      });
      continue;
    }
    const avgLat = current.lat / current.count;
    const avgLng = current.lng / current.count;
    const expected = CITY_DEFAULTS[city];
    if (
      Math.abs(avgLat - expected.lat) > CITY_AVERAGE_TOLERANCE ||
      Math.abs(avgLng - expected.lng) > CITY_AVERAGE_TOLERANCE
    ) {
      issues.push({
        dataset: "restaurants",
        index: null,
        id: city,
        path: "city_average",
        message: "city coordinate average does not match shared CITY_DEFAULTS",
      });
    }
  }
}

export function validateDataset(
  restaurantsRaw: unknown,
  dishesRaw: unknown,
): DatasetValidationResult {
  const issues: DatasetIssue[] = [];

  const restaurantRows = validateRows(
    "restaurants",
    restaurantsRaw,
    restaurantDatasetSchema,
    RESTAURANT_ID_PATTERN,
    issues,
  );
  const dishRows = validateRows(
    "dishes",
    dishesRaw,
    dishDatasetSchema,
    DISH_ID_PATTERN,
    issues,
  );

  addDuplicateIdIssues("restaurants", restaurantRows, issues);
  addDuplicateIdIssues("dishes", dishRows, issues);

  const restaurantIds = new Set(restaurantRows.map(({ row }) => row.id));
  for (const { row, index } of dishRows) {
    if (!restaurantIds.has(row.restaurant_id)) {
      issues.push({
        dataset: "dishes",
        index,
        id: row.id,
        path: "restaurant_id",
        message: "references unknown restaurant",
      });
    }
  }

  addCityAverageIssues(restaurantRows, issues);

  return {
    dataset: {
      restaurants: restaurantRows.map(({ row }) => row),
      dishes: dishRows.map(({ row }) => row),
    },
    issues,
  };
}

async function readJsonFile(path: string): Promise<unknown> {
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch {
    throw new Error(`Could not read dataset file: ${path}`);
  }
  try {
    return JSON.parse(contents) as unknown;
  } catch {
    throw new Error(`Could not parse JSON in dataset file: ${path}`);
  }
}

async function loadRawDataset(dataDir: string): Promise<SeedRawData> {
  const restaurantsRaw = await readJsonFile(join(dataDir, "restaurants.json"));
  const dishesRaw = await readJsonFile(join(dataDir, "dishes.json"));
  return { restaurants: restaurantsRaw, dishes: dishesRaw };
}

function chunk<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function cityDefaultRows() {
  return CITIES.map((city) => ({
    city,
    lat: CITY_DEFAULTS[city].lat,
    lng: CITY_DEFAULTS[city].lng,
  }));
}

function toRestaurantInsert(row: RestaurantDatasetRow) {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    descriptionUntrusted: row.description,
    lat: row.lat,
    lng: row.lng,
    rating: row.rating.toFixed(1),
    openHours: row.open_hours,
    isOpen: row.is_open,
    priceBand: row.price_band,
  };
}

function toDishInsert(row: DishDatasetRow) {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    name: row.name,
    vegType: row.veg_type,
    jainFriendly: row.jain_friendly,
    spiceLevel: row.spice_level,
    allergens: [...row.allergens],
    pricePaise: row.price * 100,
    prepMinutes: row.prep_minutes,
    rating: row.rating.toFixed(1),
  };
}

export async function seedCityDefaults(db: AppDatabase): Promise<void> {
  await db
    .insert(cityDefaults)
    .values(cityDefaultRows())
    .onConflictDoUpdate({
      target: cityDefaults.city,
      set: {
        lat: excluded("lat"),
        lng: excluded("lng"),
      },
    });
}

export async function seedDatabase(
  db: AppDatabase,
  options: SeedOptions = {},
): Promise<SeedReport> {
  const raw =
    options.rawData ?? (await loadRawDataset(options.dataDir ?? defaultDataDir));
  const validation = validateDataset(raw.restaurants, raw.dishes);
  if (validation.issues.length > 0) {
    throw new DatasetValidationError(validation.issues);
  }

  const restaurantValues = validation.dataset.restaurants.map(toRestaurantInsert);
  const dishValues = validation.dataset.dishes.map(toDishInsert);

  await db.transaction(async (tx) => {
    await tx
      .insert(cityDefaults)
      .values(cityDefaultRows())
      .onConflictDoUpdate({
        target: cityDefaults.city,
        set: {
          lat: excluded("lat"),
          lng: excluded("lng"),
        },
      });

    for (const batch of chunk(restaurantValues, BATCH_SIZE)) {
      await tx
        .insert(restaurants)
        .values(batch)
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: excluded("name"),
            city: excluded("city"),
            cuisine: excluded("cuisine"),
            descriptionUntrusted: excluded("description_untrusted"),
            lat: excluded("lat"),
            lng: excluded("lng"),
            rating: excluded("rating"),
            openHours: excluded("open_hours"),
            isOpen: excluded("is_open"),
            priceBand: excluded("price_band"),
          },
        });
    }

    for (const batch of chunk(dishValues, BATCH_SIZE)) {
      await tx
        .insert(dishes)
        .values(batch)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: excluded("restaurant_id"),
            name: excluded("name"),
            vegType: excluded("veg_type"),
            jainFriendly: excluded("jain_friendly"),
            spiceLevel: excluded("spice_level"),
            allergens: excluded("allergens"),
            pricePaise: excluded("price_paise"),
            prepMinutes: excluded("prep_minutes"),
            rating: excluded("rating"),
          },
        });
    }
  });

  const counts = await getDatabaseCounts(db);
  return {
    inputCounts: {
      restaurants: validation.dataset.restaurants.length,
      dishes: validation.dataset.dishes.length,
    },
    ...counts,
  };
}

async function executeRows<T>(
  db: AppDatabase,
  query: ReturnType<typeof sql.raw>,
): Promise<T[]> {
  const result = (await db.execute(query)) as unknown as { rows?: T[] };
  return result.rows ?? [];
}

async function countTable(db: AppDatabase, tableName: string): Promise<number> {
  const rows = await executeRows<{ count?: unknown }>(
    db,
    sql.raw(`select count(*)::int as count from "${tableName}"`),
  );
  return Number(rows[0]?.count ?? 0);
}

export async function getDatabaseCounts(
  db: AppDatabase,
): Promise<DatabaseCounts> {
  const tables: TableCount[] = [];
  for (const tableName of TABLE_NAMES) {
    tables.push({ table: tableName, rows: await countTable(db, tableName) });
  }

  const cityRows = await executeRows<{
    city?: unknown;
    restaurants?: unknown;
    dishes?: unknown;
  }>(
    db,
    sql.raw(
      `select r.city as city, count(distinct r.id)::int as restaurants, count(d.id)::int as dishes
       from "restaurants" r
       left join "dishes" d on d."restaurant_id" = r."id"
       group by r.city`,
    ),
  );
  const byCity = new Map<string, { restaurants: number; dishes: number }>();
  for (const row of cityRows) {
    if (typeof row.city === "string") {
      byCity.set(row.city, {
        restaurants: Number(row.restaurants ?? 0),
        dishes: Number(row.dishes ?? 0),
      });
    }
  }

  const perCity: CityCount[] = CITIES.map((city) => {
    const counts = byCity.get(city);
    return {
      city,
      restaurants: counts?.restaurants ?? 0,
      dishes: counts?.dishes ?? 0,
    };
  });

  return { tables, perCity };
}
