import type { NextFunction, Request, RequestHandler, Response } from "express";
import { HttpError } from "../middleware/error-handler.js";
import { hasBetterAuthSessionCookie, parseAuthorizationHeader } from "./token-crypto.js";
import { type AuthIdentity } from "./types.js";

export type SessionLookupFn = (req: Request) => Promise<{ userId: string } | null>;
export type BearerVerifyFn = (rawToken: string) => Promise<AuthIdentity>;

export interface AuthMiddlewareDeps {
  getSession: SessionLookupFn;
  verifyBearerToken: BearerVerifyFn;
}

/**
 * Resolves request-scoped `req.auth` from verified credentials only.
 *
 * Precedence & safety rules:
 * 1. If Authorization header is present, it MUST be a valid Bearer eval token.
 *    Malformed, invalid, expired, or revoked Bearer headers fail immediately (401)
 *    and NEVER fall back silently to a cookie session.
 * 2. If BOTH a valid Bearer token and a valid Better Auth session cookie are present
 *    and resolve to different users, reject with 401 CONFLICTING_CREDENTIALS.
 * 3. If no Authorization header is present, resolve via Better Auth session cookie.
 */
export function createRequireAuth(deps: AuthMiddlewareDeps): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    void (async () => {
      const parsedHeader = parseAuthorizationHeader(req.headers.authorization);
      const cookiePresent = hasBetterAuthSessionCookie(req.headers.cookie);

      if (parsedHeader.state === "malformed") {
        throw new HttpError(
          401,
          "MALFORMED_AUTH_HEADER",
          "Authorization header must use the format 'Bearer <token>'.",
        );
      }

      if (parsedHeader.state === "valid") {
        const bearerIdentity = await deps.verifyBearerToken(parsedHeader.token);

        if (cookiePresent) {
          const cookieSession = await deps.getSession(req);
          if (cookieSession && cookieSession.userId !== bearerIdentity.userId) {
            throw new HttpError(
              401,
              "CONFLICTING_CREDENTIALS",
              "Conflicting bearer token and session cookie identities supplied.",
            );
          }
        }

        req.auth = bearerIdentity;
        next();
        return;
      }

      // No Authorization header — verify Better Auth session cookie
      const session = await deps.getSession(req);
      if (!session) {
        throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      }

      req.auth = {
        userId: session.userId,
        authType: "session",
      };
      next();
    })().catch(next);
  };
}
