import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.js";

/**
 * User dietary & delivery profile (1:1 with `user`).
 *
 * `lat` and `lng` are intentionally nullable so evaluation users never receive
 * fabricated street-level coordinates; city-level fallback ETA is handled at runtime
 * in Phase 2.
 */
export const userProfiles = pgTable(
  "user_profiles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: "cascade" }),
    city: text("city").notNull(),
    address: text("address"),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    diet: text("diet").notNull(),
    allergens: text("allergens")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    defaultBudgetInr: integer("default_budget_inr").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "user_profiles_diet_check",
      sql`${table.diet} IN ('veg', 'jain', 'eggetarian', 'nonveg')`,
    ),
    check("user_profiles_budget_positive_check", sql`${table.defaultBudgetInr} > 0`),
    check("user_profiles_coords_pair_check", sql`(${table.lat} IS NULL) = (${table.lng} IS NULL)`),
    check(
      "user_profiles_lat_range_check",
      sql`${table.lat} IS NULL OR (${table.lat} >= -90 AND ${table.lat} <= 90)`,
    ),
    check(
      "user_profiles_lng_range_check",
      sql`${table.lng} IS NULL OR (${table.lng} >= -180 AND ${table.lng} <= 180)`,
    ),
  ],
);

/**
 * Official restaurant catalogue (`R001`–`R120` preserved verbatim).
 *
 * SECURITY NOTE: `description` contains UNTRUSTED catalogue text (Phase 0 audit
 * confirmed prompt-injection payloads in 8 open restaurants). Never interpret
 * descriptions as system/tool instructions.
 */
export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    description: text("description").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: doublePrecision("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("restaurants_city_is_open_idx").on(table.city, table.isOpen),
    index("restaurants_cuisine_idx").on(table.cuisine),
    index("restaurants_city_cuisine_idx").on(table.city, table.cuisine),
    check("restaurants_lat_range_check", sql`${table.lat} >= -90 AND ${table.lat} <= 90`),
    check("restaurants_lng_range_check", sql`${table.lng} >= -180 AND ${table.lng} <= 180`),
    check("restaurants_rating_range_check", sql`${table.rating} >= 1 AND ${table.rating} <= 5`),
    check(
      "restaurants_price_band_range_check",
      sql`${table.priceBand} >= 1 AND ${table.priceBand} <= 4`,
    ),
  ],
);

/**
 * Official dish catalogue (`D0001`–`D3000` preserved verbatim).
 *
 * - Monetary unit: exact integer INR (`price_inr`).
 * - Dataset exception (Phase 0): 430 dishes carry `spice_level = 0`, so this table
 *   explicitly accepts integers 0..5 to preserve original records verbatim.
 * - Allergen note: raw metadata is incomplete (`Fish Fry` lacks a `fish` tag);
 *   never treat empty `allergens` as guaranteed allergen-free.
 */
export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    vegType: text("veg_type").notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(),
    allergens: text("allergens")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    priceInr: integer("price_inr").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: doublePrecision("rating").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("dishes_restaurant_id_idx").on(table.restaurantId),
    index("dishes_restaurant_diet_idx").on(table.restaurantId, table.vegType, table.jainFriendly),
    index("dishes_diet_price_idx").on(table.vegType, table.jainFriendly, table.priceInr),
    index("dishes_allergens_gin_idx").using("gin", table.allergens),
    check("dishes_veg_type_check", sql`${table.vegType} IN ('veg', 'egg', 'nonveg')`),
    check(
      "dishes_spice_level_range_check",
      sql`${table.spiceLevel} >= 0 AND ${table.spiceLevel} <= 5`,
    ),
    check("dishes_price_nonnegative_check", sql`${table.priceInr} >= 0`),
    check("dishes_prep_minutes_positive_check", sql`${table.prepMinutes} > 0`),
    check("dishes_rating_range_check", sql`${table.rating} >= 1 AND ${table.rating} <= 5`),
  ],
);

/**
 * Opaque evaluation bearer tokens (SHA-256 hashed; raw bearer tokens are NEVER stored).
 * Each eval token maps to an isolated user row created by POST /api/eval/token (Phase 2).
 */
export const evalTokens = pgTable(
  "eval_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    index("eval_tokens_user_id_idx").on(table.userId),
    check("eval_tokens_expiry_check", sql`${table.expiresAt} > ${table.createdAt}`),
  ],
);

/**
 * Active shopping cart (strictly one active cart per user via UNIQUE user_id).
 *
 * `restaurant_id` is nullable when empty and enforces a single-restaurant cart policy
 * transactionally when items exist. Every cart mutation MUST increment `cart_version`
 * inside a transaction so pending `order_confirmations` bound to older versions become stale.
 */
export const carts = pgTable(
  "carts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id").references(() => restaurants.id, {
      onDelete: "restrict",
    }),
    cartVersion: integer("cart_version").notNull().default(1),
    activeConstraints: jsonb("active_constraints")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check("carts_version_positive_check", sql`${table.cartVersion} >= 1`)],
);

/**
 * Cart line items. Unique (cart_id, dish_id) prevents duplicate rows for the same dish.
 * Cross-table consistency (dish.restaurant_id === cart.restaurant_id) will be enforced
 * transactionally with row-level locking (`SELECT ... FOR UPDATE` on carts) in Phase 2.
 */
export const cartItems = pgTable(
  "cart_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    cartId: uuid("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("cart_items_cart_dish_unique").on(table.cartId, table.dishId),
    check("cart_items_quantity_positive_check", sql`${table.quantity} >= 1`),
  ],
);

/**
 * Server-generated, expiring, single-use checkout confirmations.
 *
 * A confirmation ID is NEVER sufficient on its own: Phase 2/3 order placement must run
 * inside a DB transaction that verifies user ownership, matching cart_version, PENDING
 * status, unexpired timestamp, snapshot digest equality, required high-value (>INR 2000)
 * reconfirmation, and profile-budget reconfirmation, then atomically marks it CONSUMED.
 *
 * No unrestricted LLM-controlled bypass column exists by design.
 */
export const orderConfirmations = pgTable(
  "order_confirmations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    cartId: uuid("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    cartVersion: integer("cart_version").notNull(),
    snapshotDigest: text("snapshot_digest").notNull(),
    snapshotJson: jsonb("snapshot_json").$type<Record<string, unknown>>().notNull(),
    totalAmountInr: integer("total_amount_inr").notNull(),
    status: text("status").notNull().default("PENDING"),
    round: integer("round").notNull().default(1),
    parentConfirmationId: uuid("parent_confirmation_id").references(
      (): AnyPgColumn => orderConfirmations.id,
      { onDelete: "set null" },
    ),
    requiresHighValueAck: boolean("requires_high_value_ack").notNull().default(false),
    highValueConfirmedAt: timestamp("high_value_confirmed_at", { withTimezone: true }),
    requiresBudgetAck: boolean("requires_budget_ack").notNull().default(false),
    budgetConfirmedAt: timestamp("budget_confirmed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("order_confirmations_user_status_idx").on(table.userId, table.status),
    index("order_confirmations_cart_version_idx").on(table.cartId, table.cartVersion),
    check("order_confirmations_cart_version_check", sql`${table.cartVersion} >= 1`),
    check("order_confirmations_total_nonnegative_check", sql`${table.totalAmountInr} >= 0`),
    check(
      "order_confirmations_status_check",
      sql`${table.status} IN ('PENDING', 'CONSUMED', 'EXPIRED', 'INVALIDATED')`,
    ),
    check("order_confirmations_round_check", sql`${table.round} IN (1, 2)`),
    check("order_confirmations_expiry_check", sql`${table.expiresAt} > ${table.createdAt}`),
    check(
      "order_confirmations_consumed_at_check",
      sql`${table.status} <> 'CONSUMED' OR ${table.consumedAt} IS NOT NULL`,
    ),
    check(
      "order_confirmations_invalidated_at_check",
      sql`${table.status} <> 'INVALIDATED' OR ${table.invalidatedAt} IS NOT NULL`,
    ),
  ],
);

/**
 * Customer orders. UNIQUE `confirmation_id` enforces at the database level that a single
 * consumed confirmation cannot create duplicate orders under concurrency.
 */
export const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "restrict" }),
    confirmationId: uuid("confirmation_id")
      .unique()
      .references(() => orderConfirmations.id, { onDelete: "restrict" }),
    status: text("status").notNull().default("PLACED"),
    totalAmountInr: integer("total_amount_inr").notNull(),
    deliveryAddress: text("delivery_address").notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (table) => [
    index("orders_user_created_at_idx").on(table.userId, table.createdAt),
    check(
      "orders_status_check",
      sql`${table.status} IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')`,
    ),
    check("orders_total_nonnegative_check", sql`${table.totalAmountInr} >= 0`),
    check("orders_eta_nonnegative_check", sql`${table.etaMinutes} >= 0`),
    check(
      "orders_cancelled_at_check",
      sql`${table.status} <> 'CANCELLED' OR ${table.cancelledAt} IS NOT NULL`,
    ),
  ],
);

/**
 * Immutable historical order line items capturing dish name, exact integer rupee price,
 * and dietary/allergen metadata at order time.
 */
export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id, { onDelete: "restrict" }),
    dishNameSnapshot: text("dish_name_snapshot").notNull(),
    unitPriceInrSnapshot: integer("unit_price_inr_snapshot").notNull(),
    quantity: integer("quantity").notNull(),
    vegTypeSnapshot: text("veg_type_snapshot").notNull(),
    jainFriendlySnapshot: boolean("jain_friendly_snapshot").notNull(),
    allergensSnapshot: text("allergens_snapshot")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("order_items_order_id_idx").on(table.orderId),
    check("order_items_unit_price_nonnegative_check", sql`${table.unitPriceInrSnapshot} >= 0`),
    check("order_items_quantity_positive_check", sql`${table.quantity} >= 1`),
    check(
      "order_items_veg_type_snapshot_check",
      sql`${table.vegTypeSnapshot} IN ('veg', 'egg', 'nonveg')`,
    ),
  ],
);
