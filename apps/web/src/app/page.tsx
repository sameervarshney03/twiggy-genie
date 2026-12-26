"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";
import { ApiError, authApi, profileApi } from "@/lib/api";
import { AuthShell } from "@/components/auth-shell";

export default function LoginPage() {
  const router = useRouter();
  const [checkingSession, setCheckingSession] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    authApi
      .getSession()
      .then(async (session) => {
        if (cancelled) return;
        if (!session) {
          setCheckingSession(false);
          return;
        }
        const profileRes = await profileApi.get();
        if (cancelled) return;
        router.replace(profileRes.isComplete ? "/chat" : "/onboarding");
      })
      .catch(() => {
        // Stay on login page on network failure to avoid redirect loops.
        if (!cancelled) setCheckingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes("@")) {
      setError("Please enter a valid email address.");
      return;
    }
    if (!password) {
      setError("Please enter your password.");
      return;
    }

    setSubmitting(true);
    try {
      await authApi.signIn({ email: trimmedEmail, password });
      const profileRes = await profileApi.get();
      router.replace(profileRes.isComplete ? "/chat" : "/onboarding");
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401 || err.code === "INVALID_EMAIL_OR_PASSWORD") {
          setError("Invalid email or password. Please try again.");
        } else {
          setError(err.message);
        }
      } else {
        setError("Unable to sign in right now. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (checkingSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--tg-bg)] text-[var(--tg-ink-secondary)]">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--tg-accent)]" aria-hidden="true" />
      </div>
    );
  }

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Sign in to order with your saved diet, allergies, and budget."
      footerPrompt="New to Twiggy Genie?"
      footerLinkLabel="Create an account"
      footerHref="/signup"
    >
      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl bg-[var(--tg-danger-soft)] px-3.5 py-2.5 text-[13px] text-[var(--tg-danger)]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div>
          <label
            htmlFor="login-email"
            className="mb-1.5 block text-[13px] font-medium text-[var(--tg-ink)]"
          >
            Email
          </label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="h-[46px] w-full rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] px-4 text-[14.5px] text-[var(--tg-ink)] placeholder:text-[var(--tg-ink-secondary)]/70 transition focus:border-[var(--tg-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]/20"
          />
        </div>

        <div>
          <label
            htmlFor="login-password"
            className="mb-1.5 block text-[13px] font-medium text-[var(--tg-ink)]"
          >
            Password
          </label>
          <div className="relative">
            <input
              id="login-password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              className="h-[46px] w-full rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] pl-4 pr-11 text-[14.5px] text-[var(--tg-ink)] placeholder:text-[var(--tg-ink-secondary)]/70 transition focus:border-[var(--tg-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]/20"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute right-2.5 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--tg-ink-secondary)] hover:bg-[var(--tg-surface-muted)] hover:text-[var(--tg-ink)]"
            >
              {showPassword ? (
                <EyeOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Eye className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="inline-flex h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--tg-accent)] px-4 text-[14.5px] font-semibold text-white transition duration-200 hover:bg-[var(--tg-accent-hover)] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)] focus-visible:ring-offset-2"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {submitting ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </AuthShell>
  );
}
