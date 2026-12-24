export const USER_DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type UserDiet = (typeof USER_DIETS)[number];

export const DISH_VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type DishVegType = (typeof DISH_VEG_TYPES)[number];

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const CONFIRMATION_STATUSES = ["PENDING", "CONSUMED", "EXPIRED", "INVALIDATED"] as const;
export type ConfirmationStatus = (typeof CONFIRMATION_STATUSES)[number];

export const SPICE_LEVELS = [1, 2, 3, 4, 5] as const;
export type SpiceLevel = (typeof SPICE_LEVELS)[number];

export const DATASET_CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
] as const;
export type DatasetCity = (typeof DATASET_CITIES)[number];

export const DATASET_CUISINES = [
  "Biryani",
  "Chinese",
  "Desserts",
  "Healthy",
  "North Indian",
  "Seafood",
  "South Indian",
  "Street Food",
] as const;
export type DatasetCuisine = (typeof DATASET_CUISINES)[number];

/**
 * Singular allergen keys observed in data/raw/dishes.json.
 * Note: "fish" is not present in the raw dataset tags (93 Fish Fry dishes have []).
 */
export const DATASET_ALLERGENS = [
  "dairy",
  "gluten",
  "soy",
  "peanut",
  "tree_nut",
  "egg",
  "shellfish",
] as const;
export type DatasetAllergen = (typeof DATASET_ALLERGENS)[number];

export const HIGH_VALUE_ORDER_THRESHOLD_INR = 2000;

/**
 * Expected counts from the verified Phase 0 audit of data/raw/*.json.
 */
export const EXPECTED_DATASET_COUNTS = {
  restaurants: 120,
  dishes: 3000,
  cities: 6,
  dishesPerRestaurant: 25,
  closedRestaurants: 9,
  zeroSpiceDishes: 430,
} as const;

/**
 * Exact remote MCP tool names mandated by the hackathon contract.
 */
export const MCP_TOOL_NAMES = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];
