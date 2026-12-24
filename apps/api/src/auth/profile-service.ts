import { eq, userProfiles, type TwiggyDb } from "@twiggy/db";
import {
  normalizeAllergens,
  profileUpdateInputSchema,
  type DatasetCity,
  type ProfileResponse,
  type RequiredProfileField,
  type UserDiet,
  type UserProfile,
} from "@twiggy/shared";
import { HttpError } from "../middleware/error-handler.js";

export interface StoredUserProfileRow {
  userId: string;
  city: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  diet: string;
  allergens: string[];
  defaultBudgetInr: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertProfileValues {
  userId: string;
  city: DatasetCity;
  address: string | null;
  lat: number | null;
  lng: number | null;
  diet: UserDiet;
  allergens: string[];
  defaultBudgetInr: number;
}

export interface ProfileRepository {
  findByUserId(userId: string): Promise<StoredUserProfileRow | null>;
  upsertForUser(values: UpsertProfileValues): Promise<StoredUserProfileRow>;
}

/**
 * Explicit column projections ensure internal/auth fields are never leaked.
 */
export function createDrizzleProfileRepository(db: TwiggyDb): ProfileRepository {
  const selectFields = {
    userId: userProfiles.userId,
    city: userProfiles.city,
    address: userProfiles.address,
    lat: userProfiles.lat,
    lng: userProfiles.lng,
    diet: userProfiles.diet,
    allergens: userProfiles.allergens,
    defaultBudgetInr: userProfiles.defaultBudgetInr,
    createdAt: userProfiles.createdAt,
    updatedAt: userProfiles.updatedAt,
  };

  return {
    async findByUserId(userId: string): Promise<StoredUserProfileRow | null> {
      const rows = await db
        .select(selectFields)
        .from(userProfiles)
        .where(eq(userProfiles.userId, userId))
        .limit(1);
      return rows[0] ?? null;
    },

    async upsertForUser(values: UpsertProfileValues): Promise<StoredUserProfileRow> {
      const rows = await db
        .insert(userProfiles)
        .values({
          userId: values.userId,
          city: values.city,
          address: values.address,
          lat: values.lat,
          lng: values.lng,
          diet: values.diet,
          allergens: values.allergens,
          defaultBudgetInr: values.defaultBudgetInr,
        })
        .onConflictDoUpdate({
          target: userProfiles.userId,
          set: {
            city: values.city,
            address: values.address,
            lat: values.lat,
            lng: values.lng,
            diet: values.diet,
            allergens: values.allergens,
            defaultBudgetInr: values.defaultBudgetInr,
            updatedAt: new Date(),
          },
        })
        .returning(selectFields);

      const saved = rows[0];
      if (!saved) {
        throw new Error("Failed to persist user profile.");
      }
      return saved;
    },
  };
}

function toPublicProfile(row: StoredUserProfileRow): UserProfile {
  return {
    userId: row.userId,
    city: row.city as DatasetCity,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet as UserDiet,
    allergens: row.allergens,
    defaultBudgetInr: row.defaultBudgetInr,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function getMissingFields(row: StoredUserProfileRow | null): RequiredProfileField[] {
  if (!row) {
    return ["city", "diet", "defaultBudgetInr"];
  }
  const missing: RequiredProfileField[] = [];
  if (!row.city) missing.push("city");
  if (!row.diet) missing.push("diet");
  if (!Number.isInteger(row.defaultBudgetInr) || row.defaultBudgetInr <= 0) {
    missing.push("defaultBudgetInr");
  }
  return missing;
}

export interface ProfileService {
  getProfile(userId: string): Promise<ProfileResponse>;
  updateProfile(userId: string, rawBody: unknown): Promise<ProfileResponse>;
}

export function createProfileService(params: { repo: ProfileRepository }): ProfileService {
  const { repo } = params;

  return {
    async getProfile(userId: string): Promise<ProfileResponse> {
      const row = await repo.findByUserId(userId);
      const missingFields = getMissingFields(row);
      return {
        profile: row ? toPublicProfile(row) : null,
        isComplete: missingFields.length === 0,
        missingFields,
      };
    },

    async updateProfile(userId: string, rawBody: unknown): Promise<ProfileResponse> {
      const parsed = profileUpdateInputSchema.safeParse(rawBody);
      if (!parsed.success) {
        const message = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
          .join("; ");
        throw new HttpError(400, "VALIDATION_ERROR", message);
      }

      const patch = parsed.data;
      const existing = await repo.findByUserId(userId);

      // When creating a brand-new profile for an onboarded user, never infer diet or budget.
      if (!existing) {
        const missing: RequiredProfileField[] = [];
        if (patch.city === undefined) missing.push("city");
        if (patch.diet === undefined) missing.push("diet");
        if (patch.defaultBudgetInr === undefined) missing.push("defaultBudgetInr");

        if (missing.length > 0) {
          throw new HttpError(
            400,
            "PROFILE_INCOMPLETE_ON_CREATE",
            `Initial profile setup requires: ${missing.join(", ")}.`,
          );
        }
      }

      const nextCity = (patch.city ?? existing?.city) as DatasetCity;
      const nextDiet = (patch.diet ?? existing?.diet) as UserDiet;
      const nextBudget = (patch.defaultBudgetInr ?? existing?.defaultBudgetInr) as number;
      const nextAddress = patch.address !== undefined ? patch.address : (existing?.address ?? null);

      const nextLat = patch.lat !== undefined ? patch.lat : (existing?.lat ?? null);
      const nextLng = patch.lng !== undefined ? patch.lng : (existing?.lng ?? null);

      if ((nextLat === null) !== (nextLng === null)) {
        throw new HttpError(
          400,
          "INVALID_COORDINATES",
          "Latitude and longitude must both be set or both be null.",
        );
      }

      // Explicitly distinguish omitted `allergens` (preserve existing) from intentional `[]`.
      const nextAllergens =
        patch.allergens !== undefined
          ? normalizeAllergens(patch.allergens)
          : (existing?.allergens ?? []);

      const saved = await repo.upsertForUser({
        userId,
        city: nextCity,
        address: nextAddress,
        lat: nextLat,
        lng: nextLng,
        diet: nextDiet,
        allergens: nextAllergens,
        defaultBudgetInr: nextBudget,
      });

      const missingFields = getMissingFields(saved);
      return {
        profile: toPublicProfile(saved),
        isComplete: missingFields.length === 0,
        missingFields,
      };
    },
  };
}
