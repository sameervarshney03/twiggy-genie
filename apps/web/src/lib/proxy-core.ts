/**
 * Same-origin Next.js API proxy helpers for production Vercel <-> Railway auth.
 *
 * Security properties:
 * - Strictly allowlists backend API path prefixes (no open proxy, no `/mcp` proxy).
 * - Rejects path traversal (`..`, backslashes, encoded slashes).
 * - Uses server-only `API_UPSTREAM_URL` (falls back to localhost only outside production).
 * - Validates `Origin` header on state-changing requests against the incoming
 *   frontend host (and optional `WEB_ORIGIN`) to preserve CSRF protection.
 * - Forwards `Set-Cookie` headers individually via `getSetCookie()`.
 * - Streams `text/event-stream` SSE responses directly with no buffering/caching.
 */

const ALLOWED_API_PREFIXES = new Set([
  "auth",
  "profile",
  "restaurants",
  "dishes",
  "cart",
  "orders",
  "conversations",
  "agent",
  "eval",
]);

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const FORWARDED_REQUEST_HEADERS = [
  "origin",
  "cookie",
  "authorization",
  "content-type",
  "accept",
  "last-event-id",
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-forwarded-host",
] as const;

const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "www-authenticate",
  "x-request-id",
  "cache-control",
] as const;

export interface ProxyConfig {
  upstreamBaseUrl: string;
  trustedWebOrigin?: string;
}

export function resolveProxyConfig(env: NodeJS.ProcessEnv = process.env): ProxyConfig | null {
  const configured = env.API_UPSTREAM_URL?.trim();
  const isProd = env.NODE_ENV === "production";
  const candidate =
    configured && configured.length > 0
      ? configured
      : isProd
        ? ""
        : env.NEXT_PUBLIC_API_URL?.trim() || "http://127.0.0.1:4000";

  if (!candidate) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const normalizedOrigin = parsed.origin;
  const trustedWebOriginRaw = env.WEB_ORIGIN?.trim();
  let trustedWebOrigin: string | undefined;
  if (trustedWebOriginRaw) {
    try {
      trustedWebOrigin = new URL(trustedWebOriginRaw).origin;
    } catch {
      trustedWebOrigin = undefined;
    }
  }

  return {
    upstreamBaseUrl: normalizedOrigin,
    trustedWebOrigin,
  };
}

export function validateProxyPathSegments(
  segments: readonly string[],
): { ok: true; joinedPath: string } | { ok: false; status: number; code: string; message: string } {
  if (!segments || segments.length === 0) {
    return { ok: false, status: 404, code: "NOT_FOUND", message: "API route not found." };
  }

  const first = segments[0];
  if (!first || !ALLOWED_API_PREFIXES.has(first)) {
    return { ok: false, status: 404, code: "NOT_FOUND", message: "API route not found." };
  }

  for (const raw of segments) {
    if (!raw || raw === "." || raw === ".." || raw.includes("\\") || raw.includes("/")) {
      return { ok: false, status: 400, code: "INVALID_PATH", message: "Invalid API path." };
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return { ok: false, status: 400, code: "INVALID_PATH", message: "Invalid API path." };
    }
    if (decoded === "." || decoded === ".." || decoded.includes("\\") || decoded.includes("/")) {
      return { ok: false, status: 400, code: "INVALID_PATH", message: "Invalid API path." };
    }
  }

  return {
    ok: true,
    joinedPath: `/api/${segments.map((s) => encodeURIComponent(decodeURIComponent(s))).join("/")}`,
  };
}

export function isTrustedProxyRequestOrigin(params: {
  method: string;
  requestUrl: string;
  headers: Headers;
  trustedWebOrigin?: string;
}): boolean {
  if (!STATE_CHANGING_METHODS.has(params.method.toUpperCase())) {
    return true;
  }
  const originHeader = params.headers.get("origin");
  if (!originHeader) {
    // Allow non-browser / server-to-server requests (e.g. POST /api/eval/token).
    return true;
  }

  let normalizedOrigin: string;
  try {
    normalizedOrigin = new URL(originHeader).origin;
  } catch {
    return false;
  }

  if (params.trustedWebOrigin && normalizedOrigin === params.trustedWebOrigin) {
    return true;
  }

  const forwardedHost = params.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || params.headers.get("host")?.trim();
  const urlObj = new URL(params.requestUrl);
  const forwardedProto = params.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const proto =
    forwardedProto === "https" || forwardedProto === "http"
      ? `${forwardedProto}:`
      : urlObj.protocol;

  if (host && normalizedOrigin === `${proto}//${host}`) {
    return true;
  }
  if (normalizedOrigin === urlObj.origin) {
    return true;
  }

  return false;
}

export function buildUpstreamHeaders(requestHeaders: Headers): Headers {
  const out = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = requestHeaders.get(name);
    if (value !== null) {
      out.set(name, value);
    }
  }
  return out;
}

export function buildProxyResponseHeaders(upstreamHeaders: Headers): Headers {
  const out = new Headers();
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = upstreamHeaders.get(name);
    if (value !== null) {
      out.set(name, value);
    }
  }

  // Preserve multiple Set-Cookie headers individually (crucial for Better Auth).
  const getSetCookie = (upstreamHeaders as Headers & { getSetCookie?: () => string[] })
    .getSetCookie;
  if (typeof getSetCookie === "function") {
    for (const cookie of getSetCookie.call(upstreamHeaders)) {
      out.append("set-cookie", cookie);
    }
  } else {
    const fallbackCookie = upstreamHeaders.get("set-cookie");
    if (fallbackCookie) {
      out.append("set-cookie", fallbackCookie);
    }
  }

  const contentType = upstreamHeaders.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    out.set("cache-control", "no-cache, no-transform");
    out.set("connection", "keep-alive");
    out.set("x-accel-buffering", "no");
  }

  return out;
}

export async function handleSameOriginApiProxy(params: {
  request: Request;
  pathSegments: readonly string[];
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}): Promise<Response> {
  const config = resolveProxyConfig(params.env ?? process.env);
  if (!config) {
    return Response.json(
      {
        error: {
          code: "PROXY_MISCONFIGURED",
          message: "API upstream is not configured.",
        },
      },
      { status: 503 },
    );
  }

  const pathCheck = validateProxyPathSegments(params.pathSegments);
  if (!pathCheck.ok) {
    return Response.json(
      { error: { code: pathCheck.code, message: pathCheck.message } },
      { status: pathCheck.status },
    );
  }

  if (
    !isTrustedProxyRequestOrigin({
      method: params.request.method,
      requestUrl: params.request.url,
      headers: params.request.headers,
      trustedWebOrigin: config.trustedWebOrigin,
    })
  ) {
    return Response.json(
      { error: { code: "FORBIDDEN_ORIGIN", message: "Untrusted request origin." } },
      { status: 403 },
    );
  }

  const incomingUrl = new URL(params.request.url);
  const targetUrl = new URL(`${pathCheck.joinedPath}${incomingUrl.search}`, config.upstreamBaseUrl);

  const method = params.request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? await params.request.arrayBuffer() : undefined;

  const fetchFn = params.fetchImpl ?? fetch;
  let upstreamRes: Response;
  try {
    upstreamRes = await fetchFn(targetUrl.toString(), {
      method,
      headers: buildUpstreamHeaders(params.request.headers),
      body: hasBody && body && body.byteLength > 0 ? body : undefined,
      redirect: "manual",
      cache: "no-store",
      signal: params.request.signal,
    });
  } catch {
    return Response.json(
      {
        error: {
          code: "UPSTREAM_UNAVAILABLE",
          message: "Unable to reach the Twiggy Genie API server.",
        },
      },
      { status: 502 },
    );
  }

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: buildProxyResponseHeaders(upstreamRes.headers),
  });
}
