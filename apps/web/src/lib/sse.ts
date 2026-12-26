import { API_BASE_URL, ApiError } from "./api";
import type { OrderStreamFrame, SseEventEnvelope } from "./types";

export interface ParsedSseMessage {
  event: string;
  data: string;
}

/**
 * Incremental SSE frame parser handling partial chunks, multiple events in one
 * chunk, multiline `data:` lines, CRLF normalization, and `: heartbeat` comments.
 */
export function createSseParser(onMessage: (msg: ParsedSseMessage) => void) {
  let buffer = "";

  return {
    push(chunk: string) {
      buffer += chunk.replace(/\r\n/g, "\n");
      let boundaryIndex = buffer.indexOf("\n\n");
      while (boundaryIndex !== -1) {
        const rawFrame = buffer.slice(0, boundaryIndex);
        buffer = buffer.slice(boundaryIndex + 2);
        processFrame(rawFrame, onMessage);
        boundaryIndex = buffer.indexOf("\n\n");
      }
    },
    flush() {
      if (buffer.trim().length > 0) {
        processFrame(buffer, onMessage);
        buffer = "";
      }
    },
  };
}

function processFrame(rawFrame: string, onMessage: (msg: ParsedSseMessage) => void) {
  const lines = rawFrame.split("\n");
  let eventName = "message";
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(":")) {
      // Ignore empty lines and SSE heartbeat comments.
      continue;
    }
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    }
  }

  if (dataLines.length > 0) {
    onMessage({ event: eventName, data: dataLines.join("\n") });
  }
}

export async function consumeSsePost<T>(params: {
  path: string;
  body: Record<string, unknown>;
  signal: AbortSignal;
  onEvent: (data: T) => void;
}): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${params.path}`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(params.body),
      signal: params.signal,
    });
  } catch (err) {
    if (params.signal.aborted) return;
    throw new ApiError(
      0,
      "NETWORK_ERROR",
      err instanceof Error && err.message ? err.message : "Network connection failed.",
    );
  }

  if (!res.ok || !res.body) {
    const errPayload = (await res.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    throw new ApiError(
      res.status,
      errPayload?.error?.code ?? `HTTP_${res.status}`,
      errPayload?.error?.message ?? `Stream failed (${res.status}).`,
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const parser = createSseParser((msg) => {
    try {
      const parsed = JSON.parse(msg.data) as T;
      params.onEvent(parsed);
    } catch {
      // Ignore malformed trailing fragments gracefully.
    }
  });

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.flush();
  } finally {
    reader.releaseLock();
  }
}

export function streamAgentChat(params: {
  message: string;
  conversationId?: string;
  clientMessageId: string;
  signal: AbortSignal;
  onEvent: (evt: SseEventEnvelope) => void;
}): Promise<void> {
  return consumeSsePost<SseEventEnvelope>({
    path: "/api/agent/chat/stream",
    body: {
      message: params.message,
      ...(params.conversationId ? { conversationId: params.conversationId } : {}),
      clientMessageId: params.clientMessageId,
    },
    signal: params.signal,
    onEvent: params.onEvent,
  });
}

export async function streamOrderStatus(params: {
  orderId: string;
  signal: AbortSignal;
  onEvent: (evt: OrderStreamFrame) => void;
}): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}/api/orders/${params.orderId}/stream`, {
      method: "GET",
      credentials: "include",
      headers: { Accept: "text/event-stream" },
      signal: params.signal,
    });
  } catch {
    if (params.signal.aborted) return;
    throw new ApiError(0, "NETWORK_ERROR", "Unable to connect to live order updates.");
  }

  if (!res.ok || !res.body) {
    const errPayload = (await res.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    throw new ApiError(
      res.status,
      errPayload?.error?.code ?? `HTTP_${res.status}`,
      errPayload?.error?.message ?? `Unable to stream order (${res.status}).`,
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const parser = createSseParser((msg) => {
    try {
      const parsed = JSON.parse(msg.data) as OrderStreamFrame;
      params.onEvent(parsed);
    } catch {
      // Ignore unparseable frames.
    }
  });

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.flush();
  } finally {
    reader.releaseLock();
  }
}
