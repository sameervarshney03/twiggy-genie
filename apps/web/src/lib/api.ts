import type {
  AuthSession,
  CartDto,
  ConversationMessageDto,
  ConversationSummaryDto,
  OrderDto,
  OrderPreviewResponse,
  OrderTrackingDto,
  ProfilePayload,
  UserDiet,
} from "./types";

/**
 * Base URL for browser API calls.
 * Defaults to "" (same-origin `/api/*` proxied via Next.js Route Handler to
 * server-only `API_UPSTREAM_URL`) so cookies work reliably across Vercel <->
 * Railway even in Incognito browsers with third-party cookie restrictions.
 * Set `NEXT_PUBLIC_API_URL` explicitly only when calling the API directly
 * across same-site origins (e.g. custom subdomains or direct local dev).
 */
export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/+$/, "");

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly challenge?: {
    confirmation_id: string;
    round: 2;
    expiresAt: string;
    totalInr: number;
    defaultBudgetInr: number;
    reasons: string[];
    requiredNextAction: string;
  };

  constructor(status: number, code: string, message: string, challenge?: ApiError["challenge"]) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.challenge = challenge;
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      credentials: "include",
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(
      0,
      "NETWORK_ERROR",
      "Unable to reach the Twiggy Genie server. Please check that the API is running.",
    );
  }

  const contentType = res.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  const payload = isJson
    ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
    : null;

  if (!res.ok) {
    const errObj = payload?.error as { code?: string; message?: string } | undefined;
    const message =
      errObj?.message ??
      (typeof payload?.message === "string" ? payload.message : null) ??
      `Request failed (${res.status}).`;
    const code =
      errObj?.code ??
      (typeof payload?.code === "string" ? payload.code : null) ??
      `HTTP_${res.status}`;
    throw new ApiError(res.status, code, message, payload?.challenge as ApiError["challenge"]);
  }

  return payload as T;
}

export const authApi = {
  async getSession(): Promise<AuthSession | null> {
    try {
      const data = await apiFetch<AuthSession | null>("/api/auth/get-session");
      return data && data.user ? data : null;
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
        return null;
      }
      throw err;
    }
  },
  signUp(input: { name: string; email: string; password: string }) {
    return apiFetch<{ user: { id: string; name: string; email: string } }>(
      "/api/auth/sign-up/email",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
  },
  signIn(input: { email: string; password: string }) {
    return apiFetch<{ user: { id: string; name: string; email: string } }>(
      "/api/auth/sign-in/email",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
  },
  signOut() {
    return apiFetch<{ success?: boolean }>("/api/auth/sign-out", {
      method: "POST",
      body: JSON.stringify({}),
    });
  },
};

export const profileApi = {
  get() {
    return apiFetch<ProfilePayload>("/api/profile");
  },
  update(input: {
    city?: string;
    address?: string | null;
    diet?: UserDiet;
    allergens?: string[];
    defaultBudgetInr?: number;
  }) {
    return apiFetch<ProfilePayload>("/api/profile", {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },
};

export const conversationsApi = {
  create(title?: string) {
    return apiFetch<ConversationSummaryDto>("/api/conversations", {
      method: "POST",
      body: JSON.stringify(title ? { title } : {}),
    });
  },
  list(limit = 30, offset = 0) {
    return apiFetch<{
      conversations: ConversationSummaryDto[];
      pagination: { total: number; limit: number; offset: number; hasMore: boolean };
    }>(`/api/conversations?limit=${limit}&offset=${offset}`);
  },
  get(conversationId: string) {
    return apiFetch<ConversationSummaryDto>(`/api/conversations/${conversationId}`);
  },
  messages(conversationId: string, limit = 100, offset = 0) {
    return apiFetch<{
      messages: ConversationMessageDto[];
      pagination: { total: number; limit: number; offset: number; hasMore: boolean };
    }>(`/api/conversations/${conversationId}/messages?limit=${limit}&offset=${offset}`);
  },
  archive(conversationId: string) {
    return apiFetch<{ archived: true }>(`/api/conversations/${conversationId}`, {
      method: "DELETE",
    });
  },
};

export const cartApi = {
  get() {
    return apiFetch<CartDto>("/api/cart");
  },
  addItem(input: {
    dishId: string;
    quantity?: number;
    mode?: "add" | "set";
    expectedCartVersion?: number;
    constraints?: Record<string, unknown>;
  }) {
    return apiFetch<CartDto>("/api/cart/items", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  updateItem(dishId: string, input: { quantity: number; expectedCartVersion?: number }) {
    return apiFetch<CartDto>(`/api/cart/items/${dishId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },
  removeItem(dishId: string, expectedCartVersion?: number) {
    const qs = expectedCartVersion ? `?expectedCartVersion=${expectedCartVersion}` : "";
    return apiFetch<CartDto>(`/api/cart/items/${dishId}${qs}`, {
      method: "DELETE",
    });
  },
  clear(expectedCartVersion?: number) {
    const qs = expectedCartVersion ? `?expectedCartVersion=${expectedCartVersion}` : "";
    return apiFetch<CartDto>(`/api/cart${qs}`, {
      method: "DELETE",
    });
  },
};

export const ordersApi = {
  preview(expectedCartVersion?: number) {
    return apiFetch<OrderPreviewResponse>("/api/orders/preview", {
      method: "POST",
      body: JSON.stringify(expectedCartVersion ? { expectedCartVersion } : {}),
    });
  },
  list(limit = 30, offset = 0) {
    return apiFetch<{
      orders: OrderDto[];
      pagination: { total: number; limit: number; offset: number; hasMore: boolean };
    }>(`/api/orders?limit=${limit}&offset=${offset}`);
  },
  get(orderId: string) {
    return apiFetch<OrderDto>(`/api/orders/${orderId}`);
  },
  track(orderId: string) {
    return apiFetch<OrderTrackingDto>(`/api/orders/${orderId}/track`);
  },
  cancel(orderId: string) {
    return apiFetch<OrderDto>(`/api/orders/${orderId}/cancel`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  },
};
