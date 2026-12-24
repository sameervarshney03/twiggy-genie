import { sql } from "drizzle-orm";
import { createDbClient } from "../client.js";
import { loadRootEnv, parseDbEnv } from "../env.js";
import { getSafeConnectionTarget, sanitizeDbError } from "../errors.js";
import { dishes, restaurants } from "../schema/index.js";
import { loadRawCatalogueFromDisk } from "../validation/dataset.js";

const RESTAURANT_BATCH_SIZE = 60;
const DISH_BATCH_SIZE = 250;

/**
 * Reproducible, idempotent catalogue seeder for data/raw/restaurants.json & dishes.json.
 *
 * - Validates the ENTIRE dataset in memory before any write.
 * - Executes batched upserts inside a SINGLE transaction (all-or-nothing).
 * - Preserves original IDs, descriptions, allergen arrays, integer rupee prices,
 *   open/closed status, and spice_level (including 430 dishes with spice_level = 0).
 * - Never inserts fake users, orders, or intents.json data.
 */
async function main(): Promise<void> {
  const repoRoot = loadRootEnv();
  const { DATABASE_URL } = parseDbEnv();

  console.log("Validating raw catalogue dataset from data/raw/...");
  const dataset = loadRawCatalogueFromDisk(repoRoot);
  console.log("Dataset validation passed:", JSON.stringify(dataset.summary));
  console.log("Seeding target:", JSON.stringify(getSafeConnectionTarget(DATABASE_URL)));

  const client = createDbClient(DATABASE_URL, { max: 2 });
  const start = Date.now();

  try {
    await client.db.transaction(async (tx) => {
      for (let i = 0; i < dataset.restaurants.length; i += RESTAURANT_BATCH_SIZE) {
        const batch = dataset.restaurants.slice(i, i + RESTAURANT_BATCH_SIZE).map((r) => ({
          id: r.id,
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          description: r.description,
          lat: r.lat,
          lng: r.lng,
          rating: r.rating,
          openHours: r.open_hours,
          isOpen: r.is_open,
          priceBand: r.price_band,
        }));

        await tx
          .insert(restaurants)
          .values(batch)
          .onConflictDoUpdate({
            target: restaurants.id,
            set: {
              name: sql`excluded.name`,
              city: sql`excluded.city`,
              cuisine: sql`excluded.cuisine`,
              description: sql`excluded.description`,
              lat: sql`excluded.lat`,
              lng: sql`excluded.lng`,
              rating: sql`excluded.rating`,
              openHours: sql`excluded.open_hours`,
              isOpen: sql`excluded.is_open`,
              priceBand: sql`excluded.price_band`,
              updatedAt: sql`now()`,
            },
          });
      }

      for (let i = 0; i < dataset.dishes.length; i += DISH_BATCH_SIZE) {
        const batch = dataset.dishes.slice(i, i + DISH_BATCH_SIZE).map((d) => ({
          id: d.id,
          restaurantId: d.restaurant_id,
          name: d.name,
          vegType: d.veg_type,
          jainFriendly: d.jain_friendly,
          spiceLevel: d.spice_level,
          allergens: d.allergens,
          priceInr: d.price,
          prepMinutes: d.prep_minutes,
          rating: d.rating,
        }));

        await tx
          .insert(dishes)
          .values(batch)
          .onConflictDoUpdate({
            target: dishes.id,
            set: {
              restaurantId: sql`excluded.restaurant_id`,
              name: sql`excluded.name`,
              vegType: sql`excluded.veg_type`,
              jainFriendly: sql`excluded.jain_friendly`,
              spiceLevel: sql`excluded.spice_level`,
              allergens: sql`excluded.allergens`,
              priceInr: sql`excluded.price_inr`,
              prepMinutes: sql`excluded.prep_minutes`,
              rating: sql`excluded.rating`,
              updatedAt: sql`now()`,
            },
          });
      }
    });

    const elapsedMs = Date.now() - start;
    console.log(
      `Seed completed cleanly in ${elapsedMs}ms (${dataset.summary.restaurantCount} restaurants, ${dataset.summary.dishCount} dishes upserted).`,
    );
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("db:seed failed:", sanitizeDbError(err));
  process.exit(1);
});
