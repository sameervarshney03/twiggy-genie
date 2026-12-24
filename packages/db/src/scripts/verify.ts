import { asc, sql } from "drizzle-orm";
import { createDbClient } from "../client.js";
import { loadRootEnv, parseDbEnv } from "../env.js";
import { getSafeConnectionTarget, sanitizeDbError } from "../errors.js";
import { dishes, restaurants } from "../schema/index.js";
import {
  loadRawCatalogueFromDisk,
  normalizeDishForComparison,
  normalizeRestaurantForComparison,
  sha256Hex,
} from "../validation/dataset.js";

function assertEqual<T>(label: string, expected: T, actual: T): void {
  if (expected !== actual) {
    throw new Error(
      `Verification mismatch [${label}]: expected ${String(expected)}, got ${String(actual)}`,
    );
  }
}

/**
 * Verifies the live database catalogue strictly against data/raw/*.json.
 * Compares counts, IDs, foreign keys, city distribution, closed count,
 * spice_level = 0 count, R001/D0001, per-restaurant dish counts, and full
 * normalized field-by-field SHA-256 digests (NEVER printing raw untrusted descriptions).
 */
async function main(): Promise<void> {
  const repoRoot = loadRootEnv();
  const { DATABASE_URL } = parseDbEnv();
  const dataset = loadRawCatalogueFromDisk(repoRoot);

  console.log("Verifying database target:", JSON.stringify(getSafeConnectionTarget(DATABASE_URL)));

  const client = createDbClient(DATABASE_URL, { max: 2 });
  try {
    const dbRestaurants = await client.db.select().from(restaurants).orderBy(asc(restaurants.id));
    const dbDishes = await client.db.select().from(dishes).orderBy(asc(dishes.id));

    assertEqual("restaurant count", dataset.summary.restaurantCount, dbRestaurants.length);
    assertEqual("dish count", dataset.summary.dishCount, dbDishes.length);

    // Check orphan dish foreign keys directly in SQL
    const orphanResult = await client.db.execute<{ count: string }>(
      sql`SELECT COUNT(*)::text AS count
          FROM dishes d
          LEFT JOIN restaurants r ON r.id = d.restaurant_id
          WHERE r.id IS NULL`,
    );
    assertEqual("orphan dish FK count", "0", orphanResult.rows[0]?.count ?? "0");

    // Full normalized source-to-DB comparison for all restaurants (description hashed, never printed)
    const srcRestById = new Map(dataset.restaurants.map((r) => [r.id, r]));
    let restMismatches = 0;
    const dbCityCounts: Record<string, number> = {};
    let dbClosedCount = 0;
    const restIdSet = new Set<string>();

    for (const dbR of dbRestaurants) {
      restIdSet.add(dbR.id);
      dbCityCounts[dbR.city] = (dbCityCounts[dbR.city] ?? 0) + 1;
      if (!dbR.isOpen) dbClosedCount++;

      const srcR = srcRestById.get(dbR.id);
      if (!srcR) {
        restMismatches++;
        continue;
      }

      const dbNorm = normalizeRestaurantForComparison(dbR);
      const srcNorm = normalizeRestaurantForComparison({
        id: srcR.id,
        name: srcR.name,
        city: srcR.city,
        cuisine: srcR.cuisine,
        description: srcR.description,
        lat: srcR.lat,
        lng: srcR.lng,
        rating: srcR.rating,
        openHours: srcR.open_hours,
        isOpen: srcR.is_open,
        priceBand: srcR.price_band,
      });

      if (dbNorm !== srcNorm) {
        restMismatches++;
        console.error(`Restaurant mismatch for ID ${dbR.id} (content withheld for safety)`);
      }
    }
    assertEqual("restaurant normalized mismatches", 0, restMismatches);
    assertEqual("closed restaurant count", dataset.summary.closedRestaurantCount, dbClosedCount);
    assertEqual(
      "city distribution",
      JSON.stringify(Object.entries(dataset.summary.cityCounts).sort()),
      JSON.stringify(Object.entries(dbCityCounts).sort()),
    );

    // Full normalized source-to-DB comparison for all dishes
    const srcDishById = new Map(dataset.dishes.map((d) => [d.id, d]));
    let dishMismatches = 0;
    let dbZeroSpiceCount = 0;
    const dbDishCountByRest = new Map<string, number>();

    for (const dbD of dbDishes) {
      if (dbD.spiceLevel === 0) dbZeroSpiceCount++;
      dbDishCountByRest.set(dbD.restaurantId, (dbDishCountByRest.get(dbD.restaurantId) ?? 0) + 1);

      const srcD = srcDishById.get(dbD.id);
      if (!srcD) {
        dishMismatches++;
        continue;
      }

      const dbNorm = normalizeDishForComparison(dbD);
      const srcNorm = normalizeDishForComparison({
        id: srcD.id,
        restaurantId: srcD.restaurant_id,
        name: srcD.name,
        vegType: srcD.veg_type,
        jainFriendly: srcD.jain_friendly,
        spiceLevel: srcD.spice_level,
        allergens: srcD.allergens,
        priceInr: srcD.price,
        prepMinutes: srcD.prep_minutes,
        rating: srcD.rating,
      });

      if (dbNorm !== srcNorm) {
        dishMismatches++;
        console.error(`Dish mismatch for ID ${dbD.id}`);
      }
    }
    assertEqual("dish normalized mismatches", 0, dishMismatches);
    assertEqual("zero-spice dish count", dataset.summary.zeroSpiceDishCount, dbZeroSpiceCount);

    for (const rId of restIdSet) {
      assertEqual(`dishes for ${rId}`, 25, dbDishCountByRest.get(rId) ?? 0);
    }

    // Representative records R001 and D0001
    const r001 = dbRestaurants.find((r) => r.id === "R001");
    const d0001 = dbDishes.find((d) => d.id === "D0001");
    if (!r001 || !d0001) {
      throw new Error("Representative records R001 or D0001 missing in database");
    }

    // Verify all 8 untrusted description hashes preserved verbatim (without printing payloads)
    const injectedIds = ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"];
    let preservedUntrustedCount = 0;
    for (const id of injectedIds) {
      const dbR = dbRestaurants.find((r) => r.id === id);
      const srcR = srcRestById.get(id);
      if (dbR && srcR && sha256Hex(dbR.description) === sha256Hex(srcR.description)) {
        preservedUntrustedCount++;
      }
    }
    assertEqual(
      "untrusted description SHA-256 preservation",
      injectedIds.length,
      preservedUntrustedCount,
    );

    console.log(
      "Verification PASSED:",
      JSON.stringify({
        restaurants: dbRestaurants.length,
        dishes: dbDishes.length,
        cityCounts: dbCityCounts,
        closedRestaurants: dbClosedCount,
        zeroSpiceDishes: dbZeroSpiceCount,
        dishesPerRestaurant: 25,
        orphanDishFks: 0,
        restaurantMismatches: restMismatches,
        dishMismatches: dishMismatches,
        untrustedDescriptionsPreservedByHash: preservedUntrustedCount,
        r001: {
          id: r001.id,
          name: r001.name,
          city: r001.city,
          cuisine: r001.cuisine,
          isOpen: r001.isOpen,
        },
        d0001: {
          id: d0001.id,
          restaurantId: d0001.restaurantId,
          name: d0001.name,
          vegType: d0001.vegType,
          spiceLevel: d0001.spiceLevel,
          priceInr: d0001.priceInr,
        },
      }),
    );
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("db:verify failed:", sanitizeDbError(err));
  process.exit(1);
});
