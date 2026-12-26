"use client";

import React, { useState } from "react";
import { AlertCircle, CheckCircle2, ChevronDown, Loader2, Wrench } from "lucide-react";
import type { ToolTraceItem } from "@/lib/types";

function formatToolLabel(tool?: string): string {
  switch (tool) {
    case "search_restaurants":
      return "Searched restaurants";
    case "get_menu":
      return "Loaded menu";
    case "add_to_cart":
      return "Updated cart";
    case "view_cart":
      return "Checked cart";
    case "preview_order":
      return "Prepared order preview";
    case "place_order":
      return "Placed order";
    case "track_order":
      return "Checked order status";
    case "cancel_order":
      return "Cancelled order";
    default:
      return tool ? tool.replace(/_/g, " ") : "Activity";
  }
}

export function ToolTrace({
  items,
  isStreaming,
}: {
  items: ToolTraceItem[];
  isStreaming?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  if (!items || items.length === 0) return null;

  const toolItems = items.filter((item) => Boolean(item.tool));
  const displayItems = toolItems.length > 0 ? toolItems : items;
  const hasFailure = displayItems.some((item) => item.status === "failed");
  const totalMs = displayItems.reduce((sum, item) => sum + (item.durationMs ?? 0), 0);

  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--tg-border)] bg-[var(--tg-surface)] px-3 py-1 text-[12px] font-medium text-[var(--tg-ink-secondary)] transition hover:border-[var(--tg-ink-secondary)]/40 hover:text-[var(--tg-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)]"
      >
        {isStreaming ? (
          <Loader2
            className="h-3.5 w-3.5 animate-spin text-[var(--tg-accent)]"
            aria-hidden="true"
          />
        ) : hasFailure ? (
          <AlertCircle className="h-3.5 w-3.5 text-[var(--tg-danger)]" aria-hidden="true" />
        ) : (
          <Wrench className="h-3.5 w-3.5 text-[var(--tg-ink-secondary)]" aria-hidden="true" />
        )}
        <span className="truncate">
          {toolItems.length > 0
            ? `${toolItems.length} tool ${toolItems.length === 1 ? "step" : "steps"}`
            : "Genie activity"}
          {totalMs > 0 ? ` · ${totalMs}ms` : ""}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 transition-transform ${expanded ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>

      {expanded && (
        <ul className="mt-2 space-y-1.5 rounded-xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-3 text-[12.5px]">
          {displayItems.map((item, idx) => (
            <li
              key={`${item.tool ?? item.event}-${idx}`}
              className="flex items-start justify-between gap-3"
            >
              <div className="flex min-w-0 items-start gap-2">
                {item.status === "failed" ? (
                  <AlertCircle
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--tg-danger)]"
                    aria-hidden="true"
                  />
                ) : item.status === "started" ? (
                  <Loader2
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--tg-accent)]"
                    aria-hidden="true"
                  />
                ) : (
                  <CheckCircle2
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--tg-success)]"
                    aria-hidden="true"
                  />
                )}
                <div className="min-w-0">
                  <span className="font-medium text-[var(--tg-ink)]">
                    {formatToolLabel(item.tool)}
                  </span>
                  {item.summary && (
                    <span className="ml-1.5 text-[var(--tg-ink-secondary)]">— {item.summary}</span>
                  )}
                </div>
              </div>
              {typeof item.durationMs === "number" && (
                <span className="shrink-0 tabular-nums text-[11.5px] text-[var(--tg-ink-secondary)]">
                  {item.durationMs}ms
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
