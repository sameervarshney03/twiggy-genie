"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "motion/react";
import {
  AlertCircle,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Clock,
  Flame,
  Leaf,
  Loader2,
  ShoppingBag,
  Sparkles,
  Square,
  UtensilsCrossed,
} from "lucide-react";
import { ApiError, cartApi, conversationsApi } from "@/lib/api";
import { streamAgentChat } from "@/lib/sse";
import type {
  CartDto,
  ChatMessageView,
  ConversationMessageDto,
  ConversationSummaryDto,
  PublicPendingApprovalSummary,
  RecommendationItem,
  ToolTraceItem,
  UserProfile,
} from "@/lib/types";
import { AppShell } from "./app-shell";
import { ApprovalCard } from "./approval-card";
import { CartPanel } from "./cart-panel";
import { RecommendationCard } from "./recommendation-card";
import { ToolTrace } from "./tool-trace";
import { SafeMessageText, formatInr } from "./ui-helpers";

const CATEGORY_TILES = [
  {
    label: "South Indian",
    image: "/images/dosa.jpg",
    prompt: "South Indian favourites",
  },
  {
    label: "Biryani",
    image: "/images/biryani.jpg",
    prompt: "Biryani options",
  },
  {
    label: "North Indian",
    image: "/images/paneer-butter-masala.jpg",
    prompt: "Paneer curry options",
  },
  {
    label: "Street Food",
    image: "/images/pav-bhaji.jpg",
    prompt: "Pav bhaji and street food",
  },
] as const;

function buildSuggestions(profile: UserProfile) {
  const budgetCap = profile.defaultBudgetInr >= 300 ? 300 : profile.defaultBudgetInr;
  const items: Array<{ label: string; prompt: string; icon: React.ReactNode }> = [
    {
      label: `Spicy food under ₹${budgetCap}`,
      prompt: `Spicy food under ₹${budgetCap}`,
      icon: <Flame className="h-3.5 w-3.5 text-[var(--tg-accent)]" aria-hidden="true" />,
    },
    {
      label: "Ready in 30 minutes",
      prompt: "Food ready in 30 minutes",
      icon: <Clock className="h-3.5 w-3.5 text-[var(--tg-ink-secondary)]" aria-hidden="true" />,
    },
    {
      label: "Something light",
      prompt: "Something light for lunch",
      icon: <Leaf className="h-3.5 w-3.5 text-[var(--tg-success)]" aria-hidden="true" />,
    },
    {
      label: "Kuch chatpata",
      prompt: "Kuch chatpata dikhao",
      icon: <Sparkles className="h-3.5 w-3.5 text-[var(--tg-accent)]" aria-hidden="true" />,
    },
  ];

  if (profile.diet === "veg" || profile.diet === "jain") {
    items.push({
      label: "Jain-friendly dinner",
      prompt: "Jain-friendly dinner",
      icon: (
        <UtensilsCrossed
          className="h-3.5 w-3.5 text-[var(--tg-ink-secondary)]"
          aria-hidden="true"
        />
      ),
    });
  }
  return items;
}

function hydrateMessages(rows: ConversationMessageDto[]): ChatMessageView[] {
  return rows.map((row) => {
    const meta = row.metadata ?? {};
    const recommendations = Array.isArray(meta.recommendations)
      ? (meta.recommendations as RecommendationItem[])
      : undefined;
    const trace = Array.isArray(meta.trace) ? (meta.trace as ToolTraceItem[]) : undefined;
    const status = typeof meta.status === "string" ? meta.status : undefined;
    const fallbackUsed =
      status === "recovered_with_results" ||
      status === "recovered_after_model_error" ||
      meta.fallbackUsed === true ||
      (meta.usage as { fallbackUsed?: boolean } | undefined)?.fallbackUsed === true;

    return {
      id: row.id,
      role: row.role,
      content: row.content,
      status,
      recommendations,
      trace,
      createdAt: row.createdAt,
      fallbackUsed,
    };
  });
}

function makeClientMessageId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function extractFirstName(fullName: string): string {
  const first = fullName.trim().split(/\s+/)[0];
  return first || "there";
}

interface ChatWorkspaceProps {
  userName: string;
  profile: UserProfile;
  initialConversationId?: string;
}

export function ChatWorkspace({ userName, profile, initialConversationId }: ChatWorkspaceProps) {
  const router = useRouter();
  const [conversations, setConversations] = useState<ConversationSummaryDto[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>(initialConversationId);
  const [conversationTitle, setConversationTitle] = useState<string>("New chat");
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [pendingApproval, setPendingApproval] = useState<PublicPendingApprovalSummary | null>(null);
  const [lastOrderId, setLastOrderId] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(Boolean(initialConversationId));
  const [historyError, setHistoryError] = useState<string | null>(null);

  const [cart, setCart] = useState<CartDto | null>(null);
  const [cartLoading, setCartLoading] = useState(true);
  const [cartError, setCartError] = useState<string | null>(null);
  const [mutatingDishId, setMutatingDishId] = useState<string | null>(null);
  const [clearingCart, setClearingCart] = useState(false);
  const [cartOpenMobile, setCartOpenMobile] = useState(false);
  const [desktopCartPinned, setDesktopCartPinned] = useState<boolean | null>(null);

  const [composerText, setComposerText] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [agentStatus, setAgentStatus] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [reviewingCart, setReviewingCart] = useState(false);

  const activeStreamRef = useRef<AbortController | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const shouldAutoScrollRef = useRef(true);

  const firstName = extractFirstName(userName);
  const suggestions = useMemo(() => buildSuggestions(profile), [profile]);

  const cartQtyByDishId = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of cart?.items ?? []) {
      map.set(line.dishId, line.quantity);
    }
    return map;
  }, [cart]);

  // Desktop cart shows automatically when items exist or checkout requires review; hidden when empty unless user opens it.
  const showDesktopCart =
    desktopCartPinned !== null
      ? desktopCartPinned
      : Boolean((cart?.itemCount ?? 0) > 0 || pendingApproval);

  const refreshConversations = useCallback(async () => {
    try {
      const res = await conversationsApi.list(30, 0);
      setConversations(res.conversations);
    } catch {
      // Keep existing sidebar items on transient errors.
    }
  }, []);

  const refreshCart = useCallback(async () => {
    try {
      const next = await cartApi.get();
      setCart(next);
      setCartError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/");
      }
    } finally {
      setCartLoading(false);
    }
  }, [router]);

  const refreshConversationMeta = useCallback(async (id: string) => {
    try {
      const summary = await conversationsApi.get(id);
      setConversationTitle(summary.title);
      setPendingApproval(summary.pendingApproval ?? null);
      if (summary.lastOrderId) {
        setLastOrderId(summary.lastOrderId);
      }
    } catch {
      // Ignore transient refresh failures.
    }
  }, []);

  useEffect(() => {
    void refreshConversations();
    void refreshCart();
  }, [refreshConversations, refreshCart]);

  useEffect(() => {
    setConversationId(initialConversationId);
    if (!initialConversationId) {
      setMessages([]);
      setConversationTitle("New chat");
      setPendingApproval(null);
      setLastOrderId(null);
      setHistoryError(null);
      setLoadingHistory(false);
      return;
    }

    let cancelled = false;
    setLoadingHistory(true);
    setHistoryError(null);

    Promise.all([
      conversationsApi.get(initialConversationId),
      conversationsApi.messages(initialConversationId, 100, 0),
    ])
      .then(([summary, msgRes]) => {
        if (cancelled) return;
        setConversationTitle(summary.title);
        setPendingApproval(summary.pendingApproval ?? null);
        setLastOrderId(summary.lastOrderId);
        setMessages(hydrateMessages(msgRes.messages));
        shouldAutoScrollRef.current = true;
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          router.replace("/");
          return;
        }
        setHistoryError(
          err instanceof ApiError ? err.message : "This conversation could not be loaded.",
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false);
      });

    return () => {
      cancelled = true;
      activeStreamRef.current?.abort();
    };
  }, [initialConversationId, router]);

  useEffect(() => {
    return () => {
      activeStreamRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!shouldAutoScrollRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, isStreaming, pendingApproval, lastOrderId]);

  function handleScroll() {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom < 120;
  }

  function handleNewChat() {
    activeStreamRef.current?.abort();
    setIsStreaming(false);
    setAgentStatus(null);
    setBannerError(null);
    setPendingApproval(null);
    setLastOrderId(null);
    setMessages([]);
    setConversationId(undefined);
    setConversationTitle("New chat");
    setDesktopCartPinned(null);
    router.push("/chat");
  }

  async function handleArchiveConversation(id: string) {
    try {
      await conversationsApi.archive(id);
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (id === conversationId) {
        handleNewChat();
      }
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : "Could not archive conversation.");
    }
  }

  async function sendMessage(
    rawText: string,
    opts?: { fromApproval?: boolean; fromReview?: boolean },
  ) {
    const text = rawText.trim();
    if (!text || isStreaming) return;

    setBannerError(null);
    setCartError(null);
    if (opts?.fromApproval) setApprovalBusy(true);
    if (opts?.fromReview) setReviewingCart(true);

    const clientMessageId = makeClientMessageId();
    const userMsgId = `local-user-${clientMessageId}`;
    const assistantMsgId = `local-assistant-${clientMessageId}`;
    const nowIso = new Date().toISOString();

    shouldAutoScrollRef.current = true;
    setComposerText("");
    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: text, createdAt: nowIso },
      {
        id: assistantMsgId,
        role: "assistant",
        content: "",
        recommendations: [],
        trace: [],
        createdAt: nowIso,
        isStreaming: true,
      },
    ]);

    const controller = new AbortController();
    activeStreamRef.current?.abort();
    activeStreamRef.current = controller;
    setIsStreaming(true);
    setAgentStatus("Thinking…");

    let discoveredConvId = conversationId;
    let shouldRefreshCart = false;

    const patchAssistant = (updater: (m: ChatMessageView) => ChatMessageView) => {
      setMessages((prev) => prev.map((m) => (m.id === assistantMsgId ? updater(m) : m)));
    };

    try {
      await streamAgentChat({
        message: text,
        conversationId,
        clientMessageId,
        signal: controller.signal,
        onEvent: (evt) => {
          const payload = evt.payload ?? {};
          switch (evt.event) {
            case "conversation_started": {
              if (!discoveredConvId && evt.conversationId) {
                discoveredConvId = evt.conversationId;
                setConversationId(evt.conversationId);
                window.history.replaceState(null, "", `/chat/${evt.conversationId}`);
              }
              break;
            }
            case "agent_status": {
              if (typeof payload.stage === "string") {
                setAgentStatus(
                  payload.stage === "searching"
                    ? "Searching restaurants…"
                    : payload.stage === "responding"
                      ? "Writing response…"
                      : "Thinking…",
                );
              }
              break;
            }
            case "tool_started": {
              const tool = typeof payload.tool === "string" ? payload.tool : undefined;
              setAgentStatus(
                tool === "search_restaurants"
                  ? "Searching safe options…"
                  : tool === "get_menu"
                    ? "Checking menu…"
                    : tool === "add_to_cart"
                      ? "Updating your cart…"
                      : tool === "preview_order"
                        ? "Preparing order preview…"
                        : tool === "place_order"
                          ? "Placing your order…"
                          : "Working…",
              );
              break;
            }
            case "tool_completed":
            case "tool_failed": {
              const tool = typeof payload.tool === "string" ? payload.tool : undefined;
              const durationMs =
                typeof payload.durationMs === "number" ? payload.durationMs : undefined;
              const summary =
                typeof payload.summary === "string"
                  ? payload.summary
                  : evt.event === "tool_failed"
                    ? "Tool call could not complete."
                    : "Completed.";
              const traceItem: ToolTraceItem = {
                event: evt.event,
                tool,
                status: evt.event === "tool_failed" ? "failed" : "completed",
                durationMs,
                summary,
                timestamp: evt.timestamp,
              };
              patchAssistant((m) => ({
                ...m,
                trace: [...(m.trace ?? []), traceItem],
              }));
              break;
            }
            case "recommendations": {
              const items = Array.isArray(payload.items)
                ? (payload.items as RecommendationItem[])
                : Array.isArray(payload.recommendations)
                  ? (payload.recommendations as RecommendationItem[])
                  : [];
              if (items.length > 0) {
                patchAssistant((m) => ({ ...m, recommendations: items }));
              }
              break;
            }
            case "text_delta": {
              const delta = typeof payload.delta === "string" ? payload.delta : "";
              if (delta) {
                patchAssistant((m) => ({ ...m, content: m.content + delta }));
              }
              break;
            }
            case "cart_updated": {
              shouldRefreshCart = true;
              void refreshCart();
              break;
            }
            case "approval_required": {
              shouldRefreshCart = true;
              setDesktopCartPinned(true);
              if (typeof payload.round === "number" && typeof payload.totalInr === "number") {
                setPendingApproval({
                  round: payload.round === 2 ? 2 : 1,
                  totalInr: payload.totalInr,
                  expiresAt:
                    typeof payload.expiresAt === "string"
                      ? payload.expiresAt
                      : new Date(Date.now() + 10 * 60 * 1000).toISOString(),
                  cartVersion:
                    typeof payload.cartVersion === "number"
                      ? payload.cartVersion
                      : (cart?.cartVersion ?? 1),
                  requiresHighValueConfirmation: Boolean(payload.requiresHighValueConfirmation),
                  requiresDefaultBudgetConfirmation: Boolean(
                    payload.requiresDefaultBudgetConfirmation,
                  ),
                  reasons: Array.isArray(payload.reasons) ? (payload.reasons as string[]) : [],
                  requiredNextAction:
                    typeof payload.requiredNextAction === "string"
                      ? payload.requiredNextAction
                      : "CONFIRM_AND_PLACE_ORDER",
                });
              }
              break;
            }
            case "order_created": {
              shouldRefreshCart = true;
              setPendingApproval(null);
              const newId =
                typeof payload.orderId === "string"
                  ? payload.orderId
                  : typeof payload.id === "string"
                    ? payload.id
                    : null;
              if (newId) setLastOrderId(newId);
              void refreshCart();
              break;
            }
            case "usage": {
              if (payload.fallbackUsed === true) {
                patchAssistant((m) => ({ ...m, fallbackUsed: true }));
              }
              break;
            }
            case "response_completed": {
              const status =
                typeof payload.turnStatus === "string"
                  ? payload.turnStatus
                  : typeof payload.status === "string"
                    ? payload.status
                    : "completed";
              const fallbackUsed =
                payload.fallbackUsed === true ||
                status === "recovered_with_results" ||
                status === "recovered_after_model_error";
              if (payload.pendingApproval !== undefined) {
                setPendingApproval(payload.pendingApproval as PublicPendingApprovalSummary | null);
              }
              if (typeof payload.lastOrderId === "string") {
                setLastOrderId(payload.lastOrderId);
              }
              patchAssistant((m) => ({
                ...m,
                status,
                fallbackUsed: m.fallbackUsed || fallbackUsed,
                isStreaming: false,
                content:
                  m.content.trim().length > 0
                    ? m.content
                    : typeof payload.message === "string"
                      ? payload.message
                      : "",
              }));
              break;
            }
            case "error": {
              const errMsg =
                typeof payload.message === "string"
                  ? payload.message
                  : "Something went wrong while responding.";
              setBannerError(errMsg);
              patchAssistant((m) => ({
                ...m,
                status: "error",
                isStreaming: false,
                content:
                  m.content.trim().length > 0 || (m.recommendations?.length ?? 0) > 0
                    ? m.content
                    : errMsg,
              }));
              break;
            }
            default:
              break;
          }
        },
      });
    } catch (err) {
      if (!controller.signal.aborted) {
        const message =
          err instanceof ApiError
            ? err.message
            : "The connection was interrupted. Please try again.";
        setBannerError(message);
        patchAssistant((m) => ({
          ...m,
          isStreaming: false,
          status:
            m.recommendations && m.recommendations.length > 0 ? "recovered_with_results" : "error",
          fallbackUsed: Boolean(m.recommendations && m.recommendations.length > 0),
          content:
            m.content.trim().length > 0 || (m.recommendations?.length ?? 0) > 0
              ? m.content
              : message,
        }));
      }
    } finally {
      patchAssistant((m) => ({ ...m, isStreaming: false }));
      setIsStreaming(false);
      setAgentStatus(null);
      setApprovalBusy(false);
      setReviewingCart(false);
      if (activeStreamRef.current === controller) {
        activeStreamRef.current = null;
      }
      if (shouldRefreshCart) {
        void refreshCart();
      }
      void refreshConversations();
      if (discoveredConvId) {
        void refreshConversationMeta(discoveredConvId);
      }
    }
  }

  async function handleAddDish(item: RecommendationItem) {
    if (!item.dishId) return;
    setMutatingDishId(item.dishId);
    setCartError(null);
    setBannerError(null);
    try {
      const updated = await cartApi.addItem({
        dishId: item.dishId,
        quantity: 1,
        mode: "add",
        expectedCartVersion: cart?.cartVersion,
        ...(item.appliedConstraints ? { constraints: item.appliedConstraints } : {}),
      });
      setCart(updated);
      setPendingApproval(null);
      // Reveal desktop cart column smoothly when first item is added
      setDesktopCartPinned(true);
      if (conversationId) void refreshConversationMeta(conversationId);
    } catch (err) {
      if (err instanceof ApiError) {
        setCartError(err.message);
        if (err.code === "CART_VERSION_CONFLICT") {
          void refreshCart();
        } else if (err.code === "RESTAURANT_CONFLICT") {
          setBannerError(
            `Your cart has items from another restaurant. Clear it before adding ${item.dishName ?? "this dish"}.`,
          );
          setDesktopCartPinned(true);
          setCartOpenMobile(true);
        } else {
          setBannerError(err.message);
        }
      } else {
        setCartError(`Could not add ${item.dishName ?? "dish"}.`);
      }
    } finally {
      setMutatingDishId(null);
    }
  }

  async function handleUpdateQty(dishId: string, nextQty: number) {
    setMutatingDishId(dishId);
    setCartError(null);
    setBannerError(null);
    try {
      const updated = await cartApi.updateItem(dishId, {
        quantity: nextQty,
        expectedCartVersion: cart?.cartVersion,
      });
      setCart(updated);
      setPendingApproval(null);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Could not update quantity.";
      setCartError(msg);
      setBannerError(msg);
      if (err instanceof ApiError && err.code === "CART_VERSION_CONFLICT") {
        void refreshCart();
      }
    } finally {
      setMutatingDishId(null);
    }
  }

  async function handleRemoveDish(dishId: string) {
    setMutatingDishId(dishId);
    setCartError(null);
    try {
      const updated = await cartApi.removeItem(dishId, cart?.cartVersion);
      setCart(updated);
      setPendingApproval(null);
      if (updated.itemCount === 0) {
        setDesktopCartPinned(false);
      }
    } catch (err) {
      setCartError(err instanceof ApiError ? err.message : "Could not remove item.");
      if (err instanceof ApiError && err.code === "CART_VERSION_CONFLICT") {
        void refreshCart();
      }
    } finally {
      setMutatingDishId(null);
    }
  }

  async function handleClearCart() {
    setClearingCart(true);
    setCartError(null);
    try {
      const updated = await cartApi.clear(cart?.cartVersion);
      setCart(updated);
      setPendingApproval(null);
      setDesktopCartPinned(false);
    } catch (err) {
      setCartError(err instanceof ApiError ? err.message : "Could not clear cart.");
    } finally {
      setClearingCart(false);
    }
  }

  async function handleReviewOrder() {
    setCartOpenMobile(false);
    await sendMessage("preview my order", { fromReview: true });
  }

  function handleStopStreaming() {
    activeStreamRef.current?.abort();
    setIsStreaming(false);
    setAgentStatus(null);
  }

  function handleComposerKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void sendMessage(composerText);
    }
  }

  const cartPanelNode = (
    <CartPanel
      cart={cart}
      loading={cartLoading}
      mutatingDishId={mutatingDishId}
      clearing={clearingCart}
      reviewing={reviewingCart}
      errorMessage={cartError}
      onClose={() => setDesktopCartPinned(false)}
      onUpdateQty={handleUpdateQty}
      onRemove={handleRemoveDish}
      onClear={handleClearCart}
      onReviewOrder={handleReviewOrder}
    />
  );

  const isEmpty = messages.length === 0 && !loadingHistory && !historyError;

  const composerForm = (centered: boolean) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void sendMessage(composerText);
      }}
      className={`mx-auto flex w-full items-end gap-2 border border-[var(--tg-border)] bg-[var(--tg-surface)] transition duration-200 focus-within:border-[var(--tg-accent)]/60 focus-within:shadow-[var(--tg-shadow-md)] ${
        centered
          ? "max-w-[680px] rounded-3xl p-2.5 shadow-[var(--tg-shadow-md)]"
          : "max-w-[820px] rounded-2xl p-2 shadow-[var(--tg-shadow-sm)]"
      }`}
    >
      <textarea
        ref={composerRef}
        rows={1}
        value={composerText}
        onChange={(e) => setComposerText(e.target.value)}
        onKeyDown={handleComposerKeyDown}
        disabled={loadingHistory}
        placeholder={centered ? "Tell Genie what you're craving…" : "Ask Genie or edit your cart…"}
        aria-label="Message Twiggy Genie"
        className={`max-h-32 flex-1 resize-none bg-transparent px-3 leading-[1.45] text-[var(--tg-ink)] placeholder:text-[var(--tg-ink-secondary)] focus:outline-none disabled:opacity-60 ${
          centered
            ? "min-h-[48px] py-3 text-[15.5px]"
            : "min-h-[42px] py-2.5 text-[14px] sm:text-[14.5px]"
        }`}
      />
      {isStreaming ? (
        <button
          type="button"
          onClick={handleStopStreaming}
          aria-label="Stop generating"
          className={`inline-flex shrink-0 items-center justify-center bg-[var(--tg-ink)] text-[var(--tg-bg)] transition hover:opacity-85 ${
            centered ? "h-11 w-11 rounded-2xl" : "h-10 w-10 rounded-xl"
          }`}
        >
          <Square className="h-4 w-4 fill-current" aria-hidden="true" />
        </button>
      ) : (
        <button
          type="submit"
          disabled={!composerText.trim() || loadingHistory}
          aria-label="Send message"
          className={`inline-flex shrink-0 items-center justify-center bg-[var(--tg-accent)] text-white transition duration-200 hover:bg-[var(--tg-accent-hover)] disabled:cursor-not-allowed disabled:opacity-35 ${
            centered ? "h-11 w-11 rounded-2xl" : "h-10 w-10 rounded-xl"
          }`}
        >
          <ArrowUp className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </form>
  );

  return (
    <AppShell
      userName={userName}
      profile={profile}
      conversations={conversations}
      activeConversationId={conversationId}
      pageTitle={conversationTitle}
      onNewChat={handleNewChat}
      onArchiveConversation={handleArchiveConversation}
      cartItemCount={cart?.itemCount ?? 0}
      cartTotalInr={cart?.totalInr ?? 0}
      cartPanel={cartPanelNode}
      showDesktopCart={showDesktopCart}
      onToggleDesktopCart={() => setDesktopCartPinned((prev) => !(prev ?? showDesktopCart))}
      cartOpenMobile={cartOpenMobile}
      onCartOpenMobileChange={setCartOpenMobile}
    >
      {/* Main scroll area */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="tg-scroll min-h-0 flex-1 overflow-y-auto"
      >
        <div
          className={`mx-auto w-full px-4 sm:px-6 ${
            isEmpty ? "max-w-[820px] py-8 sm:py-12" : "max-w-[820px] py-6"
          }`}
        >
          {loadingHistory ? (
            <div className="flex h-60 items-center justify-center text-[var(--tg-ink-secondary)]">
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            </div>
          ) : historyError ? (
            <div className="rounded-3xl border border-[var(--tg-border)] bg-[var(--tg-surface)] p-8 text-center shadow-[var(--tg-shadow-sm)]">
              <AlertCircle className="mx-auto h-7 w-7 text-[var(--tg-danger)]" aria-hidden="true" />
              <p className="mt-3 text-[16px] font-semibold text-[var(--tg-ink)]">
                Could not open conversation
              </p>
              <p className="mt-1 text-[13.5px] text-[var(--tg-ink-secondary)]">{historyError}</p>
              <button
                type="button"
                onClick={handleNewChat}
                className="mt-5 inline-flex h-10 items-center rounded-full bg-[var(--tg-accent)] px-5 text-[13.5px] font-semibold text-white hover:bg-[var(--tg-accent-hover)]"
              >
                Start a new chat
              </button>
            </div>
          ) : isEmpty ? (
            <motion.div
              initial={{ opacity: 1, y: 0 }}
              animate={{ opacity: 1, y: 0 }}
              className="flex min-h-[calc(100dvh-10rem)] flex-col items-center justify-center"
            >
              <div className="mb-7 text-center">
                <p className="text-[15px] font-medium text-[var(--tg-ink-secondary)]">
                  Hey, {firstName}
                </p>
                <h1 className="mt-1 text-[30px] font-semibold leading-[1.15] tracking-[-0.03em] text-[var(--tg-ink)] sm:text-[40px]">
                  What are you craving today?
                </h1>
              </div>

              <div className="w-full">{composerForm(true)}</div>

              <div className="mt-5 flex max-w-[680px] flex-wrap justify-center gap-2">
                {suggestions.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => void sendMessage(s.prompt)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--tg-border)] bg-[var(--tg-surface)] px-3.5 py-2 text-[13px] font-medium text-[var(--tg-ink)] shadow-[var(--tg-shadow-sm)] transition duration-200 hover:border-[var(--tg-accent)]/45 hover:bg-[var(--tg-accent-soft)]/55"
                  >
                    {s.icon}
                    {s.label}
                  </button>
                ))}
              </div>

              {/* Tasteful photographic category discovery tiles */}
              <section aria-label="Browse categories" className="mt-10 w-full max-w-[760px]">
                <p className="mb-3 text-center text-[12px] font-medium uppercase tracking-[0.08em] text-[var(--tg-ink-secondary)]">
                  Categories
                </p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {CATEGORY_TILES.map((tile) => (
                    <button
                      key={tile.label}
                      type="button"
                      onClick={() => void sendMessage(tile.prompt)}
                      className="group relative aspect-[4/3] overflow-hidden rounded-2xl border border-[var(--tg-border)] bg-[var(--tg-surface-muted)] text-left shadow-[var(--tg-shadow-sm)] transition duration-300 hover:-translate-y-0.5 hover:shadow-[var(--tg-shadow-md)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)]"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={tile.image}
                        alt={tile.label}
                        className="h-full w-full object-cover object-center transition duration-500 ease-out group-hover:scale-[1.05]"
                      />
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 bg-gradient-to-t from-black/72 via-black/15 to-transparent"
                      />
                      <span className="absolute bottom-2.5 left-3 right-2 text-[13.5px] font-semibold text-white">
                        {tile.label}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            </motion.div>
          ) : (
            <div className="space-y-6 pb-6">
              {messages.map((msg) => {
                if (msg.role === "user") {
                  return (
                    <motion.div
                      key={msg.id}
                      initial={{ opacity: 0.7, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2 }}
                      className="flex justify-end"
                    >
                      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[var(--tg-ink)] px-4 py-2.5 text-[14.5px] leading-[1.55] text-[var(--tg-bg)] shadow-[var(--tg-shadow-sm)] sm:max-w-[75%]">
                        <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                      </div>
                    </motion.div>
                  );
                }

                const hasRecs = Boolean(msg.recommendations && msg.recommendations.length > 0);
                return (
                  <motion.div
                    key={msg.id}
                    initial={{ opacity: 0.7, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.25 }}
                    className="flex flex-col items-start"
                  >
                    <ToolTrace items={msg.trace ?? []} isStreaming={msg.isStreaming} />

                    {msg.fallbackUsed && hasRecs && (
                      <div className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-[var(--tg-warning-soft)] px-3 py-1 text-[11.5px] font-medium text-[var(--tg-warning)]">
                        <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        Showing verified catalogue results
                      </div>
                    )}

                    {msg.content.trim().length > 0 ? (
                      <div className="w-full max-w-[68ch]">
                        <SafeMessageText text={msg.content} />
                      </div>
                    ) : msg.isStreaming && !hasRecs ? (
                      <div className="inline-flex items-center gap-2 rounded-full bg-[var(--tg-surface-muted)] px-3.5 py-2 text-[13px] text-[var(--tg-ink-secondary)]">
                        <Loader2
                          className="h-3.5 w-3.5 animate-spin text-[var(--tg-accent)]"
                          aria-hidden="true"
                        />
                        <span>{agentStatus ?? "Thinking…"}</span>
                      </div>
                    ) : null}

                    {hasRecs && (
                      <div className="tg-scroll mt-3.5 flex w-full snap-x snap-mandatory gap-3 overflow-x-auto pb-2 sm:grid sm:grid-cols-2 sm:overflow-visible sm:pb-0 lg:grid-cols-3">
                        {msg.recommendations!.map((rec, idx) => (
                          <RecommendationCard
                            key={`${rec.restaurantId}-${rec.dishId ?? idx}`}
                            item={rec}
                            cartQuantity={rec.dishId ? (cartQtyByDishId.get(rec.dishId) ?? 0) : 0}
                            onAdd={handleAddDish}
                            onUpdateQty={handleUpdateQty}
                            onRemove={handleRemoveDish}
                            busyDishId={mutatingDishId}
                          />
                        ))}
                      </div>
                    )}
                  </motion.div>
                );
              })}

              {pendingApproval && (
                <ApprovalCard
                  approval={pendingApproval}
                  cart={cart}
                  defaultBudgetInr={profile.defaultBudgetInr}
                  busy={approvalBusy || isStreaming}
                  onConfirm={() => void sendMessage("confirm", { fromApproval: true })}
                  onCancel={() => void sendMessage("cancel preview", { fromApproval: true })}
                  onEditCart={() => {
                    setDesktopCartPinned(true);
                    setCartOpenMobile(true);
                    composerRef.current?.focus();
                  }}
                />
              )}

              {lastOrderId && !pendingApproval && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-[var(--tg-success)]/30 bg-[var(--tg-success-soft)] px-5 py-4">
                  <div className="flex items-center gap-3">
                    <CheckCircle2
                      className="h-5 w-5 shrink-0 text-[var(--tg-success)]"
                      aria-hidden="true"
                    />
                    <div>
                      <p className="text-[14.5px] font-semibold text-[var(--tg-ink)]">
                        Order placed
                      </p>
                      <p className="text-[12.5px] text-[var(--tg-ink-secondary)]">
                        Follow live updates from kitchen to doorstep.
                      </p>
                    </div>
                  </div>
                  <Link
                    href={`/orders/${lastOrderId}`}
                    className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--tg-success)] px-4 text-[13px] font-semibold text-white transition hover:opacity-90"
                  >
                    Track order
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </div>
              )}

              {bannerError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-2xl border border-[var(--tg-danger)]/25 bg-[var(--tg-danger-soft)] px-4 py-3 text-[13px] text-[var(--tg-danger)]"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{bannerError}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Mobile sticky cart summary bar when items exist */}
      {cart && cart.itemCount > 0 && !isEmpty && (
        <div className="bg-[var(--tg-bg)] px-4 pb-1 pt-2 xl:hidden">
          <button
            type="button"
            onClick={() => setCartOpenMobile(true)}
            className="flex h-11 w-full items-center justify-between rounded-full bg-[var(--tg-accent)] px-4 text-[13.5px] font-semibold text-white shadow-[var(--tg-shadow-md)]"
          >
            <span className="inline-flex items-center gap-2">
              <ShoppingBag className="h-4 w-4" aria-hidden="true" />
              {cart.itemCount} {cart.itemCount === 1 ? "item" : "items"} ·{" "}
              {formatInr(cart.totalInr)}
            </span>
            <span>View cart</span>
          </button>
        </div>
      )}

      {/* Persistent bottom composer (active chat only) */}
      {!isEmpty && (
        <div className="tg-safe-bottom shrink-0 bg-[var(--tg-bg)] px-3 pt-2 sm:px-6">
          {composerForm(false)}
        </div>
      )}
    </AppShell>
  );
}
