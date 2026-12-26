"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Check,
  Egg,
  Info,
  Leaf,
  Loader2,
  Plus,
  Sparkles,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { ApiError, profileApi } from "@/lib/api";
import { AuthGate } from "@/components/auth-gate";
import { BrandLogo } from "@/components/brand-logo";
import type { UserDiet, UserProfile } from "@/lib/types";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;
const BUDGET_PRESETS = [200, 300, 500, 1000] as const;

const DIET_OPTIONS: Array<{
  value: UserDiet;
  label: string;
  desc: string;
  icon: React.ReactNode;
}> = [
  {
    value: "veg",
    label: "Vegetarian",
    desc: "Plant-based & dairy dishes",
    icon: <Leaf className="h-4 w-4" aria-hidden="true" />,
  },
  {
    value: "jain",
    label: "Jain",
    desc: "Vegetarian & marked Jain-friendly",
    icon: <Sparkles className="h-4 w-4" aria-hidden="true" />,
  },
  {
    value: "eggetarian",
    label: "Eggetarian",
    desc: "Vegetarian & egg dishes",
    icon: <Egg className="h-4 w-4" aria-hidden="true" />,
  },
  {
    value: "nonveg",
    label: "Non-vegetarian",
    desc: "All dishes, allergy-filtered",
    icon: <UtensilsCrossed className="h-4 w-4" aria-hidden="true" />,
  },
];

const SUPPORTED_ALLERGENS = [
  { value: "peanut", label: "Peanut" },
  { value: "tree_nut", label: "Tree nut" },
  { value: "dairy", label: "Dairy" },
  { value: "egg", label: "Egg" },
  { value: "gluten", label: "Gluten" },
  { value: "soy", label: "Soy" },
  { value: "shellfish", label: "Shellfish" },
] as const;

function OnboardingForm({ initialProfile }: { initialProfile: UserProfile | null }) {
  const router = useRouter();
  const [city, setCity] = useState<string>(initialProfile?.city ?? "");
  const [address, setAddress] = useState<string>(initialProfile?.address ?? "");
  // Never pre-select a diet without explicit user choice.
  const [diet, setDiet] = useState<UserDiet | "">(initialProfile?.diet ?? "");
  const [allergens, setAllergens] = useState<string[]>(initialProfile?.allergens ?? []);
  const [customAllergen, setCustomAllergen] = useState("");
  const [budget, setBudget] = useState<string>(
    initialProfile?.defaultBudgetInr ? String(initialProfile.defaultBudgetInr) : "500",
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggleAllergen(tag: string) {
    setAllergens((prev) => (prev.includes(tag) ? prev.filter((a) => a !== tag) : [...prev, tag]));
  }

  function addCustomAllergen() {
    const cleaned = customAllergen.trim().toLowerCase().replace(/\s+/g, "_");
    if (!cleaned) return;
    if (!allergens.includes(cleaned)) {
      setAllergens((prev) => [...prev, cleaned]);
    }
    setCustomAllergen("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!city) {
      setError("Please select your delivery city.");
      return;
    }
    if (!diet) {
      setError("Please select your dietary preference.");
      return;
    }
    const parsedBudget = Number(budget);
    if (!Number.isInteger(parsedBudget) || parsedBudget <= 0) {
      setError("Please enter a valid positive whole-rupee budget.");
      return;
    }

    setSubmitting(true);
    try {
      await profileApi.update({
        city,
        address: address.trim() ? address.trim() : null,
        diet,
        allergens,
        defaultBudgetInr: parsedBudget,
      });
      router.replace("/chat");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save your preferences.");
    } finally {
      setSubmitting(false);
    }
  }

  const customTags = allergens.filter((a) => !SUPPORTED_ALLERGENS.some((s) => s.value === a));

  return (
    <div className="min-h-screen bg-[var(--tg-bg)] px-4 py-10 text-[var(--tg-ink)] sm:px-6">
      <div className="mx-auto max-w-[600px]">
        <div className="mb-8">
          <BrandLogo compact />
        </div>

        <div className="mb-7 space-y-1.5">
          <h1 className="text-[30px] font-semibold leading-[1.16] tracking-[-0.03em]">
            Let&apos;s get your food preferences right.
          </h1>
          <p className="text-[15px] leading-[1.5] text-[var(--tg-ink-secondary)]">
            Genie keeps every suggestion aligned with what you eat, avoid, and spend.
          </p>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-7 rounded-3xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-6 shadow-[var(--tg-shadow-md)] sm:p-8"
        >
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl bg-[var(--tg-danger-soft)] px-3.5 py-2.5 text-[13px] text-[var(--tg-danger)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {/* Location */}
          <div className="space-y-4">
            <div>
              <label htmlFor="onboard-city" className="mb-1.5 block text-[13.5px] font-semibold">
                Delivery city <span className="text-[var(--tg-accent)]">*</span>
              </label>
              <select
                id="onboard-city"
                required
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="h-[46px] w-full rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] px-4 text-[14.5px] focus:border-[var(--tg-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]/20"
              >
                <option value="">Select your city</option>
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="onboard-address" className="mb-1.5 block text-[13.5px] font-semibold">
                Delivery address{" "}
                <span className="font-normal text-[var(--tg-ink-secondary)]">(optional)</span>
              </label>
              <input
                id="onboard-address"
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Flat number, street, neighbourhood"
                className="h-[46px] w-full rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] px-4 text-[14.5px] placeholder:text-[var(--tg-ink-secondary)]/70 focus:border-[var(--tg-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]/20"
              />
              <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-[var(--tg-ink-secondary)]">
                <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Delivery times are estimated for your area.</span>
              </p>
            </div>
          </div>

          {/* Diet */}
          <fieldset>
            <legend className="mb-2.5 text-[13.5px] font-semibold">
              Dietary preference <span className="text-[var(--tg-accent)]">*</span>
            </legend>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {DIET_OPTIONS.map((opt) => {
                const selected = diet === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setDiet(opt.value)}
                    aria-pressed={selected}
                    className={`flex items-start gap-3 rounded-2xl border px-4 py-3.5 text-left transition duration-200 ${
                      selected
                        ? "border-[var(--tg-accent)] bg-[var(--tg-accent-soft)] shadow-[var(--tg-shadow-sm)]"
                        : "border-[var(--tg-border)] bg-[var(--tg-bg)] hover:border-[var(--tg-ink-secondary)]/40"
                    }`}
                  >
                    <span
                      className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition ${
                        selected
                          ? "bg-[var(--tg-accent)] text-white"
                          : "bg-[var(--tg-surface)] text-[var(--tg-ink-secondary)]"
                      }`}
                    >
                      {opt.icon}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-semibold text-[var(--tg-ink)]">
                        {opt.label}
                      </span>
                      <span className="block text-[12px] text-[var(--tg-ink-secondary)]">
                        {opt.desc}
                      </span>
                    </span>
                    {selected && (
                      <Check
                        className="mt-1 h-4 w-4 shrink-0 text-[var(--tg-accent)]"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </fieldset>

          {/* Allergens */}
          <div>
            <p className="mb-2.5 text-[13.5px] font-semibold">
              Allergens to avoid{" "}
              <span className="font-normal text-[var(--tg-ink-secondary)]">(select any)</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {SUPPORTED_ALLERGENS.map((item) => {
                const selected = allergens.includes(item.value);
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleAllergen(item.value)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-[13px] font-medium transition duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)] ${
                      selected
                        ? "border-[#b8370e] bg-[#c93b0f] text-white shadow-sm dark:border-[#ff8c66] dark:bg-[#e04615] dark:text-white"
                        : "border-[var(--tg-border)] bg-[var(--tg-bg)] text-[var(--tg-ink)] hover:border-[var(--tg-ink-secondary)]/50"
                    }`}
                  >
                    {selected && <Check className="h-3.5 w-3.5 stroke-[2.5]" aria-hidden="true" />}
                    {item.label}
                  </button>
                );
              })}
            </div>

            <div className="mt-3 flex gap-2">
              <input
                type="text"
                value={customAllergen}
                onChange={(e) => setCustomAllergen(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addCustomAllergen();
                  }
                }}
                placeholder="Other allergen (e.g. fish, sesame)"
                aria-label="Add custom allergen"
                className="h-10 flex-1 rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] px-3.5 text-[13.5px] placeholder:text-[var(--tg-ink-secondary)]/70 focus:border-[var(--tg-accent)] focus:outline-none"
              />
              <button
                type="button"
                onClick={addCustomAllergen}
                className="inline-flex h-10 items-center gap-1 rounded-xl border border-[var(--tg-border)] bg-[var(--tg-surface-muted)] px-3.5 text-[13px] font-medium transition hover:bg-[var(--tg-border)]/70"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add
              </button>
            </div>

            {customTags.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {customTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--tg-warning-soft)] px-3 py-1 text-[12px] font-medium text-[var(--tg-warning)]"
                  >
                    {tag}
                    <button
                      type="button"
                      onClick={() => toggleAllergen(tag)}
                      aria-label={`Remove ${tag}`}
                      className="rounded-full p-0.5 hover:bg-black/10"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <p className="mt-2.5 text-[12px] leading-[1.45] text-[var(--tg-ink-secondary)]">
              Restaurant allergen details may be incomplete for some dishes. Please double-check
              severe allergies directly with the restaurant.
            </p>
          </div>

          {/* Default Budget with presets */}
          <div>
            <label htmlFor="onboard-budget" className="mb-2 block text-[13.5px] font-semibold">
              Typical order budget (₹) <span className="text-[var(--tg-accent)]">*</span>
            </label>
            <div className="mb-2.5 flex flex-wrap gap-2">
              {BUDGET_PRESETS.map((preset) => {
                const active = Number(budget) === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setBudget(String(preset))}
                    className={`rounded-full border px-3.5 py-1.5 text-[13px] font-medium tabular-nums transition duration-200 ${
                      active
                        ? "border-[var(--tg-accent)] bg-[var(--tg-accent-soft)] text-[var(--tg-accent)]"
                        : "border-[var(--tg-border)] bg-[var(--tg-bg)] text-[var(--tg-ink)] hover:border-[var(--tg-ink-secondary)]/45"
                    }`}
                  >
                    ₹{preset.toLocaleString("en-IN")}
                  </button>
                );
              })}
            </div>
            <input
              id="onboard-budget"
              type="number"
              min={1}
              step={1}
              required
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              className="h-[46px] w-full rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] px-4 text-[14.5px] tabular-nums focus:border-[var(--tg-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]/20"
            />
            <p className="mt-1.5 text-[12px] text-[var(--tg-ink-secondary)]">
              We&apos;ll always ask before placing an order above this amount.
            </p>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--tg-accent)] px-4 text-[15px] font-semibold text-white transition duration-200 hover:bg-[var(--tg-accent-hover)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {submitting ? "Saving preferences…" : "Save & start ordering"}
          </button>
        </form>
      </div>
    </div>
  );
}

export default function OnboardingPage() {
  return (
    <AuthGate requireCompleteProfile={false}>
      {({ profile }) => <OnboardingForm initialProfile={profile} />}
    </AuthGate>
  );
}
