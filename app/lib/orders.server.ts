// Order fetching via GraphQL Admin API (read_orders, read_fulfillments).
// NOTE: live GraphQL could not be verified in the build VM (no dev store);
// field names follow the 2026-10 Admin API. Verify on first dev run.
//
// Two query shapes (Phase 4):
// - LIGHT queue queries (fetchQueueOrders / fetchQueueDraftOrders) for
//   the orders list: only the fields the queue table, filters, COD and
//   refund badges need. No addresses (name only), no line-item pricing,
//   no fulfilment/refund line items — a 250-order page of full details
//   was the app's biggest GraphQL cost.
// - FULL detail queries (fetchPrintableByIds, used by printing, ZIP
//   export, the print station via /app/print, history reprints and
//   invoice email): ORDER_FIELDS / DRAFT_FIELDS, fetched by ID only
//   for the orders actually being printed.
// Every query logs Shopify's requestedQueryCost and THROTTLED
// responses are retried after a delay (see graphqlJson).

import type { PrintFulfilment, PrintLineItem, PrintOrder, PrintRefund } from "./types";
import { gstStateFromProvince } from "./gst.ts";
import { addMoney, compareMoney, normalizeMoney, prorateMoney } from "./money.ts";

interface AdminClient {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
}

// Full line-item fields, shared by order / fulfilment / refund lines.
// Image + variant barcode feed the pick list; they are deliberately
// NOT in the light queue query below (250-order pages stay lean).
const LINE_ITEM_FIELDS = `
  id
  title
  variantTitle
  sku
  quantity
  image { url altText }
  product { id tags collections(first: 20) { nodes { id } } }
  variant { id barcode image { url altText } }
  originalUnitPriceSet { shopMoney { amount } }
  discountedUnitPriceSet { shopMoney { amount } }
  discountedTotalSet { shopMoney { amount } }
  originalTotalSet { shopMoney { amount } }
`;

// fulfillmentOrders is a CONNECTION: it needs `nodes { ... }`
// (querying its fields directly is a GraphQL validation error, which
// silently emptied the visual editor's "Latest real order"). It also
// needs a fulfilment-orders scope this app does not request yet, so
// fetchOrdersByIds retries without this block if Shopify denies it.
const FULFILLMENT_ORDERS_FIELDS = `
  fulfillmentOrders(first: 20) {
    nodes {
      status
      assignedLocation { name location { id } }
      lineItems(first: 100) {
        nodes { lineItem { id } }
      }
    }
  }
`;

function orderFields(includeFulfillmentOrders: boolean): string {
  return `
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
  totalReceivedSet { shopMoney { amount } }
  taxesIncluded
  customerLocale
  email
  customAttributes { key value }
  shippingAddress { name address1 address2 city province provinceCode zip country countryCodeV2 phone }
  billingAddress { name address1 address2 city province provinceCode zip country countryCodeV2 phone }
  shippingLines(first: 5) { nodes { title } }
  lineItems(first: 100) {
    nodes { ${LINE_ITEM_FIELDS} }
  }
  ${includeFulfillmentOrders ? FULFILLMENT_ORDERS_FIELDS : ""}
  fulfillments(first: 20) {
    id
    status
    trackingInfo { company number url }
    fulfillmentLineItems(first: 100) {
      nodes {
        quantity
        lineItem { ${LINE_ITEM_FIELDS} }
      }
    }
  }
  refunds(first: 20) {
    id
    createdAt
    note
    totalRefundedSet { shopMoney { amount } }
    refundLineItems(first: 100) {
      nodes {
        quantity
        subtotalSet { shopMoney { amount } }
        totalTaxSet { shopMoney { amount } }
        lineItem { ${LINE_ITEM_FIELDS} }
      }
    }
    refundShippingLines(first: 20) {
      nodes {
        subtotalAmountSet { shopMoney { amount } }
        taxAmountSet { shopMoney { amount } }
      }
    }
  }

  `;
}

// Light queue fields: exactly what the orders-queue table + filters
// render (status, COD via gateway/tags/outstanding, refund badge via
// refund count + total, courier, item count). Quantities only from
// lineItems; fulfilments carry id + tracking company only (count +
// courier), refunds id + total only (badge). Full details are fetched
// by ID at print/export/station time — never for the list.
const QUEUE_ORDER_FIELDS = `
  id
  name
  createdAt
  displayFulfillmentStatus
  displayFinancialStatus
  tags
  paymentGatewayNames
  currencyCode
  totalPriceSet { shopMoney { amount } }
  totalOutstandingSet { shopMoney { amount } }
  shippingAddress { name }
  billingAddress { name }
  shippingLines(first: 1) { nodes { title } }
  lineItems(first: 100) { nodes { quantity } }
  fulfillments(first: 20) {
    id
    trackingInfo { company }
  }
  refunds(first: 20) {
    id
    totalRefundedSet { shopMoney { amount } }
  }
`;

type Money = { shopMoney: { amount: string } } | null;
interface RawLineItem {
  id?: string;
  title: string;
  variantTitle: string | null;
  sku: string | null;
  quantity: number;
  image?: { url: string; altText: string | null } | null;
  product?: {
    id: string;
    tags?: string[];
    collections?: { nodes: Array<{ id: string }> } | null;
  } | null;
  variant?: {
    id?: string;
    barcode: string | null;
    image: { url: string; altText: string | null } | null;
  } | null;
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
  provinceCode?: string | null;
  zip: string | null;
  country: string | null;
  countryCodeV2?: string | null;
  phone: string | null;
}
interface RawRefund {
  id: string;
  createdAt: string;
  note: string | null;
  totalRefundedSet: Money;
  refundLineItems: {
    nodes: Array<{
      quantity: number;
      subtotalSet: Money;
      totalTaxSet: Money;
      lineItem: RawLineItem;
    }>;
  };
  refundShippingLines: {
    nodes: Array<{ subtotalAmountSet: Money; taxAmountSet: Money }>;
  };
}
interface FulfillmentOrderNode {
  status: string;
  assignedLocation: { name: string | null; location?: { id: string } | null } | null;
  lineItems: { nodes: Array<{ lineItem: { id: string } }> };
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
  totalReceivedSet?: Money;
  taxesIncluded?: boolean;
  customerLocale?: string | null;
  email: string | null;
  customAttributes?: Array<{ key: string; value: string | null }> | null;
  shippingAddress: RawAddress | null;
  billingAddress: RawAddress | null;
  shippingLines: { nodes: Array<{ title: string }> };
  lineItems: { nodes: RawLineItem[] };
  refunds?: RawRefund[];
  fulfillmentOrders?:
    | Array<FulfillmentOrderNode>
    | { nodes: FulfillmentOrderNode[] }
    | null;
  fulfillments: Array<{
    id: string;
    status: string;
    trackingInfo: Array<{ company: string | null; number: string | null; url?: string | null }>;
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
  locationName: string | null = null,
  currency = "USD",
): PrintLineItem {
  const discountedTotal = item.discountedTotalSet
    ? amount(item.discountedTotalSet)
    : null;
  const lineTotal =
    discountedTotal !== null && item.quantity > 0
      ? prorateMoney(discountedTotal, quantity, item.quantity, currency)
      : prorateMoney(
          amount(item.discountedUnitPriceSet ?? item.originalUnitPriceSet),
          quantity,
          1,
          currency,
        );
  const unitPrice =
    quantity > 0
      ? prorateMoney(lineTotal, 1, quantity, currency)
      : normalizeMoney(
          amount(item.discountedUnitPriceSet ?? item.originalUnitPriceSet),
          currency,
        );
  const image = item.image ?? item.variant?.image ?? null;
  return {
    title: item.title,
    variantTitle: item.variantTitle,
    sku: item.sku,
    quantity,
    unitPrice,
    lineTotal,
    imageUrl: image?.url ?? null,
    imageAlt: image?.altText ?? null,
    barcode: item.variant?.barcode ?? null,
    locationName,
    productId: item.product?.id ?? null,
    variantId: item.variant?.id ?? null,
    productTags: item.product?.tags ?? [],
    collectionIds: item.product?.collections?.nodes.map((c) => c.id) ?? [],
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

/** Refund -> credit-note data. Line totals are Shopify's refund
 *  subtotals (authoritative); tax/shipping refunded are separate rows. */
export function mapRefund(
  raw: RawRefund,
  locationByLineItemId: Map<string, string> = new Map(),
  currency = "USD",
): PrintRefund {
  const items = raw.refundLineItems.nodes.map((node) => {
    const lineTotal = amount(node.subtotalSet);
    const mapped = mapLineItem(
      node.lineItem,
      node.quantity,
      node.lineItem.id
        ? (locationByLineItemId.get(node.lineItem.id) ?? null)
        : null,
      currency,
    );
    return {
      ...mapped,
      unitPrice:
        node.quantity > 0
          ? prorateMoney(lineTotal, 1, node.quantity, currency)
          : normalizeMoney(lineTotal, currency),
      lineTotal: normalizeMoney(lineTotal, currency),
    };
  });
  const shippingRefunded = addMoney(
    raw.refundShippingLines.nodes.map((n) => amount(n.subtotalAmountSet)),
    currency,
  );
  const taxRefunded = addMoney(
    [
      ...raw.refundLineItems.nodes.map((n) => amount(n.totalTaxSet)),
      ...raw.refundShippingLines.nodes.map((n) => amount(n.taxAmountSet)),
    ],
    currency,
  );
  return {
    id: raw.id,
    createdAt: raw.createdAt,
    note: raw.note,
    totalRefunded: normalizeMoney(amount(raw.totalRefundedSet), currency),
    items,
    shippingRefunded,
    taxRefunded,
  };
}

/** Line-item id -> fulfilment location name, when Shopify assigned
 *  one (read_fulfillments). Closed/cancelled fulfilment orders are
 *  skipped; the first open assignment wins. */
export function locationByLineItemId(
  raw: Pick<RawOrder, "fulfillmentOrders">,
): Map<string, string> {
  const map = new Map<string, string>();
  const fulfillmentOrders = Array.isArray(raw.fulfillmentOrders)
    ? raw.fulfillmentOrders
    : (raw.fulfillmentOrders?.nodes ?? []);
  for (const fo of fulfillmentOrders) {
    if (fo.status === "CLOSED" || fo.status === "CANCELLED") continue;
    const name = fo.assignedLocation?.name?.trim();
    if (!name) continue;
    for (const node of fo.lineItems.nodes) {
      if (!map.has(node.lineItem.id)) map.set(node.lineItem.id, name);
    }
  }
  return map;
}

/** GST state from an Indian address; null for non-Indian/unknown. */
function addressGstState(address: RawAddress | null) {
  if (!address) return null;
  const country = (address.countryCodeV2 ?? "").trim().toUpperCase();
  if (country && country !== "IN") return null;
  if (!country && address.country && !/india/i.test(address.country)) return null;
  return gstStateFromProvince(address.provinceCode, address.province);
}

/** Assigned fulfilment location id (numeric tail), first open
 *  fulfilment order wins; "" when Shopify has not assigned one. */
export function orderLocationId(
  raw: Pick<RawOrder, "fulfillmentOrders">,
): string {
  const fulfillmentOrders = Array.isArray(raw.fulfillmentOrders)
    ? raw.fulfillmentOrders
    : (raw.fulfillmentOrders?.nodes ?? []);
  for (const fo of fulfillmentOrders) {
    if (fo.status === "CLOSED" || fo.status === "CANCELLED") continue;
    const id = fo.assignedLocation?.location?.id;
    if (id) return id.split("/").filter(Boolean).pop() ?? "";
  }
  return "";
}

export function mapOrder(raw: RawOrder): PrintOrder {
  const locations = locationByLineItemId(raw);
  const locationFor = (item: RawLineItem) =>
    item.id ? (locations.get(item.id) ?? null) : null;
  const fulfillments: PrintFulfilment[] = raw.fulfillments.map((f) => ({
    id: f.id,
    status: f.status,
    trackingCompany: f.trackingInfo[0]?.company ?? null,
    trackingNumber: f.trackingInfo[0]?.number ?? null,
    trackingUrl: f.trackingInfo[0]?.url ?? null,
    items: f.fulfillmentLineItems.nodes.map((node) =>
      mapLineItem(node.lineItem, node.quantity, locationFor(node.lineItem), raw.currencyCode),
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
      ? compareMoney(outstanding, "0", raw.currencyCode) > 0
        ? outstanding
        : amount(raw.totalPriceSet)
      : null,
    currency: raw.currencyCode,
    tags: raw.tags,
    note: raw.note,
    customerName: raw.shippingAddress?.name ?? raw.billingAddress?.name ?? null,
    customerLocale: raw.customerLocale ?? null,
    email: raw.email ?? null,
    customAttributes: (raw.customAttributes ?? [])
      .filter((attr) => attr && typeof attr.key === "string")
      .map((attr) => ({ key: attr.key, value: attr.value ?? "" })),
    shippingCountryCode: (raw.shippingAddress?.countryCodeV2 ?? raw.billingAddress?.countryCodeV2 ?? "").toUpperCase(),
    locationId: orderLocationId(raw),
    shippingStateCode: addressGstState(raw.shippingAddress)?.code ?? null,
    shippingStateName: addressGstState(raw.shippingAddress)?.name ?? null,
    billingStateCode: addressGstState(raw.billingAddress)?.code ?? null,
    billingStateName: addressGstState(raw.billingAddress)?.name ?? null,
    shippingAddress: formatAddress(raw.shippingAddress),
    billingAddress: formatAddress(raw.billingAddress),
    courier:
      fulfillments.find((f) => f.trackingCompany)?.trackingCompany ??
      raw.shippingLines.nodes[0]?.title ??
      null,
    items: raw.lineItems.nodes.map((item) =>
      mapLineItem(item, item.quantity, locationFor(item), raw.currencyCode),
    ),
    fulfillments,
    refunds: (raw.refunds ?? []).map((refund) => mapRefund(refund, locations, raw.currencyCode)),
    amountPaid: amount(raw.totalReceivedSet ?? null),
    amountOutstanding: outstanding,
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

/** A bare number (optionally "#1020") is an exact order-number
 *  search, never Shopify's fuzzy text search — bare "1020" also
 *  returned #1001–#1004 in QA. Returns the number without leading
 *  zeros, or null for text (customer name / email) searches. */
export function exactOrderNumber(search: string | undefined): string | null {
  const match = search?.trim().match(/^#(\d+)$|^(\d+)$/);
  if (!match) return null;
  return (match[1] ?? match[2]).replace(/^0+(?=\d)/, "");
}

/** Does an order name carry exactly this order number? "#1020" and
 *  prefixed "EN1020" match 1020; "#11020" and "#10201" do not. */
export function orderNameMatchesNumber(name: string, number: string): boolean {
  const trailing = name.trim().match(/(\d+)$/)?.[1];
  return trailing !== undefined && trailing.replace(/^0+(?=\d)/, "") === number;
}

export function buildOrderSearchQuery(filters: OrderFilters): string {
  const parts: string[] = [];
  if (filters.fulfilmentStatus === "unfulfilled") parts.push("fulfillment_status:unfulfilled");
  if (filters.fulfilmentStatus === "partial") parts.push("fulfillment_status:partial");
  if (filters.fulfilmentStatus === "fulfilled") parts.push("fulfillment_status:fulfilled");
  if (filters.fulfilmentStatus === "unfulfilled_or_partial")
    parts.push("(fulfillment_status:unfulfilled OR fulfillment_status:partial)");
  if (filters.tag) parts.push(`tag:'${filters.tag.replaceAll("'", "")}'`);
  const exactNumber = exactOrderNumber(filters.search);
  if (exactNumber) {
    parts.push(`name:#${exactNumber}`);
  } else if (filters.search) {
    // Text search: customer name / email, as typed.
    parts.push(filters.search.replace(/[^\w\s#@.-]/g, " ").trim());
  }
  return parts.filter(Boolean).join(" ");
}

// ---- GraphQL transport: cost logging + THROTTLED retry ----
// Shopify's calculated query cost: every response carries
// extensions.cost { requestedQueryCost, actualQueryCost,
// throttleStatus { maximumAvailable, currentlyAvailable,
// restoreRate } }. We log the requested cost per operation (never
// variables — search text can contain customer details) so expensive
// queries are visible in server logs, and retry THROTTLED responses
// after a delay instead of failing the page. All queries through
// this helper are read-only, so retrying is safe.

interface GraphqlCost {
  requestedQueryCost?: number;
  actualQueryCost?: number;
  throttleStatus?: {
    maximumAvailable?: number;
    currentlyAvailable?: number;
    restoreRate?: number;
  };
}

interface GraphqlErrorEntry {
  message: string;
  extensions?: { code?: string };
}

export interface GraphqlJsonOptions {
  /** Max THROTTLED retries after the first attempt (default 3). */
  maxThrottleRetries?: number;
  /** Injectable for smoke tests; defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable for smoke tests; defaults to console.log. */
  log?: (message: string) => void;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function operationName(query: string): string {
  return query.match(/\b(?:query|mutation)\s+(\w+)/)?.[1] ?? "anonymous";
}

export function isThrottledResponse(
  status: number,
  errors: GraphqlErrorEntry[] | undefined,
): boolean {
  if (status === 429) return true;
  return Boolean(
    errors?.some(
      (e) =>
        e.extensions?.code === "THROTTLED" || /throttl/i.test(e.message),
    ),
  );
}

/** How long to wait before retrying a throttled query. Prefer
 *  Shopify's throttleStatus: the bucket refills at restoreRate
 *  points/second, so wait until the requested cost fits again
 *  (clamped 250ms–10s). Without cost data, exponential backoff. */
export function throttleRetryDelayMs(
  cost: GraphqlCost | undefined,
  attempt: number,
): number {
  const requested = cost?.requestedQueryCost;
  const available = cost?.throttleStatus?.currentlyAvailable;
  const restoreRate = cost?.throttleStatus?.restoreRate;
  if (
    typeof requested === "number" &&
    typeof available === "number" &&
    typeof restoreRate === "number" &&
    restoreRate > 0 &&
    requested > available
  ) {
    const waitMs = Math.ceil(((requested - available) / restoreRate) * 1000);
    return Math.min(10_000, Math.max(250, waitMs));
  }
  return Math.min(10_000, 1000 * 2 ** attempt);
}

/** Exported for smoke tests with a mock admin client. */
export async function graphqlJson<T>(
  admin: AdminClient,
  query: string,
  variables?: Record<string, unknown>,
  options: GraphqlJsonOptions = {},
): Promise<T> {
  const maxRetries = options.maxThrottleRetries ?? 3;
  const sleep = options.sleep ?? defaultSleep;
  const log = options.log ?? ((message: string) => console.log(message));
  const operation = operationName(query);

  for (let attempt = 0; ; attempt++) {
    const response = await admin.graphql(query, { variables });
    const json = (await response.json().catch(() => ({}))) as {
      data?: T;
      errors?: GraphqlErrorEntry[];
      extensions?: { cost?: GraphqlCost };
    };
    const cost = json.extensions?.cost;
    if (typeof cost?.requestedQueryCost === "number") {
      log(
        `[graphql] ${operation} requestedQueryCost=${cost.requestedQueryCost}` +
          (typeof cost.actualQueryCost === "number"
            ? ` actualQueryCost=${cost.actualQueryCost}`
            : "") +
          (typeof cost.throttleStatus?.currentlyAvailable === "number"
            ? ` currentlyAvailable=${cost.throttleStatus.currentlyAvailable}`
            : "") +
          (attempt > 0 ? ` attempt=${attempt + 1}` : ""),
      );
    }
    if (isThrottledResponse(response.status, json.errors)) {
      if (attempt < maxRetries) {
        const delayMs = throttleRetryDelayMs(cost, attempt);
        log(
          `[graphql] ${operation} THROTTLED, retry ${attempt + 1}/${maxRetries} in ${delayMs}ms`,
        );
        await sleep(delayMs);
        continue;
      }
      throw new Error(
        `Shopify GraphQL throttled (${operation}) after ${maxRetries} retries — wait a moment and reload.`,
      );
    }
    if (json.errors?.length) {
      throw new Error(`Shopify GraphQL error: ${json.errors.map((e) => e.message).join("; ")}`);
    }
    if (!json.data) {
      throw new Error(
        `Shopify GraphQL returned no data (${operation}, HTTP ${response.status})`,
      );
    }
    return json.data;
  }
}

// ---- Light queue rows (orders list) ----

/** One orders-queue table row. Deliberately NOT a PrintOrder: the
 *  list never carries addresses, line pricing or refund/fulfilment
 *  line items. Printing fetches full details by ID. */
export interface QueueOrder {
  id: string;
  name: string;
  createdAt: string;
  fulfilmentStatus: string;
  financialStatus: string;
  isCod: boolean;
  codAmount: string | null;
  currency: string;
  customerName: string | null;
  courier: string | null;
  itemCount: number;
  total: string;
  fulfilmentCount: number;
  refundCount: number;
  refundedTotal: string;
}

interface RawQueueOrder {
  id: string;
  name: string;
  createdAt: string;
  displayFulfillmentStatus: string;
  displayFinancialStatus: string;
  tags: string[];
  paymentGatewayNames: string[];
  currencyCode: string;
  totalPriceSet: Money;
  totalOutstandingSet: Money;
  shippingAddress: { name: string | null } | null;
  billingAddress: { name: string | null } | null;
  shippingLines: { nodes: Array<{ title: string }> };
  lineItems: { nodes: Array<{ quantity: number }> };
  fulfillments: Array<{
    id: string;
    trackingInfo: Array<{ company: string | null }>;
  }>;
  refunds?: Array<{ id: string; totalRefundedSet: Money }>;
}

export function mapQueueOrder(raw: RawQueueOrder): QueueOrder {
  const isCod = isCodOrder(raw);
  const outstanding = amount(raw.totalOutstandingSet);
  const refunds = raw.refunds ?? [];
  return {
    id: raw.id,
    name: raw.name,
    createdAt: raw.createdAt,
    fulfilmentStatus: raw.displayFulfillmentStatus,
    financialStatus: raw.displayFinancialStatus,
    isCod,
    codAmount: isCod
      ? compareMoney(outstanding, "0", raw.currencyCode) > 0
        ? outstanding
        : amount(raw.totalPriceSet)
      : null,
    currency: raw.currencyCode,
    customerName: raw.shippingAddress?.name ?? raw.billingAddress?.name ?? null,
    courier:
      raw.fulfillments.find((f) => f.trackingInfo[0]?.company)
        ?.trackingInfo[0]?.company ??
      raw.shippingLines.nodes[0]?.title ??
      null,
    itemCount: raw.lineItems.nodes.reduce((sum, i) => sum + i.quantity, 0),
    total: amount(raw.totalPriceSet),
    fulfilmentCount: raw.fulfillments.length,
    refundCount: refunds.length,
    refundedTotal: addMoney(
      refunds.map((r) => amount(r.totalRefundedSet)),
      raw.currencyCode,
    ),
  };
}

/** Recent orders for the queue (LIGHT fields only), cursor-paginated
 *  (250/page GraphQL max) up to `limit` matched orders (500 = max
 *  batch). Fulfilment/search/tag filters go in the Shopify search
 *  query; COD/prepaid filtering is in-app (not a native search
 *  filter, uses gateway/tags/financial status from the light row),
 *  so paging continues until enough matches are found, pages run
 *  out, or a fetch cap is hit. */
export interface QueueOrdersResult {
  orders: QueueOrder[];
  /** True when paging stopped at the fetch limit with more orders
   *  possibly older than the ones shown. */
  hitFetchLimit: boolean;
}

/** Like fetchQueueOrders, plus an optional accept predicate (used by
 *  the Orders tabs: printed status lives in our DB, so paging keeps
 *  going until enough accepted orders are found) and a flag for when
 *  the fetch limit stopped paging. */
export async function fetchQueueOrdersWithMeta(
  admin: AdminClient,
  filters: OrderFilters,
  limit = 500,
  accept?: (order: QueueOrder) => boolean,
): Promise<QueueOrdersResult> {
  const matched: QueueOrder[] = [];
  let cursor: string | null = null;
  let fetched = 0;
  let hasMore = false;
  // Bound work when a filter matches rarely; an explicit larger
  // limit (Orders "Load more") may scan further to fill it.
  const FETCH_CAP = Math.max(1500, limit);
  while (matched.length < limit && fetched < FETCH_CAP) {
    const pageSize = Math.min(250, FETCH_CAP - fetched);
    const data: {
      orders: {
        nodes: RawQueueOrder[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    } = await graphqlJson(
      admin,
      `#graphql
        query PrintQueueOrders($first: Int!, $query: String, $after: String) {
          orders(first: $first, query: $query, after: $after, sortKey: CREATED_AT, reverse: true) {
            nodes { ${QUEUE_ORDER_FIELDS} }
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
    const exactNumber = exactOrderNumber(filters.search);
    for (const raw of data.orders.nodes) {
      const order = mapQueueOrder(raw);
      // Shopify name search can still partial-match; an order-number
      // search must return that order only.
      if (exactNumber && !orderNameMatchesNumber(order.name, exactNumber)) continue;
      if (filters.payment === "cod" && !order.isCod) continue;
      if (filters.payment === "prepaid" && order.isCod) continue;
      if (accept && !accept(order)) continue;
      matched.push(order);
      if (matched.length >= limit) break;
    }
    hasMore = data.orders.pageInfo.hasNextPage;
    if (!hasMore || !data.orders.pageInfo.endCursor) break;
    cursor = data.orders.pageInfo.endCursor;
  }
  return {
    orders: matched,
    hitFetchLimit: fetched >= FETCH_CAP && hasMore && matched.length < limit,
  };
}

export async function fetchQueueOrders(
  admin: AdminClient,
  filters: OrderFilters,
  limit = 500,
): Promise<QueueOrder[]> {
  return (await fetchQueueOrdersWithMeta(admin, filters, limit)).orders;
}

/** Fetch specific orders by GID with FULL details for printing /
 *  export / station / email (chunked; nodes() lookup). The queue
 *  list must use fetchQueueOrders instead. */
export async function fetchOrdersByIds(
  admin: AdminClient,
  ids: string[],
): Promise<PrintOrder[]> {
  const orders: PrintOrder[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const fetchChunk = (includeFulfillmentOrders: boolean) =>
      graphqlJson<{ nodes: Array<RawOrder | null> }>(
        admin,
        `#graphql
          query PrintOrdersByIds($ids: [ID!]!) {
            nodes(ids: $ids) {
              ... on Order { ${orderFields(includeFulfillmentOrders)} }
            }
          }`,
        { ids: chunk },
      );
    let data: { nodes: Array<RawOrder | null> };
    try {
      data = await fetchChunk(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/fulfillmentOrders|fulfilment.?orders|access denied/i.test(message)) throw error;
      // Pick-list locations are optional; never let a missing
      // fulfilment-orders scope break printing or previews.
      console.error(
        "fetchOrdersByIds: fulfillmentOrders unavailable, retrying without pick-list locations:",
        message,
      );
      data = await fetchChunk(false);
    }
    for (const node of data.nodes) {
      if (node && node.id) orders.push(mapOrder(node));
    }
  }
  // Preserve the caller's selection order; sorting happens in the renderer.
  const byId = new Map(orders.map((o) => [o.id, o]));
  return ids.map((id) => byId.get(id)).filter((o): o is PrintOrder => Boolean(o));
}

// ---- Draft orders (needs read_draft_orders scope) ----
// Drafts print as invoice / packing slip like orders (competitor parity:
// EZ/EA print draft-order invoices). Missing scope must degrade
// gracefully: fetchQueueDraftOrders throws a clear message the queue page
// shows as a banner; the rest of the app keeps working.

const DRAFT_FIELDS = `
  id
  name
  createdAt
  status
  email
  tags
  note2
  currencyCode
  taxesIncluded
  subtotalPriceSet { shopMoney { amount } }
  totalTaxSet { shopMoney { amount } }
  totalShippingPriceSet { shopMoney { amount } }
  totalDiscountsSet { shopMoney { amount } }
  totalPriceSet { shopMoney { amount } }
  shippingAddress { name address1 address2 city province provinceCode zip country countryCodeV2 phone }
  billingAddress { name address1 address2 city province provinceCode zip country countryCodeV2 phone }
  shippingLine { title }
  lineItems(first: 100) {
    nodes {
      name
      sku
      quantity
      originalUnitPriceSet { shopMoney { amount } }
      discountedUnitPriceSet { shopMoney { amount } }
      discountedTotalSet { shopMoney { amount } }
      variant { id title sku barcode image { url altText } }
      product { id title tags collections(first: 20) { nodes { id } } featuredImage { url altText } }
    }
  }
`;

interface RawDraftLineItem {
  name: string;
  sku: string | null;
  quantity: number;
  originalUnitPriceSet: Money;
  discountedUnitPriceSet?: Money;
  discountedTotalSet?: Money;
  variant: {
    id?: string;
    title: string;
    sku?: string | null;
    barcode?: string | null;
    image?: { url: string; altText: string | null } | null;
  } | null;
  product: {
    id?: string;
    title: string;
    tags?: string[];
    collections?: { nodes: Array<{ id: string }> } | null;
    featuredImage?: { url: string; altText: string | null } | null;
  } | null;
}
interface RawDraftOrder {
  id: string;
  name: string;
  createdAt: string;
  status: string;
  email: string | null;
  tags: string[] | string;
  note2: string | null;
  currencyCode: string;
  taxesIncluded?: boolean;
  subtotalPriceSet: Money;
  totalTaxSet: Money;
  totalShippingPriceSet: Money;
  totalDiscountsSet: Money;
  totalPriceSet: Money;
  shippingAddress: RawAddress | null;
  billingAddress: RawAddress | null;
  shippingLine: { title: string } | null;
  lineItems: { nodes: RawDraftLineItem[] };
}

export function mapDraftOrder(raw: RawDraftOrder): PrintOrder {
  const tags = Array.isArray(raw.tags)
    ? raw.tags
    : String(raw.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  return {
    id: raw.id,
    name: raw.name,
    createdAt: raw.createdAt,
    fulfilmentStatus: "DRAFT",
    financialStatus: raw.status,
    isCod: false,
    codAmount: null,
    currency: raw.currencyCode,
    tags,
    note: raw.note2,
    customerName: raw.shippingAddress?.name ?? raw.billingAddress?.name ?? null,
    email: raw.email ?? null,
        shippingCountryCode: (raw.shippingAddress?.countryCodeV2 ?? raw.billingAddress?.countryCodeV2 ?? "").toUpperCase(),
    locationId: "",
    shippingStateCode: addressGstState(raw.shippingAddress)?.code ?? null,
    shippingStateName: addressGstState(raw.shippingAddress)?.name ?? null,
    billingStateCode: addressGstState(raw.billingAddress)?.code ?? null,
    billingStateName: addressGstState(raw.billingAddress)?.name ?? null,
    shippingAddress: formatAddress(raw.shippingAddress),
    billingAddress: formatAddress(raw.billingAddress),
    courier: raw.shippingLine?.title ?? null,
    items: raw.lineItems.nodes.map((item) =>
      mapLineItem(
        {
          title: item.product?.title ?? item.name,
          variantTitle:
            item.variant?.title && item.variant.title !== "Default Title"
              ? item.variant.title
              : null,
          sku: item.sku ?? item.variant?.sku ?? null,
          quantity: item.quantity,
          image: item.variant?.image ?? item.product?.featuredImage ?? null,
          product: item.product?.id
            ? {
                id: item.product.id,
                tags: item.product.tags ?? [],
                collections: item.product.collections ?? null,
              }
            : null,
          variant: item.variant
            ? {
                id: item.variant.id,
                barcode: item.variant.barcode ?? null,
                image: item.variant.image ?? null,
              }
            : null,
          originalUnitPriceSet: item.originalUnitPriceSet,
          discountedUnitPriceSet: item.discountedUnitPriceSet,
          discountedTotalSet: item.discountedTotalSet,
        },
        item.quantity,
        null,
        raw.currencyCode,
      ),
    ),
    fulfillments: [],
    refunds: [],
    isDraft: true,
    draftStatus: raw.status,
    amountPaid: "0.00",
    amountOutstanding: amount(raw.totalPriceSet),
    subtotal: amount(raw.subtotalPriceSet),
    totalTax: amount(raw.totalTaxSet),
    taxesIncluded: Boolean(raw.taxesIncluded),
    totalShipping: amount(raw.totalShippingPriceSet),
    totalDiscounts: amount(raw.totalDiscountsSet),
    total: amount(raw.totalPriceSet),
  };
}

function draftScopeError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/throttl/i.test(message)) {
    return error instanceof Error ? error : new Error(message);
  }
  if (/access|scope|permission/i.test(message)) {
    return new Error(
      "Draft orders need the read_draft_orders scope. Add it in a new app version in the Dev Dashboard (and SCOPES env), reinstall/approve, then reload. Orders, auto-print and printing keep working without it.",
    );
  }
  return error instanceof Error ? error : new Error(message);
}

// Light draft fields for the queue's draft section (name/date/
// customer/item count/total/status). Full draft details are fetched
// by ID at print time via fetchDraftOrdersByIds.
const QUEUE_DRAFT_FIELDS = `
  id
  name
  createdAt
  status
  currencyCode
  totalPriceSet { shopMoney { amount } }
  shippingAddress { name }
  billingAddress { name }
  lineItems(first: 100) { nodes { quantity } }
`;

/** One draft-Orders row (light; not a PrintOrder). */
export interface QueueDraftOrder {
  id: string;
  name: string;
  createdAt: string;
  draftStatus: string;
  currency: string;
  customerName: string | null;
  itemCount: number;
  total: string;
}

interface RawQueueDraftOrder {
  id: string;
  name: string;
  createdAt: string;
  status: string;
  currencyCode: string;
  totalPriceSet: Money;
  shippingAddress: { name: string | null } | null;
  billingAddress: { name: string | null } | null;
  lineItems: { nodes: Array<{ quantity: number }> };
}

export function mapQueueDraftOrder(raw: RawQueueDraftOrder): QueueDraftOrder {
  return {
    id: raw.id,
    name: raw.name,
    createdAt: raw.createdAt,
    draftStatus: raw.status,
    currency: raw.currencyCode,
    customerName: raw.shippingAddress?.name ?? raw.billingAddress?.name ?? null,
    itemCount: raw.lineItems.nodes.reduce((sum, i) => sum + i.quantity, 0),
    total: amount(raw.totalPriceSet),
  };
}

/** Open + invoice-sent draft orders for the queue (LIGHT fields),
 *  newest first. Throws a clear scope message when
 *  read_draft_orders is not granted yet. */
export async function fetchQueueDraftOrders(
  admin: AdminClient,
  limit = 100,
): Promise<QueueDraftOrder[]> {
  try {
    const data = await graphqlJson<{
      draftOrders: { nodes: RawQueueDraftOrder[] };
    }>(
      admin,
      `#graphql
        query PrintQueueDraftOrders($first: Int!) {
          draftOrders(first: $first, query: "status:open OR status:invoice_sent", sortKey: CREATED_AT, reverse: true) {
            nodes { ${QUEUE_DRAFT_FIELDS} }
          }
        }`,
      { first: Math.min(limit, 250) },
    );
    return data.draftOrders.nodes.map(mapQueueDraftOrder);
  } catch (error) {
    throw draftScopeError(error);
  }
}

export async function fetchDraftOrdersByIds(
  admin: AdminClient,
  ids: string[],
): Promise<PrintOrder[]> {
  try {
    const drafts: PrintOrder[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const data = await graphqlJson<{ nodes: Array<RawDraftOrder | null> }>(
        admin,
        `#graphql
          query PrintDraftOrdersByIds($ids: [ID!]!) {
            nodes(ids: $ids) {
              ... on DraftOrder { ${DRAFT_FIELDS} }
            }
          }`,
        { ids: chunk },
      );
      for (const node of data.nodes) {
        if (node && node.id) drafts.push(mapDraftOrder(node));
      }
    }
    const byId = new Map(drafts.map((o) => [o.id, o]));
    return ids.map((id) => byId.get(id)).filter((o): o is PrintOrder => Boolean(o));
  } catch (error) {
    throw draftScopeError(error);
  }
}

/** Orders + draft orders by GID (print/export/history reprint all use
 *  this, so a mixed selection or a draft reprint just works). */
export async function fetchPrintableByIds(
  admin: AdminClient,
  ids: string[],
): Promise<PrintOrder[]> {
  const draftIds = ids.filter((id) => id.includes("/DraftOrder/"));
  const orderIds = ids.filter((id) => !id.includes("/DraftOrder/"));
  const [orders, drafts] = await Promise.all([
    orderIds.length ? fetchOrdersByIds(admin, orderIds) : Promise.resolve([]),
    draftIds.length ? fetchDraftOrdersByIds(admin, draftIds) : Promise.resolve([]),
  ]);
  const byId = new Map([...orders, ...drafts].map((o) => [o.id, o]));
  return ids.map((id) => byId.get(id)).filter((o): o is PrintOrder => Boolean(o));
}

// ---- Missed-order reconciliation (Phase 3 task 6) ----
// Light rows for the cron sweep: event times (created / paid /
// cancelled / fulfilments / refunds) plus the facts automation
// conditions match on. Paid time comes from the earliest successful
// sale/capture transaction; when Shopify will not return
// transactions for this app, the query retries without them and
// paidAt stays null (conservative: no guessed payment events).

export interface ReconciliationOrder {
  id: string;
  name: string;
  createdAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  fulfilmentStatus: string;
  financialStatus: string;
  isCod: boolean;
  email: string | null;
  tags: string[];
  total: string;
  country: string;
  shippingMethod: string;
  fulfillments: Array<{ id: string; createdAt: string; status: string }>;
  refunds: Array<{ id: string; createdAt: string }>;
}

interface RawReconciliationOrder {
  id: string;
  name: string;
  createdAt: string;
  cancelledAt: string | null;
  displayFulfillmentStatus: string;
  displayFinancialStatus: string;
  tags: string[];
  paymentGatewayNames: string[];
  email: string | null;
  totalPriceSet: Money;
  shippingAddress: { countryCodeV2: string | null } | null;
  shippingLines: { nodes: Array<{ title: string }> };
  fulfillments: Array<{ id: string; status: string; createdAt: string }>;
  refunds: Array<{ id: string; createdAt: string }>;
  transactions?: Array<{ kind: string; status: string; createdAt: string }>;
}

function reconciliationFields(includeTransactions: boolean): string {
  return `
  id
  name
  createdAt
  cancelledAt
  displayFulfillmentStatus
  displayFinancialStatus
  tags
  paymentGatewayNames
  email
  totalPriceSet { shopMoney { amount } }
  shippingAddress { countryCodeV2 }
  shippingLines(first: 1) { nodes { title } }
  fulfillments(first: 20) { id status createdAt }
  refunds(first: 20) { id createdAt }
  ${includeTransactions ? "transactions(first: 20) { kind status createdAt }" : ""}
  `;
}

export function mapReconciliationOrder(
  raw: RawReconciliationOrder,
): ReconciliationOrder {
  const paidTimes = (raw.transactions ?? [])
    .filter(
      (t) =>
        t.status.toUpperCase() === "SUCCESS" &&
        ["SALE", "CAPTURE"].includes(t.kind.toUpperCase()),
    )
    .map((t) => t.createdAt)
    .sort();
  return {
    id: raw.id,
    name: raw.name,
    createdAt: raw.createdAt,
    paidAt: paidTimes[0] ?? null,
    cancelledAt: raw.cancelledAt,
    fulfilmentStatus: raw.displayFulfillmentStatus,
    financialStatus: raw.displayFinancialStatus,
    isCod: isCodOrder(raw),
    email: raw.email,
    tags: raw.tags,
    total: amount(raw.totalPriceSet),
    country: raw.shippingAddress?.countryCodeV2 ?? "",
    shippingMethod: raw.shippingLines.nodes[0]?.title ?? "",
    fulfillments: raw.fulfillments,
    refunds: raw.refunds,
  };
}

/** Orders updated since `sinceIso`, newest first, cursor-paginated
 *  up to `limit` (bounded sweep work per shop). */
export async function fetchReconciliationOrders(
  admin: AdminClient,
  sinceIso: string,
  limit = 1000,
): Promise<ReconciliationOrder[]> {
  const fetchPage = (
    includeTransactions: boolean,
    after: string | null,
    first: number,
  ) =>
    graphqlJson<{
      orders: {
        nodes: RawReconciliationOrder[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    }>(
      admin,
      `#graphql
        query ReconciliationOrders($first: Int!, $query: String, $after: String) {
          orders(first: $first, query: $query, after: $after, sortKey: UPDATED_AT, reverse: true) {
            nodes { ${reconciliationFields(includeTransactions)} }
            pageInfo { hasNextPage endCursor }
          }
        }`,
      { first, query: `updated_at:>=${sinceIso}`, after },
    );

  let includeTransactions = true;
  const orders: ReconciliationOrder[] = [];
  let cursor: string | null = null;
  while (orders.length < limit) {
    const first = Math.min(250, limit - orders.length);
    let data: Awaited<ReturnType<typeof fetchPage>>;
    try {
      data = await fetchPage(includeTransactions, cursor, first);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!includeTransactions || !/transaction/i.test(message)) throw error;
      // Transactions unavailable to this app: retry without them
      // (paidAt null — payment occurrences are skipped, the rest
      // of the sweep still runs).
      console.error(
        "fetchReconciliationOrders: transactions unavailable, retrying without:",
        message,
      );
      includeTransactions = false;
      data = await fetchPage(false, cursor, first);
    }
    orders.push(...data.orders.nodes.map(mapReconciliationOrder));
    if (!data.orders.pageInfo.hasNextPage || !data.orders.pageInfo.endCursor) {
      break;
    }
    cursor = data.orders.pageInfo.endCursor;
  }
  return orders;
}
