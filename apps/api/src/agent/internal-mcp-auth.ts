import crypto from "node:crypto";
import { type AuthIdentity } from "../auth/types.js";
import { HttpError } from "../middleware/error-handler.js";

interface InternalTokenEntry {
  userId: string;
  tokenId: string;
  expiresAtMs: number;
  revoked: boolean;
}

const INTERNAL_TOKEN_PREFIX = "tgimcp_";
export const INTERNAL_TOKEN_SAFETY_MARGIN_MS = 15_000;
const DEFAULT_INTERNAL_TTL_MS = 75_000;
const MAX_ACTIVE_TOKENS = 10_000;

/**
 * Computes a bounded internal MCP token TTL with a safety margin above the
 * request deadline so valid turns never race token expiration at the tail end.
 */
export function computeInternalTokenTtlMs(requestTimeoutMs: number): number {
  const safeTimeout =
    Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0
      ? Math.floor(requestTimeoutMs)
      : 60_000;
  return safeTimeout + INTERNAL_TOKEN_SAFETY_MARGIN_MS;
}

export interface InternalMcpTokenHandle {
  /** Short-lived opaque credential strictly for server-to-server `/mcp` calls. */
  rawToken: string;
  /** Immediate revocation helper (always call inside `finally`). */
  revoke(): void;
}

export interface InternalMcpAuthService {
  isInternalToken(rawToken: string): boolean;
  mintForUser(userId: string, ttlMs?: number): InternalMcpTokenHandle;
  verifyBearerToken(rawToken: string): AuthIdentity;
  activeCount(): number;
}

/**
 * Issues short-lived, SHA-256 hashed, user-bound internal MCP bearer tokens
 * so authenticated Better Auth web users (and agent turns) invoke the exact
 * same `POST /mcp` endpoint without creating synthetic evaluation users or
 * accumulating permanent database token rows.
 */
export function createInternalMcpAuthService(
  nowMs: () => number = () => Date.now(),
): InternalMcpAuthService {
  const entries = new Map<string, InternalTokenEntry>();

  function hashToken(rawToken: string): string {
    return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
  }

  function sweepExpired(currentMs: number): void {
    for (const [hash, entry] of entries.entries()) {
      if (entry.revoked || entry.expiresAtMs <= currentMs) {
        entries.delete(hash);
      }
    }
  }

  return {
    isInternalToken(rawToken: string): boolean {
      return rawToken.startsWith(INTERNAL_TOKEN_PREFIX);
    },

    mintForUser(userId: string, ttlMs = DEFAULT_INTERNAL_TTL_MS): InternalMcpTokenHandle {
      if (!userId || userId.trim().length === 0) {
        throw new HttpError(401, "UNAUTHENTICATED", "Cannot mint internal MCP credential.");
      }

      const currentMs = nowMs();
      sweepExpired(currentMs);

      if (entries.size >= MAX_ACTIVE_TOKENS) {
        throw new HttpError(
          503,
          "INTERNAL_TOKEN_CAPACITY",
          "Temporary MCP credential capacity exceeded. Please retry shortly.",
        );
      }

      const rawToken = `${INTERNAL_TOKEN_PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
      const tokenHash = hashToken(rawToken);
      const tokenId = crypto.randomUUID();

      entries.set(tokenHash, {
        userId,
        tokenId,
        expiresAtMs: currentMs + ttlMs,
        revoked: false,
      });

      return {
        rawToken,
        revoke() {
          const entry = entries.get(tokenHash);
          if (entry) {
            entry.revoked = true;
            entries.delete(tokenHash);
          }
        },
      };
    },

    verifyBearerToken(rawToken: string): AuthIdentity {
      if (!rawToken.startsWith(INTERNAL_TOKEN_PREFIX)) {
        throw new HttpError(401, "INVALID_TOKEN", "Invalid internal MCP credential.");
      }

      const currentMs = nowMs();
      const tokenHash = hashToken(rawToken);
      const entry = entries.get(tokenHash);

      if (!entry || entry.revoked) {
        throw new HttpError(401, "INVALID_TOKEN", "Invalid or revoked internal MCP credential.");
      }

      if (entry.expiresAtMs <= currentMs) {
        entries.delete(tokenHash);
        throw new HttpError(401, "TOKEN_EXPIRED", "Internal MCP credential expired.");
      }

      return {
        userId: entry.userId,
        authType: "eval_token",
        tokenId: entry.tokenId,
      };
    },

    activeCount(): number {
      sweepExpired(nowMs());
      return entries.size;
    },
  };
}
