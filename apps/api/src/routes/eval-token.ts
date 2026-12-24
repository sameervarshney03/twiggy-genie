import { evalProfileInputSchema, type EvalTokenResponse } from "@twiggy/shared";
import { Router, type RequestHandler } from "express";
import { type EvalTokenService } from "../auth/eval-token-service.js";
import { HttpError } from "../middleware/error-handler.js";

/**
 * Public evaluation token endpoint (immutable hackathon contract).
 *
 * POST /api/eval/token
 * Input:  { diet, allergens, city, budget }
 * Output: { token }
 */
export function createEvalTokenRouter(params: {
  evalTokenService: EvalTokenService;
  rateLimiter: RequestHandler;
}): Router {
  const router = Router();
  const { evalTokenService, rateLimiter } = params;

  router.post("/api/eval/token", rateLimiter, (req, res, next) => {
    void (async () => {
      const parsed = evalProfileInputSchema.safeParse(req.body);
      if (!parsed.success) {
        const message = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
          .join("; ");
        throw new HttpError(400, "VALIDATION_ERROR", message);
      }

      const token = await evalTokenService.issueEvalToken(parsed.data);

      res.setHeader("Cache-Control", "no-store");
      const payload: EvalTokenResponse = { token };
      res.status(201).json(payload);
    })().catch(next);
  });

  return router;
}
