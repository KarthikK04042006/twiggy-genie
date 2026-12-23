import type { CancelOrderInput, City, OrderStatus } from "@twiggy/shared";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import {
  orderEvents,
  orderItems,
  orders,
  restaurants,
} from "../db/schema.js";
import { paiseToRupees, pricingToRupees } from "../domain/pricing.js";
import { isCancellableOrderStatus } from "../domain/simulator.js";
import { AppError } from "../http/errors.js";
import type { CommerceDeps } from "./commerce-context.js";
import { tickSimulator } from "./simulator-service.js";

export interface OrderItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price_rupees: number;
  line_total_rupees: number;
}

export interface OrderDetail {
  order_id: string;
  status: OrderStatus;
  restaurant: {
    restaurant_id: string;
    name: string;
    city: City;
  };
  items: OrderItemView[];
  pricing: {
    subtotal_rupees: number;
    tax_rupees: number;
    delivery_fee_rupees: number;
    total_rupees: number;
  };
  address: {
    line1: string;
    city: string;
    lat: number;
    lng: number;
  };
  eta_minutes: number;
  placed_at: string;
  cancellation_reason: string | null;
  timeline: {
    placed_at: string;
    accepted_at: string | null;
    preparing_at: string | null;
    out_for_delivery_at: string | null;
    delivered_at: string | null;
    cancelled_at: string | null;
    next_transition_at: string | null;
  };
}

export interface CancelOrderResult {
  ok: true;
  order_id: string;
  status: "CANCELLED";
  cancelled_at: string;
  already_cancelled: boolean;
}

interface OrderDbRow {
  id: string;
  status: OrderStatus;
  subtotalPaise: number;
  taxPaise: number;
  deliveryFeePaise: number;
  totalPaise: number;
  overBudget: boolean;
  overBudgetAcknowledged: boolean;
  extraConfirmation: boolean;
  addressLine1: string;
  addressCity: string;
  addressLat: number;
  addressLng: number;
  etaMinutes: number;
  placedAt: Date;
  acceptedAt: Date | null;
  preparingAt: Date | null;
  outForDeliveryAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  nextTransitionAt: Date | null;
  restaurantId: string;
  restaurantName: string;
  restaurantCity: City;
}

interface OrderItemDbRow {
  orderId: string;
  dishId: string;
  nameSnapshot: string;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
}

const orderSelectColumns = {
  id: orders.id,
  status: orders.status,
  subtotalPaise: orders.subtotalPaise,
  taxPaise: orders.taxPaise,
  deliveryFeePaise: orders.deliveryFeePaise,
  totalPaise: orders.totalPaise,
  overBudget: orders.overBudget,
  overBudgetAcknowledged: orders.overBudgetAcknowledged,
  extraConfirmation: orders.extraConfirmation,
  addressLine1: orders.addressLine1,
  addressCity: orders.addressCity,
  addressLat: orders.addressLat,
  addressLng: orders.addressLng,
  etaMinutes: orders.etaMinutes,
  placedAt: orders.placedAt,
  acceptedAt: orders.acceptedAt,
  preparingAt: orders.preparingAt,
  outForDeliveryAt: orders.outForDeliveryAt,
  deliveredAt: orders.deliveredAt,
  cancelledAt: orders.cancelledAt,
  cancellationReason: orders.cancellationReason,
  nextTransitionAt: orders.nextTransitionAt,
  restaurantId: restaurants.id,
  restaurantName: restaurants.name,
  restaurantCity: restaurants.city,
};

function toOrderDetail(
  order: OrderDbRow,
  items: OrderItemDbRow[],
): OrderDetail {
  return {
    order_id: order.id,
    status: order.status,
    restaurant: {
      restaurant_id: order.restaurantId,
      name: order.restaurantName,
      city: order.restaurantCity,
    },
    items: items.map((item) => ({
      dish_id: item.dishId,
      name: item.nameSnapshot,
      quantity: item.quantity,
      unit_price_rupees: paiseToRupees(item.unitPricePaise),
      line_total_rupees: paiseToRupees(item.lineTotalPaise),
    })),
    pricing: pricingToRupees({
      subtotalPaise: order.subtotalPaise,
      taxPaise: order.taxPaise,
      deliveryFeePaise: order.deliveryFeePaise,
      totalPaise: order.totalPaise,
    }),
    address: {
      line1: order.addressLine1,
      city: order.addressCity,
      lat: order.addressLat,
      lng: order.addressLng,
    },
    eta_minutes: order.etaMinutes,
    placed_at: order.placedAt.toISOString(),
    cancellation_reason: order.cancellationReason,
    timeline: {
      placed_at: order.placedAt.toISOString(),
      accepted_at: order.acceptedAt?.toISOString() ?? null,
      preparing_at: order.preparingAt?.toISOString() ?? null,
      out_for_delivery_at: order.outForDeliveryAt?.toISOString() ?? null,
      delivered_at: order.deliveredAt?.toISOString() ?? null,
      cancelled_at: order.cancelledAt?.toISOString() ?? null,
      next_transition_at: order.nextTransitionAt?.toISOString() ?? null,
    },
  };
}

export async function loadOrderDetails(
  deps: CommerceDeps,
  userId: string,
  orderId?: string,
): Promise<OrderDetail[]> {
  const orderRows = orderId
    ? await deps.db
        .select(orderSelectColumns)
        .from(orders)
        .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
        .where(and(eq(orders.userId, userId), eq(orders.id, orderId)))
        .limit(1)
    : await deps.db
        .select(orderSelectColumns)
        .from(orders)
        .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
        .where(eq(orders.userId, userId))
        .orderBy(desc(orders.placedAt), desc(orders.id));

  if (orderRows.length === 0) {
    return [];
  }

  const orderIds = orderRows.map((order) => order.id);
  const itemRows = await deps.db
    .select({
      orderId: orderItems.orderId,
      dishId: orderItems.dishId,
      nameSnapshot: orderItems.nameSnapshot,
      quantity: orderItems.quantity,
      unitPricePaise: orderItems.unitPricePaise,
      lineTotalPaise: orderItems.lineTotalPaise,
    })
    .from(orderItems)
    .where(inArray(orderItems.orderId, orderIds))
    .orderBy(asc(orderItems.dishId));

  const itemsByOrder = new Map<string, OrderItemDbRow[]>();
  for (const item of itemRows) {
    const list = itemsByOrder.get(item.orderId) ?? [];
    list.push(item);
    itemsByOrder.set(item.orderId, list);
  }

  return orderRows.map((order) =>
    toOrderDetail(order, itemsByOrder.get(order.id) ?? []),
  );
}

export async function listOrders(
  deps: CommerceDeps,
  userId: string,
): Promise<OrderDetail[]> {
  await tickSimulator(deps);
  return loadOrderDetails(deps, userId);
}

export async function getOrderForUser(
  deps: CommerceDeps,
  userId: string,
  orderId: string,
): Promise<OrderDetail> {
  await tickSimulator(deps);
  const [order] = await loadOrderDetails(deps, userId, orderId);
  if (!order) {
    throw new AppError(404, "NOT_FOUND", "Order was not found");
  }
  return order;
}

export async function cancelOrder(
  deps: CommerceDeps,
  userId: string,
  orderId: string,
  input: CancelOrderInput = {},
): Promise<CancelOrderResult> {
  await tickSimulator(deps);
  const now = deps.clock.now();

  return deps.db.transaction(async (tx) => {
    const [order] = await tx
      .select({
        id: orders.id,
        status: orders.status,
        cancelledAt: orders.cancelledAt,
      })
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
      .limit(1);
    if (!order) {
      throw new AppError(404, "NOT_FOUND", "Order was not found");
    }
    if (order.status === "CANCELLED") {
      return {
        ok: true,
        order_id: order.id,
        status: "CANCELLED",
        cancelled_at: (order.cancelledAt ?? now).toISOString(),
        already_cancelled: true,
      };
    }
    if (!isCancellableOrderStatus(order.status)) {
      throw new AppError(
        409,
        "CANNOT_CANCEL",
        "This order can no longer be cancelled",
        { status: order.status },
      );
    }

    const [updated] = await tx
      .update(orders)
      .set({
        status: "CANCELLED",
        cancelledAt: now,
        cancellationReason: input.reason ?? null,
        nextTransitionAt: null,
      })
      .where(
        and(
          eq(orders.id, order.id),
          eq(orders.userId, userId),
          eq(orders.status, order.status),
        ),
      )
      .returning({ id: orders.id });
    if (!updated) {
      throw new AppError(
        409,
        "CANNOT_CANCEL",
        "This order can no longer be cancelled",
      );
    }

    await tx.insert(orderEvents).values({
      orderId: order.id,
      fromStatus: order.status,
      toStatus: "CANCELLED",
      createdAt: now,
    });

    return {
      ok: true,
      order_id: order.id,
      status: "CANCELLED",
      cancelled_at: now.toISOString(),
      already_cancelled: false,
    };
  });
}
