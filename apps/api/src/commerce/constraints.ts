import {
  activeOrderConstraintsSchema,
  calculateTravelMinutes,
  combineAllergens,
  haversineDistanceKm,
  intersectDiets,
  normalizeAllergens,
  type ActiveOrderConstraints,
  type ConstraintPatch,
  type EtaBreakdown,
  type EtaLocationSource,
  type GeoPoint,
  type UserDiet,
} from "@twiggy/shared";
import { sha256Hex } from "@twiggy/db";
import { HttpError } from "../middleware/error-handler.js";

export function parseStoredConstraints(raw: unknown): ActiveOrderConstraints {
  const parsed = activeOrderConstraintsSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return { requestedAllergens: [] };
  }
  return {
    ...parsed.data,
    requestedAllergens: normalizeAllergens(parsed.data.requestedAllergens),
  };
}

/**
 * Merges an incoming constraint patch onto persisted cart constraints.
 *
 * Rules:
 * - Omitted fields preserve existing active constraints (never silently dropped).
 * - `requestedAllergens` always unions with existing active allergens unless
 *   `reviseExisting: true` explicitly replaces the active request-level list.
 * - Relaxing/clearing numeric/spice/ETA caps requires `reviseExisting: true`.
 * - Permanent profile diet & allergens are NEVER modified or weakened here.
 */
export function mergeActiveConstraints(
  existingRaw: unknown,
  patch: ConstraintPatch | undefined,
  profileDiet: UserDiet,
): ActiveOrderConstraints {
  const existing = parseStoredConstraints(existingRaw);
  if (!patch) {
    return existing;
  }

  const revise = patch.reviseExisting === true;

  const requestedDiet =
    patch.requestedDiet !== undefined
      ? revise
        ? intersectDiets(profileDiet, patch.requestedDiet)
        : intersectDiets(existing.requestedDiet ?? profileDiet, patch.requestedDiet)
      : existing.requestedDiet;

  const requestedAllergens =
    patch.requestedAllergens !== undefined
      ? revise
        ? normalizeAllergens(patch.requestedAllergens)
        : combineAllergens(existing.requestedAllergens, patch.requestedAllergens)
      : existing.requestedAllergens;

  function mergeUpperBound(
    prev: number | undefined,
    next: number | null | undefined,
    label: string,
  ) {
    if (next === undefined) return prev;
    if (next === null) {
      if (!revise && prev !== undefined) {
        throw new HttpError(
          400,
          "CONSTRAINT_REVISION_REQUIRED",
          `Clearing active ${label} requires reviseExisting: true.`,
        );
      }
      return undefined;
    }
    if (!revise && prev !== undefined && next > prev) {
      throw new HttpError(
        400,
        "CONSTRAINT_REVISION_REQUIRED",
        `Relaxing active ${label} from ${prev} to ${next} requires reviseExisting: true.`,
      );
    }
    return next;
  }

  function mergeLowerBound(
    prev: number | undefined,
    next: number | null | undefined,
    label: string,
  ) {
    if (next === undefined) return prev;
    if (next === null) {
      if (!revise && prev !== undefined) {
        throw new HttpError(
          400,
          "CONSTRAINT_REVISION_REQUIRED",
          `Clearing active ${label} requires reviseExisting: true.`,
        );
      }
      return undefined;
    }
    if (!revise && prev !== undefined && next < prev) {
      throw new HttpError(
        400,
        "CONSTRAINT_REVISION_REQUIRED",
        `Relaxing active ${label} from ${prev} to ${next} requires reviseExisting: true.`,
      );
    }
    return next;
  }

  const maxTotalInr = mergeUpperBound(existing.maxTotalInr, patch.maxTotalInr, "maxTotalInr");
  const maxPriceInr = mergeUpperBound(existing.maxPriceInr, patch.maxPriceInr, "maxPriceInr");
  const maxEtaMinutes = mergeUpperBound(
    existing.maxEtaMinutes,
    patch.maxEtaMinutes,
    "maxEtaMinutes",
  );
  const minSpice = mergeLowerBound(existing.minSpice, patch.minSpice, "minSpice");
  const maxSpice = mergeUpperBound(existing.maxSpice, patch.maxSpice, "maxSpice");

  if (minSpice !== undefined && maxSpice !== undefined && minSpice > maxSpice) {
    throw new HttpError(400, "VALIDATION_ERROR", "minSpice cannot be greater than maxSpice.");
  }

  let strictMaxTotal = existing.strictMaxTotal;
  if (patch.strictMaxTotal === null) {
    if (!revise && existing.strictMaxTotal) {
      throw new HttpError(
        400,
        "CONSTRAINT_REVISION_REQUIRED",
        "Relaxing strictMaxTotal requires reviseExisting: true.",
      );
    }
    strictMaxTotal = undefined;
  } else if (patch.strictMaxTotal !== undefined) {
    if (!revise && existing.strictMaxTotal === true && patch.strictMaxTotal === false) {
      throw new HttpError(
        400,
        "CONSTRAINT_REVISION_REQUIRED",
        "Relaxing strictMaxTotal requires reviseExisting: true.",
      );
    }
    strictMaxTotal = patch.strictMaxTotal;
  }

  return {
    ...(requestedDiet !== undefined ? { requestedDiet } : {}),
    requestedAllergens,
    ...(maxTotalInr !== undefined ? { maxTotalInr } : {}),
    ...(strictMaxTotal !== undefined ? { strictMaxTotal } : {}),
    ...(maxPriceInr !== undefined ? { maxPriceInr } : {}),
    ...(maxEtaMinutes !== undefined ? { maxEtaMinutes } : {}),
    ...(minSpice !== undefined ? { minSpice } : {}),
    ...(maxSpice !== undefined ? { maxSpice } : {}),
  };
}

/**
 * Single-restaurant cart ETA: max(item.prepMinutes) + ONE travel estimate.
 * Never sums restaurant travel time per dish.
 */
export function computeCartEta(params: {
  prepMinutesList: readonly number[];
  restaurantCoords: GeoPoint;
  userCoords: GeoPoint;
  locationSource: EtaLocationSource;
  deliverySpeedKmph: number;
}): EtaBreakdown {
  const maxPrepMinutes = Math.max(...params.prepMinutesList);
  const exactDistanceKm = haversineDistanceKm(params.restaurantCoords, params.userCoords);
  const travelMinutes = calculateTravelMinutes(exactDistanceKm, params.deliverySpeedKmph);

  return {
    distanceKm: Number(exactDistanceKm.toFixed(2)),
    prepMinutes: maxPrepMinutes,
    travelMinutes,
    etaMinutes: maxPrepMinutes + travelMinutes,
    locationSource: params.locationSource,
    isEstimated: true,
  };
}

export interface CanonicalOrderSnapshot {
  userId: string;
  cartId: string;
  cartVersion: number;
  restaurantId: string;
  restaurantCity: string;
  deliveryAddress: string;
  effectiveDiet: string;
  combinedAllergens: string[];
  activeConstraints: ActiveOrderConstraints;
  items: Array<{
    dishId: string;
    name: string;
    quantity: number;
    unitPriceInr: number;
    vegType: string;
    jainFriendly: boolean;
    allergens: string[];
  }>;
  totalAmountInr: number;
  etaMinutes: number;
}

/**
 * Deterministic canonical snapshot digest (SHA-256) with ZERO volatile timestamps.
 */
export function computeCanonicalSnapshotDigest(snapshot: CanonicalOrderSnapshot): string {
  const canonical = {
    userId: snapshot.userId,
    cartId: snapshot.cartId,
    cartVersion: snapshot.cartVersion,
    restaurantId: snapshot.restaurantId,
    restaurantCity: snapshot.restaurantCity,
    deliveryAddress: snapshot.deliveryAddress,
    effectiveDiet: snapshot.effectiveDiet,
    combinedAllergens: [...snapshot.combinedAllergens].sort(),
    activeConstraints: {
      requestedDiet: snapshot.activeConstraints.requestedDiet ?? null,
      requestedAllergens: [...snapshot.activeConstraints.requestedAllergens].sort(),
      maxTotalInr: snapshot.activeConstraints.maxTotalInr ?? null,
      strictMaxTotal: snapshot.activeConstraints.strictMaxTotal ?? null,
      maxPriceInr: snapshot.activeConstraints.maxPriceInr ?? null,
      maxEtaMinutes: snapshot.activeConstraints.maxEtaMinutes ?? null,
      minSpice: snapshot.activeConstraints.minSpice ?? null,
      maxSpice: snapshot.activeConstraints.maxSpice ?? null,
    },
    items: [...snapshot.items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((item) => ({
        dishId: item.dishId,
        name: item.name,
        quantity: item.quantity,
        unitPriceInr: item.unitPriceInr,
        vegType: item.vegType,
        jainFriendly: item.jainFriendly,
        allergens: [...item.allergens].sort(),
      })),
    totalAmountInr: snapshot.totalAmountInr,
    etaMinutes: snapshot.etaMinutes,
  };

  return sha256Hex(JSON.stringify(canonical));
}
