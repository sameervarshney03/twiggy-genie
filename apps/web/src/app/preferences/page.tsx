"use client";

import React, { useEffect, useState } from "react";
import { AlertCircle, Check, Loader2, Moon, Plus, Sun, X } from "lucide-react";
import { ApiError, conversationsApi, profileApi } from "@/lib/api";
import { AppShell } from "@/components/app-shell";
import { AuthGate } from "@/components/auth-gate";
import { useTheme } from "@/components/theme-provider";
import type { ConversationSummaryDto, UserDiet, UserProfile } from "@/lib/types";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;

const DIET_OPTIONS: Array<{ value: UserDiet; label: string }> = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-vegetarian" },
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

function PreferencesContent({
  userName,
  initialProfile,
}: {
  userName: string;
  initialProfile: UserProfile;
}) {
  const { theme, setTheme } = useTheme();
  const [conversations, setConversations] = useState<ConversationSummaryDto[]>([]);
  const [profile, setProfile] = useState<UserProfile>(initialProfile);
  const [city, setCity] = useState<string>(initialProfile.city);
  const [address, setAddress] = useState(initialProfile.address ?? "");
  const [diet, setDiet] = useState<UserDiet>(initialProfile.diet);
  const [allergens, setAllergens] = useState<string[]>(initialProfile.allergens ?? []);
  const [customAllergen, setCustomAllergen] = useState("");
  const [budget, setBudget] = useState(String(initialProfile.defaultBudgetInr));
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    conversationsApi
      .list(30, 0)
      .then((res) => setConversations(res.conversations))
      .catch(() => {});
  }, []);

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

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSavedMsg(null);
    const parsedBudget = Number(budget);
    if (!Number.isInteger(parsedBudget) || parsedBudget <= 0) {
      setError("Please enter a valid positive integer budget in INR.");
      return;
    }

    setSaving(true);
    try {
      const updated = await profileApi.update({
        city,
        address: address.trim() ? address.trim() : null,
        diet,
        allergens,
        defaultBudgetInr: parsedBudget,
      });
      if (updated.profile) {
        setProfile(updated.profile);
        setAllergens(updated.profile.allergens);
      }
      setSavedMsg("Preferences saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to save preferences.");
    } finally {
      setSaving(false);
    }
  }

  async function handleArchive(id: string) {
    await conversationsApi.archive(id);
    setConversations((prev) => prev.filter((c) => c.id !== id));
  }

  const customTags = allergens.filter((a) => !SUPPORTED_ALLERGENS.some((s) => s.value === a));

  return (
    <AppShell
      userName={userName}
      profile={profile}
      conversations={conversations}
      pageTitle="Preferences"
      onArchiveConversation={handleArchive}
    >
      <div className="tg-scroll flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6">
          <h1 className="text-[24px] font-semibold tracking-[-0.02em]">Preferences</h1>
          <p className="mt-1 text-[14px] text-[var(--tg-ink-secondary)]">
            These defaults are applied automatically to every search, cart, and order preview.
          </p>

          <form
            onSubmit={(e) => void handleSave(e)}
            className="mt-6 space-y-5 rounded-2xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-6 shadow-[var(--tg-shadow-sm)]"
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
            {savedMsg && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-xl bg-[var(--tg-success-soft)] px-3.5 py-2.5 text-[13px] text-[var(--tg-success)]"
              >
                <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{savedMsg}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="pref-city" className="mb-1.5 block text-[13px] font-semibold">
                  Delivery city
                </label>
                <select
                  id="pref-city"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="h-10 w-full rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] px-3 text-[14px] focus:border-[var(--tg-accent)] focus:outline-none"
                >
                  {CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="pref-budget" className="mb-1.5 block text-[13px] font-semibold">
                  Default budget (₹)
                </label>
                <input
                  id="pref-budget"
                  type="number"
                  min={1}
                  step={1}
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  className="h-10 w-full rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] px-3 text-[14px] tabular-nums focus:border-[var(--tg-accent)] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="pref-address" className="mb-1.5 block text-[13px] font-semibold">
                Delivery address
              </label>
              <input
                id="pref-address"
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="House/flat number, street, area"
                className="h-10 w-full rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] px-3 text-[14px] focus:border-[var(--tg-accent)] focus:outline-none"
              />
            </div>

            <div>
              <p className="mb-2 text-[13px] font-semibold">Dietary preference</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {DIET_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={diet === opt.value}
                    onClick={() => setDiet(opt.value)}
                    className={`rounded-xl border px-3 py-2 text-[13px] font-medium transition ${
                      diet === opt.value
                        ? "border-[var(--tg-accent)] bg-[var(--tg-accent-soft)] text-[var(--tg-accent)]"
                        : "border-[var(--tg-border)] bg-[var(--tg-bg)] text-[var(--tg-ink)] hover:border-[var(--tg-ink-secondary)]/40"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="mb-2 text-[13px] font-semibold">Allergens to avoid</p>
              <div className="flex flex-wrap gap-2">
                {SUPPORTED_ALLERGENS.map((item) => {
                  const selected = allergens.includes(item.value);
                  return (
                    <button
                      key={item.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleAllergen(item.value)}
                      className={`rounded-full border px-3 py-1 text-[12.5px] font-medium transition ${
                        selected
                          ? "border-[var(--tg-accent)] bg-[var(--tg-accent)] text-white"
                          : "border-[var(--tg-border)] bg-[var(--tg-bg)] text-[var(--tg-ink)]"
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <div className="mt-2.5 flex gap-2">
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
                  placeholder="Add other allergen (e.g. fish)"
                  className="h-9 flex-1 rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] px-3 text-[13px] focus:border-[var(--tg-accent)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={addCustomAllergen}
                  className="inline-flex h-9 items-center gap-1 rounded-xl border border-[var(--tg-border)] bg-[var(--tg-surface-muted)] px-3 text-[13px] font-medium"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add
                </button>
              </div>
              {customTags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {customTags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--tg-warning-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--tg-warning)]"
                    >
                      {tag}
                      <button
                        type="button"
                        onClick={() => toggleAllergen(tag)}
                        aria-label={`Remove ${tag}`}
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <p className="mt-2 text-[12px] text-[var(--tg-ink-secondary)]">
                Raw catalogue allergen metadata may be incomplete. Verify severe allergies directly
                with the restaurant.
              </p>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex h-10 items-center gap-2 rounded-full bg-[var(--tg-accent)] px-5 text-[13.5px] font-semibold text-white transition hover:bg-[var(--tg-accent-hover)] disabled:opacity-60"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {saving ? "Saving…" : "Save preferences"}
              </button>
            </div>
          </form>

          {/* Appearance card */}
          <section className="mt-5 rounded-2xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-5 shadow-[var(--tg-shadow-sm)]">
            <h2 className="text-[15px] font-semibold">Appearance</h2>
            <p className="mt-0.5 text-[13px] text-[var(--tg-ink-secondary)]">
              Choose your preferred theme for Twiggy Genie.
            </p>
            <div className="mt-3 inline-flex rounded-xl border border-[var(--tg-border)] bg-[var(--tg-bg)] p-1">
              <button
                type="button"
                onClick={() => setTheme("light")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition ${
                  theme === "light"
                    ? "bg-[var(--tg-surface)] text-[var(--tg-ink)] shadow-sm"
                    : "text-[var(--tg-ink-secondary)]"
                }`}
              >
                <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                Light
              </button>
              <button
                type="button"
                onClick={() => setTheme("dark")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition ${
                  theme === "dark"
                    ? "bg-[var(--tg-surface)] text-[var(--tg-ink)] shadow-sm"
                    : "text-[var(--tg-ink-secondary)]"
                }`}
              >
                <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                Dark
              </button>
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  );
}

export default function PreferencesPage() {
  return (
    <AuthGate requireCompleteProfile>
      {({ session, profile }) => (
        <PreferencesContent userName={session.user.name} initialProfile={profile!} />
      )}
    </AuthGate>
  );
}
