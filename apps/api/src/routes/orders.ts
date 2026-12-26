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

  /**
   * Live authenticated SSE order tracking (`GET /api/orders/:orderId/stream`).
   * - Verifies ownership BEFORE opening SSE headers (`404 ORDER_NOT_FOUND` on foreign/missing).
   * - Emits initial authoritative status immediately, then schedules next check
   *   strictly around the next simulated transition timestamp (no unbounded tight polling).
   * - Stops and closes cleanly on `DELIVERED`, `CANCELLED`, or client disconnect.
   */
  router.get("/api/orders/:orderId/stream", requireAuth, (req, res, next) => {
    void (async () => {
      if (!req.auth) throw new HttpError(401, "UNAUTHENTICATED", "Authentication required.");
      const userId = req.auth.userId;
      const parsedParam = orderIdParamSchema.safeParse(req.params);
      if (!parsedParam.success) {
        throw new HttpError(400, "VALIDATION_ERROR", formatValidationError(parsedParam.error));
      }
      const orderId = parsedParam.data.orderId;

      // Authenticate ownership & fetch initial authoritative status BEFORE opening stream.
      const initial = await checkoutOrderService.trackOrder(userId, orderId);

      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();

      let closed = false;
      let seq = 0;
      let lastStatus = initial.status;
      let timer: NodeJS.Timeout | null = null;
      let heartbeat: NodeJS.Timeout | null = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (timer) clearTimeout(timer);
        if (heartbeat) clearInterval(heartbeat);
        if (!res.writableEnded) {
          res.end();
        }
      };

      const emitStatus = (tracking: typeof initial) => {
        seq += 1;
        const eventType = tracking.isTerminal ? "order_terminal" : "order_status";
        res.write(
          `event: ${eventType}\ndata: ${JSON.stringify({
            event: eventType,
            orderId: tracking.orderId,
            seq,
            timestamp: new Date().toISOString(),
            payload: {
              orderId: tracking.orderId,
              status: tracking.status,
              restaurantName: tracking.restaurantName,
              etaMinutes: tracking.etaMinutes,
              elapsedSeconds: tracking.elapsedSeconds,
              canCancel: tracking.canCancel,
              isTerminal: tracking.isTerminal,
              updatedAt: tracking.updatedAt,
              cancelledAt: tracking.cancelledAt,
              timeline: tracking.timeline,
              simulationNotice: tracking.simulationNotice,
            },
          })}\n\n`,
        );
      };

      const nextDelayMs = (tracking: typeof initial): number => {
        const upcoming = tracking.timeline.find((step) => !step.reached);
        if (!upcoming) return 5_000;
        const remainingSec = upcoming.expectedOffsetSeconds - tracking.elapsedSeconds;
        // Clamp safely to [1s, 15s] so external cancellations also surface promptly.
        return Math.min(15_000, Math.max(1_000, remainingSec * 1000 + 250));
      };

      const scheduleNext = (tracking: typeof initial) => {
        if (closed || tracking.isTerminal) {
          cleanup();
          return;
        }
        timer = setTimeout(() => {
          void (async () => {
            if (closed) return;
            try {
              const latest = await checkoutOrderService.trackOrder(userId, orderId);
              if (closed) return;
              if (latest.status !== lastStatus || latest.isTerminal) {
                lastStatus = latest.status;
                emitStatus(latest);
              }
              scheduleNext(latest);
            } catch {
              cleanup();
            }
          })();
        }, nextDelayMs(tracking));
        timer.unref();
      };

      res.on("close", cleanup);
      heartbeat = setInterval(() => {
        if (!closed && !res.writableEnded) {
          res.write(": heartbeat\n\n");
        }
      }, 15_000);
      heartbeat.unref();

      emitStatus(initial);
      scheduleNext(initial);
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
