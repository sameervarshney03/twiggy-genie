"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  Clock,
  Info,
  Loader2,
  Minus,
  Plus,
  Salad,
  Soup,
  Star,
  Utensils,
} from "lucide-react";
import { resolveDishImage } from "@/lib/food-images";
import type { RecommendationItem } from "@/lib/types";
import { SpiceBadge, VegTypeDot, formatInr } from "./ui-helpers";

interface RecommendationCardProps {
  item: RecommendationItem;
  cartQuantity?: number;
  onAdd: (item: RecommendationItem) => Promise<void>;
  onUpdateQty?: (dishId: string, nextQty: number) => Promise<void>;
  onRemove?: (dishId: string) => Promise<void>;
  busyDishId: string | null;
}

function CategoryFallbackTile({ dishName, cuisine }: { dishName?: string; cuisine?: string }) {
  const text = `${dishName ?? ""} ${cuisine ?? ""}`.toLowerCase();
  const Icon = /salad|healthy|bowl|quinoa|millet|khichdi/.test(text)
    ? Salad
    : /dal|curry|soup|sambar|rogan|butter chicken|chettinad/.test(text)
      ? Soup
      : Utensils;

  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[var(--tg-surface-muted)] text-[var(--tg-ink-secondary)]">
      <Icon className="h-7 w-7 opacity-70" aria-hidden="true" />
      <span className="text-[11px] font-medium tracking-[0.03em] opacity-80">
        {cuisine ?? "Freshly made"}
      </span>
    </div>
  );
}

export function RecommendationCard({
  item,
  cartQuantity = 0,
  onAdd,
  onUpdateQty,
  onRemove,
  busyDishId,
}: RecommendationCardProps) {
  const [showSafetyInfo, setShowSafetyInfo] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const resolvedSrc = resolveDishImage(item.dishName);
  const showPhoto = Boolean(resolvedSrc && !imgFailed);
  const isBusy = Boolean(item.dishId && busyDishId === item.dishId);
  const isClosed = item.isOpen === false;
  const declared = item.declaredAllergens ?? [];

  return (
    <article className="group flex h-full w-[258px] shrink-0 snap-start flex-col overflow-hidden rounded-2xl border border-[var(--tg-border)] bg-[var(--tg-surface)] shadow-[var(--tg-shadow-sm)] transition duration-300 hover:-translate-y-0.5 hover:shadow-[var(--tg-shadow-md)] sm:w-auto sm:shrink">
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-[var(--tg-surface-muted)]">
        {showPhoto ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={resolvedSrc!}
            alt={item.dishName ? `${item.dishName} at ${item.restaurantName}` : item.restaurantName}
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover object-center transition duration-500 ease-out group-hover:scale-[1.04]"
          />
        ) : (
          <CategoryFallbackTile dishName={item.dishName} cuisine={item.cuisine} />
        )}

        <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
          {item.vegType && (
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[var(--tg-surface)]/95 shadow-sm">
              <VegTypeDot vegType={item.vegType} />
            </span>
          )}
          {item.jainFriendly && (
            <span className="rounded-md bg-[var(--tg-success-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--tg-success)] shadow-sm">
              Jain
            </span>
          )}
        </div>

        {isClosed && (
          <span className="absolute right-2.5 top-2.5 rounded-md bg-[var(--tg-danger)] px-2 py-0.5 text-[11px] font-semibold text-white">
            Closed
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col p-3.5">
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-[15px] font-semibold leading-[1.3] text-[var(--tg-ink)]">
            {item.dishName ?? item.restaurantName}
          </h3>
          <p className="mt-0.5 truncate text-[12.5px] text-[var(--tg-ink-secondary)]">
            {item.restaurantName}
          </p>

          <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[var(--tg-ink-secondary)]">
            {typeof item.rating === "number" && (
              <span className="inline-flex items-center gap-1 font-medium text-[var(--tg-ink)]">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                {item.rating.toFixed(1)}
              </span>
            )}
            {typeof item.etaMinutes === "number" && (
              <span className="inline-flex items-center gap-1 tabular-nums">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                {item.etaMinutes} min
              </span>
            )}
            <SpiceBadge level={item.spiceLevel} />
          </div>

          {item.withinDefaultBudget === false && (
            <p className="mt-2 inline-flex items-center gap-1 rounded-md bg-[var(--tg-warning-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--tg-warning)]">
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              Above your budget
            </p>
          )}
        </div>

        <div className="mt-3.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {typeof item.priceInr === "number" ? (
              <span className="text-[16px] font-semibold tabular-nums text-[var(--tg-ink)]">
                {formatInr(item.priceInr)}
              </span>
            ) : (
              <span className="text-[13px] text-[var(--tg-ink-secondary)]">View menu</span>
            )}
            <button
              type="button"
              onClick={() => setShowSafetyInfo((v) => !v)}
              aria-expanded={showSafetyInfo}
              aria-label="View declared allergen information"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--tg-ink-secondary)] transition hover:bg-[var(--tg-surface-muted)] hover:text-[var(--tg-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)]"
            >
              <Info className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {item.dishId ? (
            cartQuantity > 0 && onUpdateQty && onRemove ? (
              <div className="inline-flex h-8 items-center rounded-full bg-[var(--tg-accent)] px-1 text-white shadow-sm">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() =>
                    cartQuantity > 1
                      ? void onUpdateQty(item.dishId!, cartQuantity - 1)
                      : void onRemove(item.dishId!)
                  }
                  aria-label={`Decrease quantity of ${item.dishName ?? "item"}`}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full transition hover:bg-white/20 disabled:opacity-50"
                >
                  <Minus className="h-3 w-3" aria-hidden="true" />
                </button>
                <span className="min-w-[22px] text-center text-[13px] font-semibold tabular-nums">
                  {isBusy ? "…" : cartQuantity}
                </span>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void onUpdateQty(item.dishId!, cartQuantity + 1)}
                  aria-label={`Increase quantity of ${item.dishName ?? "item"}`}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full transition hover:bg-white/20 disabled:opacity-50"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={isBusy || isClosed}
                onClick={() => void onAdd(item)}
                aria-label={`Add ${item.dishName ?? "item"} to cart`}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-[var(--tg-accent)] px-3.5 text-[13px] font-semibold text-white transition duration-200 hover:bg-[var(--tg-accent-hover)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--tg-surface)]"
              >
                {isBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {isBusy ? "Adding" : "Add"}
              </button>
            )
          ) : null}
        </div>

        {showSafetyInfo && (
          <div className="mt-2.5 rounded-xl bg-[var(--tg-surface-muted)] p-2.5 text-[11.5px] leading-[1.45] text-[var(--tg-ink-secondary)]">
            <p className="font-medium text-[var(--tg-ink)]">
              Allergens listed: {declared.length > 0 ? declared.join(", ") : "None listed"}
            </p>
            <p className="mt-0.5">
              Details may be incomplete. Verify severe allergies directly with the restaurant.
            </p>
          </div>
        )}
      </div>
    </article>
  );
}
