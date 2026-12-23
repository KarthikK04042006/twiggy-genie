import {
  FORWARD_ORDER_STATUSES,
  type OrderStatus,
} from "@twiggy/shared";

export interface SimulatorTimings {
  acceptAfterSeconds: number;
  prepareAfterSeconds: number;
  outForDeliveryAfterSeconds: number;
  deliverAfterSeconds: number;
}

export function nextOrderStatus(status: OrderStatus): OrderStatus | null {
  switch (status) {
    case "PLACED":
      return "ACCEPTED";
    case "ACCEPTED":
      return "PREPARING";
    case "PREPARING":
      return "OUT_FOR_DELIVERY";
    case "OUT_FOR_DELIVERY":
      return "DELIVERED";
    case "DELIVERED":
    case "CANCELLED":
      return null;
  }
}

export function transitionOffsetSeconds(
  status: OrderStatus,
  timings: SimulatorTimings,
): number | null {
  switch (status) {
    case "PLACED":
      return timings.acceptAfterSeconds;
    case "ACCEPTED":
      return timings.prepareAfterSeconds;
    case "PREPARING":
      return timings.outForDeliveryAfterSeconds;
    case "OUT_FOR_DELIVERY":
      return timings.deliverAfterSeconds;
    case "DELIVERED":
    case "CANCELLED":
      return null;
  }
}

export function nextTransitionAtForStatus(
  placedAt: Date,
  status: OrderStatus,
  timings: SimulatorTimings,
): Date | null {
  const offsetSeconds = transitionOffsetSeconds(status, timings);
  if (offsetSeconds === null) {
    return null;
  }
  return new Date(placedAt.getTime() + offsetSeconds * 1000);
}

export function isTerminalOrderStatus(status: OrderStatus): boolean {
  return status === "DELIVERED" || status === "CANCELLED";
}

export function isCancellableOrderStatus(status: OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED";
}

export function isForwardOrderStatus(status: OrderStatus): boolean {
  return (FORWARD_ORDER_STATUSES as readonly string[]).includes(status);
}
