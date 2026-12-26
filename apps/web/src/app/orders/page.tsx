"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowRight, Loader2, Package } from "lucide-react";
import { ApiError, conversationsApi, ordersApi } from "@/lib/api";
import { AppShell } from "@/components/app-shell";
import { AuthGate } from "@/components/auth-gate";
import { formatInr, formatStatusLabel, formatTimeShort } from "@/components/ui-helpers";
import type { ConversationSummaryDto, OrderDto, UserProfile } from "@/lib/types";

function OrdersListContent({ userName, profile }: { userName: string; profile: UserProfile }) {
  const [conversations, setConversations] = useState<ConversationSummaryDto[]>([]);
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([ordersApi.list(50, 0), conversationsApi.list(30, 0)])
      .then(([orderRes, convRes]) => {
        if (cancelled) return;
        setOrders(orderRes.orders);
        setConversations(convRes.conversations);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : "Could not load your orders.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleArchive(id: string) {
    await conversationsApi.archive(id);
    setConversations((prev) => prev.filter((c) => c.id !== id));
  }

  return (
    <AppShell
      userName={userName}
      profile={profile}
      conversations={conversations}
      pageTitle="Order history"
      onArchiveConversation={handleArchive}
    >
      <div className="tg-scroll flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
          <div className="mb-6">
            <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--tg-ink)]">
              Your orders
            </h1>
            <p className="mt-1 text-[14px] text-[var(--tg-ink-secondary)]">
              Track active deliveries or review past orders.
            </p>
          </div>

          {loading ? (
            <div className="flex h-48 items-center justify-center text-[var(--tg-ink-secondary)]">
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            </div>
          ) : error ? (
            <div className="flex items-start gap-2 rounded-xl bg-[var(--tg-danger-soft)] p-4 text-[13.5px] text-[var(--tg-danger)]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : orders.length === 0 ? (
            <div className="rounded-2xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-10 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--tg-surface-muted)] text-[var(--tg-ink-secondary)]">
                <Package className="h-6 w-6" aria-hidden="true" />
              </div>
              <h2 className="mt-4 text-[17px] font-semibold text-[var(--tg-ink)]">No orders yet</h2>
              <p className="mt-1 text-[13.5px] text-[var(--tg-ink-secondary)]">
                Start a conversation with Genie to find dishes and place your first order.
              </p>
              <Link
                href="/chat"
                className="mt-5 inline-flex h-10 items-center gap-1.5 rounded-full bg-[var(--tg-accent)] px-5 text-[13.5px] font-semibold text-white transition hover:bg-[var(--tg-accent-hover)]"
              >
                Start ordering
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
          ) : (
            <ul className="space-y-3">
              {orders.map((order) => {
                const isCancelled = order.status === "CANCELLED";
                const isDelivered = order.status === "DELIVERED";
                return (
                  <li key={order.id}>
                    <Link
                      href={`/orders/${order.id}`}
                      className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-4 shadow-[var(--tg-shadow-sm)] transition hover:border-[var(--tg-accent)]/40"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="truncate text-[15.5px] font-semibold text-[var(--tg-ink)]">
                            {order.restaurant.name}
                          </h2>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold ${
                              isCancelled
                                ? "bg-[var(--tg-danger-soft)] text-[var(--tg-danger)]"
                                : isDelivered
                                  ? "bg-[var(--tg-success-soft)] text-[var(--tg-success)]"
                                  : "bg-[var(--tg-accent-soft)] text-[var(--tg-accent)]"
                            }`}
                          >
                            {formatStatusLabel(order.status)}
                          </span>
                        </div>
                        <p className="mt-1 truncate text-[13px] text-[var(--tg-ink-secondary)]">
                          {order.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}
                        </p>
                        <p className="mt-1 text-[12px] text-[var(--tg-ink-secondary)]">
                          {new Date(order.createdAt).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}{" "}
                          · {formatTimeShort(order.createdAt)}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-[16px] font-semibold tabular-nums text-[var(--tg-ink)]">
                          {formatInr(order.totalAmountInr)}
                        </span>
                        <ArrowRight
                          className="h-4 w-4 text-[var(--tg-ink-secondary)]"
                          aria-hidden="true"
                        />
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </AppShell>
  );
}

export default function OrdersPage() {
  return (
    <AuthGate requireCompleteProfile>
      {({ session, profile }) => (
        <OrdersListContent userName={session.user.name} profile={profile!} />
      )}
    </AuthGate>
  );
}
