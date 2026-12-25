import {
  dishSearchQuerySchema,
  menuQuerySchema,
  restaurantIdParamSchema,
  restaurantSearchQuerySchema,
} from "@twiggy/shared";
import { Router, type RequestHandler } from "express";
import { type CatalogueService } from "../commerce/catalogue-service.js";
import { HttpError } from "../middleware/error-handler.js";

function formatValidationError(error: {
  issues: Array<{ path: (string | number)[]; message: string }>;
}): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
    .join("; ");
}

/**
 * Thin authenticated REST controllers delegating all search, ETA, and guardrail
 * rules to `CatalogueService` (same service will back Phase 3 MCP tools).
 */
export function createCommerceRouter(params: {
  catalogueService: CatalogueService;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();
  const { catalogueService, requireAuth } = params;

  router.get("/api/restaurants", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsed = restaurantSearchQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsed.error));
      }
      const result = await catalogueService.searchRestaurants(req.auth.userId, parsed.data);
      res.status(200).json(result);
    })().catch(next);
  });

  router.get("/api/restaurants/:restaurantId", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsedParam = restaurantIdParamSchema.safeParse(req.params);
      if (!parsedParam.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedParam.error));
      }
      const result = await catalogueService.getRestaurantById(
        req.auth.userId,
        parsedParam.data.restaurantId,
      );
      res.status(200).json(result);
    })().catch(next);
  });

  router.get("/api/restaurants/:restaurantId/menu", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsedParam = restaurantIdParamSchema.safeParse(req.params);
      if (!parsedParam.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedParam.error));
      }
      const parsedQuery = menuQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedQuery.error));
      }
      const result = await catalogueService.getRestaurantMenu(
        req.auth.userId,
        parsedParam.data.restaurantId,
        parsedQuery.data,
      );
      res.status(200).json(result);
    })().catch(next);
  });

  router.get("/api/dishes/search", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsed = dishSearchQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsed.error));
      }
      const result = await catalogueService.searchDishes(req.auth.userId, parsed.data);
      res.status(200).json(result);
    })().catch(next);
  });

  return router;
}
