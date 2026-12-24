import pino, { type Logger } from "pino";

const SECRET_KEYS = [
  "password",
  "token",
  "tokenHash",
  "rawToken",
  "bearer",
  "secret",
  "apiKey",
  "credential",
  "DATABASE_URL",
  "DIRECT_URL",
  "BETTER_AUTH_SECRET",
  "GOOGLE_GENERATIVE_AI_API_KEY",
];

const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-api-key"]',
  "res.headers.set-cookie",
  'res.headers["set-cookie"]',
  ...SECRET_KEYS,
  ...SECRET_KEYS.map((key) => `*.${key}`),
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
