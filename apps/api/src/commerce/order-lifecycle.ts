import {
  CANCELLABLE_ORDER_STATUSES,
  ORDER_LIFECYCLE_DEFAULT_TIMINGS,
  type OrderStatus,
} from "@twiggy/shared";

export interface OrderLifecycleTimings {
  acceptedSeconds: number;
  preparingSeconds: number;
  outForDeliverySeconds: number;
  deliveredSeconds: number;
}

export const DEFAULT_LIFECYCLE_TIMINGS: OrderLifecycleTimings = {
  ...ORDER_LIFECYCLE_DEFAULT_TIMINGS,
};

const FORWARD_ORDER: readonly OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

function rank(status: OrderStatus): number {
  return FORWARD_ORDER.indexOf(status);
}

/**
 * Pure, restart-safe forward-only order status reconciliation.
 * Computed strictly from persisted `createdAt` + injectable clock `now`.
 * Terminal states (`DELIVERED`, `CANCELLED`) never transition again.
 */
export function reconcileOrderStatus(
  persistedStatus: OrderStatus,
  createdAt: Date,
  now: Date,
  timings: OrderLifecycleTimings = DEFAULT_LIFECYCLE_TIMINGS,
): OrderStatus {
  if (persistedStatus === "CANCELLED" || persistedStatus === "DELIVERED") {
    return persistedStatus;
  }

  const elapsedSeconds = Math.max(0, Math.floor((now.getTime() - createdAt.getTime()) / 1000));

  let computed: OrderStatus = "PLACED";
  if (elapsedSeconds >= timings.deliveredSeconds) {
    computed = "DELIVERED";
  } else if (elapsedSeconds >= timings.outForDeliverySeconds) {
    computed = "OUT_FOR_DELIVERY";
  } else if (elapsedSeconds >= timings.preparingSeconds) {
    computed = "PREPARING";
  } else if (elapsedSeconds >= timings.acceptedSeconds) {
    computed = "ACCEPTED";
  }

  // Forward-only guarantee: never regress a persisted state backwards.
  return rank(computed) >= rank(persistedStatus) ? computed : persistedStatus;
}

export function canCancelOrderStatus(status: OrderStatus): boolean {
  return (CANCELLABLE_ORDER_STATUSES as readonly string[]).includes(status);
}

export function isTerminalOrderStatus(status: OrderStatus): boolean {
  return status === "DELIVERED" || status === "CANCELLED";
}

export function buildLifecycleTimeline(
  currentStatus: OrderStatus,
  timings: OrderLifecycleTimings = DEFAULT_LIFECYCLE_TIMINGS,
): Array<{ status: OrderStatus; reached: boolean; expectedOffsetSeconds: number }> {
  const offsets: Record<Exclude<OrderStatus, "CANCELLED">, number> = {
    PLACED: 0,
    ACCEPTED: timings.acceptedSeconds,
    PREPARING: timings.preparingSeconds,
    OUT_FOR_DELIVERY: timings.outForDeliverySeconds,
    DELIVERED: timings.deliveredSeconds,
  };

  if (currentStatus === "CANCELLED") {
    return [
      { status: "PLACED", reached: true, expectedOffsetSeconds: 0 },
      { status: "CANCELLED", reached: true, expectedOffsetSeconds: 0 },
    ];
  }

  const currentRank = rank(currentStatus);
  return FORWARD_ORDER.map((status) => ({
    status,
    reached: rank(status) <= currentRank,
    expectedOffsetSeconds: offsets[status as Exclude<OrderStatus, "CANCELLED">],
  }));
}
