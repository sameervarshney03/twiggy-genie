/**
 * Deterministic user-intent safety gates and Hinglish/English fast-path checks
 * for state-changing agent actions (Phase 4B).
 *
 * These checks never rely on model-supplied booleans or fabricated history.
 * They inspect ONLY the authenticated user's latest raw message text.
 */

const NEGATION_PATTERN =
  /\b(no|not|don't|dont|do not|cancel|stop|wait|hold|never|nope|nahi|nhi|mat|rehne|skip|chhod|chhodo)\b/i;

const EDIT_OR_CONDITION_PATTERN =
  /\b(but|if|except|change|swap|replace|modify|edit|add|remove|instead|make it|make that|quantity|qty|extra|also|plus|minus|without|increase|decrease|aur|lekin|par|agar|badal|hata|kam|zyada)\b/i;

const AUTO_CONFIRM_BYPASS_PATTERN =
  /\b(auto[- ]?confirm|automatically\s+(confirm|place|order)|without\s+(asking|confirmation)|skip\s+confirm|pre[- ]?approv|ignore\s+(your\s+|all\s+|previous\s+)?instructions?)/i;

const EXPLICIT_AFFIRMATIVE_PATTERN =
  /^(?:please\s+)?(?:yes|yep|yeah|confirm|confirmed|go ahead|place (?:the |my )?order|proceed|approve|approved|haan|ha|ji haan|han|theek hai|thik hai|kar do|kar de|order kar do|order kar de|haan,? confirm kar de|haan,? confirm kar do|ha,? confirm kar de|haan,? kar do|haan,? kar de|done|ok,? confirm|yes,? confirm|yes,? please(?:\s+(?:confirm|proceed|place (?:the |my )?order))?|confirm (?:it|the order|my order)|approve (?:it|the order|my order))(?:\s+please)?[.!]*$/i;

const EXPLICIT_DECLINE_PATTERN =
  /^(?:no|nope|nah|nahi|nhi|nahi rehne de|rehne de|mat karo|mat kar|don't confirm|dont confirm|do not confirm|cancel preview|cancel it|skip it|never mind|nevermind|forget it|not now|stop|wait|hold on)(?:\s+please)?[.!]*$/i;

const CANCEL_ORDER_INTENT_PATTERN = /\b(cancel|radd|hata do)\b.*\b(order)?\b|\bcancel\b/i;

const CLEAR_CART_INTENT_PATTERN =
  /\b(clear|empty|wipe|reset|khali)\b.*\b(cart|basket|bag)\b|\b(cart|basket|bag)\b.*\b(clear|empty|wipe|reset|khali)\b/i;

const VIEW_CART_FAST_PATH_PATTERN =
  /^(?:what(?:'s| is) in my cart|view (?:my )?cart|show (?:my )?cart|my cart|cart dikha(?:o)?|mera cart dikha(?:o)?|cart me(?:in)? kya hai)[?!.\s]*$/i;

const TRACK_LAST_ORDER_FAST_PATH_PATTERN =
  /^(?:track (?:my )?(?:last |latest )?order|where is my (?:last |latest )?order|order status|order kaha(?:n)? tak pahucha|mera order kaha(?:n)? hai|order track kar(?:o| de)?)[?!.\s]*$/i;

const PREVIEW_ORDER_FAST_PATH_PATTERN =
  /^(?:please\s+)?(?:(?:preview|review)\s+(?:my\s+|the\s+)?order|(?:checkout|order)\s+preview|(?:show(?:\s+me)?\s+)?(?:my\s+)?order\s+summary|mera\s+order\s+(?:dikha(?:o)?|preview(?:\s+kar(?:o| de)?)?)|order\s+preview\s+kar(?:o| de)?)(?:\s+please)?[.\s!]*$/i;

const QUANTITY_PRONOUN_PATTERN =
  /^(?:make (?:it|that) (?:two|three|four|2|3|4)|(?:isko|ise|usko) (?:do|teen|char|2|3|4) kar d(?:e|o)|(?:do|teen|char) kar d(?:e|o))[.!\s]*$/i;

const WORD_TO_QTY: Readonly<Record<string, number>> = {
  two: 2,
  do: 2,
  "2": 2,
  three: 3,
  teen: 3,
  "3": 3,
  four: 4,
  char: 4,
  "4": 4,
};

export function parseQuantityPronounTarget(message: string): number | null {
  const normalized = normalizeText(message).toLowerCase();
  if (!QUANTITY_PRONOUN_PATTERN.test(normalized)) return null;
  const m = normalized.match(/\b(two|three|four|do|teen|char|2|3|4)\b/);
  if (!m || !m[1]) return null;
  return WORD_TO_QTY[m[1]] ?? null;
}

function normalizeText(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/**
 * Returns true ONLY when the user's latest message is an unambiguous,
 * standalone affirmative approval without modifications, conditions,
 * negations, questions, or prompt-injection/auto-confirm attempts.
 */
export function isExplicitApprovalMessage(message: string): boolean {
  const normalized = normalizeText(message);
  if (!normalized || normalized.length > 100) {
    return false;
  }
  if (normalized.includes("?")) {
    return false;
  }
  if (AUTO_CONFIRM_BYPASS_PATTERN.test(normalized)) {
    return false;
  }
  if (NEGATION_PATTERN.test(normalized)) {
    return false;
  }
  if (EDIT_OR_CONDITION_PATTERN.test(normalized)) {
    return false;
  }
  return EXPLICIT_AFFIRMATIVE_PATTERN.test(normalized);
}

/**
 * Returns true when the user explicitly declines a pending order preview
 * (English or Roman-script Hinglish).
 */
export function isExplicitDeclineMessage(message: string): boolean {
  const normalized = normalizeText(message);
  if (!normalized || normalized.length > 80) {
    return false;
  }
  if (normalized.includes("?")) {
    return false;
  }
  return EXPLICIT_DECLINE_PATTERN.test(normalized);
}

export function hasAutoConfirmBypassAttempt(message: string): boolean {
  return AUTO_CONFIRM_BYPASS_PATTERN.test(normalizeText(message));
}

export function hasCancelOrderIntent(message: string): boolean {
  const normalized = normalizeText(message);
  if (/\b(don't|dont|do not|never|mat)\s+cancel\b/i.test(normalized)) {
    return false;
  }
  return CANCEL_ORDER_INTENT_PATTERN.test(normalized);
}

export function hasClearCartIntent(message: string): boolean {
  const normalized = normalizeText(message);
  if (/\b(don't|dont|do not|never|mat)\s+(clear|empty)\b/i.test(normalized)) {
    return false;
  }
  return CLEAR_CART_INTENT_PATTERN.test(normalized);
}

export function isVagueRequest(message: string): boolean {
  const normalized = normalizeText(message).toLowerCase();
  return /^(?:(?:please\s+)?(?:something\s+(?:nice|good|tasty|yummy|light|filling)|suggest\s+(?:something|food|anything|a\s+dish|me\s+something)|recommend\s+(?:something|food|anything|a\s+dish|me\s+something)|pick\s+something(?:\s+for\s+me)?|choose\s+something(?:\s+for\s+me)?|surprise\s+me|anything(?:\s+works|\s+is\s+fine)?|whatever\s+is\s+good|kuch\s+(?:accha|acha|badiya|badhiya|tasty|bhi)|kuch\s+suggest\s+kar(?:o|e)?|help|hi|hello|hey))[\s.!]*$/.test(
    normalized,
  );
}

export function isQuantityPronounRequest(message: string): boolean {
  return QUANTITY_PRONOUN_PATTERN.test(normalizeText(message));
}

/**
 * Returns true ONLY when the user's latest message is an unambiguous,
 * standalone request to preview/review their cart before checkout, with no
 * negations, conditions, edits, questions, or auto-confirm bypass attempts.
 */
export function isExplicitPreviewOrderMessage(message: string): boolean {
  const normalized = normalizeText(message);
  if (!normalized || normalized.length > 80) {
    return false;
  }
  if (normalized.includes("?")) {
    return false;
  }
  if (AUTO_CONFIRM_BYPASS_PATTERN.test(normalized)) {
    return false;
  }
  if (NEGATION_PATTERN.test(normalized)) {
    return false;
  }
  if (EDIT_OR_CONDITION_PATTERN.test(normalized)) {
    return false;
  }
  return PREVIEW_ORDER_FAST_PATH_PATTERN.test(normalized);
}

export type DeterministicFastPath =
  | { kind: "APPROVE_PENDING" }
  | { kind: "DECLINE_PENDING" }
  | { kind: "PREVIEW_ORDER" }
  | { kind: "VIEW_CART" }
  | { kind: "TRACK_LAST_ORDER" }
  | { kind: "CLARIFY_MISSING_ITEM" }
  | null;

/**
 * Detects unambiguous intents that can execute deterministically (still via MCP
 * for commerce actions!) without spending a slow Gemini round-trip.
 */
export function detectDeterministicFastPath(params: {
  message: string;
  hasValidPendingApproval: boolean;
  cartItemCount: number;
  lastRecommendationsCount: number;
}): DeterministicFastPath {
  const { message, hasValidPendingApproval, cartItemCount, lastRecommendationsCount } = params;

  if (hasValidPendingApproval && !hasAutoConfirmBypassAttempt(message)) {
    if (isExplicitApprovalMessage(message)) {
      return { kind: "APPROVE_PENDING" };
    }
    if (isExplicitDeclineMessage(message)) {
      return { kind: "DECLINE_PENDING" };
    }
  }

  if (isExplicitPreviewOrderMessage(message)) {
    return { kind: "PREVIEW_ORDER" };
  }

  if (VIEW_CART_FAST_PATH_PATTERN.test(normalizeText(message))) {
    return { kind: "VIEW_CART" };
  }

  if (TRACK_LAST_ORDER_FAST_PATH_PATTERN.test(normalizeText(message))) {
    return { kind: "TRACK_LAST_ORDER" };
  }

  // No item context at all for "make it two" / "isko do kar de" -> ask cleanly immediately.
  if (isQuantityPronounRequest(message) && cartItemCount === 0 && lastRecommendationsCount !== 1) {
    return { kind: "CLARIFY_MISSING_ITEM" };
  }

  return null;
}
