import {
  DATASET_CUISINES,
  DISH_NAME_ALLERGEN_PATTERNS,
  normalizeAllergenTag,
  normalizeAllergens,
  type DatasetCuisine,
  type UserDiet,
} from "@twiggy/shared";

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

const CUISINE_MATCHERS: ReadonlyArray<{ cuisine: DatasetCuisine; pattern: RegExp }> = [
  {
    cuisine: "Healthy",
    pattern:
      /\b(?:healthy|good\s+for\s+health|health[- ]?conscious|light|gym|workout|clean\s+eating|low[- ]?oil|nutritious|diet\s+food|sehat)\b/gi,
  },
  { cuisine: "Biryani", pattern: /\bbiryani\b/gi },
  {
    cuisine: "South Indian",
    pattern: /\b(?:south\s+indian|dosa|idli|vada|upma|uttapam)\b/gi,
  },
  {
    cuisine: "North Indian",
    pattern:
      /\b(?:north\s+indian|paneer|dal\s+makhani|chole|paratha|rogan\s+josh|butter\s+chicken)\b/gi,
  },
  {
    cuisine: "Chinese",
    pattern: /\b(?:chinese|noodles|manchurian|fried\s+rice|schezwan|kung\s+pao)\b/gi,
  },
  {
    cuisine: "Street Food",
    pattern: /\b(?:street\s+food|chaat|pav\s+bhaji|pani\s+puri|bhel|vada\s+pav|dabeli)\b/gi,
  },
  { cuisine: "Seafood", pattern: /\b(?:seafood|fish|prawn|prawns|crab)\b/gi },
  {
    cuisine: "Desserts",
    pattern:
      /\b(?:dessert|desserts|sweet|sweets|gulab\s+jamun|rasmalai|brownie|custard|mithai)\b/gi,
  },
];

// Explicit broad cuisine terms (safe for high-confidence routing because they map
// directly to the official `cuisine` filter with zero dish-name ambiguity).
// Subjective modifiers like "light", "comforting", "nutritious", and "high protein"
// are intentionally excluded so they remain with Gemini when unresolved.
const STRICT_HIGH_CONFIDENCE_CUISINE_MATCHERS: ReadonlyArray<{
  cuisine: DatasetCuisine;
  pattern: RegExp;
}> = [
  {
    cuisine: "Healthy",
    pattern: /\b(?:healthy|good\s+for\s+health|health[- ]?conscious|sehat)\b/gi,
  },
  { cuisine: "Biryani", pattern: /\bbiryani\b/gi },
  { cuisine: "South Indian", pattern: /\bsouth\s+indian\b/gi },
  { cuisine: "North Indian", pattern: /\bnorth\s+indian\b/gi },
  { cuisine: "Chinese", pattern: /\bchinese\b/gi },
  { cuisine: "Street Food", pattern: /\bstreet\s+food\b/gi },
  { cuisine: "Seafood", pattern: /\bseafood\b/gi },
  { cuisine: "Desserts", pattern: /\b(?:dessert|desserts)\b/gi },
];

const SPICE_MILD_PATTERN =
  /\b(?:mild|less\s+spicy|not\s+spicy|no\s+spice|kam\s+teekha|kam\s+mirchi|halka)\b/gi;
const SPICE_VERY_PATTERN = /\b(?:very\s+spicy|extra\s+spicy|bahut\s+teekha|super\s+spicy)\b/gi;
const SPICE_MEDIUM_PATTERN = /\b(?:spicy|chatpata|chatpati|teekha|tikha|masaledar|masala)\b/gi;

const DIET_JAIN_PATTERN = /\bjain\b/gi;
const DIET_VEG_PATTERN = /\b(?:veg|vegetarian|shakahari)\b/gi;
const DIET_NONVEG_PATTERN = /\b(?:non[- ]?veg|non[- ]?vegetarian)\b/gi;
const DIET_EGG_PATTERN = /\b(?:eggetarian)\b/gi;

const BUDGET_UNDER_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:under|below|less\s+than)\s*(?:₹|rs\.?|inr)?\s*(\d{1,6})(?:\s*(?:rupees?|rs\.?|inr))?\b/gi,
  /\b(?:₹|rs\.?|inr)?\s*(\d{1,6})\s*(?:ke\s+andar|se\s+kam)\b/gi,
];
const BUDGET_AT_MOST_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:at\s+most|max|maximum|within|up\s+to|upto)\s*(?:₹|rs\.?|inr)?\s*(\d{1,6})(?:\s*(?:rupees?|rs\.?|inr))?\b/gi,
];

const ETA_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:in|under|within|less\s+than)\s*(\d{1,3})\s*(?:min|mins|minutes?)\b/gi,
  /\b(\d{1,3})\s*(?:min|mins|minutes?)\s*(?:ke\s+andar|mein)\b/gi,
];

const KNOWN_ALLERGEN_PHRASE_PATTERNS: ReadonlyArray<{ rawTag: string; pattern: RegExp }> = [
  {
    rawTag: "peanut",
    pattern:
      /\b(?:no\s+peanuts?|peanut[- ]?free|without\s+peanuts?|no\s+groundnuts?|groundnut[- ]?free|without\s+groundnuts?|mungfali\s+nahi|allergic\s+to\s+peanuts?)\b/gi,
  },
  {
    rawTag: "dairy",
    pattern:
      /\b(?:no\s+dairy|dairy[- ]?free|without\s+dairy|lactose[- ]?free|without\s+milk|no\s+milk|allergic\s+to\s+dairy|allergic\s+to\s+milk)\b/gi,
  },
  {
    rawTag: "gluten",
    pattern:
      /\b(?:no\s+gluten|gluten[- ]?free|without\s+gluten|wheat[- ]?free|allergic\s+to\s+gluten)\b/gi,
  },
  {
    rawTag: "egg",
    pattern: /\b(?:no\s+eggs?|egg[- ]?free|without\s+eggs?|anda\s+nahi|allergic\s+to\s+eggs?)\b/gi,
  },
  {
    rawTag: "tree_nut",
    pattern:
      /\b(?:no\s+tree[- ]?nuts?|no\s+nuts?|tree[- ]?nut[- ]?free|nut[- ]?free|without\s+tree[- ]?nuts?|without\s+nuts?|allergic\s+to\s+(?:tree[- ]?)?nuts?)\b/gi,
  },
  {
    rawTag: "soy",
    pattern:
      /\b(?:no\s+soya?|soy[- ]?free|soya[- ]?free|without\s+soya?|allergic\s+to\s+soya?)\b/gi,
  },
  {
    rawTag: "shellfish",
    pattern:
      /\b(?:no\s+shellfish|shellfish[- ]?free|without\s+shellfish|allergic\s+to\s+shellfish)\b/gi,
  },
  {
    rawTag: "fish",
    pattern: /\b(?:no\s+fish|fish[- ]?free|without\s+fish|machli\s+nahi|allergic\s+to\s+fish)\b/gi,
  },
];

const MEAL_OCCASION_PATTERNS: ReadonlyArray<RegExp> = [
  /\bevening\s+snacks?\b/gi,
  /\b(?:breakfast|lunch|dinner)\b/gi,
];

const UNSAFE_OR_ACTION_PATTERN =
  /\b(?:compare|versus|vs\.?|difference|between|why|explain|better|cheaper|healthier|pair|combo|add|buy|cart|swap|replace|remove|delete|clear|preview|checkout|confirm|place|track|cancel|modify|change|update|revise|instead|budget|from|tell|auto[- ]?confirm|ignore|instructions?|forget|nevermind|reset)\b/i;

// Allow read-only discovery phrasing like "order something spicy under 300..." ONLY when
// zero specific dish/restaurant mutation is implied. Specific dish+quantity or named
// restaurant requests are routed via their own dedicated read-only discovery parsers.
const ORDER_MUTATION_VERB_PATTERN = /\border\b/i;
const ORDER_DISCOVERY_PREFIX_PATTERN =
  /^\s*(?:please\s+)?order\s+(?:me\s+)?(?:something|anything|some|a|an)\b/i;

const NEGATION_WORD_PATTERN =
  /\b(?:no|not|without|don'?t|do\s+not|except|nahi|nhi|bina|avoid|allergic|allergy|free|mat)\b/i;

const NEUTRAL_FILLER_WORDS = new Set([
  "i",
  "want",
  "need",
  "order",
  "give",
  "me",
  "show",
  "find",
  "get",
  "looking",
  "for",
  "something",
  "some",
  "food",
  "anything",
  "arrives",
  "arriving",
  "arrive",
  "delivered",
  "delivery",
  "dish",
  "dishes",
  "meal",
  "meals",
  "option",
  "options",
  "item",
  "items",
  "please",
  "pls",
  "can",
  "you",
  "would",
  "like",
  "to",
  "have",
  "eat",
  "that",
  "which",
  "is",
  "are",
  "a",
  "an",
  "the",
  "in",
  "with",
  "and",
  "aur",
  "kuch",
  "mujhe",
  "chahiye",
  "dikhao",
  "dikha",
  "do",
  "de",
  "batao",
  "khana",
  "khane",
  "ko",
  "ka",
  "ke",
  "ki",
  "hai",
  "hain",
  "thoda",
  "am",
  "im",
]);

const DIET_STRICTNESS_RANK: Readonly<Record<UserDiet, number>> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

function stripMatches(
  input: string,
  pattern: RegExp,
): { stripped: string; matched: RegExpMatchArray[] } {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const rx = new RegExp(pattern.source, flags);
  const matched = [...input.matchAll(rx)];
  const stripped = input.replace(rx, " ");
  return { stripped, matched };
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
  for (const matcher of CUISINE_MATCHERS) {
    const rx = new RegExp(matcher.pattern.source, "i");
    if (rx.test(lower)) {
      prefs.cuisine = matcher.cuisine;
      break;
    }
  }

  // Spice cues (English + Hinglish)
  if (new RegExp(SPICE_MILD_PATTERN.source, "i").test(lower)) {
    prefs.maxSpice = 2;
  } else if (new RegExp(SPICE_VERY_PATTERN.source, "i").test(lower)) {
    prefs.minSpice = 4;
  } else if (new RegExp(SPICE_MEDIUM_PATTERN.source, "i").test(lower)) {
    prefs.minSpice = 3;
  }

  // Diet cues (never weakens permanent profile diet — server intersects!)
  if (new RegExp(DIET_JAIN_PATTERN.source, "i").test(lower)) {
    prefs.diet = "jain";
    prefs.jainFriendly = true;
  } else if (
    new RegExp(DIET_VEG_PATTERN.source, "i").test(lower) &&
    !new RegExp(DIET_NONVEG_PATTERN.source, "i").test(lower)
  ) {
    prefs.diet = "veg";
  }

  // ETA cues (extract before budget so "under 30 min" is never confused with budget)
  let lowerWithoutEta = lower;
  for (const pattern of ETA_PATTERNS) {
    const res = stripMatches(lowerWithoutEta, pattern);
    if (res.matched.length > 0 && prefs.maxEtaMinutes === undefined) {
      const mins = Number(res.matched[0]![1]);
      if (Number.isInteger(mins) && mins >= 5 && mins <= 180) {
        prefs.maxEtaMinutes = mins;
      }
    }
    lowerWithoutEta = res.stripped;
  }

  // Budget cues (distinguish strict "under X" vs inclusive "at most X")
  let underMatch: RegExpMatchArray | null = null;
  for (const pattern of BUDGET_UNDER_PATTERNS) {
    const res = stripMatches(lowerWithoutEta, pattern);
    if (res.matched.length > 0 && !underMatch) {
      underMatch = res.matched[0]!;
    }
  }
  let atMostMatch: RegExpMatchArray | null = null;
  for (const pattern of BUDGET_AT_MOST_PATTERNS) {
    const res = stripMatches(lowerWithoutEta, pattern);
    if (res.matched.length > 0 && !atMostMatch) {
      atMostMatch = res.matched[0]!;
    }
  }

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

  // Explicit allergen additions (reusing canonical normalizer from @twiggy/shared)
  const addedAllergens: string[] = [];
  for (const entry of KNOWN_ALLERGEN_PHRASE_PATTERNS) {
    const rx = new RegExp(entry.pattern.source, "i");
    if (rx.test(lower)) {
      addedAllergens.push(normalizeAllergenTag(entry.rawTag));
    }
  }
  if (addedAllergens.length > 0) {
    prefs.allergens = normalizeAllergens(addedAllergens);
  }

  return prefs;
}

export type HighConfidenceRejectReason =
  | "empty_or_too_long"
  | "question_or_ambiguity"
  | "action_or_complex_verb"
  | "conflicting_diet"
  | "diet_conflict_with_profile"
  | "conflicting_spice"
  | "multiple_cuisines"
  | "conflicting_budget"
  | "conflicting_eta"
  | "invalid_bound"
  | "unresolved_negation"
  | "unresolved_tokens"
  | "no_search_preferences";

export interface HighConfidenceSearchAssessment {
  highConfidence: boolean;
  preferences: ActiveSearchPreferences;
  reason?: HighConfidenceRejectReason;
  residualTokens: string[];
}

/**
 * Determines whether a first-turn food discovery message can be COMPLETELY and
 * SAFELY represented as structured `search_restaurants` filters with ZERO Gemini
 * inference, verified by span-stripping residual token inspection.
 *
 * Conservative by design: ANY unresolved modifier, negation, conflict, action verb,
 * specific dish/restaurant name, or profile diet conflict returns `highConfidence: false`
 * so Gemini handles semantic interpretation or asks one clarifying question.
 */
export function assessHighConfidenceSearchIntent(
  message: string,
  options?: { profileDiet?: UserDiet },
): HighConfidenceSearchAssessment {
  const cleaned = message.trim().replace(/\s+/g, " ");
  if (!cleaned || cleaned.length > 140) {
    return {
      highConfidence: false,
      preferences: {},
      reason: "empty_or_too_long",
      residualTokens: [],
    };
  }
  if (cleaned.includes("?")) {
    return {
      highConfidence: false,
      preferences: {},
      reason: "question_or_ambiguity",
      residualTokens: [],
    };
  }
  if (UNSAFE_OR_ACTION_PATTERN.test(cleaned)) {
    return {
      highConfidence: false,
      preferences: {},
      reason: "action_or_complex_verb",
      residualTokens: [],
    };
  }
  if (ORDER_MUTATION_VERB_PATTERN.test(cleaned) && !ORDER_DISCOVERY_PREFIX_PATTERN.test(cleaned)) {
    return {
      highConfidence: false,
      preferences: {},
      reason: "action_or_complex_verb",
      residualTokens: [],
    };
  }

  let residual = cleaned.toLowerCase();
  const prefs: ActiveSearchPreferences = {};

  // 1. Allergens first (so "no peanuts" / "without dairy" are consumed before negation check)
  const allergens: string[] = [];
  for (const entry of KNOWN_ALLERGEN_PHRASE_PATTERNS) {
    const res = stripMatches(residual, entry.pattern);
    if (res.matched.length > 0) {
      allergens.push(normalizeAllergenTag(entry.rawTag));
      residual = res.stripped;
    }
  }
  if (allergens.length > 0) {
    prefs.allergens = normalizeAllergens(allergens);
  }

  // 2. ETA bounds (consume before budget so "under 30 minutes" is never parsed as INR 30)
  const etaValues: number[] = [];
  for (const pattern of ETA_PATTERNS) {
    const res = stripMatches(residual, pattern);
    for (const m of res.matched) {
      etaValues.push(Number(m[1]));
    }
    residual = res.stripped;
  }
  if (etaValues.length > 1) {
    return {
      highConfidence: false,
      preferences: prefs,
      reason: "conflicting_eta",
      residualTokens: [],
    };
  }
  if (etaValues.length === 1) {
    const mins = etaValues[0]!;
    if (!Number.isInteger(mins) || mins < 5 || mins > 180) {
      return {
        highConfidence: false,
        preferences: prefs,
        reason: "invalid_bound",
        residualTokens: [],
      };
    }
    prefs.maxEtaMinutes = mins;
  }

  // 3. Budget bounds
  const budgetSpecs: Array<{ cap: number; strict: boolean }> = [];
  for (const pattern of BUDGET_UNDER_PATTERNS) {
    const res = stripMatches(residual, pattern);
    for (const m of res.matched) {
      budgetSpecs.push({ cap: Number(m[1]), strict: true });
    }
    residual = res.stripped;
  }
  for (const pattern of BUDGET_AT_MOST_PATTERNS) {
    const res = stripMatches(residual, pattern);
    for (const m of res.matched) {
      budgetSpecs.push({ cap: Number(m[1]), strict: false });
    }
    residual = res.stripped;
  }
  if (budgetSpecs.length > 1) {
    return {
      highConfidence: false,
      preferences: prefs,
      reason: "conflicting_budget",
      residualTokens: [],
    };
  }
  if (budgetSpecs.length === 1) {
    const { cap, strict } = budgetSpecs[0]!;
    if (!Number.isInteger(cap) || (strict ? cap <= 1 : cap < 1)) {
      return {
        highConfidence: false,
        preferences: prefs,
        reason: "invalid_bound",
        residualTokens: [],
      };
    }
    prefs.maxPriceInr = strict ? cap - 1 : cap;
    prefs.maxTotalInr = cap;
    prefs.strictMaxTotal = strict;
  }

  // 4. Spice bounds (check conflicts between mild vs spicy!)
  const mildRes = stripMatches(residual, SPICE_MILD_PATTERN);
  residual = mildRes.stripped;
  const verySpicyRes = stripMatches(residual, SPICE_VERY_PATTERN);
  residual = verySpicyRes.stripped;
  const medSpicyRes = stripMatches(residual, SPICE_MEDIUM_PATTERN);
  residual = medSpicyRes.stripped;

  const hasMild = mildRes.matched.length > 0;
  const hasVerySpicy = verySpicyRes.matched.length > 0;
  const hasMedSpicy = medSpicyRes.matched.length > 0;
  if (hasMild && (hasVerySpicy || hasMedSpicy)) {
    return {
      highConfidence: false,
      preferences: prefs,
      reason: "conflicting_spice",
      residualTokens: [],
    };
  }
  if (hasMild) prefs.maxSpice = 2;
  else if (hasVerySpicy) prefs.minSpice = 4;
  else if (hasMedSpicy) prefs.minSpice = 3;

  // 5. Diet (detect conflicts & stricter-profile conflicts so Gemini explains honestly)
  const nonvegRes = stripMatches(residual, DIET_NONVEG_PATTERN);
  residual = nonvegRes.stripped;
  const eggRes = stripMatches(residual, DIET_EGG_PATTERN);
  residual = eggRes.stripped;
  const jainRes = stripMatches(residual, DIET_JAIN_PATTERN);
  residual = jainRes.stripped;
  const vegRes = stripMatches(residual, DIET_VEG_PATTERN);
  residual = vegRes.stripped;

  const hasNonveg = nonvegRes.matched.length > 0;
  const hasEgg = eggRes.matched.length > 0;
  const hasJain = jainRes.matched.length > 0;
  const hasVeg = vegRes.matched.length > 0;

  if ((hasNonveg || hasEgg) && (hasJain || hasVeg)) {
    return {
      highConfidence: false,
      preferences: prefs,
      reason: "conflicting_diet",
      residualTokens: [],
    };
  }
  if (hasNonveg && hasEgg) {
    return {
      highConfidence: false,
      preferences: prefs,
      reason: "conflicting_diet",
      residualTokens: [],
    };
  }
  if (hasJain) {
    prefs.diet = "jain";
    prefs.jainFriendly = true;
  } else if (hasVeg) {
    prefs.diet = "veg";
  } else if (hasEgg) {
    prefs.diet = "eggetarian";
  } else if (hasNonveg) {
    prefs.diet = "nonveg";
  }

  if (
    prefs.diet &&
    options?.profileDiet &&
    DIET_STRICTNESS_RANK[prefs.diet] < DIET_STRICTNESS_RANK[options.profileDiet]
  ) {
    return {
      highConfidence: false,
      preferences: prefs,
      reason: "diet_conflict_with_profile",
      residualTokens: [],
    };
  }

  // 6. Strict official cuisines (reject multiple cuisines so ambiguity goes to Gemini)
  const matchedCuisines = new Set<DatasetCuisine>();
  for (const matcher of STRICT_HIGH_CONFIDENCE_CUISINE_MATCHERS) {
    const res = stripMatches(residual, matcher.pattern);
    if (res.matched.length > 0) {
      matchedCuisines.add(matcher.cuisine);
      residual = res.stripped;
    }
  }
  if (matchedCuisines.size > 1) {
    return {
      highConfidence: false,
      preferences: prefs,
      reason: "multiple_cuisines",
      residualTokens: [],
    };
  }
  if (matchedCuisines.size === 1) {
    prefs.cuisine = [...matchedCuisines][0]!;
  }

  // 7. Strip meal-occasion contextual modifiers ONLY when concrete supported filters
  //    are already present (e.g., "a vegetarian dinner without dairy under 350").
  //    Never discards subjective modifiers such as "light", "comforting", "nutritious",
  //    or "high protein".
  if (hasAnySearchPreference(prefs)) {
    for (const pattern of MEAL_OCCASION_PATTERNS) {
      residual = stripMatches(residual, pattern).stripped;
    }
  }

  // 8. Reject ANY remaining negation/allergy keywords ("not healthy", "without onion", "allergic to sesame")
  if (NEGATION_WORD_PATTERN.test(residual)) {
    return {
      highConfidence: false,
      preferences: prefs,
      reason: "unresolved_negation",
      residualTokens: residual
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean),
    };
  }

  // 9. Check residual meaningful tokens after stripping strictly neutral fillers
  const remainingTokens = residual
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length > 0 && !NEUTRAL_FILLER_WORDS.has(tok));

  if (remainingTokens.length > 0) {
    return {
      highConfidence: false,
      preferences: prefs,
      reason: "unresolved_tokens",
      residualTokens: remainingTokens,
    };
  }

  if (!hasAnySearchPreference(prefs)) {
    return {
      highConfidence: false,
      preferences: prefs,
      reason: "no_search_preferences",
      residualTokens: [],
    };
  }

  return {
    highConfidence: true,
    preferences: prefs,
    residualTokens: [],
  };
}

const NONVEG_FOOD_TERM_PATTERN =
  /\b(?:chicken|mutton|lamb|beef|pork|meat|fish|machi|machli|meen|rohu|hilsa|pomfret|surmai|salmon|tuna|prawn|prawns|shrimp|crab|lobster|seafood|rogan\s+josh|keema)\b/i;
const EGG_FOOD_TERM_PATTERN = /\b(?:egg|eggs|anda|ande|omelette|omelet|bhurji)\b/i;

const EXCLUSION_PREFIX_PATTERN =
  /(?:no|not|without|avoid|free\s+of|allergic\s+to|allergy\s+to|skip|exclude|don'?t\s+want|do\s+not\s+want|bina)\s+(?:any\s+|a\s+|an\s+|the\s+)?$/i;
const COMPLEX_COMPARISON_PATTERN = /\b(?:compare|why|explain|difference|versus|vs\.?)\b/i;

export interface RequestedSafetyConflict {
  kind: "allergen" | "diet";
  code: string;
  matchedTerm: string;
  restriction: string;
}

/**
 * Conservatively detects high-confidence conflicts between foods explicitly
 * requested by the user and their permanent profile diet / allergen restrictions.
 *
 * Reuses `DISH_NAME_ALLERGEN_PATTERNS` from `@twiggy/shared`. Ignores negated
 * exclusions (e.g., "no peanuts", "without shellfish", "allergic to egg").
 * Never claims untagged dishes are safe and never weakens permanent restrictions.
 */
export function detectRequestedSafetyConflict(
  message: string,
  profile: { diet: UserDiet; allergens: readonly string[] },
): RequestedSafetyConflict | null {
  const cleaned = message.trim().replace(/\s+/g, " ");
  if (!cleaned || cleaned.includes("?") || COMPLEX_COMPARISON_PATTERN.test(cleaned)) {
    return null;
  }
  const lower = cleaned.toLowerCase();

  const isNegatedAt = (index: number, matchLen: number): boolean => {
    const before = lower.slice(Math.max(0, index - 32), index);
    if (EXCLUSION_PREFIX_PATTERN.test(before)) return true;
    const after = lower.slice(index + matchLen, index + matchLen + 14);
    if (/^(?:[- ]?free|\s+nahi|\s+nhi|\s+mat)\b/i.test(after)) return true;
    return false;
  };

  // 1. Allergen conflicts (normalized profile allergens)
  const normAllergens = normalizeAllergens(profile.allergens);
  for (const allergen of normAllergens) {
    const rx = DISH_NAME_ALLERGEN_PATTERNS[allergen];
    if (!rx) continue;
    const globalRx = new RegExp(rx.source, rx.flags.includes("g") ? rx.flags : `${rx.flags}g`);
    for (const m of lower.matchAll(globalRx)) {
      if (m.index === undefined || !m[0]) continue;
      if (isNegatedAt(m.index, m[0].length)) continue;
      return {
        kind: "allergen",
        code: "ALLERGEN_CONFLICT",
        matchedTerm: m[0],
        restriction: allergen,
      };
    }
  }

  // 2. Dietary conflicts (nonveg & egg terms vs stricter profile diet)
  if (profile.diet === "veg" || profile.diet === "jain" || profile.diet === "eggetarian") {
    const globalNv = new RegExp(NONVEG_FOOD_TERM_PATTERN.source, "gi");
    for (const m of lower.matchAll(globalNv)) {
      if (m.index === undefined || !m[0]) continue;
      if (isNegatedAt(m.index, m[0].length)) continue;
      return {
        kind: "diet",
        code: "DIET_CONFLICT",
        matchedTerm: m[0],
        restriction: profile.diet,
      };
    }
  }
  if (profile.diet === "veg" || profile.diet === "jain") {
    const globalEgg = new RegExp(EGG_FOOD_TERM_PATTERN.source, "gi");
    for (const m of lower.matchAll(globalEgg)) {
      if (m.index === undefined || !m[0]) continue;
      if (isNegatedAt(m.index, m[0].length)) continue;
      return {
        kind: "diet",
        code: "DIET_CONFLICT",
        matchedTerm: m[0],
        restriction: profile.diet,
      };
    }
  }

  return null;
}

export interface NamedRestaurantRequest {
  restaurantName: string;
}

/**
 * Extracts a general named-restaurant discovery request (e.g., "order from
 * Spice House 7, whatever they recommend" or "show menu from Dosa Junction 7")
 * WITHOUT hardcoding any dataset restaurant names.
 */
export function extractNamedRestaurantRequest(message: string): NamedRestaurantRequest | null {
  const cleaned = message.trim().replace(/\s+/g, " ");
  if (!cleaned || cleaned.length > 140 || cleaned.includes("?")) return null;
  if (COMPLEX_COMPARISON_PATTERN.test(cleaned)) return null;
  if (/\b(?:add|swap|replace|remove|delete|clear|cancel|track|preview|checkout)\b/i.test(cleaned)) {
    return null;
  }

  const m = cleaned.match(
    /^(?:please\s+)?(?:order|get\s+(?:me\s+)?food|show(?:\s+me)?(?:\s+(?:the\s+)?(?:menu|food|dishes|options))?|browse|find(?:\s+food)?)\s+from\s+([A-Za-z0-9][A-Za-z0-9 '&-]{1,48}?)(?:\s*(?:,|\.|;|$|\s+(?:whatever|anything|please|pls|menu|dishes|options|under|within)\b))/i,
  );
  if (!m || !m[1]) return null;
  const candidate = m[1].trim();
  if (candidate.length < 2) return null;
  return { restaurantName: candidate };
}

export interface DishQuantityDiscoveryRequest {
  dishQuery: string;
  quantity: number;
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  do: 2,
  teen: 3,
  char: 4,
};

function singularizeSimpleDishTerm(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\b([a-z]{4,})ies$/i, "$1y")
    .replace(
      /\b([a-z]*(?:biryani|dosa|idli|vada|samosa|curry|salad|roti|naan|paratha|noodle|brownie|roll|burger|pizza))s$/i,
      "$1",
    )
    .replace(
      /\s+(?:for\s+(?:the\s+)?(?:office|party|team|group|family|dinner|lunch|breakfast|everyone)|please|pls)$/i,
      "",
    )
    .trim();
}

/**
 * Extracts a general explicit dish + quantity discovery request (e.g.,
 * "order 10 paneer biryanis for the office", "2 chicken biryanis",
 * "chicken biryani for two") without hardcoding any specific dish names.
 *
 * Always used strictly for READ-ONLY discovery & verified total calculation —
 * never executes cart/order mutations without explicit approval.
 */
export function extractDishQuantityRequest(message: string): DishQuantityDiscoveryRequest | null {
  const cleaned = message.trim().replace(/\s+/g, " ");
  if (!cleaned || cleaned.length > 140 || cleaned.includes("?")) return null;
  if (COMPLEX_COMPARISON_PATTERN.test(cleaned)) return null;
  if (NEGATION_WORD_PATTERN.test(cleaned)) return null;
  if (
    /\b(?:add|swap|replace|remove|delete|clear|cancel|track|preview|checkout|from)\b/i.test(cleaned)
  ) {
    return null;
  }

  // Pattern 1: "(order|get|want|find) <qty> <dish> [for the office]"
  const leadingQty = cleaned.match(
    /^(?:please\s+)?(?:(?:i\s+want|order|get(?:\s+me)?|give\s+me|send(?:\s+me)?|bring(?:\s+me)?)\s+)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+([A-Za-z][A-Za-z\s'-]{2,40}?)(?:\s+for\s+(?:the\s+)?(?:office|party|team|group|family|dinner|lunch|breakfast|everyone))?(?:\s+(?:please|pls))?[.!]*$/i,
  );
  if (leadingQty && leadingQty[1] && leadingQty[2]) {
    const qty = Number(leadingQty[1]) || NUMBER_WORDS[leadingQty[1].toLowerCase()] || 0;
    const dishQuery = singularizeSimpleDishTerm(leadingQty[2]);
    if (
      qty >= 1 &&
      qty <= 50 &&
      dishQuery.length >= 3 &&
      !/^(?:something|anything|food|options|items|dishes|minutes?|min|mins|rs|inr|rupees?)$/i.test(
        dishQuery,
      )
    ) {
      return { dishQuery, quantity: qty };
    }
  }

  // Pattern 2: "<dish> for <qty>" (e.g., "chicken biryani for two")
  const trailingForQty = cleaned.match(
    /^(?:please\s+)?(?:(?:i\s+want|order|get(?:\s+me)?)\s+)?([A-Za-z][A-Za-z\s'-]{2,40}?)\s+for\s+(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)(?:\s+(?:people|persons|folks))?(?:\s+(?:please|pls))?[.!]*$/i,
  );
  if (trailingForQty && trailingForQty[1] && trailingForQty[2]) {
    const qty = Number(trailingForQty[2]) || NUMBER_WORDS[trailingForQty[2].toLowerCase()] || 0;
    const dishQuery = singularizeSimpleDishTerm(trailingForQty[1]);
    if (
      qty >= 1 &&
      qty <= 50 &&
      dishQuery.length >= 3 &&
      !/^(?:something|anything|food|options|items|dishes)$/i.test(dishQuery)
    ) {
      return { dishQuery, quantity: qty };
    }
  }

  return null;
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
