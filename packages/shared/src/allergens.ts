const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  tree_nut: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  "tree-nut": "tree_nut",
  "tree-nuts": "tree_nut",
  treenut: "tree_nut",
  treenuts: "tree_nut",
  nut: "tree_nut",
  nuts: "tree_nut",
  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  gluten: "gluten",
  wheat: "gluten",
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  egg: "egg",
  eggs: "egg",
  shellfish: "shellfish",
  "shell fish": "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  crab: "shellfish",
  fish: "fish",
};

/**
 * Normalizes a single allergen label into a canonical singular snake_case token.
 * Note: "fish" is preserved as a canonical user allergy even though the raw
 * dataset lacks a "fish" allergen tag on Fish Fry dishes.
 */
export function normalizeAllergenTag(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return ALLERGEN_ALIASES[cleaned] ?? cleaned.replace(/[\s-]+/g, "_");
}

/**
 * Normalizes, deduplicates, and deterministically sorts an allergen list.
 */
export function normalizeAllergens(rawList: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const item of rawList) {
    const normalized = normalizeAllergenTag(item);
    if (normalized.length > 0) {
      unique.add(normalized);
    }
  }
  return [...unique].sort();
}
