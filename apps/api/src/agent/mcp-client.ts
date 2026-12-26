import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MCP_TOOL_NAMES, type McpToolName } from "@twiggy/shared";
import { HttpError } from "../middleware/error-handler.js";

export interface DiscoveredMcpTool {
  name: McpToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolExecutionResult {
  isError: boolean;
  text: string;
  structuredContent: Record<string, unknown> | null;
  errorCode?: string;
}

export interface TwiggyMcpClientSession {
  tools: DiscoveredMcpTool[];
  timings?: { connectMs: number; toolDiscoveryMs: number };
  callTool(name: McpToolName, args: Record<string, unknown>): Promise<McpToolExecutionResult>;
  close(): Promise<void>;
}

export type McpClientFactory = (params: {
  mcpUrl: string;
  bearerToken: string;
}) => Promise<TwiggyMcpClientSession>;

const EXPECTED_TOOL_SET = new Set<string>(MCP_TOOL_NAMES);

/**
 * Strips JSON Schema keywords that Google Gemini function declarations reject
 * (`$schema`, `additionalProperties`, `default` on complex types) strictly for
 * model-facing schema advertisement. The authoritative MCP server keeps full
 * Zod `.strict()` runtime validation on every invocation.
 */
const GEMINI_TOOL_DESCRIPTIONS: Partial<Record<McpToolName, string>> = {
  search_restaurants:
    "Search open restaurants in user's city with same-dish matching (profile diet/allergens always enforced). Read-only.",
  get_menu:
    "Get restaurant menu by restaurant_id (e.g. R001) filtered by profile diet/allergens. Read-only.",
  add_to_cart:
    "Mutate single-restaurant cart: mode add (default), set, replace (needs replaceDishId), remove, or clear. Persist extra user constraints here.",
  view_cart: "Get user's active cart, prices, ETA, version, and active constraints. Read-only.",
  preview_order:
    "Revalidate cart and create expiring preview (does NOT place order). Show summary and wait for explicit user approval.",
  place_order:
    "Place order using server-stored confirmation. High-value (>INR 2000) returns round-2 challenge; never auto-retry.",
  track_order: "Get simulated order lifecycle status and ETA by order_id. Read-only.",
  cancel_order: "Cancel order by order_id (PLACED or ACCEPTED only).",
};

/**
 * Strips verbose JSON Schema keywords that Google Gemini rejects or duplicates
 * (`$schema`, `additionalProperties`, `$defs`, `definitions`, nested descriptions)
 * strictly for model-facing tool declarations. The authoritative MCP server keeps
 * complete Zod `.strict()` runtime validation and descriptions on every call.
 */
export function sanitizeSchemaForGemini(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return { type: "object", properties: {} };
  }
  const root = schema as Record<string, unknown>;
  const cloned = cleanNode(root, root, new Set(), 0) as Record<string, unknown>;
  if (!cloned.type) {
    cloned.type = "object";
  }
  if (cloned.type === "object" && !cloned.properties) {
    cloned.properties = {};
  }
  return cloned;
}

export function getGeminiToolDescription(name: McpToolName, fallback: string): string {
  return GEMINI_TOOL_DESCRIPTIONS[name] ?? fallback.slice(0, 180);
}

function resolveJsonPointer(root: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith("#/")) {
    return undefined;
  }
  const parts = ref
    .slice(2)
    .split("/")
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current: unknown = root;
  for (const part of parts) {
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function cleanNode(
  node: unknown,
  root: Record<string, unknown>,
  seenRefs: Set<string>,
  depth: number,
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => cleanNode(item, root, seenRefs, depth + 1));
  }
  if (!node || typeof node !== "object") {
    return node;
  }
  const obj = node as Record<string, unknown>;

  // Dereference internal JSON Schema $ref pointers BEFORE stripping $defs/definitions.
  if (typeof obj.$ref === "string") {
    const ref = obj.$ref;
    if (seenRefs.has(ref)) {
      return { type: "object" };
    }
    const target = resolveJsonPointer(root, ref);
    if (target && typeof target === "object") {
      const nextSeen = new Set(seenRefs);
      nextSeen.add(ref);
      const resolved = cleanNode(target, root, nextSeen, depth + 1) as Record<string, unknown>;
      for (const [k, v] of Object.entries(obj)) {
        if (
          k === "$ref" ||
          k === "$schema" ||
          k === "additionalProperties" ||
          k === "$defs" ||
          k === "definitions" ||
          k === "description"
        ) {
          continue;
        }
        resolved[k] = cleanNode(v, root, nextSeen, depth + 1);
      }
      return resolved;
    }
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (
      k === "$schema" ||
      k === "additionalProperties" ||
      k === "$defs" ||
      k === "definitions" ||
      k === "$ref" ||
      (depth > 0 && k === "description")
    ) {
      continue;
    }
    if (k === "anyOf" && Array.isArray(v)) {
      // Collapse nullable unions like [{ type: "number" }, { type: "null" }] for Gemini compatibility.
      const nonNull = v.filter(
        (branch) =>
          !(branch && typeof branch === "object" && (branch as { type?: string }).type === "null"),
      );
      if (nonNull.length === 1) {
        const simplified = cleanNode(nonNull[0], root, seenRefs, depth + 1) as Record<
          string,
          unknown
        >;
        Object.assign(out, simplified);
        out.nullable = true;
        continue;
      }
      out[k] = v.map((branch) => cleanNode(branch, root, seenRefs, depth + 1));
      continue;
    }
    out[k] = cleanNode(v, root, seenRefs, depth + 1);
  }
  return out;
}

/**
 * Compacts oversized MCP tool results before passing them to Gemini so
 * free-tier input token usage stays tightly bounded while preserving IDs,
 * prices, ETA, and safety warnings.
 */
export function compactToolResultForModel(
  toolName: McpToolName,
  structured: Record<string, unknown> | null,
  fallbackText: string,
  maxBytes: number,
): string {
  if (!structured) {
    return fallbackText.slice(0, maxBytes);
  }

  // Produce compact views for catalogue listings so Gemini never receives bloated payloads.
  let view: unknown = structured;
  if (toolName === "search_restaurants" && Array.isArray(structured.results)) {
    view = {
      city: structured.city,
      appliedFilters: structured.appliedFilters,
      totalMatches: (structured.pagination as { total?: number } | undefined)?.total ?? 0,
      hasMore: (structured.pagination as { hasMore?: boolean } | undefined)?.hasMore ?? false,
      results: structured.results.slice(0, 5).map((r) => {
        const rest = r as Record<string, unknown>;
        const dishes = Array.isArray(rest.sampleMatchingDishes)
          ? rest.sampleMatchingDishes.slice(0, 2).map((d) => {
              const dish = d as Record<string, unknown>;
              return {
                id: dish.id,
                name: dish.name,
                vegType: dish.vegType,
                jainFriendly: dish.jainFriendly,
                spiceLevel: dish.spiceLevel,
                priceInr: dish.priceInr,
                etaMinutes: (dish.eta as { etaMinutes?: number } | undefined)?.etaMinutes,
                declaredAllergens: dish.declaredAllergens,
                withinDefaultBudget: (dish.budget as { withinDefaultBudget?: boolean } | undefined)
                  ?.withinDefaultBudget,
              };
            })
          : [];
        return {
          id: rest.id,
          name: rest.name,
          cuisine: rest.cuisine,
          rating: rest.rating,
          isOpen: rest.isOpen,
          matchingDishCount: rest.matchingDishCount,
          minPriceInr: rest.minMatchingPriceInr,
          etaRange: rest.matchingDishEtaRange,
          dishes,
        };
      }),
      noMatch: structured.noMatch,
      alternatives: Array.isArray(structured.alternatives)
        ? structured.alternatives.slice(0, 3).map((a) => {
            const alt = a as { relaxedConstraints?: string[]; dish?: Record<string, unknown> };
            return {
              relaxedConstraints: alt.relaxedConstraints,
              dishId: alt.dish?.id,
              dishName: alt.dish?.name,
              restaurantName: alt.dish?.restaurantName,
              priceInr: alt.dish?.priceInr,
              etaMinutes: (alt.dish?.eta as { etaMinutes?: number } | undefined)?.etaMinutes,
            };
          })
        : [],
    };
  } else if (toolName === "get_menu" && Array.isArray(structured.items)) {
    view = {
      restaurant: structured.restaurant,
      totalItems: (structured.pagination as { total?: number } | undefined)?.total ?? 0,
      hasMore: (structured.pagination as { hasMore?: boolean } | undefined)?.hasMore ?? false,
      items: structured.items.slice(0, 8).map((d) => {
        const dish = d as Record<string, unknown>;
        return {
          id: dish.id,
          name: dish.name,
          vegType: dish.vegType,
          jainFriendly: dish.jainFriendly,
          spiceLevel: dish.spiceLevel,
          priceInr: dish.priceInr,
          orderable: dish.orderable,
          etaMinutes: (dish.eta as { etaMinutes?: number } | undefined)?.etaMinutes,
          declaredAllergens: dish.declaredAllergens,
        };
      }),
      noMatch: structured.noMatch,
    };
  } else if (toolName === "preview_order") {
    // NEVER pass raw confirmation_id to the LLM context!
    const { confirmation_id: _omit, ...safePreview } = structured;
    void _omit;
    view = {
      ...safePreview,
      confirmationStoredServerSide: true,
    };
  } else if (toolName === "place_order" && structured.confirmation_id) {
    // NEVER pass raw round-2 confirmation_id to the LLM context!
    const { confirmation_id: _omit, ...safeOutcome } = structured;
    void _omit;
    view = {
      ...safeOutcome,
      confirmationStoredServerSide: true,
    };
  }

  const serialized = JSON.stringify(view);
  if (serialized.length <= maxBytes) {
    return serialized;
  }
  return `${serialized.slice(0, maxBytes - 20)}...(truncated)`;
}

/**
 * Validates that a server-configured MCP destination URL is safe (http/https only)
 * before sending any internal bearer token. Never accepts user-supplied URLs.
 */
export function validateServerMcpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new HttpError(500, "INVALID_MCP_URL", "Server MCP_SERVER_URL is malformed.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(500, "INVALID_MCP_URL", "Server MCP_SERVER_URL must be http or https.");
  }
  return parsed;
}

/**
 * Connects to Twiggy Genie's real remote `/mcp` endpoint using the official
 * `@modelcontextprotocol/sdk` Client + StreamableHTTPClientTransport and validates
 * that exactly the 8 required tools are advertised.
 */
export const createSdkMcpClientSession: McpClientFactory = async ({ mcpUrl, bearerToken }) => {
  const validatedUrl = validateServerMcpUrl(mcpUrl);
  const client = new Client({ name: "twiggy-genie-agent", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(validatedUrl, {
    requestInit: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
  });

  const tConnect = performance.now();
  await client.connect(transport);
  const connectMs = Math.max(0, Math.round(performance.now() - tConnect));
  try {
    const tList = performance.now();
    const listed = await client.listTools();
    const toolDiscoveryMs = Math.max(0, Math.round(performance.now() - tList));
    const names = listed.tools.map((t) => t.name);
    if (names.length !== MCP_TOOL_NAMES.length || !names.every((n) => EXPECTED_TOOL_SET.has(n))) {
      throw new HttpError(
        502,
        "MCP_TOOL_CONTRACT_MISMATCH",
        `MCP server advertised unexpected tools: ${names.join(", ")}`,
      );
    }

    const tools: DiscoveredMcpTool[] = listed.tools.map((t) => ({
      name: t.name as McpToolName,
      description: getGeminiToolDescription(t.name as McpToolName, t.description ?? ""),
      inputSchema: sanitizeSchemaForGemini(t.inputSchema),
    }));

    return {
      tools,
      timings: { connectMs, toolDiscoveryMs },
      async callTool(name, args) {
        const raw = await client.callTool({ name, arguments: args });
        const isError = raw.isError === true;
        const firstText = Array.isArray(raw.content)
          ? ((raw.content[0] as { type?: string; text?: string } | undefined)?.text ?? "")
          : "";
        let errorCode: string | undefined;
        if (isError && firstText) {
          try {
            const parsed = JSON.parse(firstText) as { error?: { code?: string } };
            errorCode = parsed.error?.code;
          } catch {
            errorCode = "TOOL_ERROR";
          }
        }
        return {
          isError,
          text: firstText,
          structuredContent:
            raw.structuredContent && typeof raw.structuredContent === "object"
              ? (raw.structuredContent as Record<string, unknown>)
              : null,
          errorCode,
        };
      },
      async close() {
        await client.close().catch(() => {});
      },
    };
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  }
};
