"use client";

import React from "react";
import Link from "next/link";
import { Moon, Sun } from "lucide-react";
import { BrandLogo } from "./brand-logo";
import { useTheme } from "./theme-provider";

interface AuthShellProps {
  title: string;
  subtitle: string;
  footerPrompt: string;
  footerLinkLabel: string;
  footerHref: string;
  children: React.ReactNode;
}

export function AuthShell({
  title,
  subtitle,
  footerPrompt,
  footerLinkLabel,
  footerHref,
  children,
}: AuthShellProps) {
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="min-h-screen bg-[var(--tg-bg)] text-[var(--tg-ink)] lg:grid lg:grid-cols-[1.12fr_1fr]">
      {/* Desktop full-bleed photographic food visual */}
      <aside className="relative hidden overflow-hidden bg-[#1a1612] lg:flex lg:flex-col lg:justify-between lg:p-11">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/images/auth-hero.jpg"
          alt="Warm table spread of Indian dishes including dosa, biryani, and paneer curry"
          className="absolute inset-0 h-full w-full object-cover object-center"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-black/78 via-black/28 to-black/18"
        />

        <div className="relative z-10">
          <div className="inline-flex rounded-full bg-[var(--tg-surface)]/95 px-4 py-2 shadow-[var(--tg-shadow-md)]">
            <BrandLogo />
          </div>
        </div>

        <div className="relative z-10 max-w-md space-y-2 text-white">
          <h2 className="text-[38px] font-semibold leading-[1.12] tracking-[-0.03em]">
            Good food starts
            <br />
            with a conversation.
          </h2>
        </div>
      </aside>

      {/* Form column */}
      <main className="relative flex min-h-screen flex-col px-5 py-6 sm:px-10 lg:px-14 lg:py-9">
        <div className="flex items-center justify-between">
          <div className="lg:hidden">
            <BrandLogo compact />
          </div>
          <div className="hidden lg:block" />
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[var(--tg-border)] bg-[var(--tg-surface)] text-[var(--tg-ink-secondary)] shadow-[var(--tg-shadow-sm)] transition duration-200 hover:text-[var(--tg-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)]"
          >
            {theme === "dark" ? (
              <Sun className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Moon className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center py-8">
          {/* Mobile photographic header */}
          <div className="relative mb-6 overflow-hidden rounded-2xl lg:hidden">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/images/auth-hero.jpg"
              alt="Warm spread of Indian dishes"
              className="h-40 w-full object-cover object-center"
            />
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-gradient-to-t from-black/68 via-black/15 to-transparent"
            />
            <p className="absolute bottom-3.5 left-4 right-4 text-[19px] font-semibold leading-[1.2] tracking-[-0.02em] text-white">
              Good food starts with a conversation.
            </p>
          </div>

          <div className="mb-7 space-y-2">
            <h1 className="text-[30px] font-semibold leading-[1.15] tracking-[-0.03em] text-[var(--tg-ink)]">
              {title}
            </h1>
            <p className="text-[14.5px] leading-[1.5] text-[var(--tg-ink-secondary)]">{subtitle}</p>
          </div>

          <div className="rounded-3xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-6 shadow-[var(--tg-shadow-md)] sm:p-7">
            {children}
          </div>

          <p className="mt-6 text-center text-[14px] text-[var(--tg-ink-secondary)]">
            {footerPrompt}{" "}
            <Link
              href={footerHref}
              className="font-semibold text-[var(--tg-accent)] underline-offset-4 hover:underline"
            >
              {footerLinkLabel}
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
