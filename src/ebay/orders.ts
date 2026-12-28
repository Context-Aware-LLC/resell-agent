// Sam's eBay orders, read-only. Nothing about the buyer leaves this file.
import { cfg } from "../config.js";
import { localDay } from "../sales.js";
import { getUserToken, ORDERS_SCOPE } from "./auth.js";

export interface EbayOrderLine {
  orderNumber: string;
  soldOn: string;
  title: string;
  listingId: string | null;
  sku: string | null;
  quantity: number;
  price: number;
  /** eBay reports fees per order, so an order with several items has none per item. */
  fees: number | null;
  /** Other items in the same order. */
  bundle: boolean;
  /** Why this is not a sale to record, when it isn't: cancelled, refunded or unpaid. */
  notASale: string | null;
}

const amount = (value: any): number | null => {
  const n = Number(value?.value);
  return value?.value !== undefined && Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};

function whyNot(order: any): string | null {
  const cancelled = order.cancelStatus?.cancelState;
  if (cancelled === "CANCELED") return "cancelled";
  if (cancelled === "IN_PROGRESS") return "being cancelled";
  if (order.orderPaymentStatus === "FULLY_REFUNDED") return "refunded";
  if (order.orderPaymentStatus === "PENDING" || order.orderPaymentStatus === "FAILED") return "not paid";
  return null;
}

export function orderLines(order: any): EbayOrderLine[] {
  const lines: any[] = Array.isArray(order.lineItems) ? order.lineItems : [];
  return lines.map((line) => ({
    orderNumber: String(order.orderId),
    soldOn: localDay(new Date(order.creationDate)),
    title: String(line.title ?? ""),
    listingId: line.legacyItemId ? String(line.legacyItemId) : null,
    sku: line.sku ? String(line.sku) : null,
    quantity: Number(line.quantity) || 1,
    price: amount(line.discountedLineItemCost) ?? amount(line.lineItemCost) ?? 0,
    fees: lines.length === 1 ? amount(order.totalMarketplaceFee) : null,
    bundle: lines.length > 1,
    notASale: whyNot(order),
  }));
}

export async function readEbayOrders(days: number): Promise<EbayOrderLine[]> {
  const token = await getUserToken(ORDERS_SCOPE);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const out: EbayOrderLine[] = [];
  const size = 200;
  for (let offset = 0; ; offset += size) {
    const query = new URLSearchParams({ filter: `creationdate:[${since}..]`, limit: String(size), offset: String(offset) });
    const response = await fetch(`${cfg.apiBase}/sell/fulfillment/v1/order?${query}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`eBay orders could not be read: HTTP ${response.status}`);
    const page = await response.json() as { orders?: unknown[]; total?: number };
    for (const order of page.orders ?? []) out.push(...orderLines(order));
    if (!page.orders?.length || offset + size >= (page.total ?? 0)) return out;
  }
}
