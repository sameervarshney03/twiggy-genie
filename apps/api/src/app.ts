import { type HealthResponse } from "@twiggy/shared";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import { type AppEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { createErrorHandler, notFoundHandler } from "./middleware/error-handler.js";

export interface CreateAppOptions {
  env: AppEnv;
}

/**
 * Builds the Express application without starting an HTTP listener so
 * integration tests can import and invoke routes directly.
 */
export function createApp({ env }: CreateAppOptions): Express {
  const isTest = env.NODE_ENV === "test";
  const isProduction = env.NODE_ENV === "production";
  const logger = createLogger(env.LOG_LEVEL, isTest);

  const app = express();

  app.disable("x-powered-by");

  app.use(helmet());

  app.use(
    cors({
      origin: env.WEB_ORIGIN,
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    }),
  );

  app.use(express.json({ limit: "1mb" }));

  app.use((req, res, next) => {
    const start = Date.now();
    res.on("finish", () => {
      logger.info(
        {
          method: req.method,
          path: req.path,
          statusCode: res.statusCode,
          durationMs: Date.now() - start,
        },
        "HTTP request completed",
      );
    });
    next();
  });

  app.get("/health", (_req, res) => {
    const payload: HealthResponse = {
      status: "ok",
      service: "twiggy-api",
      timestamp: new Date().toISOString(),
    };
    res.status(200).json(payload);
  });

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger, isProduction));

  return app;
}
