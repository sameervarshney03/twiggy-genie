import type { ApiErrorResponse } from "@twiggy/shared";
import type { NextFunction, Request, Response } from "express";
import type { Logger } from "pino";

export class HttpError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function notFoundHandler(req: Request, res: Response<ApiErrorResponse>): void {
  res.status(404).json({
    error: {
      code: "NOT_FOUND",
      message: `Route not found: ${req.method} ${req.path}`,
    },
  });
}

export function createErrorHandler(logger: Logger, isProduction: boolean) {
  return function errorHandler(
    err: unknown,
    req: Request,
    res: Response<ApiErrorResponse>,
    _next: NextFunction,
  ): void {
    if (err instanceof HttpError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
        },
      });
      return;
    }

    if (
      err instanceof SyntaxError &&
      "status" in err &&
      (err as { status?: number }).status === 400
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_JSON",
          message: "Request body contains invalid JSON.",
        },
      });
      return;
    }

    const message = err instanceof Error ? err.message : "Unexpected server error";
    logger.error(
      {
        err: isProduction ? { name: err instanceof Error ? err.name : "Error", message } : err,
        method: req.method,
        path: req.path,
      },
      "Unhandled request error",
    );

    res.status(500).json({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: isProduction ? "An internal server error occurred." : message,
      },
    });
  };
}
