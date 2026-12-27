import pino, { type DestinationStream, type Logger } from "pino";

const SECRET_KEYS = [
  "password",
  "token",
  "tokenHash",
  "rawToken",
  "bearer",
  "secret",
  "apiKey",
  "credential",
  "confirmation_id",
  "confirmationId",
  "requestBodyValues",
  "responseBody",
  "responseHeaders",
  "systemInstruction",
  "contents",
  "prompt",
  "messages",
  "cookies",
  "cookie",
  "authorization",
  "DATABASE_URL",
  "DIRECT_URL",
  "BETTER_AUTH_SECRET",
  "GOOGLE_GENERATIVE_AI_API_KEY",
];

const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-api-key"]',
  'req.headers["x-goog-api-key"]',
  "res.headers.set-cookie",
  'res.headers["set-cookie"]',
  ...SECRET_KEYS,
  ...SECRET_KEYS.map((key) => `*.${key}`),
  ...SECRET_KEYS.map((key) => `*.*.${key}`),
];

export function sanitizeLogText(text: string): string {
  return text
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED_KEY]")
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[REDACTED_DB_URL]")
    .replace(/key=[0-9A-Za-z_-]+/gi, "key=[REDACTED]")
    .replace(/x-goog-api-key[:=]\s*\S+/gi, "x-goog-api-key=[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/tgimcp_[A-Za-z0-9_-]+/g, "[REDACTED_INTERNAL_TOKEN]")
    .replace(/https?:\/\/\S*\?[^\s"']+/gi, "[REDACTED_URL]");
}

/**
 * Produces a strictly sanitized representation of an Error suitable for
 * structured logs across ALL environments. Strips AI SDK request/response
 * payloads, prompts, headers, and credential-bearing strings.
 */
export function sanitizeErrorForLog(err: unknown): {
  name: string;
  message: string;
  code?: string;
  statusCode?: number;
} {
  if (err instanceof Error) {
    const obj = err as Error & { code?: unknown; statusCode?: unknown; status?: unknown };
    const statusCode =
      typeof obj.statusCode === "number"
        ? obj.statusCode
        : typeof obj.status === "number"
          ? obj.status
          : undefined;
    const code = typeof obj.code === "string" ? obj.code : undefined;
    return {
      name: err.name || "Error",
      message: sanitizeLogText(err.message || "Unexpected error").slice(0, 300),
      ...(code ? { code } : {}),
      ...(statusCode !== undefined ? { statusCode } : {}),
    };
  }
  if (typeof err === "string") {
    return {
      name: "Error",
      message: sanitizeLogText(err).slice(0, 300),
    };
  }
  return { name: "Error", message: "Unexpected non-error value" };
}

export function createLogger(
  level: string,
  isTest: boolean,
  destination?: DestinationStream,
): Logger {
  const options: pino.LoggerOptions = {
    level: isTest ? "silent" : level,
    base: { service: "twiggy-api" },
    redact: {
      paths: REDACT_PATHS,
      censor: "[REDACTED]",
    },
    serializers: {
      err: sanitizeErrorForLog,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };
  return destination ? pino(options, destination) : pino(options);
}
