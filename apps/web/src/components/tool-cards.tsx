"use client";

import type { ReactNode } from "react";
import type { ToolPartView } from "../lib/chat-display";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatRupees(value: unknown): string {
  const amount = asNumber(value);
  if (amount === null) {
    return "Rs -";
  }
  const formatted = Number.isInteger(amount)
    ? amount.toLocaleString("en-IN")
    : amount.toLocaleString("en-IN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
  return `Rs ${formatted}`;
}

function formatTime(value: unknown): string | null {
  const iso = asString(value);
  if (iso === null) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

function formatStatus(value: unknown): string {
  const raw = asString(value) ?? "UNKNOWN";
  return raw
    .split("_")
    .map((part) =>
      part.length > 0 ? `${part[0] ?? ""}${part.slice(1).toLowerCase()}` : "",
    )
    .join(" ");
}

function stringList(value: unknown): string[] {
  return asArray(value).filter((item): item is string => typeof item === "string");
}

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: "Search restaurants",
  get_menu: "Restaurant menu",
  add_to_cart: "Update cart",
  view_cart: "View cart",
  preview_order: "Order preview",
  place_order: "Place order",
  track_order: "Track order",
  cancel_order: "Cancel order",
};

function titleForTool(toolName: string): string {
  const known = TOOL_LABELS[toolName];
  if (known !== undefined) {
    return known;
  }
  return toolName
    .split("_")
    .map((part) =>
      part.length > 0 ? `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}` : "",
    )
    .join(" ");
}

function Notice({ tone, children }: { tone: "warn" | "info" | "danger"; children: ReactNode }) {
  return <div className={`notice notice-${tone}`}>{children}</div>;
}

function CartCard({
  data,
  title,
  compact = false,
}: {
  data: Record<string, unknown>;
  title?: string;
  compact?: boolean;
}) {
  const cart = asRecord(data.cart) ?? data;
  const items = asArray(cart.items);
  const pricing = asRecord(cart.pricing);
  const restaurant = asRecord(cart.restaurant);
  const empty = cart.empty === true || (items.length === 0 && pricing === null);
  const overBudget = asRecord(cart.over_budget);
  const warnings = stringList(cart.warnings);
  const maxTotal = asNumber(cart.max_total_rupees);
  const maxTotalOk = cart.max_total_ok !== false;
  const extraIfPlaced = cart.requires_extra_confirmation_if_placed === true;
  const previewExtra = cart.requires_extra_confirmation === true;
  const unverified = stringList(cart.unverified_allergens);

  return (
    <div className={`cart-card${compact ? " cart-card-compact" : ""}`}>
      {title !== undefined && <h4 className="card-title">{title}</h4>}
      {empty ? (
        <p className="muted">Your cart is empty.</p>
      ) : (
        <>
          {restaurant !== null && (
            <div className="cart-restaurant">
              <strong>{asString(restaurant.name) ?? "Restaurant"}</strong>
              <span className="muted">
                {[asString(restaurant.cuisine), asString(restaurant.city)]
                  .filter((value): value is string => value !== null)
                  .join(" · ")}
              </span>
            </div>
          )}
          <ul className="item-list">
            {items.map((rawItem, index) => {
              const item = asRecord(rawItem);
              if (item === null) {
                return null;
              }
              const itemUnverified = stringList(item.unverified_allergens);
              return (
                <li key={`${asString(item.dish_id) ?? index}-${index}`} className="item-row">
                  <div className="item-main">
                    <span className="item-qty">{asNumber(item.quantity) ?? 1}×</span>
                    <span className="item-name">{asString(item.name) ?? "Dish"}</span>
                  </div>
                  <span className="item-price">{formatRupees(item.line_total_rupees)}</span>
                  <span className="item-meta">
                    {[
                      asString(item.dish_id),
                      asString(item.veg_type),
                      asString(item.jain_friendly) === "true" ? "jain" : null,
                    ]
                      .filter((value): value is string => value !== null)
                      .join(" · ")}
                  </span>
                  {itemUnverified.length > 0 && (
                    <span className="item-warning">
                      Unverified allergens: {itemUnverified.join(", ")}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {pricing !== null && (
            <dl className="price-grid">
              <div>
                <dt>Subtotal</dt>
                <dd>{formatRupees(pricing.subtotal_rupees)}</dd>
              </div>
              <div>
                <dt>Tax</dt>
                <dd>{formatRupees(pricing.tax_rupees)}</dd>
              </div>
              <div>
                <dt>Delivery fee</dt>
                <dd>{formatRupees(pricing.delivery_fee_rupees)}</dd>
              </div>
              <div className="price-total">
                <dt>Total</dt>
                <dd>{formatRupees(pricing.total_rupees)}</dd>
              </div>
            </dl>
          )}
        </>
      )}
      {maxTotal !== null && (
        <Notice tone={maxTotalOk ? "info" : "danger"}>
          Spoken limit: {formatRupees(maxTotal)}.{" "}
          {maxTotalOk
            ? "The current total is within this cap."
            : "The current total exceeds this cap, so the order cannot be placed as-is."}
        </Notice>
      )}
      {overBudget !== null && (
        <Notice tone="warn">
          Over your {formatRupees(overBudget.budget_rupees)} default budget by{" "}
          {formatRupees(overBudget.difference_rupees)} (total{" "}
          {formatRupees(overBudget.total_rupees)}). You will need to explicitly
          acknowledge this.
        </Notice>
      )}
      {(previewExtra || extraIfPlaced) && (
        <Notice tone="warn">
          This total is above Rs 2,000. An extra explicit confirmation is
          required before placing the order.
        </Notice>
      )}
      {unverified.length > 0 && (
        <Notice tone="warn">
          The dataset does not track {unverified.join(", ")} and cannot verify
          these dishes for that allergen. They are not confirmed safe.
        </Notice>
      )}
      {warnings.length > 0 && (
        <ul className="warning-list">
          {warnings.map((warning, index) => (
            <li key={`${warning}-${index}`}>{warning}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SearchResults({ data }: { data: Record<string, unknown> }) {
  const results = asArray(data.results);
  if (results.length === 0) {
    return (
      <p className="empty-result">
        No matching restaurants or dishes were found in your city.
      </p>
    );
  }
  return (
    <div className="result-list">
      {results.map((rawResult, index) => {
        const result = asRecord(rawResult);
        if (result === null) {
          return null;
        }
        const dishes = asArray(result.matching_dishes);
        const openNow = result.open_now === true;
        return (
          <div key={`${asString(result.restaurant_id) ?? index}-${index}`} className="result-card">
            <div className="result-head">
              <strong>{asString(result.name) ?? "Restaurant"}</strong>
              <span className={`badge ${openNow ? "badge-open" : "badge-closed"}`}>
                {openNow ? "Open now" : "Closed now"}
              </span>
            </div>
            <div className="result-meta">
              {[
                asString(result.cuisine),
                asString(result.restaurant_id),
                asNumber(result.rating) !== null
                  ? `★ ${asNumber(result.rating)?.toFixed(1)}`
                  : null,
                asNumber(result.eta_minutes_best) !== null
                  ? `~${asNumber(result.eta_minutes_best)} min`
                  : null,
                asNumber(result.safe_dish_count) !== null
                  ? `${asNumber(result.safe_dish_count)} safe matches`
                  : null,
                asString(result.open_hours),
              ]
                .filter((value): value is string => value !== null)
                .join(" · ")}
            </div>
            {dishes.length > 0 && (
              <ul className="dish-list">
                {dishes.map((rawDish, dishIndex) => {
                  const dish = asRecord(rawDish);
                  if (dish === null) {
                    return null;
                  }
                  return (
                    <li key={`${asString(dish.dish_id) ?? dishIndex}-${dishIndex}`}>
                      <span>
                        {asString(dish.name) ?? "Dish"}{" "}
                        <span className="muted">
                          {asString(dish.dish_id)}
                          {asString(dish.veg_type) !== null
                            ? ` · ${asString(dish.veg_type)}`
                            : ""}
                          {asNumber(dish.spice_level) !== null
                            ? ` · spice ${asNumber(dish.spice_level)}`
                            : ""}
                        </span>
                      </span>
                      <span className="dish-price">
                        {formatRupees(dish.price_rupees)}
                        {asNumber(dish.eta_minutes) !== null
                          ? ` · ${asNumber(dish.eta_minutes)} min`
                          : ""}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

function MenuResult({ data }: { data: Record<string, unknown> }) {
  const restaurant = asRecord(data.restaurant);
  const dishes = asArray(data.dishes);
  return (
    <div className="menu-result">
      {restaurant !== null && (
        <div className="result-head">
          <strong>{asString(restaurant.name) ?? "Restaurant"}</strong>
          <span
            className={`badge ${
              restaurant.open_now === true ? "badge-open" : "badge-closed"
            }`}
          >
            {restaurant.open_now === true ? "Open now" : "Closed now"}
          </span>
        </div>
      )}
      {dishes.length === 0 ? (
        <p className="empty-result">No dishes returned for this page.</p>
      ) : (
        <ul className="dish-list menu-dish-list">
          {dishes.map((rawDish, index) => {
            const dish = asRecord(rawDish);
            if (dish === null) {
              return null;
            }
            const allowed = dish.allowed !== false;
            const reasons = stringList(dish.blocked_reasons);
            const unverified = stringList(dish.unverified_allergens);
            return (
              <li
                key={`${asString(dish.dish_id) ?? index}-${index}`}
                className={allowed ? undefined : "dish-blocked"}
              >
                <span>
                  {asString(dish.name) ?? "Dish"}{" "}
                  <span className="muted">
                    {[asString(dish.dish_id), asString(dish.veg_type)]
                      .filter((value): value is string => value !== null)
                      .join(" · ")}
                  </span>
                  {!allowed && (
                    <span className="item-warning">
                      Blocked for your profile
                      {reasons.length > 0 ? `: ${reasons.join(", ")}` : ""}
                    </span>
                  )}
                  {unverified.length > 0 && (
                    <span className="item-warning">
                      Unverified allergens: {unverified.join(", ")}
                    </span>
                  )}
                </span>
                <span className="dish-price">{formatRupees(dish.price_rupees)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function PreviewCard({ data }: { data: Record<string, unknown> }) {
  const requiresExtra = data.requires_extra_confirmation === true;
  const eta = asNumber(data.eta_minutes);
  return (
    <div className="preview-card">
      <CartCard data={data} title="Order preview" />
      {eta !== null && (
        <p className="preview-eta">
          Estimated delivery in about <strong>{eta} minutes</strong>.
        </p>
      )}
      {requiresExtra && (
        <Notice tone="warn">
          Total is above Rs 2,000. After you confirm the preview, you will be
          asked to confirm one more time before the order is placed.
        </Notice>
      )}
      <div className="confirm-prompt">
        {requiresExtra || asRecord(data.over_budget) !== null
          ? "Review all warnings above, then reply yes to continue. The assistant will ask for any extra acknowledgement before placing the order."
          : "Review the items and total, then reply yes to place this order."}
      </div>
    </div>
  );
}

const ORDER_STAGES = [
  { key: "placed_at", label: "Placed" },
  { key: "accepted_at", label: "Accepted" },
  { key: "preparing_at", label: "Preparing" },
  { key: "out_for_delivery_at", label: "Out for delivery" },
  { key: "delivered_at", label: "Delivered" },
] as const;

const STATUS_INDEX: Record<string, number> = {
  PLACED: 0,
  ACCEPTED: 1,
  PREPARING: 2,
  OUT_FOR_DELIVERY: 3,
  DELIVERED: 4,
};

function OrderCard({
  order,
  title,
}: {
  order: Record<string, unknown>;
  title: string;
}) {
  const status = asString(order.status) ?? "UNKNOWN";
  const timeline = asRecord(order.timeline) ?? {};
  const items = asArray(order.items);
  const pricing = asRecord(order.pricing);
  const restaurant = asRecord(order.restaurant);
  const address = asRecord(order.address);
  const cancelled = status === "CANCELLED";
  const currentIndex = STATUS_INDEX[status] ?? -1;
  const nextAt = formatTime(timeline.next_transition_at);
  const cancelledAt = formatTime(timeline.cancelled_at);
  const eta = asNumber(order.eta_minutes);

  return (
    <div className="order-card">
      <div className="order-head">
        <div>
          <h4 className="card-title">{title}</h4>
          <span className="muted">
            {[restaurant !== null ? asString(restaurant.name) : null, asString(order.order_id)]
              .filter((value): value is string => value !== null)
              .join(" · ")}
          </span>
        </div>
        <span className={`status-badge status-${status.toLowerCase()}`}>
          {formatStatus(status)}
        </span>
      </div>

      <ol className="timeline">
        {ORDER_STAGES.map((stage, index) => {
          const time = formatTime(timeline[stage.key]);
          const reached = time !== null || (currentIndex >= index && !cancelled);
          const isCurrent = !cancelled && currentIndex === index;
          return (
            <li
              key={stage.key}
              className={`timeline-step${reached ? " done" : ""}${
                isCurrent ? " current" : ""
              }`}
            >
              <span className="timeline-dot" />
              <span className="timeline-label">{stage.label}</span>
              <span className="timeline-time">
                {time ?? (isCurrent ? "In progress" : reached ? "Done" : "Pending")}
              </span>
            </li>
          );
        })}
        {cancelled && (
          <li className="timeline-step done cancelled">
            <span className="timeline-dot" />
            <span className="timeline-label">Cancelled</span>
            <span className="timeline-time">{cancelledAt ?? "Cancelled"}</span>
          </li>
        )}
      </ol>
      {nextAt !== null && !cancelled && (
        <p className="muted small">Next status update around {nextAt} IST.</p>
      )}

      {items.length > 0 && (
        <ul className="item-list">
          {items.map((rawItem, index) => {
            const item = asRecord(rawItem);
            if (item === null) {
              return null;
            }
            return (
              <li key={`${asString(item.dish_id) ?? index}-${index}`} className="item-row">
                <div className="item-main">
                  <span className="item-qty">{asNumber(item.quantity) ?? 1}×</span>
                  <span className="item-name">{asString(item.name) ?? "Dish"}</span>
                </div>
                <span className="item-price">
                  {formatRupees(item.line_total_rupees)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <div className="order-foot">
        {pricing !== null && (
          <span>
            Total <strong>{formatRupees(pricing.total_rupees)}</strong>
          </span>
        )}
        {eta !== null && <span>ETA about {eta} min</span>}
        {address !== null && (
          <span className="muted">
            Deliver to {[asString(address.line1), asString(address.city)]
              .filter((value): value is string => value !== null)
              .join(", ")}
          </span>
        )}
      </div>
    </div>
  );
}

function CancelledCard({ data }: { data: Record<string, unknown> }) {
  return (
    <div className="order-card">
      <div className="order-head">
        <div>
          <h4 className="card-title">Order cancelled</h4>
          <span className="muted">{asString(data.order_id)}</span>
        </div>
        <span className="status-badge status-cancelled">Cancelled</span>
      </div>
      <p className="muted small">
        {formatTime(data.cancelled_at) !== null
          ? `Cancelled at ${formatTime(data.cancelled_at)} IST`
          : "The order is cancelled."}
        {data.already_cancelled === true ? " It was already cancelled." : ""}
      </p>
    </div>
  );
}

function ToolResult({
  toolName,
  data,
}: {
  toolName: string;
  data: unknown;
}) {
  if (!isRecord(data)) {
    return <p className="muted">Completed.</p>;
  }
  switch (toolName) {
    case "search_restaurants":
      return <SearchResults data={data} />;
    case "get_menu":
      return <MenuResult data={data} />;
    case "add_to_cart": {
      const cart = asRecord(data.cart);
      return <CartCard data={cart ?? data} title="Cart updated" compact />;
    }
    case "view_cart":
      return <CartCard data={data} title="Current cart" compact />;
    case "preview_order":
      return <PreviewCard data={data} />;
    case "place_order": {
      const order = asRecord(data.order);
      return order !== null ? (
        <OrderCard order={order} title="Order placed" />
      ) : (
        <p className="muted">Order placed.</p>
      );
    }
    case "track_order":
      return <OrderCard order={data} title="Order status" />;
    case "cancel_order":
      return <CancelledCard data={data} />;
    default:
      return <p className="muted">Completed.</p>;
  }
}

export function ToolCard({ view }: { view: ToolPartView }) {
  const label = titleForTool(view.toolName);
  const error = view.result?.error ?? null;
  const isError = view.state === "output-error";
  const data = view.result?.data;

  return (
    <div className={`tool-card${isError ? " tool-card-error" : ""}`}>
      <div className="tool-card-head">
        <span className="tool-card-label">{label}</span>
        {view.state === "pending" && (
          <span className="tool-card-status">Working…</span>
        )}
      </div>
      {view.state === "pending" ? (
        <p className="muted">Contacting the ordering service…</p>
      ) : isError ? (
        <div className="tool-error">
          {error?.code !== undefined && (
            <code className="error-code">{error.code}</code>
          )}
          <p>{error?.message ?? view.errorText ?? "Tool request failed."}</p>
          {error?.next_step !== undefined && (
            <p className="muted small">{error.next_step}</p>
          )}
          {error?.missing_acknowledgements !== undefined &&
            error.missing_acknowledgements.length > 0 && (
              <p className="muted small">
                Missing: {error.missing_acknowledgements.join(", ")}
              </p>
            )}
        </div>
      ) : (
        <ToolResult toolName={view.toolName} data={data} />
      )}
    </div>
  );
}
