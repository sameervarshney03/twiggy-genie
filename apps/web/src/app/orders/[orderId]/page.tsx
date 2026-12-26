"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertCircle, Loader2 } from "lucide-react";
import { ApiError, conversationsApi, ordersApi } from "@/lib/api";
import { AppShell } from "@/components/app-shell";
import { AuthGate } from "@/components/auth-gate";
import { OrderTrackingView } from "@/components/order-tracking-view";
import type { ConversationSummaryDto, OrderDto, OrderTrackingDto, UserProfile } from "@/lib/types";

function OrderDetailContent({
  userName,
  profile,
  orderId,
}: {
  userName: string;
  profile: UserProfile;
  orderId: string;
}) {
  const [conversations, setConversations] = useState<ConversationSummaryDto[]>([]);
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [tracking, setTracking] = useState<OrderTrackingDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([ordersApi.get(orderId), ordersApi.track(orderId), conversationsApi.list(30, 0)])
      .then(([orderData, trackingData, convRes]) => {
        if (cancelled) return;
        setOrder(orderData);
        setTracking(trackingData);
        setConversations(convRes.conversations);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : "Could not load order details.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  async function handleArchive(id: string) {
    await conversationsApi.archive(id);
    setConversations((prev) => prev.filter((c) => c.id !== id));
  }

  return (
    <AppShell
      userName={userName}
      profile={profile}
      conversations={conversations}
      pageTitle="Order tracking"
      onArchiveConversation={handleArchive}
    >
      <div className="tg-scroll flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex h-60 items-center justify-center text-[var(--tg-ink-secondary)]">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          </div>
        ) : error || !order || !tracking ? (
          <div className="mx-auto mt-10 max-w-md rounded-2xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-6 text-center">
            <AlertCircle className="mx-auto h-7 w-7 text-[var(--tg-danger)]" aria-hidden="true" />
            <p className="mt-2 text-[15px] font-semibold">Order unavailable</p>
            <p className="mt-1 text-[13.5px] text-[var(--tg-ink-secondary)]">
              {error ?? "We could not find this order."}
            </p>
            <Link
              href="/orders"
              className="mt-4 inline-flex h-9 items-center rounded-full bg-[var(--tg-accent)] px-4 text-[13px] font-semibold text-white"
            >
              Back to orders
            </Link>
          </div>
        ) : (
          <OrderTrackingView initialOrder={order} initialTracking={tracking} />
        )}
      </div>
    </AppShell>
  );
}

export default function OrderDetailPage() {
  const params = useParams<{ orderId: string }>();
  const orderId = typeof params.orderId === "string" ? params.orderId : "";

  return (
    <AuthGate requireCompleteProfile>
      {({ session, profile }) => (
        <OrderDetailContent userName={session.user.name} profile={profile!} orderId={orderId} />
      )}
    </AuthGate>
  );
}
