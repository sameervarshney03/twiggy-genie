import { HttpError } from "../middleware/error-handler.js";

export type AuthType = "session" | "eval_token";

export interface AuthIdentity {
  userId: string;
  authType: AuthType;
  tokenId?: string;
}

/**
 * RFC 2606 reserved domain used exclusively for synthetic evaluation user rows.
 * Normal signup/registration flows reject emails under this domain so synthetic
 * evaluation identities can never be claimed by human accounts.
 */
export const EVAL_USER_EMAIL_DOMAIN = "eval.twiggy-genie.invalid";

export function isReservedEvalEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${EVAL_USER_EMAIL_DOMAIN}`);
}

/**
 * Reusable authorization guard for user-owned resources (profiles, carts, orders).
 */
export function assertOwnedByUser(auth: AuthIdentity, ownerUserId: string): void {
  if (!auth.userId || auth.userId !== ownerUserId) {
    throw new HttpError(403, "FORBIDDEN", "You do not have permission to access this resource.");
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthIdentity;
    }
  }
}
