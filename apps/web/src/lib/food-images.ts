/**
 * Coherent, honest local editorial food photography mapping based on Phase 5A.1
 * normalization of all 47 base dish families in `data/raw/dishes.json`.
 *
 * Returns `null` when no accurate local photograph exists for a dish family so the UI
 * renders a neutral, theme-aware category tile instead of a mismatched photograph or
 * flat cartoon illustration.
 *
 * See `apps/web/public/images/PROVENANCE.md` for asset sources and quota notes.
 */
export function resolveDishImage(dishName?: string): string | null {
  const n = (dishName ?? "").toLowerCase();

  // Exact photorealistic family matches (never conflate distinct families)
  if (/\b(masala dosa|mysore masala dosa)\b/.test(n)) {
    return "/images/dosa.jpg";
  }
  if (/\bmedu vada\b/.test(n)) {
    return "/images/medu-vada.jpg";
  }
  if (/\bpaneer butter masala\b/.test(n)) {
    return "/images/paneer-butter-masala.jpg";
  }
  if (/\b(kadai paneer|chilli paneer)\b/.test(n)) {
    return "/images/kadai-paneer.jpg";
  }
  if (/\bbiryani\b/.test(n)) {
    return "/images/biryani.jpg";
  }
  if (/\bchole bhature\b/.test(n)) {
    return "/images/chole-bhature.jpg";
  }
  if (/\bpav bhaji\b/.test(n)) {
    return "/images/pav-bhaji.jpg";
  }
  if (/\b(schezwan fried rice|egg fried rice)\b/.test(n)) {
    return "/images/fried-rice.jpg";
  }
  if (/\bveg thali\b/.test(n)) {
    return "/images/thali.jpg";
  }
  if (/\b(pani puri|bhel puri|sprouts chaat)\b/.test(n)) {
    return "/images/chaat.jpg";
  }
  if (/\b(gulab jamun|rasmalai)\b/.test(n)) {
    return "/images/dessert.jpg";
  }
  if (/\b(crab masala|fish fry|prawn curry)\b/.test(n)) {
    return "/images/seafood.jpg";
  }

  // No accurate local photograph available -> render neutral dark/light category tile
  return null;
}
