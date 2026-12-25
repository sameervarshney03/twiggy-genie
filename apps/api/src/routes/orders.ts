import {
  addCartItemInputSchema,
  dishIdParamSchema,
  expectedVersionQuerySchema,
  orderHistoryQuerySchema,
  orderIdParamSchema,
  placeOrderInputSchema,
  previewOrderInputSchema,
  updateCartItemInputSchema,
} from "@twiggy/shared";
import { Router, type RequestHandler } from "express";
import { type CartService } from "../commerce/cart-service.js";
import { type CheckoutOrderService } from "../commerce/checkout-order-service.js";
import { HttpError } from "../middleware/error-handler.js";

function formatValidationError(error: {
  issues: Array<{ path: (string | number)[]; message: string }>;
}): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
    .join("; ");
}

/**
 * Thin authenticated REST controllers for cart management, order preview,
 * two-round confirmation checkout, order history, tracking, and cancellation.
 * Designed so future MCP tools invoke the exact same service interfaces.
 */
export function createOrderCartRouter(params: {
  cartService: CartService;
  checkoutOrderService: CheckoutOrderService;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();
  const { cartService, checkoutOrderService, requireAuth } = params;

  router.get("/api/cart", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const cart = await cartService.getCart(req.auth.userId);
      res.status(200).json(cart);
    })().catch(next);
  });

  router.post("/api/cart/items", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsed = addCartItemInputSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsed.error));
      }
      const cart = await cartService.addOrSetItem(req.auth.userId, parsed.data);
      res.status(200).json(cart);
    })().catch(next);
  });

  router.patch("/api/cart/items/:dishId", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsedParam = dishIdParamSchema.safeParse(req.params);
      if (!parsedParam.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedParam.error));
      }
      const parsedBody = updateCartItemInputSchema.safeParse(req.body);
      if (!parsedBody.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedBody.error));
      }
      const cart = await cartService.updateItem(
        req.auth.userId,
        parsedParam.data.dishId,
        parsedBody.data,
      );
      res.status(200).json(cart);
    })().catch(next);
  });

  router.delete("/api/cart/items/:dishId", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsedParam = dishIdParamSchema.safeParse(req.params);
      if (!parsedParam.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedParam.error));
      }
      const parsedQuery = expectedVersionQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedQuery.error));
      }
      const cart = await cartService.removeItem(
        req.auth.userId,
        parsedParam.data.dishId,
        parsedQuery.data.expectedCartVersion,
      );
      res.status(200).json(cart);
    })().catch(next);
  });

  router.delete("/api/cart", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsedQuery = expectedVersionQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedQuery.error));
      }
      const cart = await cartService.clearCart(
        req.auth.userId,
        parsedQuery.data.expectedCartVersion,
      );
      res.status(200).json(cart);
    })().catch(next);
  });

  router.post("/api/orders/preview", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsed = previewOrderInputSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsed.error));
      }
      const preview = await checkoutOrderService.previewOrder(req.auth.userId, parsed.data);
      res.status(200).json(preview);
    })().catch(next);
  });

  router.post("/api/orders", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsed = placeOrderInputSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsed.error));
      }
      const outcome = await checkoutOrderService.placeOrder(
        req.auth.userId,
        parsed.data.confirmation_id,
      );
      if (outcome.kind === "ADDITIONAL_CONFIRMATION_REQUIRED") {
        res.status(409).json({
          error: {
            code: "ADDITIONAL_CONFIRMATION_REQUIRED",
            message: outcome.challenge.reasons.join(" "),
          },
          challenge: outcome.challenge,
        });
        return;
      }
      res.status(201).json(outcome.order);
    })().catch(next);
  });

  router.get("/api/orders", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsed = orderHistoryQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsed.error));
      }
      const result = await checkoutOrderService.listOrders(req.auth.userId, parsed.data);
      res.status(200).json(result);
    })().catch(next);
  });

  router.get("/api/orders/:orderId", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsedParam = orderIdParamSchema.safeParse(req.params);
      if (!parsedParam.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedParam.error));
      }
      const order = await checkoutOrderService.getOrderById(
        req.auth.userId,
        parsedParam.data.orderId,
      );
      res.status(200).json(order);
    })().catch(next);
  });

  router.get("/api/orders/:orderId/track", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsedParam = orderIdParamSchema.safeParse(req.params);
      if (!parsedParam.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedParam.error));
      }
      const tracking = await checkoutOrderService.trackOrder(
        req.auth.userId,
        parsedParam.data.orderId,
      );
      res.status(200).json(tracking);
    })().catch(next);
  });

  router.post("/api/orders/:orderId/cancel", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const parsedParam = orderIdParamSchema.safeParse(req.params);
      if (!parsedParam.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedParam.error));
      }
      const order = await checkoutOrderService.cancelOrder(
        req.auth.userId,
        parsedParam.data.orderId,
      );
      res.status(200).json(order);
    })().catch(next);
  });

  return router;
}
