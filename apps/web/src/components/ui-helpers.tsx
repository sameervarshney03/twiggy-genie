"use client";

import React from "react";
import { Flame } from "lucide-react";

export function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

export function formatDietLabel(diet: string): string {
  switch (diet) {
    case "veg":
      return "Vegetarian";
    case "jain":
      return "Jain";
    case "eggetarian":
      return "Eggetarian";
    case "nonveg":
      return "Non-vegetarian";
    default:
      return diet;
  }
}

export function formatStatusLabel(status: string): string {
  switch (status) {
    case "PLACED":
      return "Order placed";
    case "ACCEPTED":
      return "Accepted";
    case "PREPARING":
      return "Preparing";
    case "OUT_FOR_DELIVERY":
      return "Out for delivery";
    case "DELIVERED":
      return "Delivered";
    case "CANCELLED":
      return "Cancelled";
    default:
      return status;
  }
}

export function VegTypeDot({ vegType }: { vegType?: string }) {
  const normalized = (vegType ?? "").toLowerCase();
  const color =
    normalized === "veg"
      ? "#1f7a4c"
      : normalized === "egg"
        ? "#c77d0a"
        : normalized === "nonveg"
          ? "#c02a2a"
          : "var(--tg-ink-secondary)";
  const label =
    normalized === "veg"
      ? "Vegetarian"
      : normalized === "egg"
        ? "Contains egg"
        : normalized === "nonveg"
          ? "Non-vegetarian"
          : "Diet unknown";

  return (
    <span
      title={label}
      aria-label={label}
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border"
      style={{ borderColor: color }}
    >
      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
    </span>
  );
}

/**
 * Renders spice level conservatively. Raw dataset contains 430 dishes with `spice_level = 0`,
 * which is preserved and presented honestly as Mild.
 */
export function SpiceBadge({ level }: { level?: number }) {
  if (level === undefined || level === null) return null;
  if (level === 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--tg-surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--tg-ink-secondary)]">
        Mild (0)
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-0.5 rounded-full bg-[var(--tg-surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--tg-ink-secondary)]"
      title={`Spice level ${level} of 5`}
      aria-label={`Spice level ${level} of 5`}
    >
      <Flame className="h-3 w-3 text-[var(--tg-accent)]" aria-hidden="true" />
      <span>{level}/5</span>
    </span>
  );
}

/**
 * Safe plain-text + basic **bold** / bullet renderer for assistant responses.
 * Never uses `dangerouslySetInnerHTML` and never parses raw HTML from untrusted text.
 */
export function SafeMessageText({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <div className="space-y-1.5 text-[14.5px] leading-[1.6] text-[var(--tg-ink)]">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        const isBullet = /^[-*•]\s+/.test(trimmed);
        const content = isBullet ? trimmed.replace(/^[-*•]\s+/, "") : trimmed;
        const segments = content.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
        const rendered = segments.map((seg, j) => {
          if (seg.startsWith("**") && seg.endsWith("**") && seg.length > 4) {
            return (
              <strong key={j} className="font-semibold text-[var(--tg-ink)]">
                {seg.slice(2, -2)}
              </strong>
            );
          }
          return <React.Fragment key={j}>{seg}</React.Fragment>;
        });
        if (isBullet) {
          return (
            <div key={i} className="flex items-start gap-2 pl-1">
              <span
                aria-hidden="true"
                className="mt-[9px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tg-accent)]"
              />
              <span>{rendered}</span>
            </div>
          );
        }
        return (
          <p key={i} className="whitespace-pre-wrap break-words">
            {rendered}
          </p>
        );
      })}
    </div>
  );
}

export function formatRelativeDateGroup(iso: string | null | undefined): string {
  if (!iso) return "Earlier";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Earlier";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfWeek = startOfToday - 6 * 24 * 60 * 60 * 1000;
  const t = date.getTime();
  if (t >= startOfToday) return "Today";
  if (t >= startOfYesterday) return "Yesterday";
  if (t >= startOfWeek) return "Past 7 days";
  return "Earlier";
}

export function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
}
