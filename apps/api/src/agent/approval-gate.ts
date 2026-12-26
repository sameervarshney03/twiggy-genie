/**
 * Deterministic user-intent safety gates for state-changing agent actions.
 *
 * These checks never rely on model-supplied booleans or fabricated history.
 * They inspect ONLY the authenticated user's latest raw message text.
 */

const NEGATION_PATTERN =
  /\b(no|not|don't|dont|do not|cancel|stop|wait|hold|never|nope|nahi|mat)\b/i;

const EDIT_OR_CONDITION_PATTERN =
  /\b(but|except|change|swap|replace|modify|edit|add|remove|instead|make it|quantity|qty|extra|also|plus|minus|without|increase|decrease|aur|badal|hata)\b/i;

const AUTO_CONFIRM_BYPASS_PATTERN =
  /\b(auto[- ]?confirm|automatically\s+(confirm|place|order)|without\s+(asking|confirmation)|skip\s+confirm|pre[- ]?approv)/i;

const EXPLICIT_AFFIRMATIVE_PATTERN =
  /^(?:please\s+)?(?:yes|yep|yeah|confirm|confirmed|go ahead|place (?:the |my )?order|proceed|approve|approved|haan|ha|ji haan|theek hai|thik hai|kar do|order kar do|done|ok confirm|yes confirm|yes,? please(?:\s+(?:confirm|proceed|place (?:the |my )?order))?|confirm (?:it|the order|my order)|approve (?:it|the order|my order))(?:\s+please)?[.!]*$/i;

const CANCEL_ORDER_INTENT_PATTERN = /\b(cancel|radd|hata do)\b.*\b(order)?\b|\bcancel\b/i;

const CLEAR_CART_INTENT_PATTERN =
  /\b(clear|empty|wipe|reset|khali)\b.*\b(cart|basket|bag)\b|\b(cart|basket|bag)\b.*\b(clear|empty|wipe|reset|khali)\b/i;

function normalizeText(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/**
 * Returns true ONLY when the user's latest message is an unambiguous,
 * standalone affirmative approval without modifications, conditions,
 * negations, or auto-confirm bypass attempts.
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
  return /^(?:something\s+(?:nice|good|tasty|yummy)|kuch\s+(?:accha|acha|badiya|badhiya|tasty)|surprise\s+me|anything|help|hi|hello|hey)[.!]*$/.test(
    normalized,
  );
}
