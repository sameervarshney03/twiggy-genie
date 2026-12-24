import {
  positiveQuantitySchema,
  priceInrSchema,
  rawDishSchema,
  rawRestaurantSchema,
} from "@twiggy/shared";
import { describe, expect, it } from "vitest";
import {
  DB_PACKAGE_STATUS,
  getSafeConnectionTarget,
  parseDbEnv,
  parseMigrationEnv,
  sanitizeDbError,
  validateCatalogueDataset,
} from "../index.js";

const validRestaurant = {
  id: "R001",
  name: "Chaat Hub 1",
  city: "Bengaluru",
  cuisine: "South Indian",
  description: "South Indian favourites in Bengaluru, cooked fresh.",
  lat: 13.04221,
  lng: 77.61355,
  rating: 4.7,
  open_hours: "10:00-23:00",
  is_open: true,
  price_band: 2,
};

const validDish = {
  id: "D0001",
  restaurant_id: "R001",
  name: "Mysore Masala Dosa",
  veg_type: "veg",
  jain_friendly: false,
  spice_level: 4,
  allergens: [],
  price: 343,
  prep_minutes: 10,
  rating: 4.1,
};

describe("catalogue ingestion validation (offline)", () => {
  it("accepts valid restaurant and dish entries preserving original IDs", () => {
    const result = validateCatalogueDataset([validRestaurant], [validDish], {
      enforceOfficialCounts: false,
    });
    expect(result.restaurants[0]?.id).toBe("R001");
    expect(result.dishes[0]?.id).toBe("D0001");
    expect(result.summary.restaurantCount).toBe(1);
    expect(result.summary.dishCount).toBe(1);
  });

  it("accepts spice_level 0 in dataset ingestion and counts zero-spice dishes", () => {
    const zeroSpiceDish = { ...validDish, id: "D0002", name: "Fruit Custard", spice_level: 0 };
    const result = validateCatalogueDataset([validRestaurant], [validDish, zeroSpiceDish], {
      enforceOfficialCounts: false,
    });
    expect(result.dishes[1]?.spice_level).toBe(0);
    expect(result.summary.zeroSpiceDishCount).toBe(1);
  });

  it("rejects invalid spice levels in dataset dish validation", () => {
    for (const invalidSpice of [-1, 6, 2.5, "3"]) {
      expect(rawDishSchema.safeParse({ ...validDish, spice_level: invalidSpice }).success).toBe(
        false,
      );
    }
  });

  it("rejects duplicate restaurant IDs", () => {
    expect(() =>
      validateCatalogueDataset([validRestaurant, { ...validRestaurant }], [validDish], {
        enforceOfficialCounts: false,
      }),
    ).toThrow(/Duplicate restaurant ID/i);
  });

  it("rejects duplicate dish IDs", () => {
    expect(() =>
      validateCatalogueDataset([validRestaurant], [validDish, { ...validDish }], {
        enforceOfficialCounts: false,
      }),
    ).toThrow(/Duplicate dish ID/i);
  });

  it("rejects invalid restaurant foreign key references on dishes", () => {
    expect(() =>
      validateCatalogueDataset([validRestaurant], [{ ...validDish, restaurant_id: "R999" }], {
        enforceOfficialCounts: false,
      }),
    ).toThrow(/unknown restaurant_id/i);
  });

  it("rejects malformed restaurant or dish IDs", () => {
    expect(rawRestaurantSchema.safeParse({ ...validRestaurant, id: "REST-1" }).success).toBe(false);
    expect(rawDishSchema.safeParse({ ...validDish, id: "D12" }).success).toBe(false);
  });

  it("enforces exact integer rupee monetary amounts and rejects floats/negatives", () => {
    expect(priceInrSchema.safeParse(0).success).toBe(true);
    expect(priceInrSchema.safeParse(343).success).toBe(true);
    expect(priceInrSchema.safeParse(-10).success).toBe(false);
    expect(priceInrSchema.safeParse(199.99).success).toBe(false);
    expect(priceInrSchema.safeParse(Number.NaN).success).toBe(false);
    expect(rawDishSchema.safeParse({ ...validDish, price: -5 }).success).toBe(false);
    expect(rawDishSchema.safeParse({ ...validDish, price: 99.5 }).success).toBe(false);
  });

  it("rejects invalid cart/order quantities", () => {
    expect(positiveQuantitySchema.safeParse(1).success).toBe(true);
    expect(positiveQuantitySchema.safeParse(10).success).toBe(true);
    expect(positiveQuantitySchema.safeParse(0).success).toBe(false);
    expect(positiveQuantitySchema.safeParse(-2).success).toBe(false);
    expect(positiveQuantitySchema.safeParse(1.5).success).toBe(false);
  });
});

describe("database environment and safety helpers (offline)", () => {
  it("imports @twiggy/db cleanly without live credentials", () => {
    expect(DB_PACKAGE_STATUS.package).toBe("@twiggy/db");
    expect(DB_PACKAGE_STATUS.phase).toBe("1B");
  });

  it("validates DATABASE_URL and DIRECT_URL schemes", () => {
    const validUrl = "postgresql://user:pass@localhost:5432/mydb?sslmode=require";
    expect(parseDbEnv({ DATABASE_URL: validUrl }).DATABASE_URL).toBe(validUrl);
    expect(parseMigrationEnv({ DIRECT_URL: validUrl }).DIRECT_URL).toBe(validUrl);

    expect(() => parseDbEnv({ DATABASE_URL: "mysql://localhost/db" })).toThrow(
      /postgres:\/\/ or postgresql:\/\//i,
    );
    expect(() => parseMigrationEnv({})).toThrow(/Invalid migration environment/i);
  });

  it("sanitizes secrets and connection strings from database errors and causes", () => {
    const cause = new Error(
      "connect failed for postgresql://secret_user:secret_pass@db.example.com/app?sslmode=require password=abc",
    );
    const wrapped = new Error("Query failed", { cause });
    const sanitized = sanitizeDbError(wrapped);

    expect(sanitized).not.toContain("secret_user");
    expect(sanitized).not.toContain("secret_pass");
    expect(sanitized).not.toContain("password=abc");
    expect(sanitized).toContain("postgresql://[REDACTED]");
    expect(sanitized).toContain("password=[REDACTED]");
  });

  it("extracts only non-sensitive connection target metadata", () => {
    const target = getSafeConnectionTarget(
      "postgresql://secret_user:secret_pass@ep-demo-pooler.aws.neon.tech/neondb?sslmode=require",
    );
    expect(target).toEqual({
      host: "ep-demo-pooler.aws.neon.tech",
      database: "neondb",
      sslMode: "require",
      isPooledHost: true,
    });
  });
});
