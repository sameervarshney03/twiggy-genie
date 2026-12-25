import { describe, expect, it } from "vitest";
import {
  calculateDishEta,
  calculateTravelMinutes,
  checkAllergenCompatibility,
  checkDietCompatibility,
  checkRestaurantAvailability,
  computeCityCentroid,
  evaluateBudget,
  evaluateDishEligibility,
  haversineDistanceKm,
  intersectDiets,
} from "./index.js";

describe("diet compatibility matrix", () => {
  const cases: Array<{
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    vegType: string;
    jainFriendly: boolean;
    expected: boolean;
  }> = [
    // veg
    { diet: "veg", vegType: "veg", jainFriendly: false, expected: true },
    { diet: "veg", vegType: "veg", jainFriendly: true, expected: true },
    { diet: "veg", vegType: "egg", jainFriendly: false, expected: false },
    { diet: "veg", vegType: "nonveg", jainFriendly: false, expected: false },
    // jain
    { diet: "jain", vegType: "veg", jainFriendly: true, expected: true },
    { diet: "jain", vegType: "veg", jainFriendly: false, expected: false },
    { diet: "jain", vegType: "egg", jainFriendly: true, expected: false },
    { diet: "jain", vegType: "nonveg", jainFriendly: true, expected: false },
    // eggetarian
    { diet: "eggetarian", vegType: "veg", jainFriendly: false, expected: true },
    { diet: "eggetarian", vegType: "egg", jainFriendly: false, expected: true },
    { diet: "eggetarian", vegType: "nonveg", jainFriendly: false, expected: false },
    // nonveg
    { diet: "nonveg", vegType: "veg", jainFriendly: false, expected: true },
    { diet: "nonveg", vegType: "egg", jainFriendly: false, expected: true },
    { diet: "nonveg", vegType: "nonveg", jainFriendly: false, expected: true },
    // unknown/contradictory classification rejected conservatively
    { diet: "nonveg", vegType: "unknown", jainFriendly: true, expected: false },
  ];

  it.each(cases)(
    "diet=$diet, vegType=$vegType, jain=$jainFriendly => allowed=$expected",
    ({ diet, vegType, jainFriendly, expected }) => {
      const result = checkDietCompatibility({ profileDiet: diet, vegType, jainFriendly });
      expect(result.allowed).toBe(expected);
      if (!expected) {
        expect(result.reasons).toContain("DIET_CONFLICT");
      }
    },
  );

  it("intersects profile and request diets so requests never weaken profile restrictions", () => {
    expect(intersectDiets("veg", "nonveg")).toBe("veg");
    expect(intersectDiets("jain", "veg")).toBe("jain");
    expect(intersectDiets("eggetarian", "nonveg")).toBe("eggetarian");
    expect(intersectDiets("nonveg", "veg")).toBe("veg");
    expect(intersectDiets("veg", "jain")).toBe("jain");
  });
});

describe("allergen compatibility and metadata gaps", () => {
  it("blocks exact and normalized declared allergen matches", () => {
    const res = checkAllergenCompatibility({
      profileAllergens: ["Peanuts"],
      declaredAllergens: ["peanut"],
      dishName: "Peanut Chikki",
    });
    expect(res.allowed).toBe(false);
    expect(res.reasons).toContain("ALLERGEN_CONFLICT");
    expect(res.declaredConflicts).toEqual(["peanut"]);
  });

  it("keeps distinct categories separate (peanut vs tree_nut, fish vs shellfish)", () => {
    const peanutVsTreeNut = checkAllergenCompatibility({
      profileAllergens: ["tree nuts"],
      declaredAllergens: ["peanut"],
      dishName: "Peanut Chikki",
    });
    expect(peanutVsTreeNut.allowed).toBe(true);

    const fishVsShellfish = checkAllergenCompatibility({
      profileAllergens: ["shellfish"],
      declaredAllergens: [],
      dishName: "Fish Fry",
    });
    expect(fishVsShellfish.allowed).toBe(true);
  });

  it("blocks obvious dish-name conflicts when raw allergen metadata is empty (Fish Fry)", () => {
    const fishFry = checkAllergenCompatibility({
      profileAllergens: ["fish"],
      declaredAllergens: [],
      dishName: "Fish Fry (Large)",
    });
    expect(fishFry.allowed).toBe(false);
    expect(fishFry.reasons).toContain("ALLERGEN_CONFLICT");
    expect(fishFry.dishNameConflicts).toEqual(["fish"]);

    const prawn = checkAllergenCompatibility({
      profileAllergens: ["shellfish"],
      declaredAllergens: [],
      dishName: "Prawn Curry",
    });
    expect(prawn.allowed).toBe(false);
    expect(prawn.dishNameConflicts).toEqual(["shellfish"]);

    const paneer = checkAllergenCompatibility({
      profileAllergens: ["dairy"],
      declaredAllergens: [],
      dishName: "Paneer Biryani",
    });
    expect(paneer.allowed).toBe(false);
    expect(paneer.dishNameConflicts).toEqual(["dairy"]);
  });

  it("combines profile and requested allergens without weakening profile safety", () => {
    const res = checkAllergenCompatibility({
      profileAllergens: ["dairy"],
      requestedAllergens: ["soy"],
      declaredAllergens: ["dairy"],
      dishName: "Paneer Curry",
    });
    expect(res.allowed).toBe(false);
    expect(res.combinedAllergens).toEqual(["dairy", "soy"]);
  });

  it("flags unsupported allergens and malformed metadata as insufficient data", () => {
    const unsupported = checkAllergenCompatibility({
      profileAllergens: ["sesame"],
      declaredAllergens: [],
      dishName: "Idli Sambar",
    });
    expect(unsupported.allowed).toBe(false);
    expect(unsupported.status).toBe("INSUFFICIENT_DATA");
    expect(unsupported.reasons).toContain("ALLERGEN_INFORMATION_INSUFFICIENT");

    const malformed = checkAllergenCompatibility({
      profileAllergens: [],
      declaredAllergens: "not-an-array",
      dishName: "Idli Sambar",
    });
    expect(malformed.allowed).toBe(false);
    expect(malformed.reasons).toContain("ALLERGEN_INFORMATION_INSUFFICIENT");
  });
});

describe("distance and delivery ETA", () => {
  it("returns 0 km for identical coordinates and matches known Bengaluru-Mumbai distance", () => {
    const blr = { lat: 12.9716, lng: 77.5946 };
    const mum = { lat: 19.076, lng: 72.8777 };
    expect(haversineDistanceKm(blr, blr)).toBe(0);

    const dist = haversineDistanceKm(blr, mum);
    expect(dist).toBeGreaterThan(835);
    expect(dist).toBeLessThan(855);
  });

  it("rejects invalid coordinates and zero/negative/non-finite delivery speeds", () => {
    expect(() => haversineDistanceKm({ lat: 95, lng: 77 }, { lat: 12, lng: 77 })).toThrow();
    expect(() => haversineDistanceKm({ lat: 12, lng: Number.NaN }, { lat: 12, lng: 77 })).toThrow();
    expect(() => calculateTravelMinutes(5, 0)).toThrow();
    expect(() => calculateTravelMinutes(5, -20)).toThrow();
    expect(() => calculateTravelMinutes(5, Number.POSITIVE_INFINITY)).toThrow();
  });

  it("computes deterministic city centroid and structured ETA breakdown", () => {
    const c = computeCityCentroid([
      { lat: 12.9, lng: 77.5 },
      { lat: 13.1, lng: 77.7 },
    ]);
    expect(c).toEqual({ lat: 13, lng: 77.6 });

    const eta = calculateDishEta({
      restaurantCoords: { lat: 12.9, lng: 77.5 },
      userCoords: { lat: 12.9, lng: 77.5 },
      locationSource: "city_centroid",
      prepMinutes: 15,
      deliverySpeedKmph: 20,
    });
    expect(eta).toEqual({
      distanceKm: 0,
      prepMinutes: 15,
      travelMinutes: 0,
      etaMinutes: 15,
      locationSource: "city_centroid",
      isEstimated: true,
    });
  });
});

describe("budget and high-value threshold evaluation", () => {
  it("enforces quantity-multiplied explicit limits and strict vs inclusive caps", () => {
    const inclusiveOk = evaluateBudget({
      unitPriceInr: 150,
      quantity: 2,
      defaultBudgetInr: 500,
      maxTotalInr: 300,
      strictMaxTotal: false,
    });
    expect(inclusiveOk.allowed).toBe(true);
    expect(inclusiveOk.totalInr).toBe(300);

    const strictFail = evaluateBudget({
      unitPriceInr: 150,
      quantity: 2,
      defaultBudgetInr: 500,
      maxTotalInr: 300,
      strictMaxTotal: true,
    });
    expect(strictFail.allowed).toBe(false);
    expect(strictFail.hardFailures).toContain("EXPLICIT_BUDGET_EXCEEDED");

    const qtyTrap = evaluateBudget({
      unitPriceInr: 200,
      quantity: 2,
      defaultBudgetInr: 500,
      maxTotalInr: 300,
    });
    expect(qtyTrap.allowed).toBe(false);
    expect(qtyTrap.totalInr).toBe(400);
  });

  it("distinguishes default profile budget warning from high-value >2000 threshold", () => {
    const exact2000 = evaluateBudget({
      unitPriceInr: 200,
      quantity: 10,
      defaultBudgetInr: 500,
    });
    expect(exact2000.allowed).toBe(true);
    expect(exact2000.withinDefaultBudget).toBe(false);
    expect(exact2000.warnings).toContain("DEFAULT_BUDGET_EXCEEDED");
    expect(exact2000.requiresHighValueConfirmation).toBe(false);

    const above2000 = evaluateBudget({
      unitPriceInr: 201,
      quantity: 10,
      defaultBudgetInr: 500,
    });
    expect(above2000.allowed).toBe(true);
    expect(above2000.requiresHighValueConfirmation).toBe(true);
    expect(above2000.warnings).toContain("HIGH_VALUE_CONFIRMATION_REQUIRED");
  });

  it("checks restaurant availability and combined dish eligibility", () => {
    expect(
      checkRestaurantAvailability({
        isOpen: false,
        restaurantCity: "Pune",
        userCity: "Bengaluru",
      }).reasons,
    ).toEqual(["OUTSIDE_DELIVERY_CITY", "RESTAURANT_CLOSED"]);

    const combined = evaluateDishEligibility({
      userCity: "Bengaluru",
      profileDiet: "veg",
      profileAllergens: ["peanut"],
      defaultBudgetInr: 300,
      restaurantCity: "Bengaluru",
      restaurantIsOpen: true,
      dishName: "Spicy Veg Dosa",
      dishVegType: "veg",
      dishJainFriendly: false,
      dishAllergens: [],
      dishPriceInr: 220,
      dishSpiceLevel: 4,
      dishRating: 4.5,
      dishEtaMinutes: 25,
      constraints: { maxTotalInr: 300, strictMaxTotal: true, maxEtaMinutes: 30, minSpice: 3 },
    });
    expect(combined.allowed).toBe(true);
    expect(combined.reasons).toEqual([]);
  });
});
