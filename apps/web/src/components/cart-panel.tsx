"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  Clock,
  Loader2,
  Minus,
  Plus,
  ShoppingBag,
  Trash2,
  Utensils,
  X,
} from "lucide-react";
import { resolveDishImage } from "@/lib/food-images";
import type { CartDto } from "@/lib/types";
import { VegTypeDot, formatInr } from "./ui-helpers";

interface CartPanelProps {
  cart: CartDto | null;
  loading: boolean;
  mutatingDishId: string | null;
  clearing: boolean;
  reviewing: boolean;
  errorMessage: string | null;
  onClose?: () => void;
  onUpdateQty: (dishId: string, nextQty: number) => Promise<void>;
  onRemove: (dishId: string) => Promise<void>;
  onClear: () => Promise<void>;
  onReviewOrder: () => Promise<void>;
}

function CartItemThumb({ name }: { name: string }) {
  const src = resolveDishImage(name);
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={src} alt="" className="h-11 w-11 shrink-0 rounded-xl object-cover object-center" />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--tg-surface-muted)] text-[var(--tg-ink-secondary)]"
    >
      <Utensils className="h-4 w-4 opacity-70" />
    </span>
  );
}

export function CartPanel({
  cart,
  loading,
  mutatingDishId,
  clearing,
  reviewing,
  errorMessage,
  onClose,
  onUpdateQty,
  onRemove,
  onClear,
  onReviewOrder,
}: CartPanelProps) {
  const [confirmClear, setConfirmClear] = useState(false);

  const items = cart?.items ?? [];
  const isEmpty = items.length === 0;

  const warningCopy = (() => {
    if (!cart) return null;
    const parts: string[] = [];
    if (cart.budget.requiresHighValueConfirmation) {
      parts.push("Orders above ₹2,000 need an extra confirmation.");
    } else if (!cart.budget.withinDefaultBudget) {
      parts.push(`Above your saved ${formatInr(cart.budget.defaultBudgetInr)} budget.`);
    }
    return parts.length > 0 ? parts.join(" ") : null;
  })();

  return (
    <div className="flex h-full flex-col bg-[var(--tg-surface)]">
      <div className="flex items-center justify-between px-5 py-4">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-[var(--tg-accent)]" aria-hidden="true" />
          <h2 className="text-[15px] font-semibold text-[var(--tg-ink)]">Your cart</h2>
          {cart && cart.itemCount > 0 && (
            <span className="rounded-full bg-[var(--tg-accent-soft)] px-2 py-0.5 text-[11.5px] font-semibold tabular-nums text-[var(--tg-accent)]">
              {cart.itemCount}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {!isEmpty && !confirmClear && (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="text-[12.5px] font-medium text-[var(--tg-ink-secondary)] transition hover:text-[var(--tg-danger)]"
            >
              Clear
            </button>
          )}
          {!isEmpty && confirmClear && (
            <div className="flex items-center gap-1.5 text-[12px]">
              <button
                type="button"
                disabled={clearing}
                onClick={async () => {
                  await onClear();
                  setConfirmClear(false);
                }}
                className="font-semibold text-[var(--tg-danger)] hover:underline disabled:opacity-50"
              >
                {clearing ? "Clearing…" : "Confirm"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="text-[var(--tg-ink-secondary)] hover:text-[var(--tg-ink)]"
              >
                Cancel
              </button>
            </div>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Hide cart"
              className="hidden h-7 w-7 items-center justify-center rounded-lg text-[var(--tg-ink-secondary)] transition hover:bg-[var(--tg-surface-muted)] hover:text-[var(--tg-ink)] xl:inline-flex"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {errorMessage && (
        <div className="mx-5 mb-2 rounded-xl bg-[var(--tg-danger-soft)] px-3 py-2 text-[12.5px] text-[var(--tg-danger)]">
          {errorMessage}
        </div>
      )}

      <div className="tg-scroll flex-1 overflow-y-auto px-5 py-2">
        {loading && !cart ? (
          <div className="flex h-40 items-center justify-center text-[var(--tg-ink-secondary)]">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          </div>
        ) : isEmpty ? (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center text-center">
            <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--tg-surface-muted)] text-[var(--tg-ink-secondary)]">
              <ShoppingBag className="h-5 w-5" aria-hidden="true" />
            </span>
            <p className="mt-3 text-[14.5px] font-semibold text-[var(--tg-ink)]">
              Nothing in your cart yet
            </p>
            <p className="mt-1 max-w-[200px] text-[12.5px] text-[var(--tg-ink-secondary)]">
              Add a dish from Genie&apos;s picks to start your order.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {cart?.restaurant && (
              <div className="rounded-2xl bg-[var(--tg-surface-muted)]/70 px-3.5 py-2.5">
                <p className="text-[13.5px] font-semibold text-[var(--tg-ink)]">
                  {cart.restaurant.name}
                </p>
                <p className="text-[12px] text-[var(--tg-ink-secondary)]">
                  {cart.restaurant.cuisine} · {cart.restaurant.city}
                </p>
              </div>
            )}

            <ul className="space-y-3.5">
              {items.map((item) => {
                const isBusy = mutatingDishId === item.dishId;
                return (
                  <li key={item.dishId} className="flex items-start gap-3">
                    <CartItemThumb name={item.name} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <VegTypeDot vegType={item.vegType} />
                            <p className="truncate text-[13.5px] font-medium text-[var(--tg-ink)]">
                              {item.name}
                            </p>
                          </div>
                          <p className="mt-0.5 text-[12px] tabular-nums text-[var(--tg-ink-secondary)]">
                            {formatInr(item.unitPriceInr)} each
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void onRemove(item.dishId)}
                          aria-label={`Remove ${item.name} from cart`}
                          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--tg-ink-secondary)] transition hover:bg-[var(--tg-danger-soft)] hover:text-[var(--tg-danger)] disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>

                      <div className="mt-2 flex items-center justify-between">
                        <div className="inline-flex items-center rounded-full border border-[var(--tg-border)] bg-[var(--tg-bg)] p-0.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              item.quantity > 1
                                ? void onUpdateQty(item.dishId, item.quantity - 1)
                                : void onRemove(item.dishId)
                            }
                            aria-label={`Decrease quantity of ${item.name}`}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--tg-ink)] transition hover:bg-[var(--tg-surface-muted)] disabled:opacity-40"
                          >
                            <Minus className="h-3 w-3" aria-hidden="true" />
                          </button>
                          <span className="min-w-[24px] text-center text-[12.5px] font-semibold tabular-nums text-[var(--tg-ink)]">
                            {isBusy ? "…" : item.quantity}
                          </span>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void onUpdateQty(item.dishId, item.quantity + 1)}
                            aria-label={`Increase quantity of ${item.name}`}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--tg-ink)] transition hover:bg-[var(--tg-surface-muted)] disabled:opacity-40"
                          >
                            <Plus className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                        <span className="text-[13.5px] font-semibold tabular-nums text-[var(--tg-ink)]">
                          {formatInr(item.lineSubtotalInr)}
                        </span>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            {cart?.activeConstraints &&
              (cart.activeConstraints.maxTotalInr !== undefined ||
                cart.activeConstraints.maxPriceInr !== undefined ||
                cart.activeConstraints.requestedAllergens.length > 0 ||
                cart.activeConstraints.requestedDiet !== undefined ||
                cart.activeConstraints.maxEtaMinutes !== undefined) && (
                <div className="rounded-2xl bg-[var(--tg-surface-muted)]/80 p-3 text-[12px] text-[var(--tg-ink-secondary)]">
                  <p className="font-semibold text-[var(--tg-ink)]">Order limits</p>
                  <ul className="mt-1 space-y-0.5">
                    {cart.activeConstraints.requestedDiet && (
                      <li>Diet: {cart.activeConstraints.requestedDiet}</li>
                    )}
                    {cart.activeConstraints.maxTotalInr !== undefined && (
                      <li>
                        {cart.activeConstraints.strictMaxTotal ? "Under" : "Up to"}{" "}
                        {formatInr(cart.activeConstraints.maxTotalInr)} total
                      </li>
                    )}
                    {cart.activeConstraints.maxPriceInr !== undefined && (
                      <li>Up to {formatInr(cart.activeConstraints.maxPriceInr)} per dish</li>
                    )}
                    {cart.activeConstraints.requestedAllergens.length > 0 && (
                      <li>Avoid: {cart.activeConstraints.requestedAllergens.join(", ")}</li>
                    )}
                    {cart.activeConstraints.maxEtaMinutes !== undefined && (
                      <li>Ready in {cart.activeConstraints.maxEtaMinutes} min or less</li>
                    )}
                  </ul>
                </div>
              )}
          </div>
        )}
      </div>

      {!isEmpty && cart && (
        <div className="border-t border-[var(--tg-border)] bg-[var(--tg-surface)] px-5 py-4">
          {cart.eta && (
            <div className="mb-2 flex items-center justify-between text-[12.5px] text-[var(--tg-ink-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                Est. delivery
              </span>
              <span className="font-medium tabular-nums text-[var(--tg-ink)]">
                ~{cart.eta.etaMinutes} min
              </span>
            </div>
          )}

          {warningCopy && (
            <div className="mb-3 flex items-start gap-1.5 rounded-xl bg-[var(--tg-warning-soft)] px-3 py-2 text-[12px] text-[var(--tg-warning)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{warningCopy}</span>
            </div>
          )}

          <div className="mb-3 flex items-baseline justify-between">
            <span className="text-[14px] font-medium text-[var(--tg-ink-secondary)]">Total</span>
            <span className="text-[20px] font-semibold tabular-nums text-[var(--tg-ink)]">
              {formatInr(cart.totalInr)}
            </span>
          </div>

          <button
            type="button"
            disabled={reviewing || Boolean(mutatingDishId)}
            onClick={() => void onReviewOrder()}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[var(--tg-accent)] px-4 text-[14px] font-semibold text-white transition duration-200 hover:bg-[var(--tg-accent-hover)] disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)] focus-visible:ring-offset-2"
          >
            {reviewing && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {reviewing ? "Preparing preview…" : "Review order"}
          </button>
        </div>
      )}
    </div>
  );
}
