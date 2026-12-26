"use client";

import React from "react";
import { AlertTriangle, CheckCircle2, Clock, Loader2, ShieldAlert } from "lucide-react";
import type { CartDto, PublicPendingApprovalSummary } from "@/lib/types";
import { formatInr, formatTimeShort } from "./ui-helpers";

interface ApprovalCardProps {
  approval: PublicPendingApprovalSummary;
  cart?: CartDto | null;
  defaultBudgetInr?: number;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onEditCart: () => void;
}

export function ApprovalCard({
  approval,
  cart,
  defaultBudgetInr,
  busy,
  onConfirm,
  onCancel,
  onEditCart,
}: ApprovalCardProps) {
  const isRound2 = approval.round === 2;
  const expired = new Date(approval.expiresAt).getTime() <= Date.now();

  const notes: string[] = [];
  if (approval.requiresHighValueConfirmation) {
    notes.push("Orders above ₹2,000 need an extra confirmation.");
  }
  if (approval.requiresDefaultBudgetConfirmation) {
    notes.push(
      defaultBudgetInr
        ? `Your total is above your saved ${formatInr(defaultBudgetInr)} budget.`
        : "Your total is above your saved budget.",
    );
  }

  return (
    <div
      role="region"
      aria-label="Order approval summary"
      className={`mt-3 rounded-3xl border p-5 shadow-[var(--tg-shadow-md)] ${
        isRound2
          ? "border-[var(--tg-warning)]/55 bg-[var(--tg-warning-soft)]"
          : "border-[var(--tg-border)] bg-[var(--tg-surface)]"
      }`}
    >
      <div className="flex items-start gap-3">
        {isRound2 ? (
          <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[var(--tg-warning)]/15 text-[var(--tg-warning)]">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </span>
        ) : (
          <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[var(--tg-accent-soft)] text-[var(--tg-accent)]">
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-[16px] font-semibold text-[var(--tg-ink)]">
                {isRound2 ? "One more confirmation" : "Review your order"}
              </h3>
              <p className="mt-0.5 text-[13px] text-[var(--tg-ink-secondary)]">
                {isRound2
                  ? `You're placing an order worth ${formatInr(approval.totalInr)}.`
                  : "Editing your cart will require a new confirmation."}
              </p>
            </div>
            <span className="inline-flex items-center gap-1 text-[12px] text-[var(--tg-ink-secondary)]">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              {expired ? "Expired" : `Valid until ${formatTimeShort(approval.expiresAt)}`}
            </span>
          </div>

          {cart && cart.items.length > 0 && (
            <div className="mt-4 rounded-2xl bg-[var(--tg-bg)] p-3.5">
              {cart.restaurant && (
                <p className="mb-2 text-[13px] font-semibold text-[var(--tg-ink)]">
                  {cart.restaurant.name}
                  {cart.eta ? (
                    <span className="ml-2 font-normal text-[var(--tg-ink-secondary)]">
                      · ~{cart.eta.etaMinutes} min
                    </span>
                  ) : null}
                </p>
              )}
              <ul className="space-y-1.5 text-[13px]">
                {cart.items.map((item) => (
                  <li
                    key={item.dishId}
                    className="flex items-center justify-between gap-2 text-[var(--tg-ink)]"
                  >
                    <span className="truncate">
                      {item.quantity}× {item.name}
                    </span>
                    <span className="shrink-0 tabular-nums text-[var(--tg-ink-secondary)]">
                      {formatInr(item.lineSubtotalInr)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {notes.length > 0 && (
            <ul className="mt-3 space-y-1.5 text-[12.5px] text-[var(--tg-ink)]">
              {notes.map((n) => (
                <li key={n} className="flex items-start gap-1.5">
                  <AlertTriangle
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--tg-warning)]"
                    aria-hidden="true"
                  />
                  <span>{n}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-4 flex items-baseline justify-between">
            <span className="text-[13.5px] font-medium text-[var(--tg-ink-secondary)]">
              Order total
            </span>
            <span className="text-[22px] font-semibold tabular-nums text-[var(--tg-ink)]">
              {formatInr(approval.totalInr)}
            </span>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || expired}
              onClick={onConfirm}
              className="inline-flex h-10 items-center gap-1.5 rounded-full bg-[var(--tg-accent)] px-5 text-[13.5px] font-semibold text-white transition duration-200 hover:bg-[var(--tg-accent-hover)] disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)] focus-visible:ring-offset-2"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {isRound2 ? "Confirm & place order" : "Confirm order"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onEditCart}
              className="inline-flex h-10 items-center rounded-full border border-[var(--tg-border)] bg-[var(--tg-surface)] px-4 text-[13px] font-medium text-[var(--tg-ink)] transition hover:bg-[var(--tg-surface-muted)] disabled:opacity-55"
            >
              Edit cart
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="inline-flex h-10 items-center rounded-full px-3 text-[13px] font-medium text-[var(--tg-ink-secondary)] transition hover:bg-[var(--tg-surface-muted)] hover:text-[var(--tg-ink)] disabled:opacity-55"
            >
              Cancel preview
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
