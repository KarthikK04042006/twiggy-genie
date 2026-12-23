import type { OrderStatus } from "@twiggy/shared";
import { and, eq, isNotNull, lte, notInArray } from "drizzle-orm";
import { orderEvents, orders } from "../db/schema.js";
import {
  isTerminalOrderStatus,
  nextOrderStatus,
  nextTransitionAtForStatus,
} from "../domain/simulator.js";
import type { CommerceDeps } from "./commerce-context.js";

export async function advanceOrder(
  deps: CommerceDeps,
  orderId: string,
  now: Date,
): Promise<number> {
  return deps.db.transaction(async (tx) => {
    const [initialOrder] = await tx
      .select({
        id: orders.id,
        status: orders.status,
        placedAt: orders.placedAt,
        nextTransitionAt: orders.nextTransitionAt,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!initialOrder) {
      return 0;
    }

    const placedAt = initialOrder.placedAt;
    let currentStatus: OrderStatus = initialOrder.status;
    let currentNextAt = initialOrder.nextTransitionAt;
    let transitions = 0;

    while (!isTerminalOrderStatus(currentStatus)) {
      const nextStatus = nextOrderStatus(currentStatus);
      if (!nextStatus) {
        break;
      }
      const scheduledAt =
        currentNextAt ??
        nextTransitionAtForStatus(
          placedAt,
          currentStatus,
          deps.config.simulator,
        );
      if (!scheduledAt || scheduledAt.getTime() > now.getTime()) {
        break;
      }

      const updateValues: Partial<typeof orders.$inferInsert> = {
        status: nextStatus,
        nextTransitionAt: nextTransitionAtForStatus(
          placedAt,
          nextStatus,
          deps.config.simulator,
        ),
      };
      switch (nextStatus) {
        case "ACCEPTED":
          updateValues.acceptedAt = scheduledAt;
          break;
        case "PREPARING":
          updateValues.preparingAt = scheduledAt;
          break;
        case "OUT_FOR_DELIVERY":
          updateValues.outForDeliveryAt = scheduledAt;
          break;
        case "DELIVERED":
          updateValues.deliveredAt = scheduledAt;
          break;
        default:
          break;
      }

      const [updated] = await tx
        .update(orders)
        .set(updateValues)
        .where(
          and(eq(orders.id, orderId), eq(orders.status, currentStatus)),
        )
        .returning({ id: orders.id });
      if (!updated) {
        break;
      }

      await tx.insert(orderEvents).values({
        orderId,
        fromStatus: currentStatus,
        toStatus: nextStatus,
        createdAt: scheduledAt,
      });

      transitions += 1;
      currentStatus = nextStatus;
      currentNextAt = updateValues.nextTransitionAt ?? null;
    }

    return transitions;
  });
}

export async function tickSimulator(
  deps: CommerceDeps,
  now: Date = deps.clock.now(),
): Promise<number> {
  const dueOrders = await deps.db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        isNotNull(orders.nextTransitionAt),
        lte(orders.nextTransitionAt, now),
        notInArray(orders.status, ["DELIVERED", "CANCELLED"]),
      ),
    );

  let transitions = 0;
  for (const order of dueOrders) {
    transitions += await advanceOrder(deps, order.id, now);
  }
  return transitions;
}
