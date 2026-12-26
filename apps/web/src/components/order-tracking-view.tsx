"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { motion } from "motion/react";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChefHat,
  Clock,
  Info,
  Loader2,
  MapPin,
  PackageCheck,
  Truck,
  XCircle,
} from "lucide-react";
import { ApiError, ordersApi } from "@/lib/api";
import { streamOrderStatus } from "@/lib/sse";
import type { OrderDto, OrderStatus, OrderTrackingDto } from "@/lib/types";
import { VegTypeDot, formatInr, formatStatusLabel, formatTimeShort } from "./ui-helpers";

const STEP_META: Array<{
  status: OrderStatus;
  label: string;
  desc: string;
  icon: React.ReactNode;
}> = [
  {
    status: "PLACED",
    label: "Order placed",
    desc: "We received your order",
    icon: <PackageCheck className="h-4 w-4" aria-hidden="true" />,
  },
  {
    status: "ACCEPTED",
    label: "Accepted",
    desc: "Restaurant confirmed your order",
    icon: <CheckCircle2 className="h-4 w-4" aria-hidden="true" />,
  },
  {
    status: "PREPARING",
    label: "Preparing",
    desc: "Freshly cooking your meal",
    icon: <ChefHat className="h-4 w-4" aria-hidden="true" />,
  },
  {
    status: "OUT_FOR_DELIVERY",
    label: "Out for delivery",
    desc: "On the way to you",
    icon: <Truck className="h-4 w-4" aria-hidden="true" />,
  },
  {
    status: "DELIVERED",
    label: "Delivered",
    desc: "Enjoy your meal",
    icon: <CheckCircle2 className="h-4 w-4" aria-hidden="true" />,
  },
];

export function OrderTrackingView({
  initialOrder,
  initialTracking,
}: {
  initialOrder: OrderDto;
  initialTracking: OrderTrackingDto;
}) {
  const [order, setOrder] = useState<OrderDto>(initialOrder);
  const [tracking, setTracking] = useState<OrderTrackingDto>(initialTracking);
  const [streamState, setStreamState] = useState<"connecting" | "live" | "closed" | "error">(
    initialTracking.isTerminal ? "closed" : "connecting",
  );
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const connectStream = useCallback(
    async (signal: AbortSignal) => {
      try {
        setStreamState("connecting");
        await streamOrderStatus({
          orderId: initialOrder.id,
          signal,
          onEvent: (frame) => {
            if (!mountedRef.current) return;
            setStreamState(frame.payload.isTerminal ? "closed" : "live");
            setTracking((prev) => ({
              ...prev,
              ...frame.payload,
              createdAt: prev.createdAt,
            }));
            setOrder((prev) => ({
              ...prev,
              status: frame.payload.status,
              canCancel: frame.payload.canCancel,
              updatedAt: frame.payload.updatedAt,
              cancelledAt: frame.payload.cancelledAt,
            }));
            if (frame.event === "order_terminal" || frame.payload.isTerminal) {
              setStreamState("closed");
            }
          },
        });
      } catch {
        if (signal.aborted || !mountedRef.current) return;
        setStreamState("error");
        reconnectTimer.current = setTimeout(() => {
          if (!mountedRef.current || signal.aborted) return;
          void ordersApi
            .track(initialOrder.id)
            .then((fresh) => {
              if (!mountedRef.current) return;
              setTracking(fresh);
              setOrder((prev) => ({
                ...prev,
                status: fresh.status,
                canCancel: fresh.canCancel,
                updatedAt: fresh.updatedAt,
                cancelledAt: fresh.cancelledAt,
              }));
              if (!fresh.isTerminal) {
                void connectStream(signal);
              } else {
                setStreamState("closed");
              }
            })
            .catch(() => {});
        }, 3000);
      }
    },
    [initialOrder.id],
  );

  useEffect(() => {
    mountedRef.current = true;
    if (initialTracking.isTerminal) {
      setStreamState("closed");
      return () => {
        mountedRef.current = false;
      };
    }

    const controller = new AbortController();
    void connectStream(controller.signal);

    return () => {
      mountedRef.current = false;
      controller.abort();
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
      }
    };
  }, [connectStream, initialTracking.isTerminal]);

  async function handleCancelOrder() {
    setCancelling(true);
    setErrorMessage(null);
    try {
      const updated = await ordersApi.cancel(order.id);
      setOrder(updated);
      setConfirmCancel(false);
      const fresh = await ordersApi.track(order.id);
      setTracking(fresh);
      setStreamState("closed");
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError ? err.message : "Unable to cancel this order right now.",
      );
    } finally {
      setCancelling(false);
    }
  }

  const reachedMap = new Map(tracking.timeline.map((t) => [t.status, t]));
  const isCancelled = tracking.status === "CANCELLED";

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/orders"
          className="inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--tg-ink-secondary)] transition hover:text-[var(--tg-ink)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to orders
        </Link>

        <div className="flex items-center gap-2">
          {streamState === "error" && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--tg-warning-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--tg-warning)]">
              Reconnecting…
            </span>
          )}
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-semibold ${
              isCancelled
                ? "bg-[var(--tg-danger-soft)] text-[var(--tg-danger)]"
                : tracking.status === "DELIVERED"
                  ? "bg-[var(--tg-success-soft)] text-[var(--tg-success)]"
                  : "bg-[var(--tg-accent-soft)] text-[var(--tg-accent)]"
            }`}
          >
            {streamState === "live" && !tracking.isTerminal && (
              <span className="h-2 w-2 animate-pulse rounded-full bg-current" aria-hidden="true" />
            )}
            {formatStatusLabel(tracking.status)}
          </span>
        </div>
      </div>

      {errorMessage && (
        <div className="mb-4 flex items-start gap-2 rounded-xl bg-[var(--tg-danger-soft)] px-4 py-3 text-[13.5px] text-[var(--tg-danger)]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      )}

      <section className="rounded-3xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-5 shadow-[var(--tg-shadow-md)] sm:p-7">
        {/* Prominent status & ETA header */}
        <div className="flex flex-wrap items-start justify-between gap-4 pb-6">
          <div>
            <h1 className="text-[24px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--tg-ink)]">
              {order.restaurant.name}
            </h1>
            <p className="mt-1 flex items-center gap-1.5 text-[13px] text-[var(--tg-ink-secondary)]">
              <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{order.deliveryAddress}</span>
            </p>
          </div>
          {!isCancelled && (
            <div className="rounded-2xl bg-[var(--tg-accent-soft)] px-4 py-2.5 text-right">
              <p className="flex items-center justify-end gap-1 text-[11.5px] font-medium text-[var(--tg-accent)]">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                {tracking.status === "DELIVERED" ? "Completed" : "Estimated arrival"}
              </p>
              <p className="text-[22px] font-semibold leading-tight tabular-nums text-[var(--tg-ink)]">
                {tracking.status === "DELIVERED" ? "Delivered" : `~${tracking.etaMinutes} min`}
              </p>
            </div>
          )}
        </div>

        {/* Continuous vertical timeline */}
        <div className="py-2">
          {isCancelled ? (
            <div className="flex items-start gap-3 rounded-2xl bg-[var(--tg-danger-soft)] p-4 text-[var(--tg-danger)]">
              <XCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">This order was cancelled</p>
                <p className="mt-0.5 text-[13px] opacity-90">
                  Cancelled at {formatTimeShort(tracking.cancelledAt ?? tracking.updatedAt)}.
                </p>
              </div>
            </div>
          ) : (
            <ol className="relative">
              {STEP_META.map((step, index) => {
                const entry = reachedMap.get(step.status);
                const reached = entry?.reached ?? false;
                const isCurrent = tracking.status === step.status;
                const isLast = index === STEP_META.length - 1;
                const nextReached = !isLast
                  ? (reachedMap.get(STEP_META[index + 1]!.status)?.reached ?? false)
                  : false;

                return (
                  <motion.li
                    key={step.status}
                    initial={{ opacity: 0.8, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.25 }}
                    className="relative flex items-start gap-4 pb-6 last:pb-0"
                  >
                    {!isLast && (
                      <span
                        aria-hidden="true"
                        className={`absolute left-[15px] top-8 bottom-0 w-[2px] transition-colors duration-300 ${
                          nextReached
                            ? "bg-[var(--tg-success)]/65"
                            : reached
                              ? "bg-[var(--tg-accent)]/35"
                              : "bg-[var(--tg-border)]"
                        }`}
                      />
                    )}
                    <span
                      className={`relative z-10 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-all duration-300 ${
                        isCurrent
                          ? "bg-[var(--tg-accent)] text-white shadow-[0_0_0_4px_var(--tg-accent-soft)]"
                          : reached
                            ? "bg-[var(--tg-success-soft)] text-[var(--tg-success)]"
                            : "bg-[var(--tg-surface-muted)] text-[var(--tg-ink-secondary)]"
                      }`}
                    >
                      {step.icon}
                    </span>
                    <div className="pt-1">
                      <p
                        className={`text-[14.5px] font-semibold ${
                          reached ? "text-[var(--tg-ink)]" : "text-[var(--tg-ink-secondary)]"
                        }`}
                      >
                        {step.label}
                      </p>
                      <p className="text-[12.5px] text-[var(--tg-ink-secondary)]">{step.desc}</p>
                    </div>
                  </motion.li>
                );
              })}
            </ol>
          )}
        </div>

        <div className="mt-6 flex items-center gap-2 rounded-2xl bg-[var(--tg-surface-muted)]/85 px-3.5 py-2.5 text-[12px] text-[var(--tg-ink-secondary)]">
          <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Demo mode · Order updates are accelerated.</span>
        </div>

        {tracking.canCancel && (
          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            {!confirmCancel ? (
              <button
                type="button"
                onClick={() => setConfirmCancel(true)}
                className="inline-flex h-9 items-center rounded-full border border-[var(--tg-danger)]/40 px-4 text-[13px] font-medium text-[var(--tg-danger)] transition hover:bg-[var(--tg-danger-soft)]"
              >
                Cancel order
              </button>
            ) : (
              <>
                <span className="text-[13px] text-[var(--tg-ink-secondary)]">
                  Cancel this order?
                </span>
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={() => void handleCancelOrder()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--tg-danger)] px-4 text-[13px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
                >
                  {cancelling && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  )}
                  Confirm cancel
                </button>
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={() => setConfirmCancel(false)}
                  className="inline-flex h-9 items-center rounded-full px-3 text-[13px] text-[var(--tg-ink-secondary)] hover:bg-[var(--tg-surface-muted)]"
                >
                  Keep order
                </button>
              </>
            )}
          </div>
        )}
      </section>

      <section className="mt-4 rounded-3xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-5 shadow-[var(--tg-shadow-sm)] sm:p-6">
        <h2 className="text-[15px] font-semibold text-[var(--tg-ink)]">Order items</h2>
        <ul className="mt-3 space-y-2.5">
          {order.items.map((item) => (
            <li key={item.dishId} className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <VegTypeDot vegType={item.vegType} />
                <div className="min-w-0">
                  <p className="truncate text-[13.5px] font-medium text-[var(--tg-ink)]">
                    {item.quantity}× {item.name}
                  </p>
                  <p className="text-[12px] text-[var(--tg-ink-secondary)]">
                    {formatInr(item.unitPriceInr)} each
                  </p>
                </div>
              </div>
              <span className="shrink-0 text-[13.5px] font-semibold tabular-nums text-[var(--tg-ink)]">
                {formatInr(item.lineSubtotalInr)}
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex items-baseline justify-between border-t border-[var(--tg-border)] pt-3.5">
          <span className="text-[14px] font-medium text-[var(--tg-ink-secondary)]">Total</span>
          <span className="text-[19px] font-semibold tabular-nums text-[var(--tg-ink)]">
            {formatInr(order.totalAmountInr)}
          </span>
        </div>
      </section>
    </div>
  );
}
