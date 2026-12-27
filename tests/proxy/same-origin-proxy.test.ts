import { describe, expect, it, vi } from "vitest";
import {
  handleSameOriginApiProxy,
  resolveProxyConfig,
  validateProxyPathSegments,
} from "../../apps/web/src/lib/proxy-core.js";

describe("Same-origin Next.js API proxy", () => {
  it("fails closed in production when API_UPSTREAM_URL is missing or invalid", async () => {
    expect(resolveProxyConfig({ NODE_ENV: "production" })).toBeNull();
    expect(
      resolveProxyConfig({ NODE_ENV: "production", API_UPSTREAM_URL: "ftp://invalid.host" }),
    ).toBeNull();

    const res = await handleSameOriginApiProxy({
      request: new Request("https://twiggy.vercel.app/api/profile"),
      pathSegments: ["profile"],
      env: { NODE_ENV: "production" },
    });
    expect(res.status).toBe(503);
  });

  it("blocks non-allowlisted prefixes (/mcp, /admin) and path traversal attempts", async () => {
    expect(validateProxyPathSegments(["mcp"]).ok).toBe(false);
    expect(validateProxyPathSegments(["admin", "users"]).ok).toBe(false);
    expect(validateProxyPathSegments(["auth", "..", "admin"]).ok).toBe(false);
    expect(validateProxyPathSegments(["auth", "%2e%2e", "secret"]).ok).toBe(false);
    expect(validateProxyPathSegments(["profile", "foo\\bar"]).ok).toBe(false);

    const fetchImpl = vi.fn<typeof fetch>();
    const res = await handleSameOriginApiProxy({
      request: new Request("https://twiggy.vercel.app/api/mcp", { method: "POST" }),
      pathSegments: ["mcp"],
      env: { NODE_ENV: "production", API_UPSTREAM_URL: "https://api.example.railway.app" },
      fetchImpl,
    });
    expect(res.status).toBe(404);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects untrusted Origin headers on state-changing methods and allows server-to-server eval token", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({ token: "opaque" }, { status: 201 }),
    );
    const env = {
      NODE_ENV: "production",
      API_UPSTREAM_URL: "https://api.example.railway.app",
      WEB_ORIGIN: "https://twiggy.vercel.app",
    };

    const evil = await handleSameOriginApiProxy({
      request: new Request("https://twiggy.vercel.app/api/auth/sign-in/email", {
        method: "POST",
        headers: { origin: "https://evil.example.com", host: "twiggy.vercel.app" },
        body: JSON.stringify({ email: "a@b.com", password: "password123" }),
      }),
      pathSegments: ["auth", "sign-in", "email"],
      env,
      fetchImpl,
    });
    expect(evil.status).toBe(403);
    expect(fetchImpl).not.toHaveBeenCalled();

    const evalRes = await handleSameOriginApiProxy({
      request: new Request("https://twiggy.vercel.app/api/eval/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 }),
      }),
      pathSegments: ["eval", "token"],
      env,
      fetchImpl,
    });
    expect(evalRes.status).toBe(201);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("forwards auth cookies and preserves multiple Set-Cookie headers individually", async () => {
    let capturedUrl = "";
    let capturedHeaders: Headers | null = null;
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      capturedUrl = String(url);
      capturedHeaders = new Headers(init?.headers);
      const resHeaders = new Headers({ "content-type": "application/json" });
      resHeaders.append(
        "set-cookie",
        "better-auth.session_token=abc; Path=/; HttpOnly; SameSite=Lax",
      );
      resHeaders.append("set-cookie", "better-auth.csrf=xyz; Path=/; HttpOnly; SameSite=Lax");
      return new Response(JSON.stringify({ user: { id: "u1" } }), {
        status: 200,
        headers: resHeaders,
      });
    });

    const res = await handleSameOriginApiProxy({
      request: new Request("https://twiggy.vercel.app/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          origin: "https://twiggy.vercel.app",
          host: "twiggy.vercel.app",
          cookie: "existing=1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ email: "user@example.com", password: "password123" }),
      }),
      pathSegments: ["auth", "sign-in", "email"],
      env: {
        NODE_ENV: "production",
        API_UPSTREAM_URL: "https://api.example.railway.app",
        WEB_ORIGIN: "https://twiggy.vercel.app",
      },
      fetchImpl,
    });

    expect(capturedUrl).toBe("https://api.example.railway.app/api/auth/sign-in/email");
    expect(capturedHeaders!.get("origin")).toBe("https://twiggy.vercel.app");
    expect(capturedHeaders!.get("cookie")).toBe("existing=1");
    expect(res.status).toBe(200);
    const setCookies = res.headers.getSetCookie();
    expect(setCookies).toHaveLength(2);
    expect(setCookies[0]).toContain("better-auth.session_token=abc");
    expect(setCookies[1]).toContain("better-auth.csrf=xyz");
  });

  it("streams SSE responses without buffering or caching", async () => {
    const encoder = new TextEncoder();
    const sseBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('event: text_delta\ndata: {"delta":"Hi"}\n\n'));
        controller.enqueue(
          encoder.encode('event: response_completed\ndata: {"status":"completed"}\n\n'),
        );
        controller.close();
      },
    });

    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(sseBody, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        }),
    );

    const res = await handleSameOriginApiProxy({
      request: new Request("https://twiggy.vercel.app/api/agent/chat/stream", {
        method: "POST",
        headers: {
          origin: "https://twiggy.vercel.app",
          host: "twiggy.vercel.app",
          accept: "text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({ message: "preview my order" }),
      }),
      pathSegments: ["agent", "chat", "stream"],
      env: {
        NODE_ENV: "production",
        API_UPSTREAM_URL: "https://api.example.railway.app",
      },
      fetchImpl,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    const streamed = await res.text();
    expect(streamed).toContain("event: text_delta");
    expect(streamed).toContain("event: response_completed");
  });

  it("returns sanitized 502 without leaking upstream host when fetch fails", async () => {
    const secretHost = "https://private-api.internal.railway.app";
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new Error(`connect ECONNREFUSED ${secretHost}`);
    });

    const res = await handleSameOriginApiProxy({
      request: new Request("https://twiggy.vercel.app/api/profile"),
      pathSegments: ["profile"],
      env: { NODE_ENV: "production", API_UPSTREAM_URL: secretHost },
      fetchImpl,
    });

    expect(res.status).toBe(502);
    const body = await res.text();
    expect(body).not.toContain(secretHost);
  });
});
