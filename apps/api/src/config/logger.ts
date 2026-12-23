import pino, { type Logger } from "pino";

const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-api-key"]',
  "res.headers.set-cookie",
  "*.password",
  "*.token",
  "*.secret",
  "*.apiKey",
  "*.DATABASE_URL",
  "*.DIRECT_URL",
  "*.BETTER_AUTH_SECRET",
  "*.GOOGLE_GENERATIVE_AI_API_KEY",
];

export function createLogger(level: string, isTest: boolean): Logger {
  return pino({
    level: isTest ? "silent" : level,
    base: { service: "twiggy-api" },
    redact: {
      paths: REDACT_PATHS,
      censor: "[REDACTED]",
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
