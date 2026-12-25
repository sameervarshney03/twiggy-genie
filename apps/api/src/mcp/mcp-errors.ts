import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { HttpError } from "../middleware/error-handler.js";

/**
 * Formats a successful MCP tool call with concise human-readable text
 * plus validated structuredContent for programmatic clients.
 */
export function formatToolSuccess<T extends Record<string, unknown>>(
  summaryText: string,
  structuredContent: T,
): CallToolResult {
  return {
    content: [{ type: "text", text: summaryText }],
    structuredContent,
  };
}

/**
 * Converts service-layer errors into sanitized MCP tool error results with
 * stable machine-readable error codes. Never exposes stack traces, SQL details,
 * connection strings, tokens, or untrusted catalogue descriptions.
 */
export function formatToolError(err: unknown): CallToolResult {
  if (err instanceof HttpError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: {
              code: err.code,
              message: err.message,
            },
          }),
        },
      ],
    };
  }

  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({
          error: {
            code: "INTERNAL_ERROR",
            message: "The operation could not be completed due to an internal error.",
          },
        }),
      },
    ],
  };
}
