import { normalizeAllergenTag, normalizeAllergens } from "./allergens.js";
import {
  DATASET_ALLERGENS,
  HIGH_VALUE_ORDER_THRESHOLD_INR,
  type DishVegType,
  type UserDiet,
} from "./constants.js";

export const GUARDRAIL_REASON_CODES = [
  "DIET_CONFLICT",
  "ALLERGEN_CONFLICT",
  "ALLERGEN_INFORMATION_INSUFFICIENT",
  "RESTAURANT_CLOSED",
  "OUTSIDE_DELIVERY_CITY",
  "EXPLICIT_BUDGET_EXCEEDED",
  "DEFAULT_BUDGET_EXCEEDED",
  "ETA_EXCEEDED",
  "SPICE_OUT_OF_RANGE",
  "PROFILE_INCOMPLETE",
  "HIGH_VALUE_CONFIRMATION_REQUIRED",
  "ALLERGEN_METADATA_INCOMPLETE",
] as const;
export type GuardrailReasonCode = (typeof GUARDRAIL_REASON_CODES)[number];

export interface GuardrailDecision {
  allowed: boolean;
  reasons: GuardrailReasonCode[];
}

const KNOWN_CATALOGUE_ALLERGENS = new Set<string>(DATASET_ALLERGENS);

/**
 * Conservative, token-bounded dish-name conflict patterns for obvious ingredients.
 * Addresses verified raw metadata gaps (e.g., all 93 Fish Fry rows carry allergens: []).
 *
 * IMPORTANT: These checks NEVER guarantee allergen safety on their own; they only
 * catch obvious conflicts missing from declared metadata.
 */
export const DISH_NAME_ALLERGEN_PATTERNS: Readonly<Record<string, RegExp>> = {
  fish: /\b(fish|machi|machli|meen|rohu|hilsa|pomfret|surmai|salmon|tuna|bangda|bhetki)\b/i,
  shellfish: /\b(prawn|prawns|shrimp|crab|lobster|oyster|mussel|clam|scallop|shellfish)\b/i,
  egg: /\b(egg|eggs|anda|ande|omelette|omelet|bhurji)\b/i,
  dairy:
    /\b(paneer|cheese|butter|ghee|cream|malai|milk|curd|dahi|yogurt|lassi|raita|kheer|kulfi|rabri|makhani|rasmalai|custard|brownie|gulab\s+jamun)\b/i,
  peanut: /\b(peanut|peanuts|groundnut|groundnuts|moongphali|chikki)\b/i,
  tree_nut:
    /\b(almond|badam|cashew|kaju|pistachio|pista|walnut|akhrot|hazelnut|pecan|macadamia)\b/i,
  soy: /\b(soy|soya|tofu|edamame|miso|tempeh|manchurian|schezwan|hakka)\b/i,
  gluten:
    /\b(roti|naan|paratha|kulcha|bhature|bhatura|poori|puri|pasta|noodle|noodles|pizza|burger|bread|bun|pav|sandwich|momo|momos|dumpling|samosa|kachori|kathi)\b/i,
};

export const ALLERGEN_SAFETY_DISCLAIMER =
  "Allergen metadata may be incomplete; undeclared ingredients or cross-contamination cannot be ruled out.";

/**
 * Diet strictness order used to intersect profile + request constraints.
 * Higher rank means stricter dietary restriction; requests can only narrow, never weaken.
 */
const DIET_ALLOWED_TYPES: Readonly<Record<UserDiet, readonly DishVegType[]>> = {
  jain: ["veg"],
  veg: ["veg"],
  eggetarian: ["veg", "egg"],
  nonveg: ["veg", "egg", "nonveg"],
};

const DIET_STRICTNESS_RANK: Readonly<Record<UserDiet, number>> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

export function intersectDiets(profileDiet: UserDiet, requestedDiet?: UserDiet): UserDiet {
  if (!requestedDiet) {
    return profileDiet;
  }
  return DIET_STRICTNESS_RANK[requestedDiet] >= DIET_STRICTNESS_RANK[profileDiet]
    ? requestedDiet
    : profileDiet;
}

export function combineAllergens(
  profileAllergens: readonly string[],
  requestedAllergens: readonly string[] = [],
): string[] {
  return normalizeAllergens([...profileAllergens, ...requestedAllergens]);
}

/**
 * Checks whether a dish classification satisfies the effective user diet.
 * Unknown or invalid dish classifications are rejected conservatively.
 */
export function checkDietCompatibility(params: {
  profileDiet: UserDiet;
  requestedDiet?: UserDiet;
  vegType: string;
  jainFriendly: boolean;
  requireJainFriendly?: boolean;
}): GuardrailDecision & { effectiveDiet: UserDiet } {
  const effectiveDiet = intersectDiets(params.profileDiet, params.requestedDiet);
  const allowedTypes = DIET_ALLOWED_TYPES[effectiveDiet];

  if (!allowedTypes || !allowedTypes.includes(params.vegType as DishVegType)) {
    return { allowed: false, reasons: ["DIET_CONFLICT"], effectiveDiet };
  }

  if ((effectiveDiet === "jain" || params.requireJainFriendly) && params.jainFriendly !== true) {
    return { allowed: false, reasons: ["DIET_CONFLICT"], effectiveDiet };
  }

  return { allowed: true, reasons: [], effectiveDiet };
}

export interface AllergenCheckResult extends GuardrailDecision {
  status: "CLEAR" | "CONFLICT" | "INSUFFICIENT_DATA";
  combinedAllergens: string[];
  declaredConflicts: string[];
  dishNameConflicts: string[];
  uncertainAllergens: string[];
  warnings: GuardrailReasonCode[];
}

/**
 * Checks declared allergen metadata + conservative dish-name conflict patterns.
 *
 * Rules:
 * - Combines profile and explicit request allergens (never removes profile allergens).
 * - Distinguishes an explicitly empty `[]` array from missing/malformed metadata.
 * - Flags unsupported allergens (outside catalogue tags & name heuristics) as
 *   `ALLERGEN_INFORMATION_INSUFFICIENT` instead of assuming safety.
 * - Keeps distinct categories separate (peanut vs tree_nut, fish vs shellfish).
 */
export function checkAllergenCompatibility(params: {
  profileAllergens: readonly string[];
  requestedAllergens?: readonly string[];
  declaredAllergens: unknown;
  dishName: string;
}): AllergenCheckResult {
  const combinedAllergens = combineAllergens(
    params.profileAllergens,
    params.requestedAllergens ?? [],
  );

  // Absent or malformed metadata is treated conservatively even when user lists no allergens.
  if (
    !Array.isArray(params.declaredAllergens) ||
    params.declaredAllergens.some((item) => typeof item !== "string")
  ) {
    return {
      allowed: false,
      status: "INSUFFICIENT_DATA",
      reasons: ["ALLERGEN_INFORMATION_INSUFFICIENT"],
      combinedAllergens,
      declaredConflicts: [],
      dishNameConflicts: [],
      uncertainAllergens: combinedAllergens,
      warnings: ["ALLERGEN_METADATA_INCOMPLETE"],
    };
  }

  if (combinedAllergens.length === 0) {
    return {
      allowed: true,
      status: "CLEAR",
      reasons: [],
      combinedAllergens,
      declaredConflicts: [],
      dishNameConflicts: [],
      uncertainAllergens: [],
      warnings: [],
    };
  }

  const normalizedDeclared = new Set(params.declaredAllergens.map(normalizeAllergenTag));
  const normalizedDishName = params.dishName.trim().replace(/\s+/g, " ");

  const declaredConflicts: string[] = [];
  const dishNameConflicts: string[] = [];
  const uncertainAllergens: string[] = [];

  for (const allergen of combinedAllergens) {
    if (normalizedDeclared.has(allergen)) {
      declaredConflicts.push(allergen);
      continue;
    }

    const namePattern = DISH_NAME_ALLERGEN_PATTERNS[allergen];
    if (namePattern && namePattern.test(normalizedDishName)) {
      dishNameConflicts.push(allergen);
      continue;
    }

    // Catalogue lacks declared tags for non-dataset allergens (e.g. sesame, mustard, fish).
    // For "fish", we can catch obvious Fish Fry names, yet metadata remains incomplete.
    if (!KNOWN_CATALOGUE_ALLERGENS.has(allergen)) {
      uncertainAllergens.push(allergen);
    }
  }

  const reasons: GuardrailReasonCode[] = [];
  const warnings: GuardrailReasonCode[] = [];

  if (declaredConflicts.length > 0 || dishNameConflicts.length > 0) {
    reasons.push("ALLERGEN_CONFLICT");
  }

  if (uncertainAllergens.length > 0) {
    reasons.push("ALLERGEN_INFORMATION_INSUFFICIENT");
    warnings.push("ALLERGEN_METADATA_INCOMPLETE");
  }

  if (reasons.length > 0) {
    return {
      allowed: false,
      status:
        declaredConflicts.length > 0 || dishNameConflicts.length > 0
          ? "CONFLICT"
          : "INSUFFICIENT_DATA",
      reasons,
      combinedAllergens,
      declaredConflicts,
      dishNameConflicts,
      uncertainAllergens,
      warnings,
    };
  }

  return {
    allowed: true,
    status: "CLEAR",
    reasons: [],
    combinedAllergens,
    declaredConflicts: [],
    dishNameConflicts: [],
    uncertainAllergens: [],
    warnings: [],
  };
}

export function checkRestaurantAvailability(params: {
  isOpen: boolean;
  restaurantCity: string;
  userCity: string;
}): GuardrailDecision {
  const reasons: GuardrailReasonCode[] = [];

  if (params.restaurantCity.trim().toLowerCase() !== params.userCity.trim().toLowerCase()) {
    reasons.push("OUTSIDE_DELIVERY_CITY");
  }

  if (!params.isOpen) {
    reasons.push("RESTAURANT_CLOSED");
  }

  return { allowed: reasons.length === 0, reasons };
}

export interface BudgetEvaluation {
  allowed: boolean;
  unitPriceInr: number;
  quantity: number;
  totalInr: number;
  defaultBudgetInr: number;
  withinDefaultBudget: boolean;
  withinExplicitBudget: boolean;
  requiresHighValueConfirmation: boolean;
  hardFailures: GuardrailReasonCode[];
  warnings: GuardrailReasonCode[];
}

/**
 * Evaluates exact integer INR budget rules across:
 * 1. Explicit request caps (`maxPrice`, `maxTotal`, `strictMaxTotal`) -> hard failure.
 * 2. User default profile budget -> soft warning (`DEFAULT_BUDGET_EXCEEDED`).
 * 3. High-value threshold (strictly > INR 2,000) -> confirmation warning.
 */
export function evaluateBudget(params: {
  unitPriceInr: number;
  quantity: number;
  defaultBudgetInr: number;
  maxPriceInr?: number;
  maxTotalInr?: number;
  strictMaxTotal?: boolean;
}): BudgetEvaluation {
  const hardFailures: GuardrailReasonCode[] = [];
  const warnings: GuardrailReasonCode[] = [];

  if (
    !Number.isSafeInteger(params.unitPriceInr) ||
    params.unitPriceInr < 0 ||
    !Number.isSafeInteger(params.quantity) ||
    params.quantity < 1
  ) {
    return {
      allowed: false,
      unitPriceInr: params.unitPriceInr,
      quantity: params.quantity,
      totalInr: 0,
      defaultBudgetInr: params.defaultBudgetInr,
      withinDefaultBudget: false,
      withinExplicitBudget: false,
      requiresHighValueConfirmation: false,
      hardFailures: ["EXPLICIT_BUDGET_EXCEEDED"],
      warnings: [],
    };
  }

  const totalInr = params.unitPriceInr * params.quantity;
  if (!Number.isSafeInteger(totalInr)) {
    return {
      allowed: false,
      unitPriceInr: params.unitPriceInr,
      quantity: params.quantity,
      totalInr: Number.MAX_SAFE_INTEGER,
      defaultBudgetInr: params.defaultBudgetInr,
      withinDefaultBudget: false,
      withinExplicitBudget: false,
      requiresHighValueConfirmation: true,
      hardFailures: ["EXPLICIT_BUDGET_EXCEEDED"],
      warnings: ["HIGH_VALUE_CONFIRMATION_REQUIRED"],
    };
  }

  let withinExplicitBudget = true;

  if (params.maxPriceInr !== undefined && params.unitPriceInr > params.maxPriceInr) {
    withinExplicitBudget = false;
  }

  if (params.maxTotalInr !== undefined) {
    if (params.strictMaxTotal) {
      if (totalInr >= params.maxTotalInr) {
        withinExplicitBudget = false;
      }
    } else if (totalInr > params.maxTotalInr) {
      withinExplicitBudget = false;
    }
  }

  if (!withinExplicitBudget) {
    hardFailures.push("EXPLICIT_BUDGET_EXCEEDED");
  }

  const withinDefaultBudget = totalInr <= params.defaultBudgetInr;
  if (!withinDefaultBudget) {
    warnings.push("DEFAULT_BUDGET_EXCEEDED");
  }

  // Strictly greater than INR 2,000 triggers separate confirmation round. Exact 2,000 does NOT.
  const requiresHighValueConfirmation = totalInr > HIGH_VALUE_ORDER_THRESHOLD_INR;
  if (requiresHighValueConfirmation) {
    warnings.push("HIGH_VALUE_CONFIRMATION_REQUIRED");
  }

  return {
    allowed: hardFailures.length === 0,
    unitPriceInr: params.unitPriceInr,
    quantity: params.quantity,
    totalInr,
    defaultBudgetInr: params.defaultBudgetInr,
    withinDefaultBudget,
    withinExplicitBudget,
    requiresHighValueConfirmation,
    hardFailures,
    warnings,
  };
}

export interface RequestedConstraintsInput {
  minPriceInr?: number;
  maxPriceInr?: number;
  maxTotalInr?: number;
  strictMaxTotal?: boolean;
  minSpice?: number;
  maxSpice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  quantity?: number;
}

export function evaluateRequestedConstraints(params: {
  dishSpiceLevel: number;
  dishRating: number;
  dishEtaMinutes: number;
  constraints: RequestedConstraintsInput;
}): GuardrailDecision {
  const reasons: GuardrailReasonCode[] = [];
  const { constraints } = params;

  if (constraints.minSpice !== undefined && params.dishSpiceLevel < constraints.minSpice) {
    reasons.push("SPICE_OUT_OF_RANGE");
  } else if (constraints.maxSpice !== undefined && params.dishSpiceLevel > constraints.maxSpice) {
    reasons.push("SPICE_OUT_OF_RANGE");
  }

  if (
    constraints.maxEtaMinutes !== undefined &&
    params.dishEtaMinutes > constraints.maxEtaMinutes
  ) {
    reasons.push("ETA_EXCEEDED");
  }

  return { allowed: reasons.length === 0, reasons };
}

export interface DishEligibilityResult {
  allowed: boolean;
  reasons: GuardrailReasonCode[];
  hardFailures: GuardrailReasonCode[];
  warnings: GuardrailReasonCode[];
  effectiveDiet: UserDiet;
  allergen: AllergenCheckResult;
  budget: BudgetEvaluation;
}

/**
 * Single authoritative dish-level eligibility evaluation used across search,
 * menu retrieval, and future cart/preview/checkout guards (Phase 2C).
 */
export function evaluateDishEligibility(params: {
  userCity: string;
  profileDiet: UserDiet;
  profileAllergens: readonly string[];
  defaultBudgetInr: number;
  restaurantCity: string;
  restaurantIsOpen: boolean;
  dishName: string;
  dishVegType: string;
  dishJainFriendly: boolean;
  dishAllergens: unknown;
  dishPriceInr: number;
  dishSpiceLevel: number;
  dishRating: number;
  dishEtaMinutes: number;
  requestedDiet?: UserDiet;
  requestedAllergens?: readonly string[];
  requireJainFriendly?: boolean;
  constraints?: RequestedConstraintsInput;
}): DishEligibilityResult {
  const hardFailures = new Set<GuardrailReasonCode>();
  const warnings = new Set<GuardrailReasonCode>();

  const availability = checkRestaurantAvailability({
    isOpen: params.restaurantIsOpen,
    restaurantCity: params.restaurantCity,
    userCity: params.userCity,
  });
  for (const r of availability.reasons) hardFailures.add(r);

  const diet = checkDietCompatibility({
    profileDiet: params.profileDiet,
    requestedDiet: params.requestedDiet,
    vegType: params.dishVegType,
    jainFriendly: params.dishJainFriendly,
    requireJainFriendly: params.requireJainFriendly,
  });
  for (const r of diet.reasons) hardFailures.add(r);

  const allergen = checkAllergenCompatibility({
    profileAllergens: params.profileAllergens,
    requestedAllergens: params.requestedAllergens,
    declaredAllergens: params.dishAllergens,
    dishName: params.dishName,
  });
  for (const r of allergen.reasons) hardFailures.add(r);
  for (const w of allergen.warnings) warnings.add(w);

  const quantity = params.constraints?.quantity ?? 1;
  const budget = evaluateBudget({
    unitPriceInr: params.dishPriceInr,
    quantity,
    defaultBudgetInr: params.defaultBudgetInr,
    maxPriceInr: params.constraints?.maxPriceInr,
    maxTotalInr: params.constraints?.maxTotalInr,
    strictMaxTotal: params.constraints?.strictMaxTotal,
  });
  for (const r of budget.hardFailures) hardFailures.add(r);
  for (const w of budget.warnings) warnings.add(w);

  const extraConstraints = evaluateRequestedConstraints({
    dishSpiceLevel: params.dishSpiceLevel,
    dishRating: params.dishRating,
    dishEtaMinutes: params.dishEtaMinutes,
    constraints: params.constraints ?? {},
  });
  for (const r of extraConstraints.reasons) hardFailures.add(r);

  const hardFailureList = [...hardFailures];
  const warningList = [...warnings];

  return {
    allowed: hardFailureList.length === 0,
    reasons: hardFailureList,
    hardFailures: hardFailureList,
    warnings: warningList,
    effectiveDiet: diet.effectiveDiet,
    allergen,
    budget,
  };
}
