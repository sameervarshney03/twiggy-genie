"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Loader2 } from "lucide-react";
import { ApiError, authApi, profileApi } from "@/lib/api";
import type { AuthSession, UserProfile } from "@/lib/types";

export interface AuthenticatedContext {
  session: AuthSession;
  profile: UserProfile | null;
  isComplete: boolean;
}

interface AuthGateProps {
  requireCompleteProfile?: boolean;
  children: (ctx: AuthenticatedContext) => React.ReactNode;
}

export function AuthGate({ requireCompleteProfile = true, children }: AuthGateProps) {
  const router = useRouter();
  const [ctx, setCtx] = useState<AuthenticatedContext | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const session = await authApi.getSession();
        if (cancelled) return;
        if (!session) {
          router.replace("/");
          return;
        }
        const profilePayload = await profileApi.get();
        if (cancelled) return;
        if (requireCompleteProfile && !profilePayload.isComplete) {
          router.replace("/onboarding");
          return;
        }
        setCtx({
          session,
          profile: profilePayload.profile,
          isComplete: profilePayload.isComplete,
        });
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          router.replace("/");
          return;
        }
        setError(
          err instanceof ApiError
            ? err.message
            : "Unable to verify your session. Please check that the API server is running.",
        );
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [requireCompleteProfile, router]);

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--tg-bg)] p-6 text-[var(--tg-ink)]">
        <div className="w-full max-w-md rounded-2xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-6 text-center shadow-[var(--tg-shadow-sm)]">
          <AlertCircle className="mx-auto h-7 w-7 text-[var(--tg-danger)]" aria-hidden="true" />
          <h1 className="mt-3 text-[17px] font-semibold">Connection issue</h1>
          <p className="mt-1.5 text-[13.5px] text-[var(--tg-ink-secondary)]">{error}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 inline-flex h-9 items-center rounded-full bg-[var(--tg-accent)] px-4 text-[13px] font-semibold text-white hover:bg-[var(--tg-accent-hover)]"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!ctx) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--tg-bg)] text-[var(--tg-ink-secondary)]">
        <div className="flex items-center gap-2.5 text-[14px]">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--tg-accent)]" aria-hidden="true" />
          <span>Loading Twiggy Genie…</span>
        </div>
      </div>
    );
  }

  return <>{children(ctx)}</>;
}
