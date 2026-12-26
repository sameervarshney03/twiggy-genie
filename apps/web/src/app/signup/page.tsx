"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";
import { ApiError, authApi } from "@/lib/api";
import { AuthShell } from "@/components/auth-shell";

export default function SignupPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    if (trimmedName.length < 2) {
      setError("Please enter your name (at least 2 characters).");
      return;
    }
    if (!trimmedEmail || !trimmedEmail.includes("@")) {
      setError("Please enter a valid email address.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters long.");
      return;
    }

    setSubmitting(true);
    try {
      await authApi.signUp({
        name: trimmedName,
        email: trimmedEmail,
        password,
      });
      router.replace("/onboarding");
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 422 || /exist|already/i.test(err.message)) {
          setError("An account with this email already exists. Try signing in instead.");
        } else {
          setError(err.message);
        }
      } else {
        setError("Unable to create your account right now.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      title="Create your account"
      subtitle="Set up Twiggy Genie in under a minute."
      footerPrompt="Already have an account?"
      footerLinkLabel="Sign in"
      footerHref="/"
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
            htmlFor="signup-name"
            className="mb-1.5 block text-[13px] font-medium text-[var(--tg-ink)]"
          >
            Full name
          </label>
          <input
            id="signup-name"
            type="text"
            autoComplete="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Aarav Sharma"
            className="h-[46px] w-full rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] px-4 text-[14.5px] text-[var(--tg-ink)] placeholder:text-[var(--tg-ink-secondary)]/70 transition focus:border-[var(--tg-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]/20"
          />
        </div>

        <div>
          <label
            htmlFor="signup-email"
            className="mb-1.5 block text-[13px] font-medium text-[var(--tg-ink)]"
          >
            Email
          </label>
          <input
            id="signup-email"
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
            htmlFor="signup-password"
            className="mb-1.5 block text-[13px] font-medium text-[var(--tg-ink)]"
          >
            Password
          </label>
          <div className="relative">
            <input
              id="signup-password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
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
          {submitting ? "Creating account…" : "Create account"}
        </button>
      </form>
    </AuthShell>
  );
}
