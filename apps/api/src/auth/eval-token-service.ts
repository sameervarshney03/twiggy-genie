import crypto from "node:crypto";
import { and, eq, evalTokens, user, userProfiles, type TwiggyDb } from "@twiggy/db";
import { normalizeAllergens, type DatasetCity, type UserDiet } from "@twiggy/shared";
import { HttpError } from "../middleware/error-handler.js";
import { generateOpaqueBearerToken, hashBearerToken } from "./token-crypto.js";
import { EVAL_USER_EMAIL_DOMAIN, type AuthIdentity } from "./types.js";

export interface EvalUserProvisionRecord {
  userId: string;
  email: string;
  name: string;
  city: DatasetCity;
  diet: UserDiet;
  allergens: string[];
  defaultBudgetInr: number;
  tokenHash: string;
  expiresAt: Date;
}

export interface EvalTokenLookupRecord {
  id: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  userExists: boolean;
}

export interface EvalTokenRepository {
  createEvalUserWithToken(record: EvalUserProvisionRecord): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<EvalTokenLookupRecord | null>;
  revokeByIdForUser(tokenId: string, userId: string, revokedAt: Date): Promise<boolean>;
}

/**
 * Drizzle-backed repository storing evaluation user, profile, and hashed token
 * atomically in a single PostgreSQL transaction (no password credential created).
 */
export function createDrizzleEvalTokenRepository(db: TwiggyDb): EvalTokenRepository {
  return {
    async createEvalUserWithToken(record: EvalUserProvisionRecord): Promise<void> {
      await db.transaction(async (tx) => {
        await tx.insert(user).values({
          id: record.userId,
          name: record.name,
          email: record.email,
          emailVerified: false,
        });

        await tx.insert(userProfiles).values({
          userId: record.userId,
          city: record.city,
          address: null,
          lat: null,
          lng: null,
          diet: record.diet,
          allergens: record.allergens,
          defaultBudgetInr: record.defaultBudgetInr,
        });

        await tx.insert(evalTokens).values({
          userId: record.userId,
          tokenHash: record.tokenHash,
          expiresAt: record.expiresAt,
        });
      });
    },

    async findByTokenHash(tokenHash: string): Promise<EvalTokenLookupRecord | null> {
      const rows = await db
        .select({
          id: evalTokens.id,
          userId: evalTokens.userId,
          expiresAt: evalTokens.expiresAt,
          revokedAt: evalTokens.revokedAt,
          associatedUserId: user.id,
        })
        .from(evalTokens)
        .leftJoin(user, eq(evalTokens.userId, user.id))
        .where(eq(evalTokens.tokenHash, tokenHash))
        .limit(1);

      const row = rows[0];
      if (!row) {
        return null;
      }

      return {
        id: row.id,
        userId: row.userId,
        expiresAt: row.expiresAt,
        revokedAt: row.revokedAt,
        userExists: row.associatedUserId !== null,
      };
    },

    async revokeByIdForUser(tokenId: string, userId: string, revokedAt: Date): Promise<boolean> {
      const updated = await db
        .update(evalTokens)
        .set({ revokedAt })
        .where(and(eq(evalTokens.id, tokenId), eq(evalTokens.userId, userId)))
        .returning({ id: evalTokens.id });

      return updated.length > 0;
    },
  };
}

export interface EvalTokenService {
  issueEvalToken(input: {
    diet: UserDiet;
    allergens: string[];
    city: DatasetCity;
    budget: number;
  }): Promise<string>;
  verifyBearerToken(rawToken: string): Promise<AuthIdentity>;
  revokeToken(tokenId: string, userId: string): Promise<boolean>;
}

export function createEvalTokenService(params: {
  repo: EvalTokenRepository;
  ttlSeconds: number;
  now?: () => Date;
}): EvalTokenService {
  const { repo, ttlSeconds, now = () => new Date() } = params;

  return {
    async issueEvalToken(input): Promise<string> {
      const rawToken = generateOpaqueBearerToken();
      const tokenHash = hashBearerToken(rawToken);
      const userId = `eval_${crypto.randomUUID()}`;
      const normalizedAllergens = normalizeAllergens(input.allergens);
      const expiresAt = new Date(now().getTime() + ttlSeconds * 1000);

      await repo.createEvalUserWithToken({
        userId,
        name: "Eval User",
        email: `${userId}@${EVAL_USER_EMAIL_DOMAIN}`,
        city: input.city,
        diet: input.diet,
        allergens: normalizedAllergens,
        defaultBudgetInr: input.budget,
        tokenHash,
        expiresAt,
      });

      return rawToken;
    },

    async verifyBearerToken(rawToken: string): Promise<AuthIdentity> {
      if (rawToken.trim().length === 0) {
        throw new HttpError(401, "INVALID_TOKEN", "Invalid bearer token.");
      }

      const tokenHash = hashBearerToken(rawToken);
      const record = await repo.findByTokenHash(tokenHash);

      if (!record || !record.userExists) {
        throw new HttpError(401, "INVALID_TOKEN", "Invalid bearer token.");
      }

      if (record.revokedAt !== null) {
        throw new HttpError(401, "TOKEN_REVOKED", "Evaluation token has been revoked.");
      }

      if (record.expiresAt.getTime() <= now().getTime()) {
        throw new HttpError(401, "TOKEN_EXPIRED", "Evaluation token has expired.");
      }

      return {
        userId: record.userId,
        authType: "eval_token",
        tokenId: record.id,
      };
    },

    async revokeToken(tokenId: string, userId: string): Promise<boolean> {
      return repo.revokeByIdForUser(tokenId, userId, now());
    },
  };
}
