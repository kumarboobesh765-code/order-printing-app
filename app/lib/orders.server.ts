// Order fetching via GraphQL Admin API (read_orders, read_fulfillments).
// NOTE: live GraphQL could not be verified in the build VM (no dev store);
// field names follow the 2026-10 Admin API. Verify on first dev run.

import type { PrintFulfilment, PrintLineItem, PrintOrder } from "./types";

interface AdminClient {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
}

const ORDER_FIELDS = `
  id
  name
  createdAt
  displayFulfillmentStatus
  displayFinancialStatus
  tags
  note
  paymentGatewayNames
  currencyCode
  subtotalPriceSet { shopMoney { amount } }
  totalTaxSet { shopMoney { amount } }
  totalShippingPriceSet { shopMoney { amount } }
  totalDiscountsSet { shopMoney { amount } }
  totalPriceSet { shopMoney { amount } }
  totalOutstandingSet { shopMoney { amount } }
  taxesIncluded
  email
  shippingAddress { name address1 address2 city province zip country phone }
  billingAddress { name address1 address2 city province zip country phone }
  shippingLines(first: 5) { nodes { title } }
  lineItems(first: 100) {
    nodes {
      title
      variantTitle
      sku
      quantity
      originalUnitPriceSet { shopMoney { amount } }
      discountedUnitPriceSet { shopMoney { amount } }
      discountedTotalSet { shopMoney { amount } }
      originalTotalSet { shopMoney { amount } }
    }
  }
  fulfillments(first: 20) {
    id
    status
    trackingInfo { company number }
    fulfillmentLineItems(first: 100) {
      nodes {
        quantity
        lineItem {
          title
          variantTitle
          sku
          quantity
          originalUnitPriceSet { shopMoney { amount } }
          discountedUnitPriceSet { shopMoney { amount } }
          discountedTotalSet { shopMoney { amount } }
          originalTotalSet { shopMoney { amount } }
        }
      }
    }
  }
`;

type Money = { shopMoney: { amount: string } } | null;
interface RawLineItem {
  title: string;
  variantTitle: string | null;
  sku: string | null;
  quantity: number;
  originalUnitPriceSet: Money;
  discountedUnitPriceSet?: Money;
  discountedTotalSet?: Money;
  originalTotalSet?: Money;
}
interface RawAddress {
  name: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  province: string | null;
  zip: string | null;
  country: string | null;
  phone: string | null;
}
interface RawOrder {
  id: string;
  name: string;
  createdAt: string;
  displayFulfillmentStatus: string;
  displayFinancialStatus: string;
  tags: string[];
  note: string | null;
  paymentGatewayNames: string[];
  currencyCode: string;
  subtotalPriceSet: Money;
  totalTaxSet: Money;
  totalShippingPriceSet: Money;
  totalDiscountsSet: Money;
  totalPriceSet: Money;
  totalOutstandingSet: Money;
  taxesIncluded?: boolean;
  email: string | null;
  shippingAddress: RawAddress | null;
  billingAddress: RawAddress | null;
  shippingLines: { nodes: Array<{ title: string }> };
  lineItems: { nodes: RawLineItem[] };
  fulfillments: Array<{
    id: string;
    status: string;
    trackingInfo: Array<{ company: string | null; number: string | null }>;
    fulfillmentLineItems: {
      nodes: Array<{ quantity: number; lineItem: RawLineItem }>;
    };
  }>;
}

function amount(money: Money): string {
  return money?.shopMoney.amount ?? "0.00";
}

function formatAddress(address: RawAddress | null): string[] {
  if (!address) return [];
  const cityLine = [address.city, address.province, address.zip]
    .filter(Boolean)
    .join(", ");
  return [
    address.name,
    address.address1,
    address.address2,
    cityLine || null,
    address.country,
    address.phone,
  ].filter((line): line is string => Boolean(line));
}

/**
 * Line pricing must match Shopify's invoice math: the discounted total is
 * authoritative (line totals sum to the order subtotal), and the unit price
 * shown is the discounted unit price — NOT originalUnitPriceSet, which is
 * pre-discount and made live invoice lines disagree with the order total
 * (QA #1002: lines summed to more than the ₹3,997 total). For partial
 * fulfilment quantities, prorate the discounted total.
 */
export function mapLineItem(
  item: RawLineItem,
  quantity = item.quantity,
): PrintLineItem {
  const discountedTotal = item.discountedTotalSet
    ? Number(amount(item.discountedTotalSet))
    : null;
  const lineTotal =
    discountedTotal !== null && item.quantity > 0
      ? (discountedTotal * (quantity / item.quantity)).toFixed(2)
      : (
          Number(
            amount(item.discountedUnitPriceSet ?? item.originalUnitPriceSet),
          ) * quantity
        ).toFixed(2);
  const unitPrice =
    quantity > 0
      ? (Number(lineTotal) / quantity).toFixed(2)
      : amount(item.discountedUnitPriceSet ?? item.originalUnitPriceSet);
  return {
    title: item.title,
    variantTitle: item.variantTitle,
    sku: item.sku,
    quantity,
    unitPrice,
    lineTotal,
  };
}

/**
 * COD = money still to collect from the customer at delivery.
 * A PAID order is never COD, whatever gateway/tag it carries (e.g. a manual
 * payment already collected). An unpaid order is COD when it is tagged cod,
 * its gateway is a cash/manual one, or it has no gateway at all (payment
 * terms / collect-on-delivery orders have no gateway names). Unpaid orders
 * on a real card gateway (authorized, capture pending) are prepaid.
 */
export function isCodOrder(raw: {
  displayFinancialStatus: string;
  paymentGatewayNames: string[];
  tags: string[];
}): boolean {
  const unpaid = ["PENDING", "PARTIALLY_PAID", "AUTHORIZED"].includes(
    raw.displayFinancialStatus,
  );
  if (!unpaid) return false;
  const gateways = raw.paymentGatewayNames.join(" ").toLowerCase();
  return (
    raw.tags.some((t) => t.toLowerCase() === "cod") ||
    /cash on delivery|\bcod\b|cash|manual/.test(gateways) ||
    raw.paymentGatewayNames.length === 0
  );
}

export function mapOrder(raw: RawOrder): PrintOrder {
  const fulfillments: PrintFulfilment[] = raw.fulfillments.map((f) => ({
    id: f.id,
    status: f.status,
    trackingCompany: f.trackingInfo[0]?.company ?? null,
    trackingNumber: f.trackingInfo[0]?.number ?? null,
    items: f.fulfillmentLineItems.nodes.map((node) =>
      mapLineItem(node.lineItem, node.quantity),
    ),
  }));
  const isCod = isCodOrder(raw);
  const outstanding = amount(raw.totalOutstandingSet);
  return {
    id: raw.id,
    name: raw.name,
    createdAt: raw.createdAt,
    fulfilmentStatus: raw.displayFulfillmentStatus,
    financialStatus: raw.displayFinancialStatus,
    isCod,
    codAmount: isCod
      ? Number(outstanding) > 0
        ? outstanding
        : amount(raw.totalPriceSet)
      : null,
    currency: raw.currencyCode,
    tags: raw.tags,
    note: raw.note,
    customerName: raw.shippingAddress?.name ?? raw.billingAddress?.name ?? null,
    email: raw.email ?? null,
    shippingAddress: formatAddress(raw.shippingAddress),
    billingAddress: formatAddress(raw.billingAddress),
    courier:
      fulfillments.find((f) => f.trackingCompany)?.trackingCompany ??
      raw.shippingLines.nodes[0]?.title ??
      null,
    items: raw.lineItems.nodes.map((item) => mapLineItem(item)),
    fulfillments,
    subtotal: amount(raw.subtotalPriceSet),
    totalTax: amount(raw.totalTaxSet),
    taxesIncluded: Boolean(raw.taxesIncluded),
    totalShipping: amount(raw.totalShippingPriceSet),
    totalDiscounts: amount(raw.totalDiscountsSet),
    total: amount(raw.totalPriceSet),
  };
}

export interface OrderFilters {
  fulfilmentStatus?: string; // unfulfilled|partial|fulfilled|any
  payment?: string; // cod|prepaid|any
  search?: string;
  tag?: string;
}

export function buildOrderSearchQuery(filters: OrderFilters): string {
  const parts: string[] = [];
  if (filters.fulfilmentStatus === "unfulfilled") parts.push("fulfillment_status:unfulfilled");
  if (filters.fulfilmentStatus === "partial") parts.push("fulfillment_status:partial");
  if (filters.fulfilmentStatus === "fulfilled") parts.push("fulfillment_status:fulfilled");
  if (filters.tag) parts.push(`tag:'${filters.tag.replaceAll("'", "")}'`);
  if (filters.search) parts.push(filters.search.replace(/[^\w\s#@.-]/g, " ").trim());
  return parts.filter(Boolean).join(" ");
}

async function graphqlJson<T>(
  admin: AdminClient,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const response = await admin.graphql(query, { variables });
  const json = (await response.json()) as {
    data?: T;
    errors?: Array<{ message: string }>;
  };
  if (json.errors?.length) {
    throw new Error(`Shopify GraphQL error: ${json.errors.map((e) => e.message).join("; ")}`);
  }
  if (!json.data) throw new Error("Shopify GraphQL returned no data");
  return json.data;
}

/** Recent orders for the queue, cursor-paginated (250/page GraphQL max)
 *  up to `limit` matched orders (500 = max batch). COD/prepaid filtering
 *  is in-app (not a native search filter), so paging continues until
 *  enough matches are found, pages run out, or a fetch cap is hit. */
export async function fetchOrders(
  admin: AdminClient,
  filters: OrderFilters,
  limit = 500,
): Promise<PrintOrder[]> {
  const matched: PrintOrder[] = [];
  let cursor: string | null = null;
  let fetched = 0;
  const FETCH_CAP = 1500; // bound work when a payment filter matches rarely
  while (matched.length < limit && fetched < FETCH_CAP) {
    const pageSize = Math.min(250, FETCH_CAP - fetched);
    const data: {
      orders: {
        nodes: RawOrder[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    } = await graphqlJson(
      admin,
      `#graphql
        query PrintQueueOrders($first: Int!, $query: String, $after: String) {
          orders(first: $first, query: $query, after: $after, sortKey: CREATED_AT, reverse: true) {
            nodes { ${ORDER_FIELDS} }
            pageInfo { hasNextPage endCursor }
          }
        }`,
      {
        first: pageSize,
        query: buildOrderSearchQuery(filters) || null,
        after: cursor,
      },
    );
    fetched += data.orders.nodes.length;
    for (const raw of data.orders.nodes) {
      const order = mapOrder(raw);
      if (filters.payment === "cod" && !order.isCod) continue;
      if (filters.payment === "prepaid" && order.isCod) continue;
      matched.push(order);
      if (matched.length >= limit) break;
    }
    if (!data.orders.pageInfo.hasNextPage || !data.orders.pageInfo.endCursor) break;
    cursor = data.orders.pageInfo.endCursor;
  }
  return matched;
}

/** Fetch specific orders by GID for printing (chunked; nodes() lookup). */
export async function fetchOrdersByIds(
  admin: AdminClient,
  ids: string[],
): Promise<PrintOrder[]> {
  const orders: PrintOrder[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const data = await graphqlJson<{ nodes: Array<RawOrder | null> }>(
      admin,
      `#graphql
        query PrintOrdersByIds($ids: [ID!]!) {
          nodes(ids: $ids) {
            ... on Order { ${ORDER_FIELDS} }
          }
        }`,
      { ids: chunk },
    );
    for (const node of data.nodes) {
      if (node && node.id) orders.push(mapOrder(node));
    }
  }
  // Preserve the caller's selection order; sorting happens in the renderer.
  const byId = new Map(orders.map((o) => [o.id, o]));
  return ids.map((id) => byId.get(id)).filter((o): o is PrintOrder => Boolean(o));
}
