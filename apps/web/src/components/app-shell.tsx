"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  ChevronLeft,
  ChevronUp,
  LogOut,
  MapPin,
  Menu,
  MessageSquarePlus,
  Moon,
  Package,
  PanelLeft,
  ShoppingBag,
  SlidersHorizontal,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { authApi } from "@/lib/api";
import type { ConversationSummaryDto, UserProfile } from "@/lib/types";
import { BrandLogo } from "./brand-logo";
import { useTheme } from "./theme-provider";
import { formatDietLabel, formatInr, formatRelativeDateGroup } from "./ui-helpers";

interface AppShellProps {
  userName: string;
  profile: UserProfile | null;
  conversations: ConversationSummaryDto[];
  activeConversationId?: string;
  pageTitle?: string;
  onNewChat?: () => void;
  onArchiveConversation?: (id: string) => Promise<void>;
  cartItemCount?: number;
  cartTotalInr?: number;
  cartPanel?: React.ReactNode;
  /** Desktop visibility of the right cart column (hidden when empty unless user opens it). */
  showDesktopCart?: boolean;
  onToggleDesktopCart?: () => void;
  cartOpenMobile?: boolean;
  onCartOpenMobileChange?: (open: boolean) => void;
  children: React.ReactNode;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "TG";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

export function AppShell({
  userName,
  profile,
  conversations,
  activeConversationId,
  pageTitle,
  onNewChat,
  onArchiveConversation,
  cartItemCount = 0,
  cartTotalInr = 0,
  cartPanel,
  showDesktopCart = false,
  onToggleDesktopCart,
  cartOpenMobile: controlledCartOpen,
  onCartOpenMobileChange,
  children,
}: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();
  const [sidebarOpenDesktop, setSidebarOpenDesktop] = useState(true);
  const [sidebarOpenMobile, setSidebarOpenMobile] = useState(false);
  const [internalCartOpen, setInternalCartOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  const cartOpenMobile = controlledCartOpen ?? internalCartOpen;
  const setCartOpenMobile = onCartOpenMobileChange ?? setInternalCartOpen;

  useEffect(() => {
    if (!accountMenuOpen) return;
    function handleOutside(e: MouseEvent) {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") setAccountMenuOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [accountMenuOpen]);

  const groupedConversations = useMemo(() => {
    const groups = new Map<string, ConversationSummaryDto[]>();
    const order = ["Today", "Yesterday", "Past 7 days", "Earlier"];
    for (const conv of conversations) {
      const label = formatRelativeDateGroup(conv.lastMessageAt ?? conv.updatedAt);
      const list = groups.get(label) ?? [];
      list.push(conv);
      groups.set(label, list);
    }
    return order
      .filter((label) => (groups.get(label)?.length ?? 0) > 0)
      .map((label) => ({ label, items: groups.get(label)! }));
  }, [conversations]);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await authApi.signOut();
    } catch {
      // Redirect even if session already expired.
    } finally {
      router.replace("/");
    }
  }

  function handleNewChatClick() {
    setSidebarOpenMobile(false);
    if (onNewChat) {
      onNewChat();
    } else {
      router.push("/chat");
    }
  }

  async function handleArchive(id: string) {
    if (!onArchiveConversation) return;
    setArchivingId(id);
    try {
      await onArchiveConversation(id);
    } finally {
      setArchivingId(null);
    }
  }

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[var(--tg-surface)]">
      <div className="flex items-center justify-between px-4 py-4">
        <Link href="/chat" onClick={() => setSidebarOpenMobile(false)}>
          <BrandLogo compact />
        </Link>
        <button
          type="button"
          onClick={() => setSidebarOpenDesktop(false)}
          aria-label="Collapse sidebar"
          className="hidden h-8 w-8 items-center justify-center rounded-lg text-[var(--tg-ink-secondary)] transition duration-200 hover:bg-[var(--tg-surface-muted)] hover:text-[var(--tg-ink)] lg:inline-flex"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => setSidebarOpenMobile(false)}
          aria-label="Close navigation menu"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--tg-ink-secondary)] transition hover:bg-[var(--tg-surface-muted)] lg:hidden"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="px-3 pb-3">
        <button
          type="button"
          onClick={handleNewChatClick}
          className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[var(--tg-accent)] px-3.5 text-[13.5px] font-semibold text-white transition duration-200 hover:bg-[var(--tg-accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)] focus-visible:ring-offset-2"
        >
          <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
          New chat
        </button>
      </div>

      <nav aria-label="Primary navigation" className="space-y-0.5 px-3 pb-4">
        <Link
          href="/orders"
          onClick={() => setSidebarOpenMobile(false)}
          className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13.5px] font-medium transition duration-200 ${
            pathname.startsWith("/orders")
              ? "bg-[var(--tg-accent-soft)] text-[var(--tg-accent)]"
              : "text-[var(--tg-ink-secondary)] hover:bg-[var(--tg-surface-muted)] hover:text-[var(--tg-ink)]"
          }`}
        >
          <Package className="h-4 w-4 shrink-0" aria-hidden="true" />
          Order history
        </Link>
        <Link
          href="/preferences"
          onClick={() => setSidebarOpenMobile(false)}
          className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13.5px] font-medium transition duration-200 ${
            pathname.startsWith("/preferences")
              ? "bg-[var(--tg-accent-soft)] text-[var(--tg-accent)]"
              : "text-[var(--tg-ink-secondary)] hover:bg-[var(--tg-surface-muted)] hover:text-[var(--tg-ink)]"
          }`}
        >
          <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
          Preferences
        </Link>
      </nav>

      <div className="tg-scroll flex-1 overflow-y-auto px-3 py-1">
        <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--tg-ink-secondary)]/80">
          Recent chats
        </p>
        {groupedConversations.length === 0 ? (
          <p className="px-3 text-[12.5px] text-[var(--tg-ink-secondary)]">No conversations yet.</p>
        ) : (
          <div className="space-y-4">
            {groupedConversations.map((group) => (
              <div key={group.label}>
                <p className="mb-1 px-3 text-[11px] font-medium text-[var(--tg-ink-secondary)]/80">
                  {group.label}
                </p>
                <ul className="space-y-0.5">
                  {group.items.map((conv) => {
                    const isActive = conv.id === activeConversationId;
                    return (
                      <li
                        key={conv.id}
                        className={`group flex items-center justify-between gap-1 rounded-xl px-3 py-2 transition duration-200 ${
                          isActive
                            ? "bg-[var(--tg-accent-soft)] text-[var(--tg-ink)]"
                            : "text-[var(--tg-ink-secondary)] hover:bg-[var(--tg-surface-muted)] hover:text-[var(--tg-ink)]"
                        }`}
                      >
                        <Link
                          href={`/chat/${conv.id}`}
                          onClick={() => setSidebarOpenMobile(false)}
                          className="min-w-0 flex-1 truncate text-[13px] font-medium"
                          title={conv.title}
                        >
                          {conv.title}
                        </Link>
                        {onArchiveConversation && (
                          <button
                            type="button"
                            disabled={archivingId === conv.id}
                            onClick={() => void handleArchive(conv.id)}
                            aria-label={`Archive conversation ${conv.title}`}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--tg-ink-secondary)] opacity-70 transition hover:bg-[var(--tg-danger-soft)] hover:text-[var(--tg-danger)] hover:opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Clean account section with initials avatar + popover menu */}
      <div ref={accountMenuRef} className="relative p-3">
        <AnimatePresence>
          {accountMenuOpen && (
            <motion.div
              role="menu"
              aria-label="Account menu"
              initial={{ opacity: 0, y: 6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.98 }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              className="absolute bottom-[74px] left-3 right-3 z-20 overflow-hidden rounded-2xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-1.5 shadow-[var(--tg-shadow-md)]"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  toggleTheme();
                }}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium text-[var(--tg-ink)] transition hover:bg-[var(--tg-surface-muted)]"
              >
                {theme === "dark" ? (
                  <Sun className="h-4 w-4 text-[var(--tg-ink-secondary)]" aria-hidden="true" />
                ) : (
                  <Moon className="h-4 w-4 text-[var(--tg-ink-secondary)]" aria-hidden="true" />
                )}
                <span>{theme === "dark" ? "Light theme" : "Dark theme"}</span>
              </button>
              <Link
                href="/preferences"
                role="menuitem"
                onClick={() => {
                  setAccountMenuOpen(false);
                  setSidebarOpenMobile(false);
                }}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium text-[var(--tg-ink)] transition hover:bg-[var(--tg-surface-muted)]"
              >
                <SlidersHorizontal
                  className="h-4 w-4 text-[var(--tg-ink-secondary)]"
                  aria-hidden="true"
                />
                <span>Preferences</span>
              </Link>
              <button
                type="button"
                role="menuitem"
                disabled={loggingOut}
                onClick={() => void handleLogout()}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium text-[var(--tg-danger)] transition hover:bg-[var(--tg-danger-soft)] disabled:opacity-50"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>{loggingOut ? "Signing out…" : "Log out"}</span>
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        <button
          type="button"
          onClick={() => setAccountMenuOpen((o) => !o)}
          aria-expanded={accountMenuOpen}
          aria-haspopup="menu"
          className="flex w-full items-center gap-2.5 rounded-2xl bg-[var(--tg-surface-muted)]/85 px-3 py-2.5 text-left transition duration-200 hover:bg-[var(--tg-surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)]"
        >
          <span
            aria-hidden="true"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--tg-accent-soft)] text-[12.5px] font-semibold text-[var(--tg-accent)]"
          >
            {getInitials(userName)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13.5px] font-semibold text-[var(--tg-ink)]">{userName}</p>
            <p className="truncate text-[11.5px] text-[var(--tg-ink-secondary)]">
              {profile?.diet ? formatDietLabel(profile.diet) : "Account"}
            </p>
          </div>
          <ChevronUp
            className={`h-4 w-4 shrink-0 text-[var(--tg-ink-secondary)] transition-transform duration-200 ${
              accountMenuOpen ? "" : "rotate-180"
            }`}
            aria-hidden="true"
          />
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[var(--tg-bg)] text-[var(--tg-ink)]">
      {/* Desktop collapsible sidebar */}
      <aside
        className={`hidden shrink-0 border-r border-[var(--tg-border)] transition-[width] duration-300 ease-out lg:block ${
          sidebarOpenDesktop ? "w-[252px]" : "w-0 overflow-hidden border-r-0"
        }`}
      >
        <div className="h-full w-[252px]">{sidebarContent}</div>
      </aside>

      {/* Mobile slide-over sidebar */}
      <AnimatePresence>
        {sidebarOpenMobile && (
          <div className="fixed inset-0 z-50 flex lg:hidden">
            <motion.button
              type="button"
              aria-label="Close navigation menu"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setSidebarOpenMobile(false)}
              className="fixed inset-0 bg-black/45"
            />
            <motion.aside
              initial={{ x: -280 }}
              animate={{ x: 0 }}
              exit={{ x: -280 }}
              transition={{ duration: 0.3, ease: "easeOut" }}
              className="relative z-10 h-full w-[268px] border-r border-[var(--tg-border)] shadow-xl"
            >
              {sidebarContent}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* Center region */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 px-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSidebarOpenMobile(true)}
              aria-label="Open navigation menu"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--tg-ink-secondary)] transition hover:bg-[var(--tg-surface-muted)] hover:text-[var(--tg-ink)] lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            {!sidebarOpenDesktop && (
              <button
                type="button"
                onClick={() => setSidebarOpenDesktop(true)}
                aria-label="Expand sidebar"
                className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--tg-ink-secondary)] transition hover:bg-[var(--tg-surface-muted)] hover:text-[var(--tg-ink)] lg:inline-flex"
              >
                <PanelLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            <div className="min-w-0">
              {pageTitle && pageTitle !== "New chat" && (
                <p className="truncate text-[14.5px] font-semibold text-[var(--tg-ink)]">
                  {pageTitle}
                </p>
              )}
              {profile?.city && (
                <p className="flex items-center gap-1 truncate text-[12px] text-[var(--tg-ink-secondary)]">
                  <MapPin
                    className="h-3.5 w-3.5 shrink-0 text-[var(--tg-accent)]"
                    aria-hidden="true"
                  />
                  <span>{profile.city}</span>
                  {profile.defaultBudgetInr ? (
                    <span> · {formatInr(profile.defaultBudgetInr)} budget</span>
                  ) : null}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-[var(--tg-border)] bg-[var(--tg-surface)] text-[var(--tg-ink-secondary)] transition duration-200 hover:text-[var(--tg-ink)]"
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            {cartPanel && (
              <>
                {/* Desktop cart toggle (xl+) */}
                <button
                  type="button"
                  onClick={() =>
                    onToggleDesktopCart ? onToggleDesktopCart() : setCartOpenMobile(true)
                  }
                  aria-label={showDesktopCart ? "Hide cart" : "Open cart"}
                  className="hidden h-9 items-center gap-1.5 rounded-full border border-[var(--tg-border)] bg-[var(--tg-surface)] px-3.5 text-[13px] font-medium text-[var(--tg-ink)] shadow-[var(--tg-shadow-sm)] transition duration-200 hover:border-[var(--tg-accent)]/50 xl:inline-flex"
                >
                  <ShoppingBag className="h-4 w-4 text-[var(--tg-accent)]" aria-hidden="true" />
                  <span className="tabular-nums">{cartItemCount}</span>
                  {cartItemCount > 0 && (
                    <span className="text-[var(--tg-ink-secondary)]">
                      · {formatInr(cartTotalInr)}
                    </span>
                  )}
                </button>

                {/* Tablet/mobile cart toggle (< xl) */}
                <button
                  type="button"
                  onClick={() => setCartOpenMobile(true)}
                  aria-label="Open cart"
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--tg-border)] bg-[var(--tg-surface)] px-3 text-[13px] font-medium text-[var(--tg-ink)] shadow-[var(--tg-shadow-sm)] transition duration-200 hover:border-[var(--tg-accent)]/50 xl:hidden"
                >
                  <ShoppingBag className="h-4 w-4 text-[var(--tg-accent)]" aria-hidden="true" />
                  <span className="tabular-nums">{cartItemCount}</span>
                  {cartItemCount > 0 && (
                    <span className="hidden text-[var(--tg-ink-secondary)] sm:inline">
                      · {formatInr(cartTotalInr)}
                    </span>
                  )}
                </button>
              </>
            )}
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      </div>

      {/* Desktop cart panel — shown only when active/opened (smooth slide transition) */}
      <AnimatePresence initial={false}>
        {cartPanel && showDesktopCart && (
          <motion.aside
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 336, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ duration: 0.3, ease: "easeOut" }}
            className="hidden shrink-0 overflow-hidden border-l border-[var(--tg-border)] xl:block"
          >
            <div className="h-full w-[336px]">{cartPanel}</div>
          </motion.aside>
        )}
      </AnimatePresence>

      {/* Tablet / mobile cart bottom sheet (< xl) */}
      <AnimatePresence>
        {cartPanel && cartOpenMobile && (
          <div className="fixed inset-0 z-50 flex flex-col justify-end xl:hidden">
            <motion.button
              type="button"
              aria-label="Close cart"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setCartOpenMobile(false)}
              className="fixed inset-0 bg-black/45"
            />
            <motion.div
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ duration: 0.32, ease: "easeOut" }}
              className="relative z-10 flex max-h-[85dvh] flex-col overflow-hidden rounded-t-3xl border-t border-[var(--tg-border)] bg-[var(--tg-surface)] shadow-2xl"
            >
              <div className="flex items-center justify-center pt-2.5">
                <span className="h-1 w-10 rounded-full bg-[var(--tg-border)]" aria-hidden="true" />
              </div>
              <button
                type="button"
                onClick={() => setCartOpenMobile(false)}
                aria-label="Close cart panel"
                className="absolute right-4 top-3.5 inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--tg-ink-secondary)] hover:bg-[var(--tg-surface-muted)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
              <div className="min-h-0 flex-1 overflow-hidden">{cartPanel}</div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
