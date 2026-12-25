import {
  addCartItemInputSchema,
  placeOrderInputSchema,
  updateCartItemInputSchema,
} from "@twiggy/shared";
import { describe, expect, it } from "vitest";
import {
  computeCanonicalSnapshotDigest,
  computeCartEta,
  mergeActiveConstraints,
  type CanonicalOrderSnapshot,
} from "./constraints.js";
import {
  buildLifecycleTimeline,
  canCancelOrderStatus,
  isTerminalOrderStatus,
  reconcileOrderStatus,
} from "./order-lifecycle.js";

describe("cart & checkout Zod schemas (strict security checks)", () => {
  it("rejects client-supplied price, total, userId, vegType, or bypass flags", () => {
    expect(
      addCartItemInputSchema.safeParse({ dishId: "D0001", quantity: 1, unitPriceInr: 1 }).success,
    ).toBe(false);
    expect(
      addCartItemInputSchema.safeParse({ dishId: "D0001", quantity: 1, userId: "victim" }).success,
    ).toBe(false);
    expect(addCartItemInputSchema.safeParse({ dishId: "D0001", quantity: -2 }).success).toBe(false);
    expect(addCartItemInputSchema.safeParse({ dishId: "D0001", quantity: 1.5 }).success).toBe(
      false,
    );
    expect(addCartItemInputSchema.safeParse({ dishId: "D0001", quantity: 999 }).success).toBe(
      false,
    );

    // No highValueConfirmed bypass boolean allowed on place_order!
    expect(
      placeOrderInputSchema.safeParse({
        confirmation_id: "00000000-0000-4000-8000-000000000001",
        highValueConfirmed: true,
      }).success,
    ).toBe(false);

    // PATCH requires quantity and/or replaceWithDishId
    expect(updateCartItemInputSchema.safeParse({}).success).toBe(false);
    expect(updateCartItemInputSchema.safeParse({ replaceWithDishId: "D0002" }).success).toBe(true);
  });
});

describe("persistent request constraints merging", () => {
  it("preserves omitted hard constraints and unions request allergens", () => {
    const first = mergeActiveConstraints(
      {},
      {
        maxTotalInr: 300,
        strictMaxTotal: true,
        requestedAllergens: ["peanuts"],
        maxEtaMinutes: 30,
      },
      "veg",
    );
    expect(first).toEqual({
      requestedAllergens: ["peanut"],
      maxTotalInr: 300,
      strictMaxTotal: true,
      maxEtaMinutes: 30,
    });

    // Subsequent partial update omits maxTotalInr/allergens -> preserved!
    const second = mergeActiveConstraints(first, { requestedAllergens: ["soy"] }, "veg");
    expect(second.maxTotalInr).toBe(300);
    expect(second.strictMaxTotal).toBe(true);
    expect(second.maxEtaMinutes).toBe(30);
    expect(second.requestedAllergens).toEqual(["peanut", "soy"]);
  });

  it("blocks relaxing caps without reviseExisting: true and never weakens profile diet", () => {
    const existing = { requestedAllergens: ["peanut"], maxTotalInr: 300, strictMaxTotal: true };

    expect(() => mergeActiveConstraints(existing, { maxTotalInr: 500 }, "veg")).toThrow(
      /reviseExisting/i,
    );
    expect(() => mergeActiveConstraints(existing, { maxTotalInr: null }, "veg")).toThrow(
      /reviseExisting/i,
    );

    const revised = mergeActiveConstraints(
      existing,
      { maxTotalInr: 500, strictMaxTotal: false, requestedDiet: "nonveg", reviseExisting: true },
      "veg",
    );
    expect(revised.maxTotalInr).toBe(500);
    expect(revised.strictMaxTotal).toBe(false);
    // Profile diet is veg, so requesting nonveg MUST remain veg
    expect(revised.requestedDiet).toBe("veg");
  });
});

describe("single-restaurant cart ETA & canonical snapshot digest", () => {
  it("uses max(prepMinutes) + ONE travel estimate (never sums travel time)", () => {
    const eta = computeCartEta({
      prepMinutesList: [10, 22, 14],
      restaurantCoords: { lat: 12.9, lng: 77.5 },
      userCoords: { lat: 12.95, lng: 77.55 },
      locationSource: "city_centroid",
      deliverySpeedKmph: 20,
    });
    expect(eta.prepMinutes).toBe(22);
    expect(eta.etaMinutes).toBe(22 + eta.travelMinutes);
    expect(eta.locationSource).toBe("city_centroid");
    expect(eta.isEstimated).toBe(true);
  });

  it("produces identical SHA-256 digest regardless of item ordering and changes on price delta", () => {
    const base: CanonicalOrderSnapshot = {
      userId: "u1",
      cartId: "c1",
      cartVersion: 2,
      restaurantId: "R001",
      restaurantCity: "Bengaluru",
      deliveryAddress: "12 MG Road",
      effectiveDiet: "veg",
      combinedAllergens: ["peanut", "dairy"],
      activeConstraints: { requestedAllergens: ["peanut"] },
      items: [
        {
          dishId: "D0002",
          name: "Idli Sambar",
          quantity: 1,
          unitPriceInr: 140,
          vegType: "veg",
          jainFriendly: true,
          allergens: [],
        },
        {
          dishId: "D0001",
          name: "Masala Dosa",
          quantity: 2,
          unitPriceInr: 200,
          vegType: "veg",
          jainFriendly: false,
          allergens: ["dairy"],
        },
      ],
      totalAmountInr: 540,
      etaMinutes: 20,
    };

    const reordered: CanonicalOrderSnapshot = {
      ...base,
      combinedAllergens: ["dairy", "peanut"],
      items: [base.items[1]!, base.items[0]!],
    };

    expect(computeCanonicalSnapshotDigest(base)).toBe(computeCanonicalSnapshotDigest(reordered));

    const priceChanged: CanonicalOrderSnapshot = {
      ...base,
      totalAmountInr: 560,
      items: [{ ...base.items[0]!, unitPriceInr: 160 }, base.items[1]!],
    };
    expect(computeCanonicalSnapshotDigest(base)).not.toBe(
      computeCanonicalSnapshotDigest(priceChanged),
    );
  });
});

describe("order lifecycle simulator (accelerated 0/15/30/60/90s)", () => {
  const placedAt = new Date("2026-12-25T10:00:00Z");
  const atSeconds = (sec: number) => new Date(placedAt.getTime() + sec * 1000);

  it("advances deterministically through all boundary timestamps", () => {
    expect(reconcileOrderStatus("PLACED", placedAt, atSeconds(0))).toBe("PLACED");
    expect(reconcileOrderStatus("PLACED", placedAt, atSeconds(14))).toBe("PLACED");
    expect(reconcileOrderStatus("PLACED", placedAt, atSeconds(15))).toBe("ACCEPTED");
    expect(reconcileOrderStatus("PLACED", placedAt, atSeconds(29))).toBe("ACCEPTED");
    expect(reconcileOrderStatus("PLACED", placedAt, atSeconds(30))).toBe("PREPARING");
    expect(reconcileOrderStatus("PLACED", placedAt, atSeconds(59))).toBe("PREPARING");
    expect(reconcileOrderStatus("PLACED", placedAt, atSeconds(60))).toBe("OUT_FOR_DELIVERY");
    expect(reconcileOrderStatus("PLACED", placedAt, atSeconds(89))).toBe("OUT_FOR_DELIVERY");
    expect(reconcileOrderStatus("PLACED", placedAt, atSeconds(90))).toBe("DELIVERED");
    // Restart recovery: jumping straight from PLACED -> 1000s later -> DELIVERED
    expect(reconcileOrderStatus("PLACED", placedAt, atSeconds(1000))).toBe("DELIVERED");
  });

  it("never regresses or leaves terminal states CANCELLED / DELIVERED", () => {
    expect(reconcileOrderStatus("CANCELLED", placedAt, atSeconds(500))).toBe("CANCELLED");
    expect(reconcileOrderStatus("DELIVERED", placedAt, atSeconds(5))).toBe("DELIVERED");
    expect(reconcileOrderStatus("PREPARING", placedAt, atSeconds(10))).toBe("PREPARING");
  });

  it("enforces cancellation cutoff strictly (PLACED & ACCEPTED only)", () => {
    expect(canCancelOrderStatus("PLACED")).toBe(true);
    expect(canCancelOrderStatus("ACCEPTED")).toBe(true);
    expect(canCancelOrderStatus("PREPARING")).toBe(false);
    expect(canCancelOrderStatus("OUT_FOR_DELIVERY")).toBe(false);
    expect(canCancelOrderStatus("DELIVERED")).toBe(false);
    expect(canCancelOrderStatus("CANCELLED")).toBe(false);
    expect(isTerminalOrderStatus("DELIVERED")).toBe(true);
    expect(isTerminalOrderStatus("CANCELLED")).toBe(true);
    expect(isTerminalOrderStatus("PREPARING")).toBe(false);

    const tl = buildLifecycleTimeline("PREPARING");
    expect(tl.find((s) => s.status === "ACCEPTED")?.reached).toBe(true);
    expect(tl.find((s) => s.status === "PREPARING")?.reached).toBe(true);
    expect(tl.find((s) => s.status === "OUT_FOR_DELIVERY")?.reached).toBe(false);
  });
});
