import type { NextFunction, Request, RequestHandler, Response } from "express";
import { HttpError } from "../middleware/error-handler.js";

/**
 * Lightweight sliding-window in-memory rate limiter for public abuse-sensitive routes
 * (e.g. POST /api/eval/token). Default limits are deliberately generous so automated
 * 40-intent evaluation suites run smoothly while bounding trivial request floods.
 */
export function createIpRateLimiter(params: {
  windowMs: number;
  maxRequests: number;
  now?: () => number;
}): RequestHandler {
  const { windowMs, maxRequests, now = () => Date.now() } = params;
  const buckets = new Map<string, number[]>();

  return (req: Request, _res: Response, next: NextFunction): void => {
    const currentTime = now();
    const cutoff = currentTime - windowMs;
    const key = req.ip || req.socket.remoteAddress || "unknown";

    const existing = buckets.get(key) ?? [];
    const active = existing.filter((timestamp) => timestamp > cutoff);

    if (active.length >= maxRequests) {
      next(
        new HttpError(
          429,
          "RATE_LIMITED",
          "Too many evaluation token requests. Please try again shortly.",
        ),
      );
      return;
    }

    active.push(currentTime);
    buckets.set(key, active);

    // Opportunistic cleanup prevents unbounded map growth across long-lived processes.
    if (buckets.size > 1000) {
      for (const [bucketKey, timestamps] of buckets.entries()) {
        if (timestamps.every((ts) => ts <= cutoff)) {
          buckets.delete(bucketKey);
        }
      }
    }

    next();
  };
}
