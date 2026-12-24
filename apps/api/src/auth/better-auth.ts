import { account, session, user, verification, type TwiggyDb } from "@twiggy/db";
import { APIError, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { type RuntimeEnv } from "../config/env.js";
import { isReservedEvalEmail } from "./types.js";

/**
 * Configures Better Auth with the existing Phase 1B Drizzle PostgreSQL tables.
 *
 * Security notes:
 * - Standard Better Auth password hashing is used (never custom hashing or plaintext).
 * - Trusted origins restrict CSRF / cross-origin auth requests to WEB_ORIGIN.
 * - Synthetic evaluation identities (`@eval.twiggy-genie.invalid`) are blocked
 *   from normal signup/registration flows via `databaseHooks.user.create.before`.
 */
export function createBetterAuth(params: { db: TwiggyDb; env: RuntimeEnv }) {
  const { db, env } = params;
  const isProduction = env.NODE_ENV === "production";

  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: [env.WEB_ORIGIN],
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user,
        session,
        account,
        verification,
      },
    }),
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh daily
    },
    advanced: {
      useSecureCookies: isProduction,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: isProduction,
        sameSite: env.AUTH_COOKIE_SAME_SITE,
        path: "/",
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (newUser) => {
            if (isReservedEvalEmail(newUser.email)) {
              throw new APIError("FORBIDDEN", {
                message: "This email domain is reserved and cannot be registered.",
              });
            }
            return { data: newUser };
          },
        },
      },
    },
  });
}

export type TwiggyAuth = ReturnType<typeof createBetterAuth>;
