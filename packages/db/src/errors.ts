/**
 * Produces safe diagnostic error summaries that never expose connection URLs,
 * usernames, passwords, host tokens, or secret query parameters.
 */
function formatSingleError(err: unknown): string {
  if (!(err instanceof Error)) {
    return "Unknown database error";
  }

  const code = "code" in err && typeof err.code === "string" ? ` (code=${err.code})` : "";
  const sanitizedMessage = err.message
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "postgresql://[REDACTED]")
    .replace(/password=[^\s&;"'`]+/gi, "password=[REDACTED]")
    .replace(/user=[^\s&;"'`]+/gi, "user=[REDACTED]");

  return `${err.name}${code}: ${sanitizedMessage}`;
}

export function sanitizeDbError(err: unknown): string {
  if (!(err instanceof Error)) {
    return "Unknown database error";
  }

  const base = formatSingleError(err);
  if ("cause" in err && err.cause instanceof Error) {
    return `${base} | cause: ${formatSingleError(err.cause)}`;
  }
  return base;
}

/**
 * Extracts only non-sensitive connection target metadata (never credentials or full URL).
 */
export function getSafeConnectionTarget(connectionUrl: string): {
  host: string;
  database: string;
  sslMode: string;
  isPooledHost: boolean;
} {
  try {
    const parsed = new URL(connectionUrl);
    const host = parsed.hostname || "unknown";
    const database = parsed.pathname.replace(/^\//, "") || "unknown";
    const sslMode = parsed.searchParams.get("sslmode") ?? "default";
    const isPooledHost = host.includes("-pooler.");
    return { host, database, sslMode, isPooledHost };
  } catch {
    return {
      host: "invalid-url",
      database: "unknown",
      sslMode: "unknown",
      isPooledHost: false,
    };
  }
}
