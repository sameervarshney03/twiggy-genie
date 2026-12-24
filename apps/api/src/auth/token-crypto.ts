import crypto from "node:crypto";

/**
 * Generates a high-entropy opaque bearer token (32 CSPRNG bytes -> base64url).
 * Raw tokens are returned once to the caller and NEVER persisted or logged.
 */
export function generateOpaqueBearerToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/**
 * Computes SHA-256 hex digest used for database storage and lookup of opaque tokens.
 */
export function hashBearerToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export type ParsedAuthHeader =
  { state: "missing" } | { state: "valid"; token: string } | { state: "malformed" };

/**
 * Strictly parses an HTTP Authorization header for Bearer tokens.
 * Rejects extra whitespace segments, non-Bearer schemes, and empty values.
 */
export function parseAuthorizationHeader(headerValue: string | undefined): ParsedAuthHeader {
  if (headerValue === undefined) {
    return { state: "missing" };
  }

  const trimmed = headerValue.trim();
  if (trimmed.length === 0) {
    return { state: "malformed" };
  }

  const match = /^Bearer\s+(\S+)$/i.exec(trimmed);
  if (!match || !match[1]) {
    return { state: "malformed" };
  }

  return { state: "valid", token: match[1] };
}

/**
 * Checks whether the Cookie header carries a Better Auth session cookie.
 */
export function hasBetterAuthSessionCookie(cookieHeader: string | undefined): boolean {
  if (!cookieHeader) {
    return false;
  }
  return /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/.test(cookieHeader);
}
