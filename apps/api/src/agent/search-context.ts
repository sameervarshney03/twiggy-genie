import { DATASET_CUISINES, type DatasetCuisine, type UserDiet } from "@twiggy/shared";

/**
 * Conversation-scoped active search preferences stored separately from permanent
 * user profile preferences inside `conversations.active_context_json`.
 *
 * Never derived from the conversation title and never weakens permanent profile
 * diet or allergen restrictions.
 */
export interface ActiveSearchPreferences {
  cuisine?: DatasetCuisine;
  diet?: UserDiet;
  allergens?: string[];
  query?: string;
  minSpice?: number;
  maxSpice?: number;
  maxPriceInr?: number;
  maxTotalInr?: number;
  strictMaxTotal?: boolean;
  maxEtaMinutes?: number;
  quantity?: number;
  jainFriendly?: boolean;
}

const VALID_CUISINE_MAP = new Map<string, DatasetCuisine>(
  DATASET_CUISINES.map((c) => [c.toLowerCase(), c]),
);

const GENERIC_CONTINUATION_PATTERN =
  /^(?:ok(?:ay)?|yes|yep|yeah|sure|haan+|ha|please|pls|alright|fine|great)?[\s,!.]*(?:show(?:\s+me)?(?:\s+(?:the\s+)?(?:food|options|results|dishes|them|more|it|some(?:\s+food|\s+options)?))?|more\s+options|next(?:\s+page)?|dikha(?:o|do|de|na|iye)?|bata(?:o|do|iye)?|aur\s+(?:dikhao|batao|options)|find\s+(?:me\s+)?(?:food|options|something)|go\s+ahead|proceed|continue)[\s!?.]*$/i;

const SHOW_MORE_PATTERN =
  /^(?:ok(?:ay)?|please|pls)?[\s,!.]*(?:show(?:\s+me)?\s+more(?:\s+(?:food|options|dishes|results))?|more(?:\s+(?:food|options|dishes|results))?|next(?:\s+page)?|aur\s+(?:dikhao|batao|options))[\s!?.]*$/i;

const TOPIC_RESET_PATTERN =
  /\b(forget (?:that|previous|everything)|never ?mind|new topic|change topic|something completely different|instead of that|clear filters|reset filters|no restrictions)\b/i;

export function isGenericContinuationMessage(message: string): boolean {
  const cleaned = message.trim().replace(/\s+/g, " ");
  if (!cleaned || cleaned.length > 60) return false;
  return GENERIC_CONTINUATION_PATTERN.test(cleaned);
}

export function isShowMoreMessage(message: string): boolean {
  const cleaned = message.trim().replace(/\s+/g, " ");
  if (!cleaned || cleaned.length > 60) return false;
  return SHOW_MORE_PATTERN.test(cleaned);
}

/**
 * Normalizes a catalogue dish name to its base dish family by stripping common
 * parenthetical variant suffixes like `(Special)`, `(Regular)`, `(Large)`, `(Combo)`.
 * Used only for recommendation diversity ordering — raw dish names/IDs stay intact.
 */
export function normalizeDishFamilyKey(dishName: string): string {
  return dishName
    .trim()
    .toLowerCase()
    .replace(/\s*\((?:special|regular|large|small|medium|combo|half|full|family)\)\s*$/i, "")
    .replace(/\s+/g, " ");
}

/**
 * Diversifies eligible dish recommendations so near-identical variants from the
 * same restaurant do not crowd out genuinely different dishes (e.g., ensures
 * `Paneer Tikka Salad` appears alongside `Sprouts Chaat` on R057).
 *
 * Pass 1: One top candidate per distinct `(restaurantId, baseDishFamily)`.
 * Pass 2: Remaining eligible variants up to `maxCount` once unique families are exhausted.
 */
export function diversifyRecommendations<
  T extends { restaurantId: string; dishId?: string; dishName?: string },
>(candidates: T[], maxCount = 5, excludeDishIds?: ReadonlySet<string>): T[] {
  const deduped: T[] = [];
  const seenIds = new Set<string>();

  for (const item of candidates) {
    const idKey = item.dishId ? `dish:${item.dishId}` : `rest:${item.restaurantId}`;
    if (seenIds.has(idKey)) continue;
    if (item.dishId && excludeDishIds?.has(item.dishId)) continue;
    seenIds.add(idKey);
    deduped.push(item);
  }

  const primary: T[] = [];
  const overflow: T[] = [];
  const seenFamilies = new Set<string>();

  for (const item of deduped) {
    const familyKey = item.dishName
      ? `${item.restaurantId}:${normalizeDishFamilyKey(item.dishName)}`
      : `${item.restaurantId}:__restaurant__`;
    if (!seenFamilies.has(familyKey)) {
      seenFamilies.add(familyKey);
      primary.push(item);
    } else {
      overflow.push(item);
    }
  }

  return [...primary, ...overflow].slice(0, maxCount);
}

export function readSeenDishIds(
  activeContext: Record<string, unknown> | undefined | null,
): string[] {
  if (!activeContext || typeof activeContext !== "object") return [];
  const raw = activeContext.seenDishIds;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((x): x is string => typeof x === "string" && x.length > 0))].slice(
    -100,
  );
}

export function isExplicitTopicReset(message: string): boolean {
  return TOPIC_RESET_PATTERN.test(message);
}

export function readStoredSearchPreferences(
  activeContext: Record<string, unknown> | undefined | null,
): ActiveSearchPreferences {
  if (!activeContext || typeof activeContext !== "object") return {};
  const raw = activeContext.searchPreferences;
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const out: ActiveSearchPreferences = {};

  if (typeof obj.cuisine === "string") {
    const matched = VALID_CUISINE_MAP.get(obj.cuisine.toLowerCase());
    if (matched) out.cuisine = matched;
  }
  if (
    obj.diet === "veg" ||
    obj.diet === "jain" ||
    obj.diet === "eggetarian" ||
    obj.diet === "nonveg"
  ) {
    out.diet = obj.diet;
  }
  if (Array.isArray(obj.allergens)) {
    const tags = obj.allergens.filter((x): x is string => typeof x === "string" && x.length > 0);
    if (tags.length > 0) out.allergens = [...new Set(tags)];
  }
  if (typeof obj.query === "string" && obj.query.trim().length > 0) {
    out.query = obj.query.trim();
  }
  if (typeof obj.minSpice === "number" && obj.minSpice >= 0 && obj.minSpice <= 5) {
    out.minSpice = Math.floor(obj.minSpice);
  }
  if (typeof obj.maxSpice === "number" && obj.maxSpice >= 0 && obj.maxSpice <= 5) {
    out.maxSpice = Math.floor(obj.maxSpice);
  }
  if (typeof obj.maxPriceInr === "number" && obj.maxPriceInr > 0) {
    out.maxPriceInr = Math.floor(obj.maxPriceInr);
  }
  if (typeof obj.maxTotalInr === "number" && obj.maxTotalInr > 0) {
    out.maxTotalInr = Math.floor(obj.maxTotalInr);
  }
  if (typeof obj.strictMaxTotal === "boolean") {
    out.strictMaxTotal = obj.strictMaxTotal;
  }
  if (typeof obj.maxEtaMinutes === "number" && obj.maxEtaMinutes > 0) {
    out.maxEtaMinutes = Math.floor(obj.maxEtaMinutes);
  }
  if (typeof obj.quantity === "number" && obj.quantity >= 1) {
    out.quantity = Math.floor(obj.quantity);
  }
  if (typeof obj.jainFriendly === "boolean") {
    out.jainFriendly = obj.jainFriendly;
  }
  return out;
}

/**
 * Extracts structured, non-fabricated search intent from descriptive English
 * or Roman-script Hinglish user phrasing.
 *
 * Maps health-oriented intent only to the official `Healthy` catalogue cuisine
 * category — never invents calorie, macro, protein, or medical claims.
 */
export function extractSearchPreferencesFromMessage(message: string): ActiveSearchPreferences {
  const lower = message.toLowerCase();
  const prefs: ActiveSearchPreferences = {};

  // Explicit official cuisine categories
  if (
    /\b(healthy|good for health|health[- ]?conscious|light|gym|workout|clean eating|low[- ]?oil|nutritious|diet food|sehat)\b/.test(
      lower,
    )
  ) {
    prefs.cuisine = "Healthy";
  } else if (/\bbiryani\b/.test(lower)) {
    prefs.cuisine = "Biryani";
  } else if (/\b(south indian|dosa|idli|vada|upma|uttapam)\b/.test(lower)) {
    prefs.cuisine = "South Indian";
  } else if (
    /\b(north indian|paneer|dal makhani|chole|paratha|rogan josh|butter chicken)\b/.test(lower)
  ) {
    prefs.cuisine = "North Indian";
  } else if (/\b(chinese|noodles|manchurian|fried rice|schezwan|kung pao)\b/.test(lower)) {
    prefs.cuisine = "Chinese";
  } else if (/\b(street food|chaat|pav bhaji|pani puri|bhel|vada pav|dabeli)\b/.test(lower)) {
    prefs.cuisine = "Street Food";
  } else if (/\b(seafood|fish|prawn|crab)\b/.test(lower)) {
    prefs.cuisine = "Seafood";
  } else if (/\b(dessert|sweet|gulab jamun|rasmalai|brownie|custard|mithai)\b/.test(lower)) {
    prefs.cuisine = "Desserts";
  }

  // Spice cues (English + Hinglish)
  if (/\b(mild|less spicy|not spicy|no spice|kam teekha|kam mirchi|halka)\b/.test(lower)) {
    prefs.maxSpice = 2;
  } else if (/\b(very spicy|extra spicy|bahut teekha|super spicy)\b/.test(lower)) {
    prefs.minSpice = 4;
  } else if (/\b(spicy|chatpata|chatpati|teekha|tikha|masaledar|masala)\b/.test(lower)) {
    prefs.minSpice = 3;
  }

  // Diet cues (never weakens permanent profile diet — server intersects!)
  if (/\bjain\b/.test(lower)) {
    prefs.diet = "jain";
    prefs.jainFriendly = true;
  } else if (/\b(veg|vegetarian|shakahari)\b/.test(lower) && !/\bnon[- ]?veg\b/.test(lower)) {
    prefs.diet = "veg";
  }

  // Budget cues (distinguish strict "under X" vs inclusive "at most X")
  const underMatch =
    lower.match(/\b(?:under|below|less than)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b/) ??
    lower.match(/\b(\d{2,5})\s*(?:ke\s+andar|se\s+kam)\b/);
  const atMostMatch = lower.match(
    /\b(?:at most|max|maximum|within|up to|upto)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b/,
  );

  if (underMatch) {
    const cap = Number(underMatch[1]);
    if (Number.isInteger(cap) && cap > 1) {
      prefs.maxPriceInr = cap - 1;
      prefs.maxTotalInr = cap;
      prefs.strictMaxTotal = true;
    }
  } else if (atMostMatch) {
    const cap = Number(atMostMatch[1]);
    if (Number.isInteger(cap) && cap >= 1) {
      prefs.maxPriceInr = cap;
      prefs.maxTotalInr = cap;
      prefs.strictMaxTotal = false;
    }
  }

  // ETA cues
  const etaMatch =
    lower.match(/\b(?:in|under|within|less than)\s*(\d{1,3})\s*(?:min|mins|minutes?)\b/) ??
    lower.match(/\b(\d{1,3})\s*(?:min|mins|minutes?)\s*(?:ke\s+andar|mein)\b/);
  if (etaMatch) {
    const mins = Number(etaMatch[1]);
    if (Number.isInteger(mins) && mins >= 5 && mins <= 180) {
      prefs.maxEtaMinutes = mins;
    }
  }

  // Explicit allergen additions
  const addedAllergens: string[] = [];
  if (/\b(no peanut|peanut[- ]?free|without peanut|mungfali nahi)\b/.test(lower)) {
    addedAllergens.push("peanut");
  }
  if (/\b(no dairy|dairy[- ]?free|without dairy|lactose[- ]?free)\b/.test(lower)) {
    addedAllergens.push("dairy");
  }
  if (/\b(no gluten|gluten[- ]?free|without gluten)\b/.test(lower)) {
    addedAllergens.push("gluten");
  }
  if (/\b(no egg|egg[- ]?free|without egg|anda nahi)\b/.test(lower)) {
    addedAllergens.push("egg");
  }
  if (/\b(no nut|tree[- ]?nut[- ]?free|without nuts)\b/.test(lower)) {
    addedAllergens.push("tree_nut");
  }
  if (/\b(no soy|soy[- ]?free|without soy)\b/.test(lower)) {
    addedAllergens.push("soy");
  }
  if (/\b(no shellfish|shellfish[- ]?free)\b/.test(lower)) {
    addedAllergens.push("shellfish");
  }
  if (/\b(no fish|fish[- ]?free|without fish|machli nahi)\b/.test(lower)) {
    addedAllergens.push("fish");
  }
  if (addedAllergens.length > 0) {
    prefs.allergens = [...new Set(addedAllergens)];
  }

  return prefs;
}

export function extractPreferencesFromToolArgs(
  args: Record<string, unknown>,
): ActiveSearchPreferences {
  const out: ActiveSearchPreferences = {};
  if (typeof args.cuisine === "string") {
    const matched = VALID_CUISINE_MAP.get(args.cuisine.toLowerCase());
    if (matched) out.cuisine = matched;
  }
  if (
    args.diet === "veg" ||
    args.diet === "jain" ||
    args.diet === "eggetarian" ||
    args.diet === "nonveg"
  ) {
    out.diet = args.diet;
  }
  if (Array.isArray(args.allergens)) {
    const tags = args.allergens.filter((x): x is string => typeof x === "string" && x.length > 0);
    if (tags.length > 0) out.allergens = [...new Set(tags)];
  }
  if (typeof args.query === "string" && args.query.trim().length > 0) {
    out.query = args.query.trim();
  }
  if (typeof args.minSpice === "number") out.minSpice = args.minSpice;
  if (typeof args.maxSpice === "number") out.maxSpice = args.maxSpice;
  if (typeof args.maxPrice === "number") out.maxPriceInr = args.maxPrice;
  if (typeof args.maxTotal === "number") out.maxTotalInr = args.maxTotal;
  if (typeof args.strictMaxTotal === "boolean") out.strictMaxTotal = args.strictMaxTotal;
  if (typeof args.maxEtaMinutes === "number") out.maxEtaMinutes = args.maxEtaMinutes;
  if (typeof args.quantity === "number") out.quantity = args.quantity;
  if (typeof args.jainFriendly === "boolean") out.jainFriendly = args.jainFriendly;
  return out;
}

export function hasAnySearchPreference(prefs: ActiveSearchPreferences): boolean {
  return Object.keys(prefs).length > 0;
}

/**
 * Merges incoming structured search preferences over existing conversation preferences.
 * - On explicit topic reset, replaces non-safety search fields cleanly (allergens still union).
 * - On normal follow-ups or generic continuations, retains previous preferences unless
 *   explicitly updated (e.g., switching `minSpice` -> `maxSpice` clears conflicting bound).
 */
export function mergeSearchPreferences(
  existing: ActiveSearchPreferences,
  incoming: ActiveSearchPreferences,
  options?: { topicReset?: boolean },
): ActiveSearchPreferences {
  if (options?.topicReset) {
    return {
      ...incoming,
      ...(existing.allergens || incoming.allergens
        ? {
            allergens: [...new Set([...(existing.allergens ?? []), ...(incoming.allergens ?? [])])],
          }
        : {}),
    };
  }

  const merged: ActiveSearchPreferences = { ...existing, ...incoming };

  // Never drop explicit allergens accumulated in this conversation
  if (existing.allergens || incoming.allergens) {
    merged.allergens = [...new Set([...(existing.allergens ?? []), ...(incoming.allergens ?? [])])];
  }

  // Flipping spice preference intentionally replaces the conflicting bound
  if (incoming.maxSpice !== undefined && incoming.minSpice === undefined) {
    delete merged.minSpice;
  }
  if (incoming.minSpice !== undefined && incoming.maxSpice === undefined) {
    delete merged.maxSpice;
  }

  // Changing cuisine explicitly clears a stale dish-name query
  if (incoming.cuisine !== undefined && incoming.cuisine !== existing.cuisine && !incoming.query) {
    delete merged.query;
  }

  return merged;
}

/**
 * Converts persisted `ActiveSearchPreferences` into valid `search_restaurants` MCP args.
 */
export function toSearchRestaurantsArgs(
  prefs: ActiveSearchPreferences,
  limit = 6,
): Record<string, unknown> {
  const args: Record<string, unknown> = { limit };
  if (prefs.cuisine) args.cuisine = prefs.cuisine;
  if (prefs.diet) args.diet = prefs.diet;
  if (prefs.allergens && prefs.allergens.length > 0) args.allergens = prefs.allergens;
  if (prefs.query) args.query = prefs.query;
  if (prefs.minSpice !== undefined) args.minSpice = prefs.minSpice;
  if (prefs.maxSpice !== undefined) args.maxSpice = prefs.maxSpice;
  if (prefs.maxPriceInr !== undefined) args.maxPrice = prefs.maxPriceInr;
  if (prefs.maxTotalInr !== undefined) args.maxTotal = prefs.maxTotalInr;
  if (prefs.strictMaxTotal !== undefined) args.strictMaxTotal = prefs.strictMaxTotal;
  if (prefs.maxEtaMinutes !== undefined) args.maxEtaMinutes = prefs.maxEtaMinutes;
  if (prefs.quantity !== undefined) args.quantity = prefs.quantity;
  if (prefs.jainFriendly !== undefined) args.jainFriendly = prefs.jainFriendly;
  return args;
}

export function formatSearchPreferencesSummary(prefs: ActiveSearchPreferences): string {
  const bits: string[] = [];
  if (prefs.cuisine) bits.push(`${prefs.cuisine} cuisine`);
  if (prefs.query) bits.push(`"${prefs.query}"`);
  if (prefs.diet) bits.push(prefs.diet);
  if (prefs.jainFriendly && prefs.diet !== "jain") bits.push("Jain-friendly");
  if (prefs.minSpice !== undefined) bits.push(`spice ${prefs.minSpice}+`);
  if (prefs.maxSpice !== undefined) bits.push(`mild (spice ≤${prefs.maxSpice})`);
  if (prefs.maxTotalInr !== undefined) {
    bits.push(`${prefs.strictMaxTotal ? "under" : "up to"} ₹${prefs.maxTotalInr}`);
  } else if (prefs.maxPriceInr !== undefined) {
    bits.push(`up to ₹${prefs.maxPriceInr}`);
  }
  if (prefs.maxEtaMinutes !== undefined) bits.push(`within ${prefs.maxEtaMinutes} min`);
  if (prefs.allergens && prefs.allergens.length > 0) {
    bits.push(`avoiding ${prefs.allergens.join(", ")}`);
  }
  return bits.join(", ");
}
