import { loadRootEnv } from "@twiggy/db";
import { generateText, isStepCount, jsonSchema, tool } from "ai";
import { parseEnv } from "../config/env.js";
import {
  buildGeminiProviderOptions,
  classifyProviderError,
  createGeminiLanguageModel,
  normalizeAgentUsage,
} from "./provider.js";

/**
 * Minimal real Gemini provider verification command (`pnpm agent:check`).
 *
 * - Never prints API keys or raw credential-bearing errors.
 * - Sends ONE minimal request with a harmless `ping_echo` function tool to verify
 *   both generation and function-calling support on the configured GEMINI_MODEL.
 * - If the configured model is unavailable, queries read-only model list metadata
 *   safely without printing secrets.
 */
async function listAvailableFlashModels(apiKey: string): Promise<string[]> {
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models", {
      headers: { "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    return (data.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
      .map((m) => (m.name ?? "").replace(/^models\//, ""))
      .filter((name) => name.includes("flash"))
      .slice(0, 15);
  } catch {
    return [];
  }
}

async function main(): Promise<void> {
  loadRootEnv();
  const env = parseEnv(process.env);
  const hasApiKey = Boolean(env.GOOGLE_GENERATIVE_AI_API_KEY);

  if (!hasApiKey || !env.GOOGLE_GENERATIVE_AI_API_KEY) {
    console.error(
      JSON.stringify(
        {
          check: "failed",
          code: "PROVIDER_NOT_CONFIGURED",
          message: "GOOGLE_GENERATIVE_AI_API_KEY is missing in root .env.",
          modelId: env.GEMINI_MODEL,
        },
        null,
        2,
      ),
    );
    process.exit(1);
  }

  const startMs = Date.now();
  let toolCalled = false;

  try {
    const model = createGeminiLanguageModel({
      apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY,
      modelId: env.GEMINI_MODEL,
    });

    const result = await generateText({
      model,
      prompt: "Call ping_echo with value 'ok' and then reply with only 'ok'.",
      providerOptions: buildGeminiProviderOptions(env.GEMINI_THINKING_LEVEL),
      tools: {
        ping_echo: tool({
          description: "Harmless echo tool used strictly to verify function-calling capability.",
          inputSchema: jsonSchema<{ value: string }>({
            type: "object",
            properties: {
              value: { type: "string" },
            },
            required: ["value"],
          }),
          execute: async ({ value }) => {
            toolCalled = true;
            return { echoed: value };
          },
        }),
      },
      stopWhen: isStepCount(3),
      maxOutputTokens: 512,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(60_000),
    });

    const usage = normalizeAgentUsage({
      modelId: env.GEMINI_MODEL,
      usage: result.totalUsage ?? result.usage,
      toolCallCount: toolCalled ? 1 : 0,
      modelStepCount: result.steps.length,
    });

    console.log(
      JSON.stringify(
        {
          check: "ok",
          modelId: env.GEMINI_MODEL,
          thinkingLevel: env.GEMINI_THINKING_LEVEL,
          apiKeyPresent: true,
          functionCallingVerified: toolCalled,
          replyPreview: result.text.trim().slice(0, 60),
          latencyMs: Date.now() - startMs,
          usage,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    const classified = classifyProviderError(err, env.GEMINI_MODEL);
    const availableModels =
      classified.code === "MODEL_UNAVAILABLE"
        ? await listAvailableFlashModels(env.GOOGLE_GENERATIVE_AI_API_KEY)
        : undefined;

    console.error(
      JSON.stringify(
        {
          check: "failed",
          modelId: env.GEMINI_MODEL,
          apiKeyPresent: true,
          code: classified.code,
          statusCode: classified.statusCode,
          message: classified.message,
          diagnostic: classified.diagnostic,
          latencyMs: Date.now() - startMs,
          ...(availableModels && availableModels.length > 0
            ? { availableFlashModels: availableModels }
            : {}),
        },
        null,
        2,
      ),
    );
    process.exit(1);
  }
}

main().catch(() => {
  console.error("Agent provider check failed.");
  process.exit(1);
});
