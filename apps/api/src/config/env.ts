import { z } from "zod";

const baseEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  WEB_ORIGIN: z.string().url().default("http://localhost:3000"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  TRUST_PROXY_HOPS: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.coerce.number().int().min(0).max(5).optional(),
  ),
  EVAL_TOKEN_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(60 * 60 * 24 * 7)
    .default(60 * 60 * 24),
  EVAL_TOKEN_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(10).max(5000).default(120),
  AUTH_COOKIE_SAME_SITE: z.enum(["lax", "strict", "none"]).default("lax"),
  DELIVERY_SPEED_KMPH: z.coerce.number().finite().positive().max(120).default(20),
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  ORDER_SIM_ACCEPTED_SECONDS: z.coerce.number().int().min(1).max(3600).default(15),
  ORDER_SIM_PREPARING_SECONDS: z.coerce.number().int().min(2).max(7200).default(30),
  ORDER_SIM_OUT_FOR_DELIVERY_SECONDS: z.coerce.number().int().min(3).max(10800).default(60),
  ORDER_SIM_DELIVERED_SECONDS: z.coerce.number().int().min(4).max(14400).default(90),
  // Agent / Gemini configuration (optional so offline builds and tests need no API key)
  GOOGLE_GENERATIVE_AI_API_KEY: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().trim().min(1).optional(),
  ),
  GEMINI_MODEL: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().trim().min(1).default("gemini-2.5-flash"),
  ),
  GEMINI_THINKING_LEVEL: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.enum(["minimal", "low", "medium", "high"]).default("minimal"),
  ),
  MCP_SERVER_URL: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z
      .string()
      .trim()
      .url("MCP_SERVER_URL must be a valid URL (do not use unexpanded ${PORT} placeholders)")
      .refine(
        (value) => !value.includes("${") && !value.includes("%7B"),
        "MCP_SERVER_URL must not contain unexpanded placeholders like ${PORT}; omit it to auto-derive http://127.0.0.1:<PORT>/mcp.",
      )
      .refine(
        (value) => value.startsWith("http://") || value.startsWith("https://"),
        "MCP_SERVER_URL must use http:// or https:// scheme",
      )
      .optional(),
  ),
  AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(12).default(5),
  AGENT_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(20).default(8),
  AGENT_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(64).max(4096).default(1024),
  AGENT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(60000),
  AGENT_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(5).max(600).default(30),
});

const runtimeEnvSchema = baseEnvSchema.extend({
  DATABASE_URL: z
    .string()
    .trim()
    .min(1, "DATABASE_URL is required")
    .refine(
      (value) => value.startsWith("postgres://") || value.startsWith("postgresql://"),
      "DATABASE_URL must use postgres:// or postgresql:// scheme",
    ),
  BETTER_AUTH_SECRET: z
    .string()
    .min(32, "BETTER_AUTH_SECRET must be at least 32 characters for session security"),
  BETTER_AUTH_URL: z.string().url().default("http://localhost:4000"),
});

type RawAppEnv = z.infer<typeof baseEnvSchema>;
type RawRuntimeEnv = z.infer<typeof runtimeEnvSchema>;

export type AppEnv = Omit<RawAppEnv, "MCP_SERVER_URL" | "TRUST_PROXY_HOPS"> & {
  MCP_SERVER_URL: string;
  TRUST_PROXY_HOPS: number;
};

export type RuntimeEnv = Omit<RawRuntimeEnv, "MCP_SERVER_URL" | "TRUST_PROXY_HOPS"> & {
  MCP_SERVER_URL: string;
  TRUST_PROXY_HOPS: number;
};

function finalizeEnv<T extends RawAppEnv>(
  parsed: T,
): Omit<T, "MCP_SERVER_URL" | "TRUST_PROXY_HOPS"> & {
  MCP_SERVER_URL: string;
  TRUST_PROXY_HOPS: number;
} {
  return {
    ...parsed,
    MCP_SERVER_URL: parsed.MCP_SERVER_URL ?? `http://127.0.0.1:${parsed.PORT}/mcp`,
    TRUST_PROXY_HOPS: parsed.TRUST_PROXY_HOPS ?? (parsed.NODE_ENV === "production" ? 1 : 0),
  };
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
    .join("; ");
}

/**
 * Parses non-secret base API settings (safe for offline builds and unit tests).
 */
export function parseEnv(rawEnv: NodeJS.ProcessEnv = process.env): AppEnv {
  const result = baseEnvSchema.safeParse(rawEnv);
  if (!result.success) {
    throw new Error(`Invalid API environment configuration: ${formatIssues(result.error)}`);
  }
  return finalizeEnv(result.data);
}

/**
 * Parses full runtime configuration required to start the live server.
 * Never logs env values.
 */
export function parseRuntimeEnv(rawEnv: NodeJS.ProcessEnv = process.env): RuntimeEnv {
  const result = runtimeEnvSchema.safeParse(rawEnv);
  if (!result.success) {
    throw new Error(`Invalid API runtime environment configuration: ${formatIssues(result.error)}`);
  }
  return finalizeEnv(result.data);
}
