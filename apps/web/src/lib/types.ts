import type {
  ApprovalState,
  CartDto,
  ConversationMessageDto,
  ConversationSummaryDto,
  OrderDto,
  OrderPreviewResponse,
  OrderStatus,
  OrderTrackingDto,
  PublicPendingApprovalSummary,
  SseEventEnvelope,
  UserDiet,
  UserProfile,
} from "@twiggy/shared";

export type {
  ApprovalState,
  CartDto,
  ConversationMessageDto,
  ConversationSummaryDto,
  OrderDto,
  OrderPreviewResponse,
  OrderStatus,
  OrderTrackingDto,
  PublicPendingApprovalSummary,
  SseEventEnvelope,
  UserDiet,
  UserProfile,
};

export interface AuthSession {
  session: { id: string; userId: string; expiresAt: string };
  user: { id: string; name: string; email: string };
}

export interface ProfilePayload {
  profile: UserProfile | null;
  isComplete: boolean;
  missingFields: string[];
}

export interface RecommendationItem {
  restaurantId: string;
  restaurantName: string;
  dishId?: string;
  dishName?: string;
  priceInr?: number;
  rating?: number;
  etaMinutes?: number;
  spiceLevel?: number;
  vegType?: string;
  jainFriendly?: boolean;
  declaredAllergens?: string[];
  withinDefaultBudget?: boolean;
  cuisine?: string;
  isOpen?: boolean;
  appliedConstraints?: Record<string, unknown>;
}

export interface ToolTraceItem {
  event: string;
  tool?: string;
  status?: "started" | "completed" | "failed" | "info";
  durationMs?: number;
  summary: string;
  timestamp: string;
}

export interface ChatUsage {
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  toolCallCount: number;
  modelStepCount: number;
  fallbackUsed?: boolean;
  responseSource?: string;
  costStatus: "unavailable";
  costNote: string;
}

export interface ChatMessageView {
  id: string;
  role: "user" | "assistant";
  content: string;
  status?: string;
  recommendations?: RecommendationItem[];
  trace?: ToolTraceItem[];
  pendingApproval?: PublicPendingApprovalSummary | null;
  usage?: ChatUsage;
  createdAt: string;
  isStreaming?: boolean;
  fallbackUsed?: boolean;
}

export interface OrderStreamPayload {
  orderId: string;
  status: OrderStatus;
  restaurantName: string;
  etaMinutes: number;
  elapsedSeconds: number;
  canCancel: boolean;
  isTerminal: boolean;
  updatedAt: string;
  cancelledAt: string | null;
  timeline: Array<{
    status: OrderStatus;
    reached: boolean;
    expectedOffsetSeconds: number;
  }>;
  simulationNotice: string;
}

export interface OrderStreamFrame {
  event: "order_status" | "order_terminal";
  orderId: string;
  seq: number;
  timestamp: string;
  payload: OrderStreamPayload;
}
