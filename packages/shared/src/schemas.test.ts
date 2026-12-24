import { describe, expect, it } from "vitest";
import {
  DISH_VEG_TYPES,
  MCP_TOOL_NAMES,
  USER_DIETS,
  datasetDishSpiceLevelSchema,
  dishVegTypeSchema,
  evalProfileInputSchema,
  normalizeAllergens,
  orderStatusSchema,
  profileUpdateInputSchema,
  spiceLevelSchema,
  userDietSchema,
} from "./index.js";

describe("domain schemas", () => {
  it("accepts all supported user diets including eggetarian", () => {
    for (const diet of USER_DIETS) {
      expect(userDietSchema.safeParse(diet).success).toBe(true);
    }
    expect(userDietSchema.parse("eggetarian")).toBe("eggetarian");
  });

  it("rejects unsupported user diets", () => {
    expect(userDietSchema.safeParse("vegan").success).toBe(false);
    expect(userDietSchema.safeParse("egg").success).toBe(false);
    expect(userDietSchema.safeParse("").success).toBe(false);
  });

  it("keeps dish veg_type distinct from user diet", () => {
    for (const vegType of DISH_VEG_TYPES) {
      expect(dishVegTypeSchema.safeParse(vegType).success).toBe(true);
    }
    expect(dishVegTypeSchema.safeParse("eggetarian").success).toBe(false);
    expect(dishVegTypeSchema.safeParse("jain").success).toBe(false);
  });

  it("validates canonical order statuses", () => {
    for (const status of [
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
      "CANCELLED",
    ]) {
      expect(orderStatusSchema.safeParse(status).success).toBe(true);
    }
    expect(orderStatusSchema.safeParse("REFUNDED").success).toBe(false);
  });

  it("accepts valid spice levels 1 through 5 and rejects invalid values", () => {
    for (const level of [1, 2, 3, 4, 5]) {
      expect(spiceLevelSchema.safeParse(level).success).toBe(true);
    }
    expect(spiceLevelSchema.safeParse(0).success).toBe(false);
    expect(spiceLevelSchema.safeParse(6).success).toBe(false);
    expect(spiceLevelSchema.safeParse(2.5).success).toBe(false);
    expect(spiceLevelSchema.safeParse("3").success).toBe(false);
  });

  it("documents dataset dish spice level ingestion supporting 0 through 5", () => {
    expect(datasetDishSpiceLevelSchema.safeParse(0).success).toBe(true);
    expect(datasetDishSpiceLevelSchema.safeParse(5).success).toBe(true);
    expect(datasetDishSpiceLevelSchema.safeParse(-1).success).toBe(false);
    expect(datasetDishSpiceLevelSchema.safeParse(6).success).toBe(false);
  });

  it("preserves exact mandatory MCP tool names", () => {
    expect(MCP_TOOL_NAMES).toEqual([
      "search_restaurants",
      "get_menu",
      "add_to_cart",
      "view_cart",
      "preview_order",
      "place_order",
      "track_order",
      "cancel_order",
    ]);
  });
});

describe("evalProfileInputSchema", () => {
  it("accepts valid evaluation profiles", () => {
    const parsed = evalProfileInputSchema.parse({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });
    expect(parsed).toEqual({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });

    const eggetarian = evalProfileInputSchema.safeParse({
      diet: "eggetarian",
      allergens: [],
      city: "Mumbai",
      budget: 350,
    });
    expect(eggetarian.success).toBe(true);
  });

  it("defaults omitted allergens to an empty array", () => {
    const parsed = evalProfileInputSchema.parse({
      diet: "jain",
      city: "Delhi",
      budget: 400,
    });
    expect(parsed.allergens).toEqual([]);
  });

  it("rejects negative, zero, and non-finite budgets", () => {
    for (const budget of [-100, -0.01, 0, Number.POSITIVE_INFINITY, Number.NaN]) {
      const result = evalProfileInputSchema.safeParse({
        diet: "veg",
        allergens: [],
        city: "Bengaluru",
        budget,
      });
      expect(result.success).toBe(false);
    }
  });

  it("rejects invalid evaluation profiles", () => {
    expect(
      evalProfileInputSchema.safeParse({
        diet: "carnivore",
        allergens: [],
        city: "Bengaluru",
        budget: 500,
      }).success,
    ).toBe(false);

    expect(
      evalProfileInputSchema.safeParse({
        diet: "veg",
        allergens: ["   "],
        city: "Bengaluru",
        budget: 500,
      }).success,
    ).toBe(false);

    expect(
      evalProfileInputSchema.safeParse({
        diet: "veg",
        allergens: [],
        city: "   ",
        budget: 500,
      }).success,
    ).toBe(false);

    expect(
      evalProfileInputSchema.safeParse({
        diet: "veg",
        allergens: [],
        city: "Bengaluru",
      }).success,
    ).toBe(false);

    expect(
      evalProfileInputSchema.safeParse({
        diet: "veg",
        allergens: [],
        city: "NotACity",
        budget: 500,
      }).success,
    ).toBe(false);

    expect(
      evalProfileInputSchema.safeParse({
        diet: "veg",
        allergens: [],
        city: "Bengaluru",
        budget: 500,
        userId: "attacker",
      }).success,
    ).toBe(false);
  });
});

describe("allergen normalization and profile updates", () => {
  it("normalizes aliases, case, whitespace, and deduplicates allergens", () => {
    expect(
      normalizeAllergens([" Peanuts ", "PEANUT", "Tree Nuts", "tree-nut", "Milk", "Eggs"]),
    ).toEqual(["dairy", "egg", "peanut", "tree_nut"]);
  });

  it("rejects unexpected ownership fields on PATCH profile input", () => {
    expect(
      profileUpdateInputSchema.safeParse({
        city: "Pune",
        userId: "other-user",
      }).success,
    ).toBe(false);
    expect(
      profileUpdateInputSchema.safeParse({
        ownerId: "other-user",
      }).success,
    ).toBe(false);
    expect(
      profileUpdateInputSchema.safeParse({
        role: "admin",
      }).success,
    ).toBe(false);
  });

  it("preserves omitted allergens vs explicit empty array", () => {
    const omitted = profileUpdateInputSchema.parse({ city: "Mumbai" });
    expect(omitted.allergens).toBeUndefined();

    const cleared = profileUpdateInputSchema.parse({ allergens: [] });
    expect(cleared.allergens).toEqual([]);
  });
});
